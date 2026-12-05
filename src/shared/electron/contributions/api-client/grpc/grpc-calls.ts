import { Buffer } from 'node:buffer';
import { createSecureContext, type SecureContext } from 'node:tls';
import {
  type CallOptions,
  Client,
  type ClientDuplexStream,
  type ClientReadableStream,
  type ClientUnaryCall,
  type ClientWritableStream,
  credentials,
  type ChannelCredentials,
  Metadata,
  type MetadataValue,
  type ServiceError,
  type StatusObject,
} from '@grpc/grpc-js';
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import type { Method, Root, Type } from 'protobufjs';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import { MAX_SHOWN_LENGTH } from '@shared/api/api-client-streams';
import { formatProxyAddress } from '@shared/api/api-proxy';
import type {
  ApiProxy,
  ApiSelfSignedPolicy,
  ResolvedHttpRequest,
  ResolvedTls,
} from '@shared/api/api-client-types';
import {
  type ApiGrpcDescription,
  type ApiGrpcOutcome,
  type ApiGrpcUpdate,
  grpcAddress,
  type GrpcAddress,
  isGrpcName,
  type ResolvedGrpcTarget,
  sanitizeGrpcTarget,
} from '@shared/api/api-grpc-types';
import type { ResolvedSigning } from '@shared/api/api-auth-types';
import type { ContributionContext } from '../../main-contribution';
import { UpdateBatcher } from '../api-client-batcher';
import type { Route } from '../api-client-proxy';
import { type CertificateSource, TlsMaterial, type TlsConnectionOptions } from '../api-client-tls';
import { shouldVerify } from '../api-client-transport';
import { sanitizeSigning } from '../auth/signing-payload';
import {
  deserializerFor,
  describeServices,
  DISK_PROTOS,
  findMethod,
  loadProtos,
  type ProtoFiles,
  serializerFor,
  unknownFieldIn,
} from './grpc-protos';
import { reflectServices, REFLECTION_TIMEOUT_MS } from './grpc-reflection';

/**
 * The largest message sent or received, and the largest message text the renderer may hand over,
 * unless a request's Maximum Response Size says less, in bytes.
 */
export const MAX_GRPC_MESSAGE_BYTES: number = 32 * 1024 * 1024;

/**
 * The largest message received, whatever Maximum Response Size says: each is laid out as JSON in the
 * main process to be shown, and a log is for reading, not for downloading.
 */
export const MAX_GRPC_RECEIVE_BYTES: number = 8 * 1024 * 1024;

/**
 * How many servers' reflected services are remembered, so a call doesn't ask the server again each
 * time; Load Services asks afresh.
 */
const REFLECTION_CACHE_SIZE: number = 16;

/**
 * The metadata keys that are the transport's to set: one the user typed would break the call.
 */
const RESERVED_METADATA: ReadonlySet<string> = new Set<string>([
  'content-type',
  'te',
  'host',
  'connection',
  'transfer-encoding',
  'user-agent',
]);

/**
 * What a call is refused with when its auth signs each request: a gRPC call is not an HTTP request
 * those schemes can sign.
 */
const SIGNING_REFUSED: string =
  "A gRPC call can't be made with Digest, AWS Signature or OAuth 1.0 auth. Use OAuth 2.0, a bearer token, Basic or an API key, or no auth.";

/**
 * What the gRPC calls are made with, besides the library itself.
 */
export interface GrpcServices {
  /**
   * Reads certificate files and their passphrases, for TLS.
   */
  readonly certificates: CertificateSource;

  /**
   * Gets the OAuth 2.0 access token a request's auth names, signing in if it must.
   * @param request The resolved request.
   * @param signal Abandons it.
   * @returns Returns a promise resolving the token, or undefined when its auth isn't OAuth 2.0.
   */
  readonly accessToken: (
    request: ResolvedHttpRequest,
    signal: AbortSignal,
  ) => Promise<string | undefined>;

