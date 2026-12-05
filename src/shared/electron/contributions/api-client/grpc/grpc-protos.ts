import { Buffer } from 'node:buffer';
import { constants, statSync, type Stats } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  Enum,
  Field,
  MapField,
  Method,
  Namespace,
  ReflectionObject,
  Root,
  Service,
  Type,
  type FetchCallback,
  type IConversionOptions,
} from 'protobufjs';
import type { ApiGrpcMethod, ApiGrpcService } from '@shared/api/api-grpc-types';

/**
 * The largest `.proto` file read, in bytes. Real ones are kilobytes; the limit stops a path to
 * something else being read into memory.
 */
export const MAX_PROTO_BYTES: number = 2 * 1024 * 1024;

/**
 * The most bytes of `.proto` files one load reads, the chosen files and their imports together.
 */
export const MAX_PROTO_TOTAL_BYTES: number = 16 * 1024 * 1024;

/**
 * The most files one load reads, the chosen files and their imports together.
 */
export const MAX_PROTO_LOAD_FILES: number = 500;

/**
 * How many folders above a chosen file an import is looked for in, besides the importing file's own:
 * a project's protos usually import each other by a path from a folder some way above them.
 */
const IMPORT_ROOT_DEPTH: number = 6;

/**
 * How deep an example message goes into nested messages before it leaves one empty.
 */
const TEMPLATE_DEPTH: number = 6;

/**
 * The most fields one example message writes, all levels together: a type that holds many of another
 * that holds many of another would otherwise grow without bound.
 */
const TEMPLATE_FIELDS: number = 2000;

/**
 * How a message the server sent is turned into JSON: 64-bit numbers and bytes as strings, enums by
 * name, and every field present, as gRPC's JSON mapping writes them.
 */
export const JSON_CONVERSION: IConversionOptions = {
  longs: String,
  enums: String,
  bytes: String,
  defaults: true,
  oneofs: false,
  json: true,
};

/**
 * Reads the `.proto` files a load needs.
 */
export interface ProtoFiles {
  /**
   * Reads a file's text.
   * @param path The absolute path.
   * @returns Returns a promise resolving the text; rejects when it isn't a file that may be read.
   */
  read(path: string): Promise<string>;

  /**
   * Determines whether a file is there, for looking an import up.
   * @param path The absolute path.
   * @returns Returns true when there is a file there.
   */
  exists(path: string): boolean;
}

/**
 * Reads a `.proto` file from disk: a regular file ending `.proto`, no bigger than
 * {@link MAX_PROTO_BYTES}, checked and read through one handle and without waiting on a FIFO.
 * @param path The absolute path.
 * @returns Returns a promise resolving the text.
 */
async function readProtoFile(path: string): Promise<string> {
  if (!path.toLowerCase().endsWith('.proto')) {
    throw new Error(`Only .proto files are read, not ${path}`);
  }
  const handle: FileHandle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info: Stats = await handle.stat();
    if (!info.isFile()) {
      throw new Error(`${path} is not a file`);
    }
    if (info.size > MAX_PROTO_BYTES) {
      throw new Error(`${path} is too big to be a .proto file`);
    }
    return (await handle.readFile()).toString('utf8');
  } finally {
    await handle.close();
  }
}

/**
 * The `.proto` files on this computer, read from disk.
 */
export const DISK_PROTOS: ProtoFiles = {
  read: readProtoFile,
  exists: (path: string): boolean => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
};

/**
 * Lists the folders an import is looked for in, after the importing file's own: each chosen file's
 * folder and the few above it.
 * @param files The chosen files.
 * @returns Returns the folders, nearest first, each once.
 */
export function importRoots(files: readonly string[]): readonly string[] {
  const roots: string[] = [];
  for (const file of files) {
    let folder: string = dirname(file);
    for (let level: number = 0; level <= IMPORT_ROOT_DEPTH; level += 1) {
      if (!roots.includes(folder)) {
        roots.push(folder);
      }
      const parent: string = dirname(folder);
      if (parent === folder) {
        break;
      }
      folder = parent;
    }
  }
  return roots;
}

/**
 * Loads `.proto` files and every file they import into one set of types. An import is looked for
 * beside the file that imports it, then in the chosen files' folders and the folders above them;
 * Google's well-known types are built in. Only files ending `.proto` are read, within the limits
 * above. An import that can't be found is left out, and named if a type it held is then missing.
 * @param files The chosen files' absolute paths.
 * @param source Reads the files; from disk by default.
 * @returns Returns a promise resolving the types.
 */
