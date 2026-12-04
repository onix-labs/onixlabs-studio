import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { ApiRequestOpener } from '../api-request-opener/api-request-opener';
import { ApiTls } from '../api-tls/api-tls';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiConversions, asCodeRequest } from './api-conversions';

describe('ApiConversions request kinds (#1673)', () => {
  let workspace: ApiWorkspace;
  let conversions: ApiConversions;
  let collection: ApiFolder;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    TestBed.configureTestingModule({
      providers: [
        ApiWorkspace,
        ApiConversions,
        ApiTls,
        { provide: ApiHttp, useValue: { send: vi.fn(), cancel: vi.fn() } },
        { provide: ApiRequestOpener, useValue: { retitle: vi.fn(), open: vi.fn() } },
      ],
    });
    workspace = TestBed.inject(ApiWorkspace);
    conversions = TestBed.inject(ApiConversions);
    collection = workspace.addCollection('Kinds');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('writesAGraphqlRequestAsThePostItIsSent', () => {
    const request: ApiRequest = workspace.addRequest(collection.id, {
      kind: 'graphql',
      url: 'https://api.test/graphql',
      graphql: { query: '{ me { id } }', variables: '', operationName: '' },
    });

    const code: string = conversions.codeFor(request.id, 'curl', 'keep')!;

    // cURL sends a body as a POST without being told.
    expect(code).toContain("--data-raw '{\"query\":\"{ me { id } }\"}'");
    expect(code).toContain("-H 'Content-Type: application/json'");
    expect(conversions.codeFor(request.id, 'python', 'keep')).toContain('"POST"');
  });

  it('writesAnEventStreamAsTheRequestThatOpensIt', () => {
    const request: ApiRequest = workspace.addRequest(collection.id, {
      kind: 'sse',
      url: 'https://api.test/events',
    });

    expect(conversions.codeFor(request.id, 'curl', 'keep')).toBe("curl 'https://api.test/events'");
  });

  it('saysAWebSocketIsNotSupported_andCopiesNothing', async () => {
    const writeText: ReturnType<typeof vi.fn> = vi.fn((): Promise<void> => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const notify: ReturnType<typeof vi.spyOn> = vi.spyOn(TestBed.inject(Notifications), 'notify');
    const request: ApiRequest = workspace.addRequest(collection.id, {
      kind: 'websocket',
      url: 'wss://api.test/chat',
    });

    expect(conversions.codeFor(request.id, 'python', 'keep')).toMatch(/HTTP, GraphQL and event/);
    await conversions.copyAsCurl(request.id, 'keep');

    expect(writeText).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warning' }));
    expect(asCodeRequest({ ...request, kind: 'grpc' as never })).toBeNull();
  });
});
