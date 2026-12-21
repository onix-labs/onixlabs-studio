import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import {
  API_DOCUMENT_KIND,
  API_DOCUMENT_VERSION,
  ApiDocument,
  isApiDocumentName,
} from '@shared/api/api-client-types';
import type { Bridge } from '@shared/api/bridge';
import { FileInfo } from '@shared/api/file-channels';
import { Tab } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { ApiFiles, displayNameOf, OpenApiDocument } from './api-files';

describe('ApiFiles', () => {
  let apiFiles: ApiFiles;
  let tabs: Tabs;

  /**
   * Builds a file info carrying the given contents.
   * @param name The file name.
   * @param content The file's contents.
   * @returns Returns the file info.
   */
  function file(name: string, content: string): FileInfo {
    return { path: `/tmp/${name}`, name, extension: '.json', content };
  }

  /**
   * Serialises a minimal API document.
   * @param overrides Properties to override on the document.
   * @returns Returns the document as text.
   */
  function documentText(overrides: Partial<ApiDocument> = {}): string {
    return JSON.stringify({
      kind: API_DOCUMENT_KIND,
      version: 1,
      folders: [{ id: 'c1', parentId: null, name: 'Orders' }],
      requests: [],
      environments: [],
      activeEnvironmentId: null,
      ...overrides,
    });
  }

  beforeEach(() => {
    globalThis.localStorage?.clear();
    TestBed.configureTestingModule({});
    apiFiles = TestBed.inject(ApiFiles);
    tabs = TestBed.inject(Tabs);
  });

  it('isApiDocumentName_matchesTheSuffixAndNothingElse', () => {
    expect(isApiDocumentName('orders.api.json')).toBe(true);
    expect(isApiDocumentName('Orders.API.JSON')).toBe(true);
    // A plain JSON file is not ours, and neither is a name that merely mentions the word.
    expect(isApiDocumentName('orders.json')).toBe(false);
    expect(isApiDocumentName('api.json.txt')).toBe(false);
    // A collection folder (#1675) is opened by its opencollection.yml.
    expect(isApiDocumentName('/work/Orders/opencollection.yml')).toBe(true);
    expect(isApiDocumentName('/work/Orders/collection.yml')).toBe(false);
  });

  it('displayNameOf_namesACollectionByItsFolder', () => {
    expect(displayNameOf('/work/orders.api.json')).toBe('orders.api.json');
    expect(displayNameOf('/work/Orders/opencollection.yml')).toBe('Orders');
    expect(displayNameOf('C:\\work\\Orders\\opencollection.yml')).toBe('Orders');
  });

  it('parse_whenTheMonikerIsPresent_readsTheDocument', () => {
    const document: ApiDocument | null = apiFiles.parse(documentText());

    expect(document?.kind).toBe(API_DOCUMENT_KIND);
    expect(document?.folders).toHaveLength(1);
  });

  it('parse_keepsTheDocumentsOwnId_whichItsSecretsAreKeptUnder (#1665)', () => {
    expect(apiFiles.parse(documentText({ id: 'doc-1' }))?.id).toBe('doc-1');
  });

  it('parse_whenTheMonikerIsAbsent_declinesTheFile', () => {
    // Someone else's JSON that happens to be named like ours must not be loaded as a workspace.
    expect(apiFiles.parse(JSON.stringify({ folders: [], requests: [] }))).toBeNull();
  });

  it('parse_whenTheJsonIsMalformed_declinesTheFile', () => {
    expect(apiFiles.parse('{ "kind": "onixlabs.studio.api", ')).toBeNull();
  });

  it('parse_whenTheVersionIsNewerThanThisBuild_declinesTheFile', () => {
    expect(apiFiles.parse(documentText({ version: 99 }))).toBeNull();
    expect(apiFiles.parse(documentText({ version: API_DOCUMENT_VERSION + 1 }))).toBeNull();
  });

  it('parse_aVersionOneDocument_isReadAtTheCurrentVersion', () => {
    expect(apiFiles.parse(documentText({ version: 1 }))?.version).toBe(2);
  });

  it('parse_aCollectionsTls_keepsOnlyAbsolutePaths', () => {
    const document: ApiDocument | null = apiFiles.parse(
      documentText({
        version: 2,
        folders: [
          {
            id: 'c1',
            parentId: null,
            name: 'Orders',
            tls: { clientCertificates: [], caPaths: ['/ca.pem', 'relative.pem'] },
          },
        ],
      }),
    );

    expect(document?.folders[0].tls?.caPaths).toEqual(['/ca.pem']);
  });

  it('parse_whenACollectionListIsMissing_declinesTheFile', () => {
    expect(
      apiFiles.parse(JSON.stringify({ kind: API_DOCUMENT_KIND, version: 1, folders: [] })),
    ).toBeNull();
  });

  it('open_whenTheFileIsADocument_opensATabTitledAfterItAndStashesTheDocument', async () => {
    expect(await apiFiles.open(file('orders.api.json', documentText()))).toBe(true);

    const tab: Tab | undefined = tabs.findByResource('api-explorer', '/tmp/orders.api.json');
    expect(tab?.title).toBe('orders.api.json');

    const opened: OpenApiDocument | undefined = apiFiles.takeInitial(tab!.id);
    expect(opened?.path).toBe('/tmp/orders.api.json');
    expect(opened?.document.folders).toHaveLength(1);
    // Taken once: a tab that reloads must not silently discard what the user has since edited.
    expect(apiFiles.takeInitial(tab!.id)).toBeUndefined();
  });

  it('open_whenTheFileIsAlreadyOpen_activatesThatTabRatherThanOpeningASecond', async () => {
    await apiFiles.open(file('orders.api.json', documentText()));
    const first: Tab | undefined = tabs.findByResource('api-explorer', '/tmp/orders.api.json');
    tabs.open('terminal');

    expect(await apiFiles.open(file('orders.api.json', documentText()))).toBe(true);

    expect(tabs.activeTabId()).toBe(first?.id);
    expect(
      tabs.tabs().filter((candidate: Tab): boolean => candidate.type === 'api-explorer'),
    ).toHaveLength(1);
  });

  it('open_whenTheFileIsNotADocument_declinesItSoItOpensAsText', async () => {
    expect(await apiFiles.open(file('orders.api.json', 'not json at all'))).toBe(false);

    expect(tabs.tabs().some((candidate: Tab): boolean => candidate.type === 'api-explorer')).toBe(
      false,
    );
  });
});