export async function loadProtos(
  files: readonly string[],
  source: ProtoFiles = DISK_PROTOS,
): Promise<Root> {
  if (files.length === 0) {
    throw new Error('Choose a .proto file first.');
  }
  const roots: readonly string[] = importRoots(files);
  const missing: string[] = [];
  let count: number = 0;
  let total: number = 0;
  const root: Root = new Root();
  root.resolvePath = (origin: string, target: string): string | null => {
    if (origin === '') {
      return target;
    }
    if (!target.toLowerCase().endsWith('.proto') || target.includes('\u0000')) {
      missing.push(target);
      return null;
    }
    const found: string | undefined = [dirname(origin), ...roots]
      .map((folder: string): string => join(folder, target))
      .find((candidate: string): boolean => source.exists(candidate));
    if (found === undefined) {
      missing.push(target);
      return null;
    }
    return found;
  };
  root.fetch = (path: string, fetched: FetchCallback): void => {
    // protobuf.js's own callbacks take null for no error, though its typings say otherwise.
    const callback: (error: Error | null, contents?: string) => void = fetched as (
      error: Error | null,
      contents?: string,
    ) => void;
    count += 1;
    if (count > MAX_PROTO_LOAD_FILES) {
      callback(new Error(`More than ${MAX_PROTO_LOAD_FILES} .proto files would be read`));
      return;
    }
    source.read(path).then(
      (text: string): void => {
        total += Buffer.byteLength(text);
        if (total > MAX_PROTO_TOTAL_BYTES) {
          callback(new Error('The .proto files are too big to read'));
          return;
        }
        callback(null, text);
      },
      (error: unknown): void => {
        callback(error instanceof Error ? error : new Error(String(error)));
      },
    );
  };
  // protobuf.js resolves the types as the last file arrives, inside its own callback, where an
  // unresolved type throws past the promise and leaves it pending for ever. Resolving is put off
  // until the load is done, and done here, where its error can be caught.
  root.resolveAll = (): Root => root;
  try {
    await root.load([...files], { keepCase: true });
    delete (root as Partial<Pick<Root, 'resolveAll'>>).resolveAll;
    root.resolveAll();
  } catch (error: unknown) {
    const message: string = error instanceof Error ? error.message : String(error);
    throw new Error(
      missing.length === 0
        ? message
        : `${message}. Not found: ${[...new Set<string>(missing)].join(', ')}`,
      { cause: error },
    );
  }
  return root;
}

/**
 * Strips the leading dot protobuf.js puts on a full name.
 * @param name The full name.
 * @returns Returns it without the dot.
 */
function bare(name: string): string {
  return name.startsWith('.') ? name.slice(1) : name;
}

/**
 * Lists every service in a set of types, with its methods and an example of each method's message.
 * @param root The types.
 * @returns Returns the services, in the order they were declared.
 */
export function describeServices(root: Root): readonly ApiGrpcService[] {
  const services: ApiGrpcService[] = [];
  const visit: (namespace: Namespace) => void = (namespace: Namespace): void => {
    for (const nested of namespace.nestedArray) {
      if (nested instanceof Service) {
        services.push({
          name: bare(nested.fullName),
          methods: nested.methodsArray.map((method: Method): ApiGrpcMethod =>
            describeMethod(method),
          ),
        });
      } else if (nested instanceof Namespace) {
        visit(nested);
      }
    }
  };
  visit(root);
  return services;
}

/**
 * Describes one method.
 * @param method The method, its types resolved.
 * @returns Returns its description.
 */
function describeMethod(method: Method): ApiGrpcMethod {
  method.resolve();
  const input: Type | null = method.resolvedRequestType;
  const output: Type | null = method.resolvedResponseType;
  return {
    name: method.name,
    clientStreaming: method.requestStream === true,
    serverStreaming: method.responseStream === true,
    inputType: input === null ? method.requestType : bare(input.fullName),
    outputType: output === null ? method.responseType : bare(output.fullName),
    template: input === null ? '{}' : JSON.stringify(exampleOf(input), null, 2),
  };
}

/**
 * Builds an example of a message: every field present with an empty value of its type, nested
 * messages filled in to a depth, one field of each `oneof`, and a recursive type left empty where it
 * comes round again.
 * @param type The message type.
 * @returns Returns the example.
 */
export function exampleOf(type: Type): Record<string, unknown> {
  const budget: { fields: number } = { fields: TEMPLATE_FIELDS };
  return exampleWithin(type, 0, new Set<Type>(), budget);
}

/**
 * Builds an example of a message within what is left of the budget.
 * @param type The message type.
 * @param depth How deep it is.
 * @param open The types being written above it, which aren't written again inside themselves.
 * @param budget How many more fields may be written.
 * @returns Returns the example.
 */
