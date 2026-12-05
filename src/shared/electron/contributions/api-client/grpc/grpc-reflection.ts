import { Buffer } from 'node:buffer';
import type { CallOptions, Client, ClientDuplexStream, Metadata } from '@grpc/grpc-js';
import { parse, Root, Type } from 'protobufjs';
import * as descriptor from 'protobufjs/ext/descriptor';

/**
 * The reflection service's messages (grpc/reflection/v1/reflection.proto, the parts a client needs).
 * The `v1alpha` service sends the same messages, so one set serves both.
 */
const REFLECTION_PROTO: string = `
syntax = "proto3";
package grpc.reflection.v1;
message ServerReflectionRequest {
  string host = 1;
  oneof message_request {
    string file_by_filename = 3;
    string file_containing_symbol = 4;
    string list_services = 7;
  }
}
message ServerReflectionResponse {
  string valid_host = 1;
  ServerReflectionRequest original_request = 2;
  oneof message_response {
    FileDescriptorResponse file_descriptor_response = 4;
    ListServiceResponse list_services_response = 6;
    ErrorResponse error_response = 7;
  }
}
message FileDescriptorResponse { repeated bytes file_descriptor_proto = 1; }
message ListServiceResponse { repeated ServiceResponse service = 1; }
message ServiceResponse { string name = 1; }
message ErrorResponse { int32 error_code = 1; string error_message = 2; }
`;

/**
 * The reflection messages, parsed once.
 */
const REFLECTION: Root = parse(REFLECTION_PROTO, { keepCase: true }).root;

/**
 * The request message.
 */
const REQUEST: Type = REFLECTION.lookupType('grpc.reflection.v1.ServerReflectionRequest');

/**
 * The response message.
 */
const RESPONSE: Type = REFLECTION.lookupType('grpc.reflection.v1.ServerReflectionResponse');

/**
 * The reflection methods, the current one first: a server too old for it offers only `v1alpha`.
 */
export const REFLECTION_METHODS: readonly string[] = [
  '/grpc.reflection.v1.ServerReflection/ServerReflectionInfo',
  '/grpc.reflection.v1alpha.ServerReflection/ServerReflectionInfo',
];

/**
 * What reflection fails with when the server answers what it wasn't asked.
 */
const UNASKED: string = "The server's reflection answered something it wasn't asked";

/**
 * The most files a server's reflection may hand over.
 */
export const MAX_REFLECTED_FILES: number = 500;

/**
 * The most bytes of file descriptors a server's reflection may hand over.
 */
export const MAX_REFLECTED_BYTES: number = 16 * 1024 * 1024;

/**
 * The gRPC status a server answers with when it has no such service: here, no reflection.
 */
const UNIMPLEMENTED: number = 12;

/**
 * A reflection request, as protobuf.js writes it.
 */
type ReflectionRequest =
  | { readonly list_services: string }
  | { readonly file_containing_symbol: string }
  | { readonly file_by_filename: string };

/**
 * A reflection answer, as protobuf.js reads it.
 */
interface ReflectionResponse {
  /**
   * Gets the files the answer carries, as serialized descriptors.
   */
  readonly file_descriptor_response?: { readonly file_descriptor_proto?: readonly Uint8Array[] };

  /**
   * Gets the services the answer lists.
   */
  readonly list_services_response?: { readonly service?: readonly { readonly name?: string }[] };

  /**
   * Gets the error the answer reports.
   */
  readonly error_response?: { readonly error_code?: number; readonly error_message?: string };
}

/**
 * One file descriptor, decoded far enough to read its name and what it imports.
 */
interface FileDescriptor {
  /**
   * Gets the file's name.
   */
  readonly name?: string;

  /**
   * Gets the names of the files it imports.
   */
  readonly dependency?: readonly string[];
}

/**
 * A file a server's reflection handed over: its serialized descriptor, and the files it imports, read
 * once as it arrived.
 */
interface ReflectedFile {
  /**
   * Gets the serialized descriptor.
   */
  readonly bytes: Uint8Array;

  /**
   * Gets the names of the files it imports.
   */
  readonly imports: readonly string[];
}

/**
 * How long asking a server's reflection may take when the request sets no timeout: reflection is a
 * handful of questions, and a server that never answers must not hold the stream open for ever.
 */
export const REFLECTION_TIMEOUT_MS: number = 30_000;

/**
 * Asks a server's reflection service, on one stream, one question after another.
 */
class ReflectionStream {
  /**
   * Holds who is waiting for the next answer.
   */
  private waiting: {
    readonly resolve: (answer: ReflectionResponse) => void;
    readonly reject: (error: Error) => void;
  } | null = null;

  /**
   * Holds why the stream ended, once it has.
   */
  private ended: Error | null = null;

