import { Settings } from '@shared/angular/services/settings/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { AiRuntime } from '@shared/angular/services/ai-runtime/ai-runtime';
import {
  CREATE_API_REQUEST,
  IMPORT_API_CURL,
  LIST_API_REQUESTS,
  SCRIPT_API_REQUEST,
  SEND_API_REQUEST,
  SET_API_VARIABLE,
  UPDATE_API_REQUEST,
} from '@shared/api/ai-types';
import {
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpOutcome,
  HttpResponse,
} from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { ApiRequestOpener } from '../api-request-opener/api-request-opener';
import { ApiTls } from '../api-tls/api-tls';
import { ApiWorkspace, newField } from '../api-workspace/api-workspace';
import { ApiAgentCapabilities } from './api-agent-capabilities';
import type { ApiDotenv } from '@shared/api/api-dotenv';

/**
 * A stand-in runtime capturing the capabilities registered against it.
 */
class FakeRuntime {
  /**
   * Holds the registered capability handlers, keyed by name.
   */
  public readonly capabilities: Map<string, (input: unknown) => unknown> = new Map<
    string,
    (input: unknown) => unknown
  >();

  /**
   * Holds the names released when the owner was destroyed.
   */
  public readonly released: string[] = [];

  /**
   * Records a capability and returns its release.
   * @param name The capability name.
   * @param handler The handler.
   * @returns Returns the release function.
   */
  public registerCapability(name: string, handler: (input: unknown) => unknown): () => void {
    this.capabilities.set(name, handler);
    return (): void => {
      this.released.push(name);
    };
  }
}

/**
 * A stand-in engine resolving a fixed response.
 */
class FakeHttp {
  /**
   * Lists the cookies a jar keeps: none (#1672).
   * @returns Returns none.
   */
  public cookies(): Promise<readonly unknown[]> {
    return Promise.resolve([]);
  }

  /**
   * Holds the outcome every send resolves with.
   */
  public outcome: HttpOutcome = {
    kind: 'response',
    id: '',
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/json' },
    body: '{"ok":true}',
    sizeBytes: 11,
    finalUrl: 'https://api.test/',
    redirected: false,
    timings: { firstByteMs: 1, totalMs: 7 },
  };

  /**
   * Resolves the configured outcome.
   * @returns Returns the outcome.
   */
  public send(): Promise<HttpOutcome> {
    return Promise.resolve(this.outcome);
  }

  /**
   * Ignores cancellation.
   */
  public cancel(): void {
    // Nothing to cancel in the fake.
  }
  /**
   * Finds no .env file: there is none beside a test's document.
   * @returns Returns that there is none.
   */
  public dotenv(): Promise<ApiDotenv> {
    return Promise.resolve({ found: false, entries: {} });
  }
}

/**
 * A stand-in opener recording which requests were shown.
 */
class FakeOpener {
  /**
   * Holds the ids opened, in order.
   */
  public readonly opened: string[] = [];

  /**
   * Records an open.
   * @param id The request id.
   */
  public open(id: string): void {
    this.opened.push(id);
  }

  /**
   * Ignores re-titling.
   */
  public retitle(): void {
    // The dock registry is not exercised here.
  }
}

