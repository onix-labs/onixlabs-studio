/**
 * The shapes a gRPC request (#1673) sends between the renderer and the main-process engine, which
 * makes the call: what the renderer asks for, what the engine learns of a server's services, and what
 * it pushes back as a call runs. Nothing here depends on Angular or on Electron.
 */

import type { ApiGrpcSource, ResolvedHttpRequest } from './api-client-types';

/**
 * The most `.proto` files a request may name, so a document can't have the engine read a whole disk.
 */
export const MAX_PROTO_FILES: number = 64;

/**
 * The longest path of a `.proto` file accepted.
 */
const MAX_PROTO_PATH_LENGTH: number = 1024;

/**
 * The longest service or method name accepted: far beyond any real one.
 */
const MAX_NAME_LENGTH: number = 512;

/**
 * What a gRPC call or a description of a server's services is made from: the request as resolved for
 * sending — its address, metadata (as headers), certificates, timeout and auth — and where its
 * services are described.
 */
export interface ResolvedGrpcTarget {
  /**
   * Gets where the services are described.
   */
  readonly source: ApiGrpcSource;

  /**
   * Gets the absolute paths of the `.proto` files, for the `proto` source.
   */
  readonly protoFiles: readonly string[];
}

/**
 * A gRPC call as it crosses to the engine: the resolved request, its message already substituted as
 * its body, and the method it calls.
 */
export interface ResolvedGrpcCall extends ResolvedHttpRequest {
  /**
   * Gets where the services are described, and the method called.
   */
  readonly grpc: ResolvedGrpcTarget & {
    /**
     * Gets the full name of the service.
     */
    readonly service: string;

    /**
     * Gets the method's name.
     */
    readonly method: string;
  };
}

/**
 * A request for a description of a server's services: the resolved request, for its address and its
 * certificates when the server is asked by reflection.
 */
export interface ResolvedGrpcDescribe extends ResolvedHttpRequest {
  /**
   * Gets where the services are described.
   */
  readonly grpc: ResolvedGrpcTarget;
}

/**
 * One method of a gRPC service, as the method picker offers it.
 */
export interface ApiGrpcMethod {
  /**
   * Gets the method's name.
   */
  readonly name: string;

  /**
   * Gets whether the client sends a stream of messages.
   */
  readonly clientStreaming: boolean;

  /**
   * Gets whether the server answers with a stream of messages.
   */
  readonly serverStreaming: boolean;

  /**
   * Gets the full name of the message it takes.
   */
  readonly inputType: string;

  /**
   * Gets the full name of the message it answers with.
   */
  readonly outputType: string;

  /**
   * Gets an example of the message it takes, as JSON, every field present with an empty value.
   */
  readonly template: string;
}

/**
 * One gRPC service.
 */
export interface ApiGrpcService {
  /**
   * Gets the service's full name, such as `helloworld.Greeter`.
   */
  readonly name: string;

  /**
   * Gets its methods, in the order they are declared.
   */
  readonly methods: readonly ApiGrpcMethod[];
}

/**
 * What the engine learnt of a server's services, or why it learnt nothing.
 */
export type ApiGrpcDescription =
  | {
      readonly kind: 'described';
      readonly services: readonly ApiGrpcService[];
    }
  | {
      readonly kind: 'failure';
      readonly message: string;
    };

/**
 * What the engine pushes about a gRPC call as it runs: that it has started, and which ways it streams;
 * the server's response metadata; and each message it sends. They come in batches, as an array per
 * push.
 */
export type ApiGrpcUpdate =
  | {
      readonly kind: 'started';
      readonly clientStreaming: boolean;
      readonly serverStreaming: boolean;
      readonly at: number;
    }
  | {
      readonly kind: 'metadata';
      readonly metadata: Readonly<Record<string, string>>;
      readonly at: number;
    }
  | {
      readonly kind: 'message';
      readonly text: string;
      readonly bytes: number;
      readonly at: number;
      readonly truncated?: boolean;
    };

/**
 * How a gRPC call ended: with a status from the server (or from the client library, for a call that
 * never reached it), or without one, when it couldn't be started.
 */
export type ApiGrpcOutcome =
  | {
      readonly kind: 'status';
      readonly id: string;
      readonly code: number;
      readonly details: string;
      readonly trailers: Readonly<Record<string, string>>;
      readonly unverified: boolean;
      readonly durationMs: number;
    }
  | {
      readonly kind: 'failure';
      readonly id: string;
      readonly message: string;
      readonly cancelled: boolean;
      readonly durationMs: number;
    };