  /**
   * Calls back once when a window can no longer hear about a call.
   * @param window The window.
   * @param gone What to do.
   * @returns Returns a function that stops listening.
   */
  readonly watchWindow: (window: WebContents, gone: () => void) => () => void;

  /**
   * Reads `.proto` files; from disk unless a test says otherwise.
   */
  readonly protos?: ProtoFiles;

  /**
   * Finds the ways an address is reached under a request's proxy settings, as a send's are; going
   * directly, when unset.
   * @param url The address, as `https:` or `http:`.
   * @param proxy The request's proxy settings.
   * @returns Returns a promise resolving the routes, in order; null is going directly.
   */
  readonly routes?: (url: URL, proxy: ApiProxy) => Promise<readonly Route[]>;
}

/**
 * A call or description still starting, and the window that started it.
 */
interface Starting {
  /**
   * Gets what abandons it.
   */
  readonly controller: AbortController;

  /**
   * Gets the window that started it, which alone may cancel it.
   */
  readonly owner: WebContents;
}

/**
 * A call that has started, and what the window that started it may do with it.
 */
interface OpenCall {
  /**
   * Gets the window that started it, which alone may use it.
   */
  readonly owner: WebContents;

  /**
   * Gets the type of the messages it sends, or undefined when the client sends no more after the
   * first.
   */
  readonly input: Type | undefined;

  /**
   * Sends one more message.
   */
  readonly write: ((value: Record<string, unknown>) => void) | undefined;

  /**
   * Ends what the client sends.
   */
  readonly end: (() => void) | undefined;

  /**
   * Cancels the call.
   */
  readonly cancel: () => void;
}

/**
 * Reads the headers a request carries as gRPC metadata: keys lower-cased, a `-bin` key's value read
 * as base64, and the keys the transport sets left out. An OAuth 2.0 token, when there is one, goes as
 * the `authorization` key in place of any written.
 * @param headers The request's headers.
 * @param token The access token, or undefined for none.
 * @returns Returns the metadata.
 * @throws {@link Error} When a key can't be gRPC metadata.
 */
export function metadataOf(
  headers: Readonly<Record<string, string>>,
  token: string | undefined,
): Metadata {
  const metadata: Metadata = new Metadata();
  for (const [name, value] of Object.entries(headers)) {
    const key: string = name.trim().toLowerCase();
    if (
      key === '' ||
      key.startsWith(':') ||
      key.startsWith('grpc-') ||
      RESERVED_METADATA.has(key) ||
      (token !== undefined && key === 'authorization')
    ) {
      continue;
    }
    try {
      metadata.add(key, key.endsWith('-bin') ? Buffer.from(value, 'base64') : value);
    } catch {
      throw new Error(`"${name}" can't be sent as gRPC metadata`);
    }
  }
  if (token !== undefined) {
    metadata.set('authorization', `Bearer ${token}`);
  }
  return metadata;
}

/**
 * Writes metadata as text for showing: a `-bin` key's value as base64, and a key given twice as its
 * values joined with commas.
 * @param metadata The metadata.
 * @returns Returns the metadata by key.
 */
export function metadataText(metadata: Metadata): Record<string, string> {
  const shown: Record<string, string> = {};
  for (const [key, values] of Object.entries(metadata.toJSON())) {
    shown[key] = (values as readonly MetadataValue[])
      .map((value: MetadataValue): string =>
        typeof value === 'string' ? value : Buffer.from(value).toString('base64'),
      )
      .join(', ');
  }
  return shown;
}

/**
 * Reads a message written as JSON for a type, checking it names only the type's fields and that it
 * can be written to the wire.
 * @param type The message type.
 * @param text The JSON text.
 * @returns Returns the message, or why it can't be sent.
 */
