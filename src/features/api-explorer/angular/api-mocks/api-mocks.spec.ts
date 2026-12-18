import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import type { ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import type { ApiMockRoute, ApiMockServer } from '@shared/api/api-mocks';
import { ApiHttp } from '../api-http/api-http';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiMocks } from './api-mocks';

/**
 * Makes a request, with an example when it is given a body.
 * @param id Its id.
 * @param parentId Where it is.
 * @param body Its example's body, or undefined for none.
 * @returns Returns the request.
 */
function request(id: string, parentId: string, body?: string): ApiRequest {
  return {
    id,
    parentId,
    name: id,
    method: 'GET',
    url: `{{base}}/${id}`,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'inherit' },
    description: '',
    ...(body === undefined
      ? {}
      : {
          examples: [
            { id: 'x', name: 'x', savedAt: 0, status: 200, statusText: 'OK', headers: {}, body },
          ],
        }),
  };
}

describe('ApiMocks (#1675)', () => {
  let started: (readonly ApiMockRoute[])[];
  let stopped: string[];
  let mocks: ApiMocks;
  let notify: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    started = [];
    stopped = [];
    notify = vi.fn();
    const folders: readonly ApiFolder[] = [
      { id: 'shop', parentId: null, name: 'Shop' },
      { id: 'inner', parentId: 'shop', name: 'Inner' },
      { id: 'empty', parentId: null, name: 'Empty' },
    ];
    const requests: readonly ApiRequest[] = [
      request('basket', 'shop', '{"items": []}'),
      request('deep', 'inner', '{"deep": true}'),
      request('none', 'empty'),
    ];
    TestBed.configureTestingModule({
      providers: [
        ApiMocks,
        {
          provide: ApiHttp,
          useValue: {
            startMock: (routes: readonly ApiMockRoute[]): Promise<ApiMockServer> => {
              started.push(routes);
              return Promise.resolve({ id: 'm1', url: 'http://127.0.0.1:4000', routes: 2 });
            },
            stopMock: (id: string): Promise<void> => {
              stopped.push(id);
              return Promise.resolve();
            },
          },
        },
        {
          provide: ApiWorkspace,
          useValue: { folders: signal(folders), requests: signal(requests) },
        },
        { provide: Notifications, useValue: { notify } },
      ],
    });
    mocks = TestBed.inject(ApiMocks);
  });

  it('start_servesEveryExampleInTheCollection_foldersAndAll', async () => {
    const server: ApiMockServer | null = await mocks.start('shop');

    expect(server?.url).toBe('http://127.0.0.1:4000');
    expect(started[0].map((route: ApiMockRoute): string => route.path)).toEqual([
      '/deep',
      '/basket',
    ]);
    expect(mocks.serving().has('shop')).toBe(true);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
  });

  it('start_ofACollectionWithNoExamples_saysSo_andStartsNothing', async () => {
    expect(await mocks.start('empty')).toBeNull();

    expect(started).toEqual([]);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ severity: 'info' }));
  });

  it('stop_stopsTheServer_andTheCollectionIsNoLongerServed', async () => {
    await mocks.start('shop');

    await mocks.stop('shop');

    expect(stopped).toEqual(['m1']);
    expect(mocks.serving().has('shop')).toBe(false);
  });

  it('theTabGoing_stopsItsServers', async () => {
    await mocks.start('shop');

    TestBed.resetTestingModule();

    expect(stopped).toEqual(['m1']);
  });
});
