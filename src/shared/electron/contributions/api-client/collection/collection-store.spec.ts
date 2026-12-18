import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'b1675-store-')));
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

  it('leaves out a file it can’t read, lists it, and never removes it', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    writeFileSync(join(folder, 'Shop', 'First.yml'), 'http: [unclosed\n');
    const reader: ApiCollectionChannels = new ApiCollectionChannels();

    const read: ApiCollectionReadOutcome = await reader.read(join(folder, 'opencollection.yml'));
    expect(read).toMatchObject({ kind: 'read', skipped: ['Shop/First.yml'] });
    if (read.kind === 'read') {
      // Saved without it: the broken file isn't the collection's as read, so it stays.
      expect((await reader.write(folder, read.document)).kind).toBe('saved');
    }

    expect(text('Orders/Shop/First.yml')).toBe('http: [unclosed\n');
  });

  it('never writes through a folder that is a link out of the collection (MUST 1)', async () => {
    const outside: string = join(scratch, 'outside');
    mkdirSync(outside);
    const folder: string = join(scratch, 'Orders');
    mkdirSync(folder);
    // A cloned folder: its root names it, and a link stands where the collection's folder would go.
    writeFileSync(
      join(folder, 'opencollection.yml'),
      'extensions:\n  studio:\n    kind: onixlabs.studio.api\n    version: 2\n',
    );
    symlinkSync(outside, join(folder, 'Shop'));
    const reader: ApiCollectionChannels = new ApiCollectionChannels();
    await reader.read(join(folder, 'opencollection.yml'));

    const outcome: ApiCollectionSaveOutcome = await reader.write(folder, DOCUMENT);

    expect(outcome.kind).toBe('failed');
    expect(readdirSync(outside)).toEqual([]);
  });

  it('never writes through a link put inside a folder of the collection', async () => {
    const outside: string = join(scratch, 'outside');
    mkdirSync(outside);
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    rmSync(join(folder, 'Shop', 'First.yml'));
    symlinkSync(join(outside, 'stolen.yml'), join(folder, 'Shop', 'First.yml'));

    const outcome: ApiCollectionSaveOutcome = await channels.write(folder, {
      ...DOCUMENT,
      requests: [
        { ...request('a', 'First'), url: 'https://example.com/changed' },
        DOCUMENT.requests[1],
      ],
    });

    expect(outcome.kind).toBe('failed');
    expect(readdirSync(outside)).toEqual([]);
  });

  it('never adopts, writes over or removes an OpenAPI description or a Spring application.yml (MUST 2)', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    mkdirSync(join(folder, 'specs'));
    const openApi: string = [
      'openapi: 3.0.0',
      'info:',
      '  title: Pets',
      '  version: "1"',
      'paths: {}',
      '',
    ].join('\n');
    const spring: string = [
      'info:',
      '  app:',
      '    name: orders',
      'http:',
      '  encoding:',
      '    charset: UTF-8',
      'server:',
      '  port: 8080',
      '',
    ].join('\n');
    writeFileSync(join(folder, 'specs', 'openapi.yml'), openApi);
    writeFileSync(join(folder, 'Shop', 'application.yml'), spring);
    const reader: ApiCollectionChannels = new ApiCollectionChannels();

    const read: ApiCollectionReadOutcome = await reader.read(join(folder, 'opencollection.yml'));
    expect(
      read.kind === 'read' && read.document.requests.map((item: ApiRequest) => item.name),
    ).toEqual(['First', 'Second']);
    if (read.kind === 'read') {
      await reader.write(folder, read.document);
    }

    expect(text('Orders/specs/openapi.yml')).toBe(openApi);
    expect(text('Orders/Shop/application.yml')).toBe(spring);
    expect(existsSync(join(folder, 'specs', 'Untitled.yml'))).toBe(false);
  });

  it('doesn’t look in node_modules, and a broken file there is no matter', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    mkdirSync(join(folder, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(
      join(folder, 'node_modules', 'pkg', 'x.yml'),
      'info:\n  type: http\n  seq: 1\nhttp: {}\n',
    );

    const read: ApiCollectionReadOutcome = await new ApiCollectionChannels().read(
      join(folder, 'opencollection.yml'),
    );

    expect(read).toMatchObject({ kind: 'read', skipped: [] });
    expect(read.kind === 'read' && read.document.requests).toHaveLength(2);
  });

  it('won’t Save As over a folder holding another collection open this session (SHOULD 4)', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);

    const other: ApiCollectionSaveOutcome = await channels.saveNew(folder, {
      ...DOCUMENT,
      id: 'another-document',
    });
    const same: ApiCollectionSaveOutcome = await channels.saveNew(folder, DOCUMENT);

    expect(other.kind).toBe('occupied');
    expect(same.kind).toBe('saved');
    expect(text('Orders/Shop/First.yml')).toContain('name: First');
  });

  it('saves a request renamed only in case, keeping one file of it (second review SHOULD 1)', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    const renamed: ApiDocument = {
      ...DOCUMENT,
      requests: [request('a', 'FIRST'), DOCUMENT.requests[1]],
    };

    const first: ApiCollectionSaveOutcome = await channels.write(folder, renamed);
    const again: ApiCollectionSaveOutcome = await channels.write(folder, renamed);

    expect(first.kind).toBe('saved');
    expect(again.kind).toBe('saved');
    const names: readonly string[] = readdirSync(join(folder, 'Shop')).filter(
      (name: string): boolean => name.toLowerCase() === 'first.yml',
    );
    // One file, whichever spelling the file system keeps, holding the new name: on a file system
    // that ignores case the old spelling is the same file, and it is never removed as gone.
    expect(names).toHaveLength(1);
    expect(text(`Orders/Shop/${names[0]}`)).toContain('name: FIRST');
  });

  it('names the file in the way when a save is refused (second review NIT)', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    writeFileSync(join(folder, 'Shop', 'Third.yml'), 'mine: true\n');

    const outcome: ApiCollectionSaveOutcome = await channels.write(folder, {
      ...DOCUMENT,
      requests: [...DOCUMENT.requests, request('c', 'Third')],
    });

    expect(outcome).toMatchObject({ kind: 'occupied', file: 'Shop/Third.yml' });
  });

  it('counts every byte read toward the cap, the files that aren’t the collection’s too (second review SHOULD 3)', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);
    mkdirSync(join(folder, 'notes'));
    writeFileSync(join(folder, 'notes', 'one.yml'), `a: ${'x'.repeat(1000)}\n`);
    writeFileSync(join(folder, 'notes', 'two.yml'), `b: ${'y'.repeat(1000)}\n`);
    const kept: number = readdirSync(folder).length;
    const own: number = [
      'opencollection.yml',
      'Shop/folder.yml',
      'Shop/First.yml',
      'Shop/Second.yml',
    ].reduce((sum: number, path: string): number => sum + statSync(join(folder, path)).size, 0);
    // Room for the collection's own files and one of the two notes, not both.
    const limited: ApiCollectionChannels = new ApiCollectionChannels(undefined, own + 1500);

    const read: ApiCollectionReadOutcome = await limited.read(join(folder, 'opencollection.yml'));

    expect(kept).toBe(3);
    expect(read.kind).toBe('read');
    expect(read.kind === 'read' && read.skipped.length).toBeGreaterThanOrEqual(1);
  });

  it('leaves no temporary file behind', async () => {
    const folder: string = join(scratch, 'Orders');
    await channels.saveNew(folder, DOCUMENT);

    expect(
      readdirSync(join(folder, 'Shop')).filter((name: string) => name.endsWith('.tmp')),
    ).toEqual([]);
  });

  it('declines a folder of another tool’s', async () => {
    mkdirSync(join(scratch, 'Theirs'));
    writeFileSync(join(scratch, 'Theirs', 'opencollection.yml'), 'opencollection: 1.0.0\n');

    expect((await channels.read(join(scratch, 'Theirs', 'opencollection.yml'))).kind).toBe(
      'not-studio',
    );
  });
});