export function messageFrom(
  type: Type,
  text: string,
): { readonly value: Record<string, unknown> } | { readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error: unknown) {
    return {
      error: `The message isn't valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const problem: string | null = unknownFieldIn(type, parsed);
  if (problem !== null) {
    return { error: problem };
  }
  try {
    serializerFor(type)(parsed as Record<string, unknown>);
  } catch (error: unknown) {
    const reason: string = error instanceof Error ? error.message : String(error);
    // protobuf.js names the field by its full name with a leading dot.
    return { error: `The message isn't a ${type.name}: ${reason.replace(/^\./, '')}` };
  }
  return { value: parsed as Record<string, unknown> };
}

/**
 * Reads a request's Accept Self-Signed Certificates policy, as one of the policies there are.
 * @param value The policy as sent.
 * @returns Returns the policy; `never` for anything else.
 */
function selfSignedPolicy(value: unknown): ApiSelfSignedPolicy {
  return value === 'localhost' || value === 'always' ? value : 'never';
}

/**
 * Makes the gRPC calls of the API Explorer, in the main process: it describes a server's services,
 * from `.proto` files or by the server's reflection, and makes unary, server-streaming,
 * client-streaming and bidirectional calls, pushing what the server sends to the window that started
 * each call. A call goes over TLS with the request's certificate settings, as any request does; it
 * goes directly, never through a proxy, since the gRPC library opens its own connections.
 */
export class ApiGrpcCalls {
  /**
   * Holds the calls under way, by the id the renderer started them under.
   */
  private readonly calls: Map<string, OpenCall> = new Map<string, OpenCall>();

  /**
   * Holds what abandons a call or a description still starting, by its id.
   */
  private readonly starting: Map<string, Starting> = new Map<string, Starting>();

  /**
   * Holds the services servers described by reflection, by address, the latest last.
   */
  private readonly reflected: Map<string, Root> = new Map<string, Root>();

  /**
   * Holds what reads `.proto` files.
   */
  private readonly protos: ProtoFiles;

  /**
   * Initializes a new instance of the {@link ApiGrpcCalls} class.
   * @param services What the calls are made with.
   */
  public constructor(private readonly services: GrpcServices) {
    this.protos = services.protos ?? DISK_PROTOS;
  }