  /**
   * Opens the stream.
   * @param stream The bidirectional call.
   */
  public constructor(
    private readonly stream: ClientDuplexStream<ReflectionRequest, ReflectionResponse>,
  ) {
    stream.on('data', (answer: ReflectionResponse): void => {
      const waiting: ReflectionStream['waiting'] = this.waiting;
      this.waiting = null;
      if (waiting === null) {
        // Each question has one answer, and is asked only once the last is in: anything else is a
        // server sending what it wasn't asked for, which isn't held on to.
        this.finish(new Error(UNASKED));
        this.stream.cancel();
      } else {
        waiting.resolve(answer);
      }
    });
    stream.on('error', (error: Error): void => {
      this.finish(error);
    });
    stream.on('end', (): void => {
      this.finish(new Error('The server ended reflection before it answered'));
    });
  }

  /**
   * Asks one question and waits for its answer.
   * @param request The question.
   * @returns Returns a promise resolving the answer.
   */
  public ask(request: ReflectionRequest): Promise<ReflectionResponse> {
    if (this.ended !== null) {
      return Promise.reject(this.ended);
    }
    return new Promise<ReflectionResponse>(
      (resolve: (answer: ReflectionResponse) => void, reject: (error: Error) => void): void => {
        this.waiting = { resolve, reject };
        this.stream.write(request);
      },
    );
  }

  /**
   * Ends the stream from this side.
   */
  public close(): void {
    this.stream.end();
    this.stream.cancel();
  }

  /**
   * Records how the stream ended, failing whoever waits.
   * @param error Why it ended.
   */
  private finish(error: Error): void {
    this.ended ??= error;
    const waiting: ReflectionStream['waiting'] = this.waiting;
    this.waiting = null;
    waiting?.reject(this.ended);
  }
}

/**
 * Asks a server's reflection service for every service it offers and the files that describe them,
 * the files they import too, and builds them into one set of types. The `v1` service is asked first,
 * then `v1alpha`.
 * @param client The channel to the server.
 * @param metadata The request's metadata, sent with the question.
 * @param options The call's deadline.
 * @returns Returns a promise resolving the types.
 */
export async function reflectServices(
  client: Client,
  metadata: Metadata,
  options: CallOptions,
): Promise<Root> {
  let last: unknown;
  for (const path of REFLECTION_METHODS) {
    try {
      return await reflectOn(client, path, metadata, options);
    } catch (error: unknown) {
      last = error;
      if ((error as { code?: unknown }).code !== UNIMPLEMENTED) {
        throw error;
      }
    }
  }
  throw new Error("The server doesn't offer reflection. Choose its .proto files instead.", {
    cause: last,
  });
}

/**
 * Asks one version of the reflection service.
 * @param client The channel to the server.
 * @param path The reflection method's path.
 * @param metadata The request's metadata.
 * @param options The call's deadline.
 * @returns Returns a promise resolving the types.
 */
async function reflectOn(
  client: Client,
  path: string,
  metadata: Metadata,
  options: CallOptions,
): Promise<Root> {
  const stream: ReflectionStream = new ReflectionStream(
    client.makeBidiStreamRequest<ReflectionRequest, ReflectionResponse>(
      path,
      (request: ReflectionRequest): Buffer =>
        Buffer.from(REQUEST.encode(REQUEST.fromObject(request)).finish()),
      (bytes: Buffer): ReflectionResponse => RESPONSE.toObject(RESPONSE.decode(bytes)),
      metadata,
      options,
    ),
  );
  try {
    const listed: ReflectionResponse = await stream.ask({ list_services: '' });
    failOn(listed);
    if (listed.list_services_response === undefined) {
      throw new Error(UNASKED);
    }
    const services: readonly string[] = (listed.list_services_response?.service ?? [])
      .map((service: { readonly name?: string }): string => service.name ?? '')
      .filter((name: string): boolean => name !== '' && !name.startsWith('grpc.reflection.'));
    const files: Map<string, ReflectedFile> = new Map<string, ReflectedFile>();
    let bytes: number = 0;
    const take: (answer: ReflectionResponse) => void = (answer: ReflectionResponse): void => {
      failOn(answer);
      if (answer.file_descriptor_response === undefined) {
        throw new Error(UNASKED);
      }
      for (const file of answer.file_descriptor_response?.file_descriptor_proto ?? []) {
        const decoded: FileDescriptor = descriptor.FileDescriptorProto.decode(
          file,
        ) as unknown as FileDescriptor;
        checkNames(decoded);
        const name: string = decoded.name ?? `file${files.size}`;
        if (files.has(name)) {
          continue;
        }
        bytes += file.byteLength;
        if (files.size >= MAX_REFLECTED_FILES || bytes > MAX_REFLECTED_BYTES) {
          throw new Error("The server's reflection described more than Studio reads");
        }
        files.set(name, { bytes: file, imports: decoded.dependency ?? [] });
      }
    };
    for (const service of services) {
      take(await stream.ask({ file_containing_symbol: service }));
    }
    // A server may answer with a file alone, leaving out what it imports: those are asked for by name.
    for (let pending: readonly string[] = missingImports(files); pending.length > 0;) {
      for (const name of pending) {
        take(await stream.ask({ file_by_filename: name }));
      }
      const next: readonly string[] = missingImports(files);
      if (next.every((name: string): boolean => pending.includes(name))) {
        break;
      }
      pending = next;
    }
    return typesOf([...files.values()].map((file: ReflectedFile): Uint8Array => file.bytes));
  } finally {
    stream.close();
  }
}

