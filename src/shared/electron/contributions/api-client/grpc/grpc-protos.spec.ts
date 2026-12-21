import { Buffer } from 'node:buffer';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, type Root, type Type } from 'protobufjs';
import {
  describeServices,
  deserializerFor,
  importRoots,
  loadProtos,
  MAX_PROTO_LOAD_FILES,
  type ProtoFiles,
  withoutQuotedText,
} from './grpc-protos';
import { checkNames, descriptorSet, typesOf } from './grpc-reflection';
import { writeGreeterProtos } from './grpc-test-server.testing';
import * as descriptor from 'protobufjs/ext/descriptor';

/**
 * Builds `.proto` files in memory, recording what is read.
 * @param files The files, by path.
 * @returns Returns the source, and what it read.
 */
function memory(
  files: Readonly<Record<string, string>>,
): ProtoFiles & { readonly reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    read: (path: string): Promise<string> => {
      reads.push(path);
      const text: string | undefined = files[path];
      return text === undefined ? Promise.reject(new Error(`No ${path}`)) : Promise.resolve(text);
    },
    real: (path: string): string => path,
    exists: (path: string): boolean => files[path] !== undefined,
  };
}

describe('grpc-protos', () => {
  it('loadProtos_findsImportsBesideTheImporter_andInTheFoldersAbove', async () => {
    const source: ProtoFiles & { readonly reads: string[] } = memory({
      '/project/api/v1/service.proto':
        'syntax = "proto3"; package api.v1; import "common.proto"; import "shared/money.proto"; import "google/protobuf/timestamp.proto"; service S { rpc Get (common.Req) returns (shared.Money); } ',
      '/project/api/v1/common.proto':
        'syntax = "proto3"; package common; message Req { google.protobuf.Timestamp at = 1; }',
      '/project/shared/money.proto':
        'syntax = "proto3"; package shared; message Money { int64 units = 1; }',
    });
    const root: Root = await loadProtos(['/project/api/v1/service.proto'], source);
    expect(describeServices(root)).toMatchObject([
      {
        name: 'api.v1.S',
        methods: [{ name: 'Get', inputType: 'common.Req', outputType: 'shared.Money' }],
      },
    ]);
    expect(source.reads).toEqual([
      '/project/api/v1/service.proto',
      '/project/api/v1/common.proto',
      '/project/shared/money.proto',
    ]);
  });

  it('loadProtos_readsOnlyProtoFiles_andNamesAnImportItCouldntFind', async () => {
    const source: ProtoFiles & { readonly reads: string[] } = memory({
      '/p/a.proto':
        'syntax = "proto3"; import "../../etc/passwd"; import "missing.proto"; message A { Missing m = 1; }',
    });
    await expect(loadProtos(['/p/a.proto'], source)).rejects.toThrow(
      /Not found: \.\.\/\.\.\/etc\/passwd, missing\.proto/,
    );
    expect(source.reads).toEqual(['/p/a.proto']);
    await expect(loadProtos([], source)).rejects.toThrow('Choose a .proto file first.');
  });

  it('loadProtos_stopsAtTheFileLimit', async () => {
    const files: Record<string, string> = {};
    const imports: string[] = [];
    for (let index: number = 1; index <= MAX_PROTO_LOAD_FILES + 1; index += 1) {
      files[`/many/f${index}.proto`] = 'syntax = "proto3";';
      imports.push(`import "f${index}.proto";`);
    }
    files['/many/f0.proto'] = `syntax = "proto3"; ${imports.join(' ')}`;
    await expect(loadProtos(['/many/f0.proto'], memory(files))).rejects.toThrow(/More than/);
  });

  it('loadProtos_refusesToReadAFileThatIsntAProtoFromDisk', async () => {
    const folder: string = mkdtempSync(join(tmpdir(), 'grpc-not-proto-'));
    writeFileSync(join(folder, 'secret.txt'), 'x');
    mkdirSync(join(folder, 'dir.proto'));
    await expect(loadProtos([join(folder, 'secret.txt')])).rejects.toThrow(/Only .proto files/);
    await expect(loadProtos([join(folder, 'dir.proto')])).rejects.toThrow(/not a file/);
  });

  it('importRoots_listsEachFilesFolderAndAFewAbove', () => {
    expect(importRoots(['/a/b/c/d.proto']).slice(0, 4)).toEqual(['/a/b/c', '/a/b', '/a', '/']);
  });

  it('typesOf_buildsTypesFromReflectedDescriptors', async () => {
    const root: Root = await loadProtos([writeGreeterProtos()]);
    const set: { readonly file: readonly object[] } = (
      root as unknown as { toDescriptor(syntax: string): { readonly file: readonly object[] } }
    ).toDescriptor('proto3');
    const files: readonly Uint8Array[] = set.file.map((file: object): Uint8Array =>
      descriptor.FileDescriptorProto.encode(file).finish(),
    );
    expect([...descriptorSet([new Uint8Array(200)]).subarray(0, 3)]).toEqual([0x0a, 0xc8, 0x01]);
    expect(describeServices(typesOf(files)).map((service) => service.name)).toEqual([
      'demo.Greeter',
    ]);
  });

  it('deserializerFor_refusesAMessageWithTooManyFieldsToShow_beforeWritingAny', () => {
    const fields: string = Array.from(
      { length: 50 },
      (_unused: unknown, index: number): string => `string f${index} = ${index + 1};`,
    ).join(' ');
    const root: Root = parse(
      `syntax = "proto3"; message Wide { ${fields} } message Many { repeated Wide items = 1; }`,
    ).root;
    const many: Type = root.lookupType('Many');
    // Each empty item is two bytes on the wire, and fifty fields once written out.
    const bytes: Buffer = Buffer.from(
      many
        .encode(many.fromObject({ items: Array.from({ length: 10_000 }, (): object => ({})) }))
        .finish(),
    );
    const started: number = performance.now();
    expect(() => deserializerFor(many)(bytes)).toThrow(/more than 200000 fields/);
    expect(performance.now() - started).toBeLessThan(2000);
    const one: Buffer = Buffer.from(many.encode(many.fromObject({ items: [{}] })).finish());
    expect(deserializerFor(many)(one)).toContain('"f49": ""');
  });

  it('loadProtos_refusesALinkToAFileThatIsntAProto_andAnImportOutsideItsFolders', async () => {
    const folder: string = mkdtempSync(join(tmpdir(), 'grpc-links-'));
    const outside: string = mkdtempSync(join(tmpdir(), 'grpc-outside-'));
    writeFileSync(join(folder, 'secret.txt'), 'key = hunter2');
    symlinkSync(join(folder, 'secret.txt'), join(folder, 'linked.proto'));
    await expect(loadProtos([join(folder, 'linked.proto')])).rejects.toThrow(/isn't a .proto file/);

    const deep: string = join(folder, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h');
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(outside, 'far.proto'), 'syntax = "proto3"; message Far {}');
    symlinkSync(join(outside, 'far.proto'), join(deep, 'near.proto'));
    writeFileSync(
      join(deep, 'main.proto'),
      'syntax = "proto3"; import "near.proto"; message M { Far far = 1; }',
    );
    await expect(loadProtos([join(deep, 'main.proto')])).rejects.toThrow(
      /outside the folders imports are read from/,
    );
  });

  it('loadProtos_doesNotEchoTheTextAParseStoppedAt', async () => {
    const source: ProtoFiles & { readonly reads: string[] } = memory({
      '/p/bad.proto': 'key = hunter2',
    });
    const failure: unknown = await loadProtos(['/p/bad.proto'], source).catch(
      (error: unknown): unknown => error,
    );
    expect(String(failure)).not.toContain('hunter2');
    expect(withoutQuotedText("illegal token 'hunter2' (line 1)")).toBe(
      "illegal token '…' (line 1)",
    );
    expect(withoutQuotedText("no such type 'Far'")).toBe("no such type 'Far'");
  });

  it('checkNames_refusesAReflectedNameProtobufWouldNotWrite', () => {
    expect(() =>
      checkNames({
        name: 'any/path.proto',
        package: 'demo',
        messageType: [{ name: 'Ok', field: [{ name: 'a_b', typeName: '.demo.Ok' }] }],
      }),
    ).not.toThrow();
    expect(() => checkNames({ name: 'x.proto', messageType: [{ name: 'a"];x(' }] })).toThrow(
      /named a type/,
    );
    expect(() => checkNames({ package: 'a.b..c' })).toThrow(/named a type/);
    const started: number = performance.now();
    expect(() => checkNames({ package: `${'a.'.repeat(250)}!` })).toThrow();
    expect(performance.now() - started).toBeLessThan(100);
  });
});
