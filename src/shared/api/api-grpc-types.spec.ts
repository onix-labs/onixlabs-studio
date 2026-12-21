import { describe, expect, it } from 'vitest';
import {
  grpcAddress,
  grpcStatusName,
  isGrpcName,
  isProtoPath,
  MAX_PROTO_FILES,
  sanitizeGrpcTarget,
  sanitizeProtoFiles,
} from './api-grpc-types';

describe('api-grpc-types', () => {
  it('grpcAddress_readsTheSchemeAsTlsOrNot_andDefaultsThePort', () => {
    expect(grpcAddress('grpcs://api.example.com')).toMatchObject({
      target: 'api.example.com:443',
      secure: true,
    });
    expect(grpcAddress('grpc://localhost:50051/')).toMatchObject({
      target: 'localhost:50051',
      secure: false,
    });
    expect(grpcAddress(' https://[::1]:8443 ')).toMatchObject({
      target: '[::1]:8443',
      secure: true,
    });
    expect(grpcAddress('grpcs://api.example.com:9000')?.url.href).toBe(
      'https://api.example.com:9000/',
    );
    expect(grpcAddress('http://h')?.target).toBe('h:80');
  });

  it('grpcAddress_refusesWhatIsntAGrpcAddress', () => {
    for (const address of [
      '',
      'api.example.com:443',
      'ws://h:1',
      'grpc://h:1/path',
      'grpc://h:1?x=1',
      'grpc://user:pw@h:1',
      'file:///etc/passwd',
    ]) {
      expect(grpcAddress(address), address).toBeNull();
    }
  });

  it('sanitizeProtoFiles_keepsAbsoluteProtoPathsOnly', () => {
    expect(
      sanitizeProtoFiles([
        '/a/b.proto',
        'C:\\protos\\c.PROTO',
        'relative.proto',
        '/etc/passwd',
        '/a/b.proto',
        '/x\u0000.proto',
        5,
      ]),
    ).toEqual(['/a/b.proto', 'C:\\protos\\c.PROTO']);
    expect(sanitizeProtoFiles('nope')).toEqual([]);
    expect(
      sanitizeProtoFiles(
        Array.from({ length: 100 }, (_: unknown, index: number) => `/p${index}.proto`),
      ),
    ).toHaveLength(MAX_PROTO_FILES);
    expect(isProtoPath('/x.proto')).toBe(true);
    expect(isProtoPath('x.proto')).toBe(false);
  });

  it('sanitizeGrpcTarget_readsTheSource', () => {
    expect(sanitizeGrpcTarget({ source: 'proto', protoFiles: ['/a.proto', 'b'] })).toEqual({
      source: 'proto',
      protoFiles: ['/a.proto'],
    });
    expect(sanitizeGrpcTarget({ source: 'reflection', protoFiles: ['/a.proto'] })).toEqual({
      source: 'reflection',
      protoFiles: [],
    });
    expect(sanitizeGrpcTarget({ source: 'other' })).toBeNull();
    expect(sanitizeGrpcTarget(null)).toBeNull();
  });

  it('isGrpcName_acceptsDottedProtobufNames', () => {
    expect(isGrpcName('helloworld.Greeter')).toBe(true);
    expect(isGrpcName('SayHello')).toBe(true);
    for (const name of ['', 'a/b', '.a', 'a.', 'a..b', '1a', 5, 'a b']) {
      expect(isGrpcName(name), String(name)).toBe(false);
    }
    const started: number = performance.now();
    isGrpcName(`${'a.'.repeat(250)}!`);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('grpcStatusName_namesTheStatusCodes', () => {
    expect(grpcStatusName(0)).toBe('OK');
    expect(grpcStatusName(16)).toBe('UNAUTHENTICATED');
    expect(grpcStatusName(99)).toBe('99');
  });
});