function exampleWithin(
  type: Type,
  depth: number,
  open: ReadonlySet<Type>,
  budget: { fields: number },
): Record<string, unknown> {
  const example: Record<string, unknown> = {};
  if (depth > TEMPLATE_DEPTH || open.has(type)) {
    return example;
  }
  const inside: ReadonlySet<Type> = new Set<Type>([...open, type]);
  for (const field of type.fieldsArray) {
    // One field of each oneof: setting two of them sends only the last.
    if (field.partOf !== null && field.partOf.oneof[0] !== field.name) {
      continue;
    }
    if (budget.fields <= 0) {
      break;
    }
    budget.fields -= 1;
    field.resolve();
    const value: unknown = exampleValue(field, depth, inside, budget);
    example[field.name] =
      field instanceof MapField
        ? {}
        : field.repeated
          ? value === undefined
            ? []
            : [value]
          : value;
  }
  return example;
}

/**
 * Builds an empty value of a field's type.
 * @param field The field, resolved.
 * @param depth How deep its message is.
 * @param open The types being written above it.
 * @param budget How many more fields may be written.
 * @returns Returns the value.
 */
function exampleValue(
  field: Field,
  depth: number,
  open: ReadonlySet<Type>,
  budget: { fields: number },
): unknown {
  const resolved: ReflectionObject | null = field.resolvedType;
  if (resolved instanceof Type) {
    return exampleWithin(resolved, depth + 1, open, budget);
  }
  if (resolved instanceof Enum) {
    return Object.keys(resolved.values)[0] ?? 0;
  }
  switch (field.type) {
    case 'string':
    case 'bytes':
      return '';
    case 'bool':
      return false;
    case 'int64':
    case 'uint64':
    case 'sint64':
    case 'fixed64':
    case 'sfixed64':
      // gRPC's JSON writes 64-bit numbers as strings, since JSON's numbers can't hold them all.
      return '0';
    default:
      return 0;
  }
}

/**
 * Checks that a message written as JSON names only fields its type has, so a misspelt field is
 * reported rather than silently left out of what is sent. A field may be named as declared or in its
 * JSON (lower camel case) form.
 * @param type The message type.
 * @param value The message, parsed.
 * @param path Where it is, for the report.
 * @returns Returns why it isn't the type's, or null when it is.
 */
export function unknownFieldIn(type: Type, value: unknown, path: string = ''): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return `${path === '' ? 'The message' : path} should be a JSON object for ${bare(type.fullName)}`;
  }
  // Google's well-known types have JSON forms of their own (a Timestamp as a string, say), which
  // protobuf.js reads in its own way; their fields aren't checked.
  if (bare(type.fullName).startsWith('google.protobuf.')) {
    return null;
  }
  for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
    const field: Field | undefined =
      type.fields[name] ??
      type.fieldsArray.find((candidate: Field): boolean => jsonName(candidate.name) === name);
    const at: string = path === '' ? name : `${path}.${name}`;
    if (field === undefined) {
      return `${bare(type.fullName)} has no field "${name}"${path === '' ? '' : ` (at ${path})`}`;
    }
    field.resolve();
    if (!(field.resolvedType instanceof Type) || item === null) {
      continue;
    }
    const nested: Type = field.resolvedType;
    const items: readonly unknown[] =
      field instanceof MapField
        ? typeof item === 'object'
          ? Object.values(item as Record<string, unknown>)
          : []
        : field.repeated && Array.isArray(item)
          ? item
          : [item];
    for (const entry of items) {
      const problem: string | null = unknownFieldIn(nested, entry, at);
      if (problem !== null) {
        return problem;
      }
    }
  }
  return null;
}

/**
 * Writes a field's name in its JSON form, lower camel case, as protocol buffers' JSON mapping does.
 * @param name The name as declared.
 * @returns Returns the JSON name.
 */
function jsonName(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_match: string, letter: string): string =>
    letter.toUpperCase(),
  );
}

/**
 * Finds a method by its service's full name and its own.
 * @param root The types.
 * @param service The service's full name.
 * @param method The method's name.
 * @returns Returns the method, its types resolved.
 * @throws {@link Error} When there is no such service or method.
 */
export function findMethod(root: Root, service: string, method: string): Method {
  let found: Service;
  try {
    found = root.lookupService(service);
  } catch {
    throw new Error(`There is no service ${service}. Load the services again.`);
  }
  const named: Method | undefined = found.methods[method];
  if (named === undefined) {
    throw new Error(`${service} has no method ${method}. Load the services again.`);
  }
  named.resolve();
  return named;
}

/**
 * Builds what turns a message, as parsed JSON, into the bytes that go on the wire.
 * @param type The message type.
 * @returns Returns the serializer.
 */
export function serializerFor(type: Type): (value: Record<string, unknown>) => Buffer {
  return (value: Record<string, unknown>): Buffer =>
    Buffer.from(type.encode(type.fromObject(value)).finish());
}

/**
 * Builds what turns the bytes of a message the server sent into JSON text.
 * @param type The message type.
 * @returns Returns the deserializer.
 */
export function deserializerFor(type: Type): (bytes: Buffer) => string {
  return (bytes: Buffer): string =>
    JSON.stringify(type.toObject(type.decode(bytes), JSON_CONVERSION), null, 2);
}
