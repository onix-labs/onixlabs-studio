import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApiDocument, ApiRequest } from '@shared/api/api-client-types';
import type {
  ApiCollectionReadOutcome,
  ApiCollectionSaveOutcome,
} from '@shared/api/api-collections';
import { isSessionDocument } from '../../../session-documents';
import { ApiCollectionChannels } from './collection-store';

/**
 * Makes a request.
 * @param id Its id.
 * @param name Its name.
 * @returns Returns the request.
 */
function request(id: string, name: string): ApiRequest {
  return {
    id,
    parentId: 'shop',
    name,
    method: 'GET',
    url: `https://example.com/${id}`,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'inherit' },
    description: '',
  };
}

/**
 * A document with one collection of two requests, and a secret variable whose value the editor holds.
 */
const DOCUMENT: ApiDocument = {
  kind: 'onixlabs.studio.api',
  version: 2,
  id: 'doc',
  folders: [{ id: 'shop', parentId: null, name: 'Shop' }],
  requests: [request('a', 'First'), request('b', 'Second')],
  environments: [
    {
      id: 'e',
      name: 'Live',
      variables: [{ id: 't', name: 'token', value: 'hunter2', enabled: true, secret: true }],
    },
  ],
  activeEnvironmentId: 'e',
};

describe('ApiCollectionChannels', () => {
  let scratch: string;
  let channels: ApiCollectionChannels;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'b1675-store-'));
    channels = new ApiCollectionChannels();
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  /**
   * Reads a file of the collection.
   * @param path Its path within the scratch folder.
   * @returns Returns its text.
   */
  function text(path: string): string {
    return readFileSync(join(scratch, path), 'utf8');
  }

  it('saves a new folder, never with a secret’s value, and records it as opened this session', async () => {
    const outcome: ApiCollectionSaveOutcome = await channels.saveNew(
      join(scratch, 'Orders'),
      DOCUMENT,
    );

    expect(outcome).toEqual({
      kind: 'saved',
      path: join(scratch, 'Orders', 'opencollection.yml'),
      written: ['Shop/First.yml', 'Shop/Second.yml', 'Shop/folder.yml', 'opencollection.yml'],
      removed: [],
    });
    expect(text('Orders/opencollection.yml')).toContain('name: Orders');
    expect(text('Orders/opencollection.yml')).not.toContain('hunter2');
    expect(isSessionDocument(join(scratch, 'Orders', 'opencollection.yml'))).toBe(true);
  });

  it('reads back what it saved', async () => {
    await channels.saveNew(join(scratch, 'Orders'), DOCUMENT);

    const read: ApiCollectionReadOutcome = await new ApiCollectionChannels().read(
      join(scratch, 'Orders', 'opencollection.yml'),
    );

    expect(read.kind).toBe('read');
    if (read.kind === 'read') {
      expect(read.document.requests.map((item: ApiRequest): string => item.id)).toEqual(['a', 'b']);
      expect(read.document.environments[0].variables[0]).toMatchObject({ id: 't', value: '' });
    }
  });

  it('writes only the file of the request that changed, and removes the one that went', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    const reader: ApiCollectionChannels = new ApiCollectionChannels();
    await reader.read(join(folder, 'opencollection.yml'));

    const edited: ApiDocument = {
      ...DOCUMENT,
      requests: [{ ...request('a', 'First'), url: 'https://example.com/changed' }],
    };
    const outcome: ApiCollectionSaveOutcome = await reader.write(folder, edited);

    expect(outcome).toMatchObject({
      kind: 'saved',
      written: ['Shop/First.yml'],
      removed: ['Shop/Second.yml'],
    });
    expect(existsSync(join(folder, 'Shop', 'Second.yml'))).toBe(false);
  });

  it('leaves the user’s own YAML in the folder alone, neither reading nor removing it', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    writeFileSync(join(folder, 'Shop', 'notes.yml'), 'todo: write tests\n');
    mkdirSync(join(folder, '.git'));
    writeFileSync(join(folder, '.git', 'HEAD.yml'), 'info: {}\n');
    const reader: ApiCollectionChannels = new ApiCollectionChannels();

    const read: ApiCollectionReadOutcome = await reader.read(join(folder, 'opencollection.yml'));
    await reader.write(folder, { ...DOCUMENT, requests: [] });

    expect(read.kind === 'read' && read.document.requests).toHaveLength(2);
    expect(text('Orders/Shop/notes.yml')).toBe('todo: write tests\n');
  });

  it('won’t write over a file that isn’t one of the collection’s', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    // A file of the user's, which reads as a request, put where a new request would go.
    writeFileSync(join(folder, 'Shop', 'Third.yml'), 'http:\n  url: mine\n');

    const outcome: ApiCollectionSaveOutcome = await channels.write(folder, {
      ...DOCUMENT,
      requests: [...DOCUMENT.requests, request('c', 'Third')],
    });

    expect(outcome.kind).toBe('occupied');
    expect(text('Orders/Shop/Third.yml')).toBe('http:\n  url: mine\n');
  });

  it('won’t save a new collection into a folder that has other files in it', async () => {
    mkdirSync(join(scratch, 'Busy'));
    writeFileSync(join(scratch, 'Busy', 'readme.txt'), 'hi');

    expect((await channels.saveNew(join(scratch, 'Busy'), DOCUMENT)).kind).toBe('occupied');
  });

  it('fails to open a folder with a file it can’t read, rather than leaving a request out', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    writeFileSync(join(folder, 'Shop', 'First.yml'), 'http: [unclosed\n');

    const read: ApiCollectionReadOutcome = await new ApiCollectionChannels().read(
      join(folder, 'opencollection.yml'),
    );

    expect(read.kind).toBe('failed');
  });

  it('declines a folder of another tool’s', async () => {
    mkdirSync(join(scratch, 'Theirs'));
    writeFileSync(join(scratch, 'Theirs', 'opencollection.yml'), 'opencollection: 1.0.0\n');

    expect((await channels.read(join(scratch, 'Theirs', 'opencollection.yml'))).kind).toBe(
      'not-studio',
    );
  });
});
