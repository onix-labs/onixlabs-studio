import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Root } from 'protobufjs';
import {
  describeServices,
  importRoots,
  loadProtos,
  MAX_PROTO_LOAD_FILES,
  type ProtoFiles,
} from './grpc-protos';
import { descriptorSet, typesOf } from './grpc-reflection';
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
});
