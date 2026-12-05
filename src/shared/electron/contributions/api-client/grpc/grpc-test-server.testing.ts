import { Buffer } from 'node:buffer';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Metadata,
  Server,
  ServerCredentials,
  type sendUnaryData,
  type ServerDuplexStream,
  type ServerReadableStream,
  type ServerUnaryCall,
  type ServerWritableStream,
} from '@grpc/grpc-js';
import { parse, Root, Type } from 'protobufjs';
import * as descriptor from 'protobufjs/ext/descriptor';
import { loadProtos } from './grpc-protos';

/**
 * The test service's main file, which imports a second from a folder beside it.
 */
export const GREETER_PROTO: string = `
syntax = "proto3";
package demo;
import "common/types.proto";
service Greeter {
  rpc SayHello (HelloRequest) returns (HelloReply);
  rpc Countdown (CountRequest) returns (stream HelloReply);
  rpc Collect (stream HelloRequest) returns (HelloReply);
  rpc Chat (stream HelloRequest) returns (stream HelloReply);
}
message HelloRequest {
  string name = 1;
  Mood mood = 2;
  repeated string tags = 3;
  int64 big = 4;
  Nested nested = 5;
  oneof pick { string first_choice = 6; string second_choice = 7; }
  map<string, int32> counts = 8;
}
message HelloReply { string message = 1; }
message CountRequest { int32 from = 1; }
`;

/**
 * The imported file: an enum, and a message that holds itself.
 */
export const TYPES_PROTO: string = `
syntax = "proto3";
package demo;
enum Mood { MOOD_UNKNOWN = 0; HAPPY = 1; }
message Nested { Nested child = 1; string label = 2; }
`;

/**
 * The reflection messages, as the test server reads and writes them.
 */
const REFLECTION: Root = parse(
  `syntax = "proto3";
  package grpc.reflection.v1;
  message ServerReflectionRequest {
    string host = 1;
    oneof message_request { string file_by_filename = 3; string file_containing_symbol = 4; string list_services = 7; }
  }
  message ServerReflectionResponse {
    oneof message_response {
      FileDescriptorResponse file_descriptor_response = 4;
      ListServiceResponse list_services_response = 6;
      ErrorResponse error_response = 7;
    }
  }
  message FileDescriptorResponse { repeated bytes file_descriptor_proto = 1; }
  message ListServiceResponse { repeated ServiceResponse service = 1; }
  message ServiceResponse { string name = 1; }
  message ErrorResponse { int32 error_code = 1; string error_message = 2; }`,
  { keepCase: true },
).root;

/**
 * Reads a field the test server was sent as text.
 * @param value The field's value.
 * @returns Returns it as text, or an empty string when it isn't text or a number.
 */
function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/**
 * Writes the test service's files to a new folder.
 * @returns Returns the main file's path.
 */
export function writeGreeterProtos(): string {
  const folder: string = mkdtempSync(join(tmpdir(), 'grpc-protos-'));
  mkdirSync(join(folder, 'common'));
  writeFileSync(join(folder, 'greeter.proto'), GREETER_PROTO);
  writeFileSync(join(folder, 'common', 'types.proto'), TYPES_PROTO);
  return join(folder, 'greeter.proto');
}

/**
 * A running test server.
 */
export interface GreeterServer {
  /**
   * Gets the address it listens on, as `grpc://127.0.0.1:port`.
   */
  readonly address: string;

  /**
   * Gets the metadata each call arrived with, by method.
   */
  readonly seen: Map<string, Metadata>;

  /**
   * Stops the server.
   */
  stop(): Promise<void>;
}

/**
 * Starts the test service on a free port of this machine: SayHello greets, Countdown streams a reply
 * per number down to one, Collect greets every name it was sent, and Chat echoes each message. With
 * reflection on, it answers the reflection service's questions too.
 * @param protoPath The main `.proto` file, from {@link writeGreeterProtos}.
 * @param reflection Whether to offer reflection.
 * @returns Returns a promise resolving the running server.
 */