  /**
   * Wires the gRPC channels.
   * @param context The surface the contribution reaches the application through.
   */
  public activate(context: ContributionContext): void {
    context.handle(
      ApiClientChannel.GrpcDescribe,
      (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiGrpcDescription> =>
        this.describe(args[0], event.sender, context),
    );
    context.handle(
      ApiClientChannel.GrpcCall,
      (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiGrpcOutcome> =>
        this.call(args[0], event.sender, context),
    );
    context.handle(
      ApiClientChannel.GrpcSend,
      (event: IpcMainInvokeEvent, ...args: unknown[]): void => {
        const [id, text]: unknown[] = args;
        const open: OpenCall | undefined = typeof id === 'string' ? this.calls.get(id) : undefined;
        // Only the window that started a call may use it. (A sender is always a window.)
        if (open?.owner !== event.sender || open.write === undefined || open.input === undefined) {
          throw new Error("That call isn't open for more messages");
        }
        if (typeof text !== 'string' || text.length > MAX_GRPC_MESSAGE_BYTES) {
          throw new Error('Not a message');
        }
        const message: { readonly value: Record<string, unknown> } | { readonly error: string } =
          messageFrom(open.input, text);
        if ('error' in message) {
          throw new Error(message.error);
        }
        open.write(message.value);
      },
    );
    context.on(ApiClientChannel.GrpcEnd, (event: IpcMainEvent, ...args: unknown[]): void => {
      const open: OpenCall | undefined =
        typeof args[0] === 'string' ? this.calls.get(args[0]) : undefined;
      if (open?.owner === event.sender) {
        open.end?.();
      }
    });
    context.on(ApiClientChannel.GrpcCancel, (event: IpcMainEvent, ...args: unknown[]): void => {
      const id: unknown = args[0];
      if (typeof id !== 'string') {
        return;
      }
      const starting: Starting | undefined = this.starting.get(id);
      // Only the window that started a call may cancel it, starting or under way.
      if (starting?.owner === event.sender) {
        starting.controller.abort();
      }
      const open: OpenCall | undefined = this.calls.get(id);
      if (open?.owner === event.sender) {
        open.cancel();
      }
    });
  }

  /**
   * Cancels every call, so a closed view or a quitting application leaves none running.
   */
  public dispose(): void {
    for (const starting of this.starting.values()) {
      starting.controller.abort();
    }
    this.starting.clear();
    for (const open of this.calls.values()) {
      open.cancel();
    }
    this.calls.clear();
  }

  /**
   * Describes a server's services, from its `.proto` files or by asking the server.
   * @param raw The request as the renderer sent it.
   * @param sender The window that asked.
   * @param context The contribution context, for logging.
   * @returns Returns a promise resolving the services, or why there are none; it never rejects.
   */
  private async describe(
    raw: unknown,
    sender: WebContents,
    context: ContributionContext,
  ): Promise<ApiGrpcDescription> {
    const request: ResolvedHttpRequest & { readonly grpc?: unknown } = raw as ResolvedHttpRequest;
    const target: ResolvedGrpcTarget | null = sanitizeGrpcTarget(request?.grpc);
    if (target === null || typeof request.id !== 'string') {
      return { kind: 'failure', message: 'Not a gRPC request' };
    }
    const controller: AbortController = new AbortController();
    this.starting.set(request.id, { controller, owner: sender });
    const stopWatching: () => void = this.services.watchWindow(sender, (): void => {
      controller.abort();
    });
    try {
      const root: Root =
        target.source === 'proto'
          ? await loadProtos(target.protoFiles, this.protos)
          : await this.withChannel(
              request,
              controller.signal,
              (client: Client, metadata: Metadata) => this.reflect(request, client, metadata, true),
            );
      const described: ApiGrpcDescription = { kind: 'described', services: describeServices(root) };
      context.log.info('Described gRPC services', {
        source: target.source,
        services: described.services.length,
      });
      return described;
    } catch (error: unknown) {
      const message: string = describeError(error);
      context.log.warn('Could not describe gRPC services', { source: target.source, message });
      return { kind: 'failure', message };
    } finally {
      stopWatching();
      this.starting.delete(request.id);
    }
  }

  /**
   * Makes a gRPC call and resolves how it ended. What the server sends is pushed to the window that
   * started it as it comes; the call is cancelled when that window goes.
   * @param raw The call as the renderer sent it.
   * @param sender The window that started it.
   * @param context The contribution context, for logging.
   * @returns Returns a promise resolving how the call ended; it never rejects.
   */
  private async call(
    raw: unknown,
    sender: WebContents,
    context: ContributionContext,
  ): Promise<ApiGrpcOutcome> {
    const started: number = performance.now();
    const request: ResolvedHttpRequest & { readonly grpc?: Record<string, unknown> } =
      raw as ResolvedHttpRequest;
    const id: string = typeof request?.id === 'string' ? request.id : '';
    const failure: (message: string, cancelled?: boolean) => ApiGrpcOutcome = (
      message: string,
      cancelled: boolean = false,
    ): ApiGrpcOutcome => ({
      kind: 'failure',
      id,
      message,
      cancelled,
      durationMs: performance.now() - started,
    });
    const target: ResolvedGrpcTarget | null = sanitizeGrpcTarget(request?.grpc);
    const service: unknown = request?.grpc?.['service'];
    const methodName: unknown = request?.grpc?.['method'];
    if (id === '' || target === null) {
      return failure('Not a gRPC request');
    }
    if (!isGrpcName(service) || !isGrpcName(methodName)) {
      return failure('Choose a method first.');
    }
    const body: string = typeof request.body === 'string' ? request.body : '';
    if (body.length > MAX_GRPC_MESSAGE_BYTES) {
      return failure('The message is too big to send.');
    }
    const controller: AbortController = new AbortController();
    this.starting.set(id, { controller, owner: sender });
    const stopWatching: () => void = this.services.watchWindow(sender, (): void => {
      controller.abort();
      this.calls.get(id)?.cancel();
    });
    try {
      context.log.info('Starting gRPC call', {
        url: request.shownUrl ?? request.url,
        method: `${service}/${methodName}`,
      });
      return await this.withChannel(
        request,
        controller.signal,
        async (
          client: Client,
          metadata: Metadata,
          unverified: boolean,
        ): Promise<ApiGrpcOutcome> => {
          const root: Root =
            target.source === 'proto'
              ? await loadProtos(target.protoFiles, this.protos)
              : (this.reflected.get(this.reflectionKey(request)) ??
                (await this.reflect(request, client, metadata, false)));
          const method: Method = findMethod(root, service, methodName);
          if (controller.signal.aborted) {
            return failure('Cancelled', true);
          }
          return await this.run(
            { id, client, metadata, method, body, request, sender, unverified, started },
            context,
          );
        },
      );
    } catch (error: unknown) {
      const message: string = describeError(error);
      if (controller.signal.aborted) {
        return failure('Cancelled', true);
      }
      context.log.warn('gRPC call failed to start', { message });
      return failure(message);
    } finally {
      stopWatching();
      this.starting.delete(id);
      this.calls.delete(id);
    }
  }

  /**
   * Runs a call once its method is known: sends the first message, records the call so more can be
   * sent on it, and pushes what the server sends until it gives a status.
   * @param call What the call is: its id, channel, metadata, method, first message, request, window,
   * whether its certificate went unchecked, and when it started.
   * @param context The contribution context, for logging.
   * @returns Returns a promise resolving how it ended.
   */
  private run(
    call: {
      readonly id: string;
      readonly client: Client;
      readonly metadata: Metadata;
      readonly method: Method;
      readonly body: string;
      readonly request: ResolvedHttpRequest;
      readonly sender: WebContents;
      readonly unverified: boolean;
      readonly started: number;
    },
    context: ContributionContext,
  ): Promise<ApiGrpcOutcome> {
    const { id, client, metadata, method, request, sender } = call;
    const input: Type | null = method.resolvedRequestType;
    const output: Type | null = method.resolvedResponseType;
    if (input === null || output === null) {
      return Promise.resolve(this.failed(call, `${method.name}'s message types can't be found`));
    }
    const clientStreams: boolean = method.requestStream === true;
    const serverStreams: boolean = method.responseStream === true;
    // An empty message is no first message, for a client stream; otherwise an empty object.
    const first: { readonly value: Record<string, unknown> } | { readonly error: string } | null =
      call.body.trim() === ''
        ? clientStreams
          ? null
          : { value: {} }
        : messageFrom(input, call.body);
    if (first !== null && 'error' in first) {
      return Promise.resolve(this.failed(call, first.error));
    }
    const path: string = `/${method.parent?.fullName.replace(/^\./, '') ?? ''}/${method.name}`;
    const options: CallOptions =
      request.timeoutMs > 0 && !serverStreams
        ? { deadline: new Date(Date.now() + request.timeoutMs) }
        : {};
    const serialize: (value: Record<string, unknown>) => Buffer = serializerFor(input);
    const toText: (bytes: Buffer) => string = deserializerFor(output);
    const deserialize: (bytes: Buffer) => { readonly text: string; readonly bytes: number } = (
      bytes: Buffer,
    ): { readonly text: string; readonly bytes: number } => ({
      text: toText(bytes),
      bytes: bytes.byteLength,
    });
    const batch: UpdateBatcher<ApiGrpcUpdate> = new UpdateBatcher<ApiGrpcUpdate>(
      (updates: ApiGrpcUpdate[]): void => {
        if (!sender.isDestroyed()) {
          sender.send(ApiClientChannel.GrpcUpdate, id, updates);
        }
      },
    );
    const heard: (message: { readonly text: string; readonly bytes: number }) => void = (message: {
      readonly text: string;
      readonly bytes: number;
    }): void => {
      batch.push({
        kind: 'message',
        text:
          message.text.length > MAX_SHOWN_LENGTH
            ? message.text.slice(0, MAX_SHOWN_LENGTH)
            : message.text,
        bytes: message.bytes,
        at: Date.now(),
        ...(message.text.length > MAX_SHOWN_LENGTH ? { truncated: true } : {}),
      });
    };
    return new Promise<ApiGrpcOutcome>((resolve: (outcome: ApiGrpcOutcome) => void): void => {
      const ended: (status: StatusObject) => void = (status: StatusObject): void => {
        batch.flush();
        this.calls.delete(id);
        context.log.info('gRPC call ended', { id, code: status.code });
        resolve({
          kind: 'status',
          id,
          code: status.code,
          details: status.details,
          trailers: metadataText(status.metadata),
          unverified: call.unverified,
          durationMs: performance.now() - call.started,
        });
      };
      // A unary or client-streaming call's answer comes to its callback; its status comes as an event.
      const answered: (
        error: ServiceError | null,
        value?: { readonly text: string; readonly bytes: number },
      ) => void = (
        error: ServiceError | null,
        value?: { readonly text: string; readonly bytes: number },
      ): void => {
        if (error === null && value !== undefined) {
          heard(value);
        }
      };
      let stream:
        | ClientUnaryCall
        | ClientReadableStream<{ readonly text: string; readonly bytes: number }>
        | ClientWritableStream<Record<string, unknown>>
        | ClientDuplexStream<
            Record<string, unknown>,
            { readonly text: string; readonly bytes: number }
          >;
      let write: ((value: Record<string, unknown>) => void) | undefined;
      let end: (() => void) | undefined;
      if (!clientStreams && !serverStreams) {
        stream = client.makeUnaryRequest(
          path,
          serialize,
          deserialize,
          first?.value ?? {},
          metadata,
          options,
          answered,
        );
      } else if (!clientStreams) {
        const reading: ClientReadableStream<{ readonly text: string; readonly bytes: number }> =
          client.makeServerStreamRequest(
            path,
            serialize,
            deserialize,
            first?.value ?? {},
            metadata,
            options,
          );
        reading.on('data', heard);
        reading.on('error', ignore);
        stream = reading;
      } else if (!serverStreams) {
        const writing: ClientWritableStream<Record<string, unknown>> =
          client.makeClientStreamRequest(path, serialize, deserialize, metadata, options, answered);
        write = (value: Record<string, unknown>): void => {
          writing.write(value);
        };
        end = (): void => {
          writing.end();
        };
        writing.on('error', ignore);
        stream = writing;
      } else {
        const both: ClientDuplexStream<
          Record<string, unknown>,
          { readonly text: string; readonly bytes: number }
        > = client.makeBidiStreamRequest(path, serialize, deserialize, metadata, options);
        both.on('data', heard);
        both.on('error', ignore);
        write = (value: Record<string, unknown>): void => {
          both.write(value);
        };
        end = (): void => {
          both.end();
        };
        stream = both;
      }
      stream.on('metadata', (received: Metadata): void => {
        batch.push({ kind: 'metadata', metadata: metadataText(received), at: Date.now() });
      });
      stream.on('status', ended);
      if (clientStreams && first !== null && write !== undefined) {
        write(first.value);
      }
      this.calls.set(id, {
        owner: sender,
        input: clientStreams ? input : undefined,
        write,
        end,
        cancel: (): void => {
          stream.cancel();
        },
      });
      // At once, so the window knows whether to offer more messages while the call runs.
      batch.push({
        kind: 'started',
        clientStreaming: clientStreams,
        serverStreaming: serverStreams,
        at: Date.now(),
      });
      batch.flush();
    });
  }

  /**
   * Builds a failure for a call that couldn't start.
   * @param call The call's id and when it started.
   * @param message Why.
   * @returns Returns the failure.
   */
  private failed(
    call: { readonly id: string; readonly started: number },
    message: string,
  ): ApiGrpcOutcome {
    return {
      kind: 'failure',
      id: call.id,
      message,
      cancelled: false,
      durationMs: performance.now() - call.started,
    };
  }

  /**
   * Opens a channel to a request's server for as long as some work on it takes, and closes it after:
   * TLS with the request's certificates for `grpcs://`, and the request's metadata with its OAuth 2.0
   * token.
   * @param request The resolved request.
   * @param signal Abandons it.
   * @param work What to do on the channel, given the client, the metadata and whether the server's
   * certificate went unchecked.
   * @returns Returns a promise resolving what the work did.
   */
  private async withChannel<T>(
    request: ResolvedHttpRequest,
    signal: AbortSignal,
    work: (client: Client, metadata: Metadata, unverified: boolean) => Promise<T>,
  ): Promise<T> {
    const address: GrpcAddress | null = grpcAddress(String(request.url));
    if (address === null) {
      throw new Error('A gRPC address is written grpc://host:port, or grpcs://host:port for TLS.');
    }
    await this.refuseProxy(request, address);
    const signing: ResolvedSigning | undefined = sanitizeSigning(request.signing);
    if (signing !== undefined && signing.kind !== 'oauth2') {
      throw new Error(SIGNING_REFUSED);
    }
    const token: string | undefined = await this.services.accessToken(request, signal);
    const metadata: Metadata = metadataOf(
      typeof request.headers === 'object' && request.headers !== null ? request.headers : {},
      token,
    );
    const channel: { readonly credentials: ChannelCredentials; readonly unverified: boolean } =
      await this.credentialsFor(request, address);
    const limit: number = Math.min(
      typeof request.maxBodyBytes === 'number' ? request.maxBodyBytes : MAX_GRPC_RECEIVE_BYTES,
      MAX_GRPC_RECEIVE_BYTES,
    );
    const client: Client = new Client(address.target, channel.credentials, {
      'grpc.max_receive_message_length': limit,
      'grpc.max_send_message_length': MAX_GRPC_MESSAGE_BYTES,
      // Never through a proxy named in the environment: the API Explorer's proxy settings can't be
      // applied to the library's own connections, and an environment's would be a surprise.
      'grpc.enable_http_proxy': 0,
      'grpc.primary_user_agent': 'ONIXLabs-Studio',
    });
    try {
      return await work(client, metadata, channel.unverified);
    } finally {
      client.close();
    }
  }

  /**
   * Refuses a call whose proxy settings send it through a proxy: the gRPC library opens its own
   * connections and can't go through one, and going directly instead would quietly leave the route
   * the user chose. A route that goes directly first, as most do, is fine.
   * @param request The resolved request, for its proxy settings.
   * @param address Where the call goes.
   * @throws {@link Error} When the first route is a proxy.
   */
  private async refuseProxy(request: ResolvedHttpRequest, address: GrpcAddress): Promise<void> {
    const proxy: ApiProxy =
      typeof request.proxy === 'object' && request.proxy !== null
        ? request.proxy
        : { mode: 'none', address: '', bypass: '' };
    const routes: readonly Route[] = (await this.services.routes?.(address.url, proxy)) ?? [null];
    const first: Route = routes[0] ?? null;
    if (first !== null) {
      throw new Error(
        `This request's proxy settings send it through ${formatProxyAddress(first.endpoint)}, and a gRPC call can't go through a proxy. Set the collection's proxy to None, or add the host to the bypass list, to call it directly.`,
      );
    }
  }

  /**
   * Builds the credentials a channel is opened with: none for plain text, or TLS that verifies the
   * server as Accept Self-Signed Certificates and the request's own setting say, trusts the extra
   * authorities, and shows the client certificate that covers the server, as any request does.
   * @param request The resolved request.
   * @param address Where the call goes.
   * @returns Returns a promise resolving the credentials, and whether the server goes unverified.
   */
  private async credentialsFor(
    request: ResolvedHttpRequest,
    address: GrpcAddress,
  ): Promise<{ readonly credentials: ChannelCredentials; readonly unverified: boolean }> {
    if (!address.secure) {
      return { credentials: credentials.createInsecure(), unverified: false };
    }
    const verify: boolean = shouldVerify(
      {
        acceptSelfSigned: selfSignedPolicy(request.acceptSelfSigned),
        ...(typeof request.verifyTls === 'boolean' ? { verifyTls: request.verifyTls } : {}),
      },
      address.url,
    );
    const tls: ResolvedTls = request.tls ?? { clientCertificates: [], caPaths: [] };
    const material: TlsMaterial = new TlsMaterial(
      {
        clientCertificates: Array.isArray(tls.clientCertificates) ? tls.clientCertificates : [],
        caPaths: Array.isArray(tls.caPaths) ? tls.caPaths : [],
      },
      this.services.certificates,
    );
    const options: TlsConnectionOptions = await material.optionsFor(address.url, verify);
    const context: SecureContext = createSecureContext({
      ...(options.ca === undefined ? {} : { ca: [...options.ca] }),
      ...(options.cert === undefined ? {} : { cert: options.cert }),
      ...(options.key === undefined ? {} : { key: options.key }),
      ...(options.pfx === undefined ? {} : { pfx: options.pfx }),
      ...(options.passphrase === undefined ? {} : { passphrase: options.passphrase }),
    });
    return {
      credentials: credentials.createFromSecureContext(
        context,
        verify
          ? {}
          : { rejectUnauthorized: false, checkServerIdentity: (): undefined => undefined },
      ),
      unverified: !verify,
    };
  }

  /**
   * Asks a server's reflection service for its services, and remembers them for its address.
   * @param request The resolved request, for its address and timeout.
   * @param client The channel.
   * @param metadata The request's metadata.
   * @param fresh Whether this is the user asking afresh, rather than a call needing them.
   * @returns Returns a promise resolving the services' types.
   */
  private async reflect(
    request: ResolvedHttpRequest,
    client: Client,
    metadata: Metadata,
    fresh: boolean,
  ): Promise<Root> {
    const key: string = this.reflectionKey(request);
    if (!fresh) {
      const known: Root | undefined = this.reflected.get(key);
      if (known !== undefined) {
        return known;
      }
    }
    // Always with a deadline: No Limit is for a call the user watches, not for this.
    const root: Root = await reflectServices(client, metadata, {
      deadline: new Date(
        Date.now() + (request.timeoutMs > 0 ? request.timeoutMs : REFLECTION_TIMEOUT_MS),
      ),
    });
    this.reflected.delete(key);
    this.reflected.set(key, root);
    for (const oldest of [...this.reflected.keys()].slice(0, -REFLECTION_CACHE_SIZE)) {
      this.reflected.delete(oldest);
    }
    return root;
  }

  /**
   * Names the server a request's reflected services are remembered under.
   * @param request The request.
   * @returns Returns the key.
   */
  private reflectionKey(request: ResolvedHttpRequest): string {
    // By the server alone, not the metadata or auth it was asked with: a server's services are the
    // same whoever asks, and Load Services always asks afresh. The scheme is in it, since a server's
    // plain and TLS ports may be different servers.
    const address: GrpcAddress | null = grpcAddress(String(request.url));
    return address === null ? '' : `${address.secure ? 's' : ''}${address.target}`;
  }
}

/**
 * Ignores a stream's error, which repeats its status: the status has already been heard, and a stream
 * error nobody listens for would be thrown.
 */
function ignore(): void {
  // The status says it all.
}

/**
 * Renders a thrown value as a message fit to show: a gRPC error by its details, anything else by its
 * message.
 * @param error The thrown value.
 * @returns Returns the message.
 */
export function describeError(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as ServiceError).details === 'string'
  ) {
    const details: string = (error as ServiceError).details;
    if (details !== '') {
      return details;
    }
  }
  return error instanceof Error ? error.message : String(error);
}