/**
 * The names of gRPC's status codes, by code, as the specification writes them.
 */
const STATUS_NAMES: readonly string[] = [
  'OK',
  'CANCELLED',
  'UNKNOWN',
  'INVALID_ARGUMENT',
  'DEADLINE_EXCEEDED',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED',
  'FAILED_PRECONDITION',
  'ABORTED',
  'OUT_OF_RANGE',
  'UNIMPLEMENTED',
  'INTERNAL',
  'UNAVAILABLE',
  'DATA_LOSS',
  'UNAUTHENTICATED',
];

/**
 * Names a gRPC status code.
 * @param code The code.
 * @returns Returns its name, such as `NOT_FOUND`, or the number itself for one gRPC doesn't define.
 */
export function grpcStatusName(code: number): string {
  return STATUS_NAMES[code] ?? String(code);
}

/**
 * Where a gRPC call goes, read from a request's address.
 */
export interface GrpcAddress {
  /**
   * Gets the `host:port` the channel is opened to.
   */
  readonly target: string;

  /**
   * Gets whether the channel is TLS.
   */
  readonly secure: boolean;

  /**
   * Gets the address as an `https:` (or `http:`) URL, by which client certificates and Accept
   * Self-Signed Certificates are matched as they are for any request.
   */
  readonly url: URL;
}

/**
 * The schemes a gRPC address may start with, and whether each is TLS.
 */
const GRPC_SCHEMES: Readonly<Record<string, boolean>> = {
  'grpc:': false,
  'grpcs:': true,
  'http:': false,
  'https:': true,
};

/**
 * Reads a gRPC request's address: `grpcs://host:port` for TLS, `grpc://host:port` for plain text
 * (`https://` and `http://` say the same). The port defaults to 443 for TLS and 80 otherwise. A path
 * is refused, since a gRPC method's path is its service's and method's names.
 * @param address The address, after variables.
 * @returns Returns where the call goes, or null when the address isn't one.
 */
export function grpcAddress(address: string): GrpcAddress | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  const secure: boolean | undefined = GRPC_SCHEMES[url.protocol];
  if (
    secure === undefined ||
    url.hostname === '' ||
    (url.pathname !== '' && url.pathname !== '/')
  ) {
    return null;
  }
  if (url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    return null;
  }
  const port: string = url.port === '' ? (secure ? '443' : '80') : url.port;
  const web: URL = new URL(`${secure ? 'https' : 'http'}://${url.host}`);
  return { target: `${url.hostname}:${port}`, secure, url: web };
}

/**
 * Reads the list of `.proto` files a renderer named: absolute paths ending `.proto`, at most
 * {@link MAX_PROTO_FILES} of them. Anything else is dropped.
 * @param value The list as sent.
 * @returns Returns the paths.
 */
export function sanitizeProtoFiles(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set<string>(
      value.filter(
        (path: unknown): path is string =>
          typeof path === 'string' &&
          path.length <= MAX_PROTO_PATH_LENGTH &&
          !path.includes('\u0000') &&
          isProtoPath(path),
      ),
    ),
  ].slice(0, MAX_PROTO_FILES);
}

/**
 * Determines whether a path is an absolute path to a `.proto` file, in either platform's form.
 * @param path The path.
 * @returns Returns true when it is one.
 */
export function isProtoPath(path: string): boolean {
  const absolute: boolean = path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
  return absolute && path.toLowerCase().endsWith('.proto');
}

/**
 * Reads where a renderer said a request's services are described.
 * @param value The target as sent.
 * @returns Returns the target, or null when it isn't one.
 */
export function sanitizeGrpcTarget(value: unknown): ResolvedGrpcTarget | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { source, protoFiles } = value as Record<string, unknown>;
  if (source !== 'proto' && source !== 'reflection') {
    return null;
  }
  return { source, protoFiles: source === 'proto' ? sanitizeProtoFiles(protoFiles) : [] };
}

/**
 * Determines whether a value is a service's or method's name: dotted words of letters, digits and
 * underscores, as protocol buffers allow.
 * @param value The value.
 * @returns Returns true when it is one.
 */
export function isGrpcName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_NAME_LENGTH &&
    /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(value)
  );
}
