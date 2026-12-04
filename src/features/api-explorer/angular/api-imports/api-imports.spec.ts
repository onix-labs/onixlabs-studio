import { TestBed } from '@angular/core/testing';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import {
  Notifications,
  NotificationRequest,
} from '@shared/angular/services/notifications/notifications';
import type { ApiFolder, ApiRequest, HttpOutcome } from '@shared/api/api-client-types';
import type {
  ApiImportErrorCode,
  ApiImportNoteCode,
  ApiImportOutcome,
  ApiImportResult,
} from '@shared/api/api-import-types';
import type { FileWriteResult } from '@shared/api/file-channels';
import { ApiHttp } from '../api-http/api-http';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiImports, reportOf } from './api-imports';
import { failureText, formatLabel, noteText } from './import-report';

/**
 * A stand-in for the main process: an import answers with whatever the test sets.
 */
class FakeHttp {
  /**
   * Holds what the next import answers.
   */
  public outcome: ApiImportOutcome | Error = { kind: 'cancelled' };

  /**
   * Holds how many imports were started.
   */
  public imports: number = 0;

  /**
   * Never called by these tests.
   * @returns Returns a stubbed outcome.
   */
  public send(): Promise<HttpOutcome> {
    return Promise.resolve({} as HttpOutcome);
  }

  /**
   * Never called by these tests.
   */
  public cancel(): void {
    // Intentionally empty.
  }

  /**
   * Answers an import.
   * @returns Returns the outcome set.
   */
  public importFile(): Promise<ApiImportOutcome> {
    this.imports += 1;
    return this.outcome instanceof Error
      ? Promise.reject(this.outcome)
      : Promise.resolve(this.outcome);
  }
}

/**
 * Builds an import's result.
 * @param notes How many notes it has.
 * @returns Returns the result.
 */
function result(notes: number = 1): ApiImportResult {
  const collection: ApiFolder = { id: 'c', parentId: null, name: 'Imported' };
  const request: ApiRequest = {
    id: 'r',
    parentId: 'c',
    name: 'Get',
    method: 'GET',
    url: 'https://example.com',
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
  };
  return {
    format: 'postman',
    name: 'Imported',
    folders: [collection],
    requests: [request],
    environments: [{ id: 'e', name: 'Vars', variables: [] }],
    counts: { collections: 1, folders: 0, requests: 1, environments: 1, variables: 0 },
    notes: new Array(notes).fill({ code: 'script', where: 'Imported / Get', detail: 'test' }),
    moreNotes: 0,
  };
}