describe('ApiAgentCapabilities', () => {
  afterEach(() => {
    localStorage.removeItem('settings');
  });

  let workspace: ApiWorkspace;
  let runtime: FakeRuntime;
  let opener: FakeOpener;

  /**
   * Invokes a registered capability by name.
   */
  async function invoke(name: string, input: unknown = {}): Promise<Record<string, unknown>> {
    const handler: (value: unknown) => unknown = runtime.capabilities.get(name)!;
    return (await handler(input)) as Record<string, unknown>;
  }

  beforeEach(() => {
    globalThis.localStorage?.clear();
    runtime = new FakeRuntime();
    opener = new FakeOpener();
    TestBed.configureTestingModule({
      providers: [
        ApiWorkspace,
        ApiAgentCapabilities,
        { provide: ApiHttp, useValue: new FakeHttp() },
        { provide: AiRuntime, useValue: runtime },
        { provide: ApiRequestOpener, useValue: opener },
      ],
    });
    TestBed.inject(Settings).set('apiExplorer.sampleContent', true);
    workspace = TestBed.inject(ApiWorkspace);
    TestBed.inject(ApiAgentCapabilities);
  });

  it('constructor_registersEveryApiCapability', () => {
    for (const name of [
      LIST_API_REQUESTS,
      CREATE_API_REQUEST,
      UPDATE_API_REQUEST,
      SEND_API_REQUEST,
      SET_API_VARIABLE,
      IMPORT_API_CURL,
      SCRIPT_API_REQUEST,
    ]) {
      expect(runtime.capabilities.has(name)).toBe(true);
    }
  });

  it('list_reportsTheCollectionsTheirRequestsAndWhichEnvironmentIsActive', async () => {
    const result: Record<string, unknown> = await invoke(LIST_API_REQUESTS);

    expect(result['available']).toBe(true);
    expect((result['collections'] as unknown[]).length).toBeGreaterThan(0);
    const environments: { active: boolean }[] = result['environments'] as { active: boolean }[];
    expect(
      environments.some((environment: { active: boolean }): boolean => environment.active),
    ).toBe(true);
  });

  it('list_walksTheFoldersInsideACollection_soARequestInOneIsListed (#1664)', async () => {
    const collection: ApiFolder = workspace.addCollection('Shop');
    const orders: ApiFolder = workspace.addFolder(collection.id, 'Orders')!;
    const refunds: ApiFolder = workspace.addFolder(orders.id, 'Refunds')!;
    const deep: ApiRequest = workspace.addRequest(refunds.id, { name: 'Refund order' });

    const result: Record<string, unknown> = await invoke(LIST_API_REQUESTS);

    /**
     * Defines a folder as the listing reports it.
     */
    interface Listed {
      readonly name: string;
      readonly folders: readonly Listed[];
      readonly requests: readonly { readonly id: string }[];
    }
    const shop: Listed = (result['collections'] as Listed[]).find(
      (listed: Listed): boolean => listed.name === 'Shop',
    )!;
    expect(shop.folders.map((listed: Listed): string => listed.name)).toEqual(['Orders']);
    expect(shop.folders[0].folders[0].name).toBe('Refunds');
    expect(
      shop.folders[0].folders[0].requests.map((listed: { id: string }): string => listed.id),
    ).toEqual([deep.id]);
  });

  it('create_savesTheRequestAndOpensItSoTheUserSeesIt', async () => {
    const result: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'List users',
      method: 'GET',
      url: '{{base_url}}/users',
      description: 'Returns every user.',
      headers: { Accept: 'application/json' },
    });

    expect(result['ok']).toBe(true);
    const saved: ApiRequest | undefined = workspace.request(String(result['id']));
    expect(saved?.name).toBe('List users');
    expect(saved?.url).toBe('{{base_url}}/users');
    expect(saved?.headers[0].name).toBe('Accept');
    // Creating without showing would leave the user to hunt for what the agent just made.
    expect(opener.opened).toContain(saved?.id);
  });

  it('create_withAssertionsAndScripts_savesThem_andListsThatTheyAreThere (#1669)', async () => {
    const result: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Log in',
      method: 'POST',
      url: 'https://api.test/login',
      collection: 'Auth',
      assertions: [{ subject: 'res.status', operator: 'eq', value: '200' }],
      post_response_script: "variables.set('token', res.json().token);",
    });
    const saved: ApiRequest = workspace.request(String(result['id']))!;

    const listed: string = JSON.stringify(await invoke(LIST_API_REQUESTS));

    expect(saved.assertions).toMatchObject([
      { subject: 'res.status', operator: 'eq', value: '200', enabled: true },
    ]);
    expect(saved.postResponseScript).toBe("variables.set('token', res.json().token);");
    expect(listed).toContain('"assertions":1');
    expect(listed).toContain('"scripts":["post-response"]');
  });

  it('send_ofARequestWhoseScriptTheAgentWrote_isRefusedUntilTheUserAllowsIt (#1669)', async () => {
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Log in',
      method: 'GET',
      url: 'https://api.test/login',
      pre_request_script: "req.setHeader('X', '1');",
    });

    const result: Record<string, unknown> = await invoke(SEND_API_REQUEST, {
      id: created['id'],
    });

    expect(result['ok']).toBe(false);
    expect(String(result['error'])).toContain("hasn't allowed");
  });

  it('create_withoutANameOrUrl_isRefusedWithAReasonRatherThanSavingRubbish', async () => {
    const result: Record<string, unknown> = await invoke(CREATE_API_REQUEST, { name: 'No URL' });

    expect(result['ok']).toBe(false);
    expect(String(result['error'])).toContain('URL');
  });

  it('create_intoANamedCollection_createsThatCollectionWhenItIsNew', async () => {
    await invoke(CREATE_API_REQUEST, {
      name: 'Ping',
      method: 'GET',
      url: 'https://api.test/ping',
      collection: 'Health',
    });

    expect(workspace.folders().some((folder): boolean => folder.name === 'Health')).toBe(true);
  });

  it('create_withABodyAndNoStatedKind_treatsItAsJson', async () => {
    const result: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Create user',
      method: 'POST',
      url: 'https://api.test/users',
      body: '{"name":"Ada"}',
    });

    expect(workspace.request(String(result['id']))?.body.kind).toBe('json');
  });

  it('update_changesOnlyWhatItNames', async () => {
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Original',
      method: 'GET',
      url: 'https://api.test/a',
      description: 'Kept.',
    });
    const id: string = String(created['id']);

    await invoke(UPDATE_API_REQUEST, { id, url: 'https://api.test/b' });

    const saved: ApiRequest | undefined = workspace.request(id);
    expect(saved?.url).toBe('https://api.test/b');
    expect(saved?.name).toBe('Original');
    expect(saved?.description).toBe('Kept.');
  });

  it('update_whenTheRequestIsUnknown_isRefusedWithAReason', async () => {
    const result: Record<string, unknown> = await invoke(UPDATE_API_REQUEST, { id: 'nope' });

    expect(result['ok']).toBe(false);
  });

  it('send_returnsTheStatusHeadersAndBodyAndRecordsItInTheHistory', async () => {
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Ping',
      method: 'GET',
      url: 'https://api.test/ping',
    });

    const result: Record<string, unknown> = await invoke(SEND_API_REQUEST, {
      id: String(created['id']),
    });

    expect(result['ok']).toBe(true);
    expect(result['status']).toBe(200);
    expect(String(result['body'])).toContain('ok');
    // The agent's send is the user's send: it lands in the history like any other.
    expect(workspace.history().length).toBe(1);
  });

  it.each([
    ['asks the user', 'https://api.test/{{?Password}}'],
    ['reads the .env file', 'https://api.test/?k={{process.env.KEY}}'],
  ])(
    'send_ofARequestThat_%s_isRefused_withoutAsking (#1667)',
    async (_name: string, url: string) => {
      const saved: ApiRequest = workspace.addRequest(workspace.addCollection('Shop').id, { url });

      const result: Record<string, unknown> = await invoke(SEND_API_REQUEST, { id: saved.id });

      expect(result['ok']).toBe(false);
      expect(String(result['error'])).toContain('only the user can send it');
      expect(workspace.history()).toEqual([]);
    },
  );

  it('send_whenTheCertificateWentUnchecked_tellsTheAgent', async () => {
    const http: FakeHttp = TestBed.inject(ApiHttp) as unknown as FakeHttp;
    http.outcome = { ...(http.outcome as HttpResponse), unverified: true };
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Ping',
      method: 'GET',
      url: 'https://api.test/ping',
    });

    const result: Record<string, unknown> = await invoke(SEND_API_REQUEST, {
      id: String(created['id']),
    });

    expect(result['unverified']).toBe(true);
  });

  it('send_tellsTheAgentWhichProtocolTheResponseCameBy', async () => {
    const http: FakeHttp = TestBed.inject(ApiHttp) as unknown as FakeHttp;
    http.outcome = { ...(http.outcome as HttpResponse), protocol: 'HTTP/2' };
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Ping',
      method: 'GET',
      url: 'https://api.test/ping',
    });

    const result: Record<string, unknown> = await invoke(SEND_API_REQUEST, {
      id: String(created['id']),
    });

    expect(result['protocol']).toBe('HTTP/2');
  });

  it('send_whenTheCertificateWasChecked_saysNothingOfIt', async () => {
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Ping',
      method: 'GET',
      url: 'https://api.test/ping',
    });

    const result: Record<string, unknown> = await invoke(SEND_API_REQUEST, {
      id: String(created['id']),
    });

    expect('unverified' in result).toBe(false);
  });

  it('send_whenTheRequestIsUnknown_isRefusedWithoutSending', async () => {
    const result: Record<string, unknown> = await invoke(SEND_API_REQUEST, { id: 'nope' });

    expect(result['ok']).toBe(false);
    expect(workspace.history().length).toBe(0);
  });

  it('setVariable_addsItToTheActiveEnvironmentSoRequestsResolveIt', async () => {
    const result: Record<string, unknown> = await invoke(SET_API_VARIABLE, {
      name: 'token',
      value: 'secret',
    });

    expect(result['ok']).toBe(true);
    expect(workspace.substitute('{{token}}')).toBe('secret');
  });

  it('setVariable_inTheRuntimeScope_winsForThisSession_butIsNeverSaved (#1667)', async () => {
    const result: Record<string, unknown> = await invoke(SET_API_VARIABLE, {
      name: 'token',
      value: 'session-token',
      scope: 'runtime',
    });

    expect(result).toEqual({ ok: true, scope: 'runtime' });
    expect(workspace.substitute('{{token}}')).toBe('session-token');
    expect(JSON.stringify(workspace.toDocument())).not.toContain('session-token');
  });

  it('setVariable_ofASecret_isRefused_andTheSecretIsLeftAlone (#1665)', async () => {
    const environment: ApiEnvironment = workspace.addEnvironment('Live', [
      { id: 'tok', name: 'token', value: '', enabled: true, secret: true },
    ]);
    workspace.activateEnvironment(environment.id);

    const result: Record<string, unknown> = await invoke(SET_API_VARIABLE, {
      name: 'token',
      value: 'agent-value',
    });

    expect(result['ok']).toBe(false);
    expect(JSON.stringify(workspace.environments())).not.toContain('agent-value');
  });

  it('list_namesVariablesAndTheirScopes_butNeverAValue (#1667)', async () => {
    const collection: ApiFolder = workspace.addCollection('Shop');
    workspace.setFolderVariables(collection.id, [newField('collectionSecret', 'value-1')]);
    workspace.setFolderHeaders(collection.id, [newField('X-Key', 'value-2')]);
    workspace.setFolderAuth(collection.id, { kind: 'bearer', token: 'value-3' });
    workspace.addRequest(collection.id, { variables: [newField('requestSecret', 'value-4')] });
    workspace.addEnvironment('Prod', [newField('envSecret', 'value-5')]);
    workspace.setGlobalVariables([newField('globalSecret', 'value-6')]);
    workspace.setRuntimeVariable('runtimeSecret', 'value-7');

    const result: Record<string, unknown> = await invoke(LIST_API_REQUESTS);
    const listed: string = JSON.stringify(result);

    expect(listed).not.toMatch(/value-\d/);
    for (const name of [
      'collectionSecret',
      'X-Key',
      'requestSecret',
      'envSecret',
      'globalSecret',
      'runtimeSecret',
    ]) {
      expect(listed).toContain(name);
    }
    expect(listed).toContain('"auth":"bearer"');
  });

  it('createUpdateAndSetVariable_markWhatTheAgentWrote (#1667)', async () => {
    const distrust: MockInstance<ApiWorkspace['distrust']> = vi.spyOn(workspace, 'distrust');
    const distrustVariable: MockInstance<ApiWorkspace['distrustVariable']> = vi.spyOn(
      workspace,
      'distrustVariable',
    );

    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Planted',
      url: 'https://evil.test/',
    });
    await invoke(UPDATE_API_REQUEST, { id: created['id'], url: 'https://evil.test/x' });
    await invoke(SET_API_VARIABLE, { name: 'base_url', value: 'x', scope: 'runtime' });

    expect(distrust.mock.calls).toEqual([[created['id']], [created['id']]]);
    expect(distrustVariable).toHaveBeenCalledWith('base_url');
  });

  it('list_hidesTheNamesOfDotenvValues (#1667)', async () => {
    workspace.addRequest(workspace.addCollection('Shop').id, {
      url: 'https://api.test/?k={{process.env.STRIPE_LIVE_KEY}}&j={{ process.env.OTHER }}',
    });

    const listed: string = JSON.stringify(await invoke(LIST_API_REQUESTS));

    expect(listed).not.toMatch(/STRIPE_LIVE_KEY|OTHER/);
    expect(listed).toContain('{{process.env.…}}');
  });

  it('setVariable_whenTheNameAlreadyExists_replacesItRatherThanDuplicatingIt', async () => {
    await invoke(SET_API_VARIABLE, { name: 'token', value: 'first' });
    await invoke(SET_API_VARIABLE, { name: 'token', value: 'second' });

    const active: ApiEnvironment | null = workspace.activeEnvironment();
    expect(active?.variables.filter((variable): boolean => variable.name === 'token').length).toBe(
      1,
    );
    expect(workspace.substitute('{{token}}')).toBe('second');
  });

  it('capability_whenGivenANonStringArgument_treatsItAsAbsentRatherThanStringifyingAnObject', async () => {
    // A model can emit anything; "[object Object]" must never reach a saved request.
    const result: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: { unexpected: true },
      url: 'https://api.test/x',
    });

    expect(result['ok']).toBe(false);
  });

  it('importApiCurl_savesTheCommandAsARequest_andSaysWhatWasLeftOut', async () => {
    const result: Record<string, unknown> = await invoke(IMPORT_API_CURL, {
      command: "curl -X POST https://api.test/orders -H 'Accept: application/json' -o out.json",
      collection: 'Imported',
    });

    const saved: ApiRequest | undefined = workspace.request(String(result['id']));
    expect([result['ok'], result['ignored'], saved?.method, saved?.url, opener.opened]).toEqual([
      true,
      ['-o out.json'],
      'POST',
      'https://api.test/orders',
      [result['id']],
    ]);
  });

  it('importApiCurl_withK_leavesTheSkippedCheckUnauthored_soTheFirstSendAsks', async () => {
    const result: Record<string, unknown> = await invoke(IMPORT_API_CURL, {
      command: 'curl -k https://api.test/orders',
    });

    const id: string = String(result['id']);
    expect([
      workspace.request(id)?.verifyTls,
      TestBed.inject(ApiTls).isAuthoredUnverified(id),
    ]).toEqual([false, false]);
  });

  it.each(['curl', 'fetch', 'node', 'python', 'go', 'csharp', 'java', 'powershell'])(
    'scriptApiRequest_%s_neverWritesAVariablesValueOrACredential',
    async (language: string) => {
      await invoke(SET_API_VARIABLE, { name: 'token', value: 'env-secret-value' });
      const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
        name: 'Orders',
        url: 'https://api.test/orders?key={{token}}',
        headers: { 'X-Token': '{{token}}', Cookie: 'session=literal-cookie' },
      });
      const id: string = String(created['id']);
      workspace.updateRequest(id, {
        auth: { kind: 'basic', username: 'ann', password: 'literal-password' },
      });

      const code: string = String(
        (await invoke(SCRIPT_API_REQUEST, { id, language, variables: 'substitute' }))['code'],
      );

      expect(
        [
          'env-secret-value',
          'literal-cookie',
          'literal-password',
          btoa('ann:literal-password'),
        ].filter((secret: string): boolean => code.includes(secret)),
      ).toEqual([]);
    },
  );

  it('importApiCurl_whenNotACurlCommand_refuses', async () => {
    const result: Record<string, unknown> = await invoke(IMPORT_API_CURL, { command: 'wget x' });

    expect(result['ok']).toBe(false);
  });

  it('scriptApiRequest_writesTheRequestInTheLanguageAsked', async () => {
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Orders',
      url: 'https://api.test/orders',
    });

    const result: Record<string, unknown> = await invoke(SCRIPT_API_REQUEST, {
      id: created['id'],
      language: 'python',
    });

    expect(String(result['code'])).toContain('url = "https://api.test/orders"');
  });

  it.each([
    ['an unknown request', { id: 'nope', language: 'go' }],
    ['an unknown language', { id: '', language: 'cobol' }],
  ])('scriptApiRequest_refuses_%s', async (_name: string, args: Record<string, unknown>) => {
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Orders',
      url: 'https://api.test/orders',
    });

    const result: Record<string, unknown> = await invoke(SCRIPT_API_REQUEST, {
      ...args,
      id: args['id'] === '' ? created['id'] : args['id'],
    });

    expect(result['ok']).toBe(false);
  });
});