describe('ApiFiles with a collection folder (#1675)', () => {
  /**
   * The channels main was asked on, with what.
   */
  let asked: unknown[][];

  /**
   * What main answers a read with.
   */
  let answer: unknown;

  /**
   * Builds the opencollection.yml of a collection folder.
   * @param text The file's text.
   * @returns Returns the file info.
   */
  function rootFile(text: string): FileInfo {
    return {
      path: '/work/Orders/opencollection.yml',
      name: 'opencollection.yml',
      extension: '.yml',
      content: text,
    };
  }

  beforeEach(() => {
    asked = [];
    answer = {
      kind: 'read',
      skipped: [],
      document: {
        kind: API_DOCUMENT_KIND,
        version: 2,
        folders: [{ id: 'c1', parentId: null, name: 'Shop' }],
        requests: [],
        environments: [],
        activeEnvironmentId: null,
      },
    };
    (window as unknown as { bridge: Bridge }).bridge = {
      invoke: (channel: string, ...args: unknown[]): Promise<unknown> => {
        if (channel === 'api-client:read-collection') {
          asked.push([channel, ...args]);
        }
        return Promise.resolve(answer);
      },
      on: (): (() => void) => (): void => undefined,
      send: (): void => undefined,
    } as unknown as Bridge;
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    delete (window as unknown as { bridge?: Bridge }).bridge;
  });

  it('open_readsTheFolderInMain_andTitlesTheTabAfterIt', async () => {
    const apiFiles: ApiFiles = TestBed.inject(ApiFiles);
    const tabs: Tabs = TestBed.inject(Tabs);

    expect(
      await apiFiles.open(rootFile('extensions:\n  studio:\n    kind: onixlabs.studio.api\n')),
    ).toBe(true);

    expect(asked).toEqual([['api-client:read-collection', '/work/Orders/opencollection.yml']]);
    const tab: Tab | undefined = tabs.findByResource(
      'api-explorer',
      '/work/Orders/opencollection.yml',
    );
    expect(tab?.title).toBe('Orders');
    expect(apiFiles.takeInitial(tab!.id)?.document.folders).toHaveLength(1);
  });

  it('open_whenTheCollectionIsAnotherTools_leavesItToTheTextEditorWithoutAskingMain', async () => {
    const apiFiles: ApiFiles = TestBed.inject(ApiFiles);

    expect(await apiFiles.open(rootFile('opencollection: 1.0.0\n'))).toBe(false);
    expect(asked).toEqual([]);
  });

  it('open_whenFilesWereLeftOut_saysWhich (#1675)', async () => {
    answer = { ...(answer as object), skipped: ['Shop/Broken.yml'] };
    const notify: ReturnType<typeof vi.spyOn> = vi.spyOn(TestBed.inject(Notifications), 'notify');
    const apiFiles: ApiFiles = TestBed.inject(ApiFiles);

    expect(await apiFiles.open(rootFile('    kind: onixlabs.studio.api\n'))).toBe(true);

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'warning',
        detail: expect.stringContaining('Shop/Broken.yml') as unknown as string,
      }),
    );
  });

  it('open_whenMainCannotReadTheFolder_declinesIt', async () => {
    answer = { kind: 'failed', detail: 'broken' };
    const apiFiles: ApiFiles = TestBed.inject(ApiFiles);

    expect(await apiFiles.open(rootFile('    kind: onixlabs.studio.api\n'))).toBe(false);
  });
});