describe('ApiImports', () => {
  let imports: ApiImports;
  let workspace: ApiWorkspace;
  let http: FakeHttp;
  let notified: NotificationRequest[];
  let chosen: string | null;
  let written: { path: string; content: string }[];
  let writeResult: FileWriteResult | Error;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    notified = [];
    chosen = '/tmp/out.yaml';
    written = [];
    writeResult = { success: true };
    TestBed.configureTestingModule({
      providers: [
        ApiWorkspace,
        ApiImports,
        { provide: ApiHttp, useClass: FakeHttp },
        {
          provide: Notifications,
          useValue: { notify: (request: NotificationRequest): number => notified.push(request) },
        },
      ],
    });
    const fileSystem: FileSystem = TestBed.inject(FileSystem);
    vi.spyOn(fileSystem, 'saveDialog').mockImplementation((): Promise<string | null> =>
      Promise.resolve(chosen),
    );
    vi.spyOn(fileSystem, 'write').mockImplementation(
      (path: string, content: string): Promise<FileWriteResult> => {
        written.push({ path, content });
        return writeResult instanceof Error
          ? Promise.reject(writeResult)
          : Promise.resolve(writeResult);
      },
    );
    workspace = TestBed.inject(ApiWorkspace);
    imports = TestBed.inject(ApiImports);
    http = TestBed.inject(ApiHttp) as unknown as FakeHttp;
  });

  it('importFile_addsWhatCameAcross_andShowsTheReport', async () => {
    const before: number = workspace.folders().length;
    http.outcome = { kind: 'imported', result: result() };

    await imports.importFile();

    expect(workspace.folders().length).toBe(before + 1);
    expect(workspace.request('r')?.name).toBe('Get');
    expect(workspace.dirty()).toBe(true);
    expect(imports.report()).toEqual({
      name: 'Imported',
      format: 'Postman collection',
      counts: result().counts,
      lines: [
        {
          text: 'A test script was left out. Scripts from other tools are never run.',
          where: 'Imported / Get',
        },
      ],
      more: 0,
    });

    imports.closeReport();
    expect(imports.report()).toBeNull();
  });

  it('importFile_whenCancelled_changesNothing', async () => {
    const before: number = workspace.folders().length;

    expect(await imports.importFile()).toBeNull();

    expect(workspace.folders().length).toBe(before);
    expect(imports.report()).toBeNull();
    expect(notified).toEqual([]);
  });

  it('importFile_whenItFails_saysWhy', async () => {
    http.outcome = { kind: 'failed', code: 'too-large', detail: '20' };

    await imports.importFile();

    expect(notified).toEqual([
      {
        severity: 'error',
        title: 'Couldn’t import the file',
        detail: 'The file is larger than 20 MB.',
      },
    ]);
    expect(imports.report()).toBeNull();
  });

  it('importFile_whenTheBridgeFails_saysItCouldntBeRead', async () => {
    http.outcome = new Error('gone');

    await imports.importFile();

    expect(notified[0].detail).toBe('The file couldn’t be read.');
  });

  it('importFile_whileOneIsUnderWay_doesNotStartASecond', async () => {
    http.outcome = { kind: 'cancelled' };

    await Promise.all([imports.importFile(), imports.importFile()]);

    expect(http.imports).toBe(1);
  });

  it('exportCollection_asOpenApi_writesYamlForAYamlFile', async () => {
    const collection: ApiFolder = workspace.addCollection('My: API');
    workspace.addRequest(collection.id, { name: 'Ping', url: 'https://example.com/ping' });

    expect(await imports.exportCollection(collection.id, 'openapi')).toBe(true);

    expect(written[0].path).toBe('/tmp/out.yaml');
    expect(written[0].content).toContain('openapi: "3.1.0"');
    expect(written[0].content).toContain('  /ping:');
    expect(notified[0]).toEqual({
      severity: 'success',
      title: 'Exported My: API',
      detail: '/tmp/out.yaml',
    });
  });

  it('exportCollection_suggestsAFileNameFromTheCollection', async () => {
    const collection: ApiFolder = workspace.addCollection('My: API\u0007');
    chosen = null;
    const asked: string[] = [];
    vi.spyOn(TestBed.inject(FileSystem), 'saveDialog').mockImplementation(
      (suggested?: string): Promise<string | null> => {
        asked.push(suggested ?? '');
        return Promise.resolve(null);
      },
    );

    expect(await imports.exportCollection(collection.id, 'postman')).toBe(false);

    expect(asked).toEqual(['My- API-.postman_collection.json']);
    expect(written).toEqual([]);
  });

  it('exportCollection_asJson_andAsPostman_writeJson', async () => {
    const collection: ApiFolder = workspace.addCollection('Orders');
    chosen = '/tmp/out.json';

    await imports.exportCollection(collection.id, 'openapi');
    await imports.exportCollection(collection.id, 'postman');

    expect(JSON.parse(written[0].content)).toMatchObject({ openapi: '3.1.0' });
    expect(JSON.parse(written[1].content)).toMatchObject({ info: { name: 'Orders' } });
  });

  it('exportCollection_withRequestsOpenApiCantHoldApart_saysWhichWereLeftOut', async () => {
    const collection: ApiFolder = workspace.addCollection('Orders');
    workspace.addRequest(collection.id, { name: 'One', url: 'https://example.com/a' });
    workspace.addRequest(collection.id, { name: 'Two', url: 'https://example.com/a' });

    await imports.exportCollection(collection.id, 'openapi');

    expect(notified[0]).toMatchObject({
      severity: 'warning',
      detail: 'Left out, as another request has the same method and path: Two',
    });
  });

  it('exportCollection_whenTheWriteFails_saysSo', async () => {
    const collection: ApiFolder = workspace.addCollection('Orders');
    writeResult = { success: false, error: 'denied' };

    expect(await imports.exportCollection(collection.id, 'postman')).toBe(false);
    writeResult = new Error('gone');
    expect(await imports.exportCollection(collection.id, 'postman')).toBe(false);

    expect(notified.map((request: NotificationRequest): string => request.severity)).toEqual([
      'error',
      'error',
    ]);
  });

  it('exportCollection_ofAFolderOrNothing_doesNothing', async () => {
    const collection: ApiFolder = workspace.addCollection('Orders');
    const folder: ApiFolder | null = workspace.addFolder(collection.id, 'Inner');

    expect(await imports.exportCollection(folder!.id, 'openapi')).toBe(false);
    expect(await imports.exportCollection('missing', 'openapi')).toBe(false);
    expect(written).toEqual([]);
  });
});

describe('reportOf', () => {
  it('listsTheFirstLines_andCountsTheRest', () => {
    const many: ApiImportResult = { ...result(205), moreNotes: 3 };

    expect(reportOf(many).lines).toHaveLength(200);
    expect(reportOf(many).more).toBe(8);
  });
});

describe('import report wording', () => {
  it.each<ApiImportNoteCode>([
    'script',
    'auth',
    'oauth',
    'file',
    'method',
    'body',
    'request-type',
    'template',
    'setting',
    'cookie',
    'variables',
    'secret',
    'examples',
    'reference',
    'separate-files',
    'limit',
    'body-too-large',
    'request-too-large',
    'import-too-large',
    'duplicate-key',
  ])('noteText_%s_isASentence', (code: ApiImportNoteCode) => {
    const text: string = noteText({ code, where: '', detail: 'DETAIL' });

    expect(text).toMatch(/[.]$/);
    if (code !== 'separate-files') {
      expect(text).toContain('DETAIL');
    }
  });

  it.each<ApiImportErrorCode>([
    'too-large',
    'unreadable',
    'invalid',
    'too-complex',
    'not-recognised',
    'unsupported-version',
  ])('failureText_%s_isWorded', (code: ApiImportErrorCode) => {
    expect(failureText(code, '9').length).toBeGreaterThan(10);
  });

  it('formatLabel_namesEveryFormat', () => {
    expect(
      (
        [
          'postman',
          'postman-environment',
          'insomnia',
          'openapi',
          'swagger',
          'har',
          'opencollection',
        ] as const
      ).map(formatLabel),
    ).toEqual([
      'Postman collection',
      'Postman environment',
      'Insomnia export',
      'OpenAPI description',
      'Swagger description',
      'HAR recording',
      'OpenCollection file',
    ]);
  });
});