/**
 * The fields of a file descriptor that name a package, type, field, service or method, or refer to a
 * type. The file's own name is a path and isn't one of them.
 */
const NAME_FIELDS: ReadonlySet<string> = new Set<string>([
  'package',
  'name',
  'typeName',
  'inputType',
  'outputType',
  'extendee',
  'jsonName',
]);

/**
 * Matches a protobuf name or a reference to one: dotted identifiers, with a leading dot for a full
 * reference. Each part after the first begins with a dot, which no part holds, so it can't backtrack.
 */
const PROTOBUF_NAME: RegExp = /^\.?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

/**
 * The longest name accepted.
 */
const MAX_PROTOBUF_NAME: number = 512;

/**
 * Checks that a reflected file names its types, fields and services as protobuf allows, before
 * protobuf.js builds code from them: the server is anyone's.
 * @param file The decoded file descriptor.
 * @throws {@link Error} When a name isn't one.
 */
export function checkNames(file: object): void {
  const visit: (value: unknown, depth: number, top: boolean) => void = (
    value: unknown,
    depth: number,
    top: boolean,
  ): void => {
    if (depth > 64) {
      throw new Error("The server's reflection described types nested too deeply");
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item, depth + 1, false);
      }
      return;
    }
    if (typeof value !== 'object' || value === null || value instanceof Uint8Array) {
      return;
    }
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (NAME_FIELDS.has(key) && !(top && key === 'name') && typeof item === 'string') {
        if (item.length > MAX_PROTOBUF_NAME || !PROTOBUF_NAME.test(item)) {
          throw new Error("The server's reflection named a type in a way Studio doesn't read");
        }
      } else if (key !== 'options' && key !== 'sourceCodeInfo') {
        visit(item, depth + 1, false);
      }
    }
  };
  visit(file, 0, true);
}

/**
 * Fails on a reflection answer that reports an error.
 * @param answer The answer.
 * @throws {@link Error} When it reports one.
 */
function failOn(answer: ReflectionResponse): void {
  const error: ReflectionResponse['error_response'] = answer.error_response;
  if (error !== undefined) {
    throw new Error(
      `The server's reflection answered: ${error.error_message ?? `error ${error.error_code ?? 0}`}`,
    );
  }
}

/**
 * Lists the files the files so far import that haven't been handed over.
 * @param files The files so far, by name.
 * @returns Returns the names of those missing.
 */
function missingImports(files: ReadonlyMap<string, ReflectedFile>): readonly string[] {
  const missing: Set<string> = new Set<string>();
  for (const file of files.values()) {
    for (const name of file.imports) {
      if (!files.has(name)) {
        missing.add(name);
      }
    }
  }
  return [...missing];
}

/**
 * Builds serialized file descriptors into one set of types.
 * @param files The files.
 * @returns Returns the types.
 */
export function typesOf(files: readonly Uint8Array[]): Root {
  const set: Uint8Array = descriptorSet(files);
  const root: Root = (Root as unknown as { fromDescriptor(set: Uint8Array): Root }).fromDescriptor(
    set,
  );
  root.resolveAll();
  return root;
}

/**
 * Writes serialized file descriptors as one serialized `FileDescriptorSet`: each is field 1, a
 * length-delimited entry.
 * @param files The files.
 * @returns Returns the set.
 */
export function descriptorSet(files: readonly Uint8Array[]): Uint8Array {
  const parts: Buffer[] = [];
  for (const file of files) {
    parts.push(Buffer.from([0x0a]), varint(file.byteLength), Buffer.from(file));
  }
  return Buffer.concat(parts);
}

/**
 * Writes a length as a protobuf varint.
 * @param value The length.
 * @returns Returns its bytes.
 */
function varint(value: number): Buffer {
  const bytes: number[] = [];
  let rest: number = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
  return Buffer.from(bytes);
}