export async function startGreeter(protoPath: string, reflection: boolean): Promise<GreeterServer> {
  const root: Root = await loadProtos([protoPath]);
  const request: Type = root.lookupType('demo.HelloRequest');
  const reply: Type = root.lookupType('demo.HelloReply');
  const count: Type = root.lookupType('demo.CountRequest');
  const encode: (type: Type) => (value: object) => Buffer =
    (type: Type) =>
    (value: object): Buffer =>
      Buffer.from(type.encode(type.fromObject(value as Record<string, unknown>)).finish());
  const decode: (type: Type) => (bytes: Buffer) => Record<string, unknown> =
    (type: Type) =>
    (bytes: Buffer): Record<string, unknown> =>
      type.toObject(type.decode(bytes), { longs: String, enums: String });
  const seen: Map<string, Metadata> = new Map<string, Metadata>();
  const server: Server = new Server();
  server.register(
    '/demo.Greeter/SayHello',
    (
      call: ServerUnaryCall<Record<string, unknown>, object>,
      callback: sendUnaryData<object>,
    ): void => {
      seen.set('SayHello', call.metadata);
      const name: string = text(call.request['name']);
      if (name === 'fail') {
        callback({ code: 5, details: 'No such person' });
        return;
      }
      call.sendMetadata(new Metadata());
      callback(null, {
        message: `Hello ${name}${call.request['big'] ? ` ${text(call.request['big'])}` : ''}`,
      });
    },
    encode(reply),
    decode(request),
    'unary',
  );
  server.register(
    '/demo.Greeter/Countdown',
    (call: ServerWritableStream<Record<string, unknown>, object>): void => {
      seen.set('Countdown', call.metadata);
      const from: number = Number(call.request['from'] ?? 0);
      if (from < 0) {
        // Never ends: for stopping by hand.
        call.write({ message: 'forever' });
        return;
      }
      for (let at: number = from; at > 0; at -= 1) {
        call.write({ message: String(at) });
      }
      call.end();
    },
    encode(reply),
    decode(count),
    'serverStream',
  );
  server.register(
    '/demo.Greeter/Collect',
    (
      call: ServerReadableStream<Record<string, unknown>, object>,
      callback: sendUnaryData<object>,
    ): void => {
      const names: string[] = [];
      call.on('data', (message: Record<string, unknown>): void => {
        names.push(text(message['name']));
      });
      call.on('end', (): void => {
        callback(null, { message: `Hello ${names.join(' and ')}` });
      });
    },
    encode(reply),
    decode(request),
    'clientStream',
  );
  server.register(
    '/demo.Greeter/Chat',
    (call: ServerDuplexStream<Record<string, unknown>, object>): void => {
      call.on('data', (message: Record<string, unknown>): void => {
        call.write({ message: `echo ${text(message['name'])}` });
      });
      call.on('end', (): void => {
        call.end();
      });
    },
    encode(reply),
    decode(request),
    'bidi',
  );
  if (reflection) {
    registerReflection(server, root);
  }
  const port: number = await new Promise<number>(
    (resolve: (port: number) => void, reject: (error: Error) => void): void => {
      server.bindAsync(
        '127.0.0.1:0',
        ServerCredentials.createInsecure(),
        (error: Error | null, bound: number): void => {
          if (error === null) {
            resolve(bound);
          } else {
            reject(error);
          }
        },
      );
    },
  );
  return {
    address: `grpc://127.0.0.1:${port}`,
    seen,
    stop: (): Promise<void> =>
      new Promise<void>((resolve: () => void): void => {
        server.tryShutdown((): void => {
          resolve();
        });
      }),
  };
}

/**
 * Offers the reflection service for a set of types, answering every file question with all of its
 * files.
 * @param server The server.
 * @param root The types.
 */
function registerReflection(server: Server, root: Root): void {
  const request: Type = REFLECTION.lookupType('grpc.reflection.v1.ServerReflectionRequest');
  const response: Type = REFLECTION.lookupType('grpc.reflection.v1.ServerReflectionResponse');
  const set: { readonly file: readonly object[] } = (
    root as unknown as { toDescriptor(syntax: string): { readonly file: readonly object[] } }
  ).toDescriptor('proto3');
  const files: readonly Uint8Array[] = set.file.map((file: object): Uint8Array =>
    descriptor.FileDescriptorProto.encode(file).finish(),
  );
  server.register(
    '/grpc.reflection.v1.ServerReflection/ServerReflectionInfo',
    (call: ServerDuplexStream<Record<string, unknown>, object>): void => {
      call.on('data', (question: Record<string, unknown>): void => {
        if (question['list_services'] !== undefined) {
          call.write({
            list_services_response: {
              service: [{ name: 'demo.Greeter' }, { name: 'grpc.reflection.v1.ServerReflection' }],
            },
          });
        } else {
          call.write({ file_descriptor_response: { file_descriptor_proto: files } });
        }
      });
      call.on('end', (): void => {
        call.end();
      });
    },
    (value: object): Buffer => Buffer.from(response.encode(response.fromObject(value)).finish()),
    (bytes: Buffer): Record<string, unknown> =>
      request.toObject(request.decode(bytes), { oneofs: true }),
    'bidi',
  );
}
