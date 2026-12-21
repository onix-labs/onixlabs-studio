import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AddHostResult,
  ForgeHostAccount,
  ForgeRepositoryCapabilities,
} from '@shared/api/forge-types';
import {
  HostedRepository,
  HostingDescription,
  HostingOp,
  HostingParams,
  HostingResponse,
} from '@shared/api/hosting-protocol';
import { HostingCredentialStore } from './hosting-credential-store';
import { HostingDescriptor, HostingResolution } from './hosting-descriptor';
import { HostingEndpoint } from './hosting-endpoint';
import { HostingHost } from './hosting-host';
import { asIssueNumber, asRepository, HostingManager } from './hosting-manager';
import { CustomHosts } from './custom-hosts';
import { HostingSettings } from './hosting-settings';

/**
 * A plugin answering from a table, recording what it was asked.
 */
class FakeEndpoint implements HostingEndpoint {
  public running: boolean = false;
  public starts: number = 0;
  public readonly sent: { op: HostingOp; params: unknown }[] = [];

  /**
   * Initializes the fake.
   * @param answers How each operation is answered.
   */
  public constructor(
    private readonly answers: Partial<Record<HostingOp, HostingResponse>>,
    private readonly protocol: string = '1.0',
  ) {}

  /**
   * Starts the fake, whatever sign-in choices it is given.
   * @returns Returns the description.
   */
  public start(): Promise<HostingDescription> {
    this.running = true;
    this.starts++;
    return Promise.resolve({
      protocol: this.protocol,
      capabilities: [
        'pullRequests',
        'issues',
        'ciRuns',
        'ciRerun',
        'ciCancel',
        'accounts',
        'listRepositories',
        'createRepository',
        'setIssueState',
        'commentOnIssue',
      ],
    });
  }

  /**
   * Answers a request.
   * @param op The operation.
   * @param params Its parameters.
   * @returns Returns the answer.
   */
  public request<Op extends HostingOp>(
    op: Op,
    params: HostingParams<Op>,
  ): Promise<HostingResponse<Op>> {
    this.sent.push({ op, params });
    return Promise.resolve(
      (this.answers[op] ?? { id: 1, ok: true, result: [] }) as unknown as HostingResponse<Op>,
    );
  }

  /**
   * Stops the fake.
   */
  public dispose(): void {
    this.running = false;
  }
}

describe('HostingManager', () => {
  let installed: boolean;
  let endpoint: FakeEndpoint;
  let blob: string | null;
  let directory: string;
  let settings: HostingSettings;
  let manager: HostingManager;

  /**
   * Builds the manager over one GitHub-like plugin.
   * @param answers How the plugin answers.
   */
  function build(
    answers: Partial<Record<HostingOp, HostingResponse>> = {},
    protocol: string = '1.0',
    acceptsHosts: boolean = false,
  ): void {
    const base: HostingDescriptor = {
      id: 'onixlabs.github',
      displayName: 'GitHub',
      priority: 100,
      hosts: ['github.com', 'www.github.com'],
      capabilities: [
        'pullRequests',
        'issues',
        'ciRuns',
        'ciRerun',
        'ciCancel',
        'accounts',
        'listRepositories',
        'createRepository',
        'setIssueState',
        'commentOnIssue',
      ],
      authModes: ['cli', 'studio'],
      commandLineTools: ['gh'],
      resolve: (): HostingResolution =>
        installed
          ? { available: true, spec: { command: 'github', args: [] } }
          : { available: false, reason: 'GitHub is not installed.' },
      ...(acceptsHosts ? { customHosts: true } : {}),
    };
    // As the main process wires it: hosts the user added are served beside the declared ones.
    const custom: CustomHosts = new CustomHosts(path.join(directory, 'hosting-hosts.json'));
    const descriptor: () => HostingDescriptor = (): HostingDescriptor =>
      acceptsHosts ? { ...base, hosts: [...base.hosts, ...custom.hostsFor(base.id)] } : base;
    endpoint = new FakeEndpoint(
      {
        describeRepository: {
          id: 1,
          ok: true,
          result: { capabilities: ['pullRequests', 'ciRuns'] },
        },
        ...answers,
      },
      protocol,
    );
    const store: HostingCredentialStore = new HostingCredentialStore({
      load: (): string | null => blob,
      save: (plaintext: string | null): void => {
        blob = plaintext;
      },
    });
    settings = new HostingSettings(path.join(directory, 'hosting.json'));
    const host: HostingHost = new HostingHost({
      descriptors: () => [descriptor()],
      authFor: (pluginId: string) => settings.authFor(pluginId),
      credential: (name: string) => Promise.resolve(store.token(name)),
      createClient: () => endpoint,
    });
    manager = new HostingManager(host, store, settings, custom);
  }

  beforeEach(() => {
    installed = true;
    blob = null;
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hosting-manager-'));
    build();
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  describe('detect', () => {
    it('namesTheRepositoryAndThePluginServingIt', () => {
      expect(manager.detect('git@github.com:onix-labs/studio.git')).toEqual({
        provider: 'GitHub',
        host: 'github.com',
        owner: 'onix-labs',
        name: 'studio',
      });
    });

    it('findsNothing_whenThePluginIsNotInstalled', () => {
      // #820: with GitHub uninstalled there is no forge, so the sections are absent, not broken.
      installed = false;

      expect(manager.detect('https://github.com/onix-labs/studio.git')).toBeNull();
    });

    it('findsNothing_forAHostNoPluginServes', () => {
      expect(manager.detect('https://gitlab.com/a/b.git')).toBeNull();
    });
  });

  describe('describe', () => {
    it('saysWhatTheRepositoryAllows', async () => {
      const described: ForgeRepositoryCapabilities | null = await manager.describe({
        provider: 'GitHub',
        host: 'github.com',
        owner: 'onix-labs',
        name: 'studio',
      });

      expect(described).toEqual({
        provider: 'GitHub',
        capabilities: ['pullRequests', 'ciRuns'],
        closeReasons: [],
      });
    });

    it('refusesAReferenceThatCouldRedirectThePath', async () => {
      expect(await manager.describe({ host: 'github.com', owner: 'a/../b', name: 'c' })).toBeNull();
    });
  });

  describe('issue writes (#890)', () => {
    const REPOSITORY: unknown = { host: 'github.com', owner: 'onix-labs', name: 'studio' };

    beforeEach(() => {
      build({
        describeRepository: {
          id: 1,
          ok: true,
          result: { capabilities: ['issues', 'setIssueState', 'commentOnIssue'] },
        },
      });
    });

    /**
     * Gets what the plugin was asked to do, leaving out the handshake and the repository check.
     * @returns Returns the writes sent.
     */
    function writes(): { op: HostingOp; params: unknown }[] {
      return endpoint.sent.filter(
        (entry: { op: HostingOp }): boolean =>
          entry.op === 'setIssueState' || entry.op === 'commentOnIssue',
      );
    }

    it('setIssueState_closesWithTheReasonGiven', async () => {
      await manager.setIssueState(REPOSITORY, 12, 'closed', 'notPlanned');

      expect(writes()).toEqual([
        {
          op: 'setIssueState',
          params: {
            repository: { host: 'github.com', owner: 'onix-labs', name: 'studio' },
            issue: 12,
            state: 'closed',
            reason: 'notPlanned',
          },
        },
      ]);
    });

    it('setIssueState_reopening_sendsNoReason', async () => {
      await manager.setIssueState(REPOSITORY, 12, 'open', 'completed');

      expect(writes()[0].params).not.toHaveProperty('reason');
    });

    it('setIssueState_refusesAStateItDoesNotKnow_withoutAskingThePlugin', async () => {
      const result: { ok: boolean } = await manager.setIssueState(REPOSITORY, 12, 'deleted', null);

      expect(result.ok).toBe(false);
      expect(writes()).toEqual([]);
    });

    it('setIssueState_dropsAReasonItDoesNotKnow', async () => {
      await manager.setIssueState(REPOSITORY, 12, 'closed', 'because');

      expect(writes()[0].params).not.toHaveProperty('reason');
    });

    it('setIssueState_asADuplicate_namesTheOriginal_toAPluginThatCanCloseAsOne', async () => {
      build(
        {
          describeRepository: {
            id: 1,
            ok: true,
            result: { capabilities: ['issues', 'setIssueState'] },
          },
        },
        '1.3',
      );

      await manager.setIssueState(REPOSITORY, 12, 'closed', 'duplicate', 7);

      expect(writes()[0].params).toMatchObject({ reason: 'duplicate', duplicateOf: 7 });
    });

    it('setIssueState_asADuplicate_refusesAPluginTooOldToCloseAsOne', async () => {
      // The fixture's plugin speaks 1.0, which knows no duplicate reason.
      const result: { ok: boolean } = await manager.setIssueState(
        REPOSITORY,
        12,
        'closed',
        'duplicate',
        7,
      );

      expect(result.ok).toBe(false);
      expect(writes()).toEqual([]);
    });

    it('setIssueState_asADuplicate_refusesNoOriginal_orItself', async () => {
      build({}, '1.3');

      for (const original of [undefined, 0, 'seven', 12]) {
        expect(
          (await manager.setIssueState(REPOSITORY, 12, 'closed', 'duplicate', original)).ok,
        ).toBe(false);
      }
      expect(writes()).toEqual([]);
    });

    it('commentOnIssue_postsTheBody', async () => {
      await manager.commentOnIssue(REPOSITORY, 12, 'Fixed in **#931**.');

      expect(writes()).toEqual([
        {
          op: 'commentOnIssue',
          params: {
            repository: { host: 'github.com', owner: 'onix-labs', name: 'studio' },
            issue: 12,
            body: 'Fixed in **#931**.',
          },
        },
      ]);
    });

    it('commentOnIssue_refusesAnEmptyComment_withoutAskingThePlugin', async () => {
      for (const body of ['', '   ', 42, null]) {
        expect((await manager.commentOnIssue(REPOSITORY, 12, body)).ok).toBe(false);
      }
      expect(writes()).toEqual([]);
    });
  });

  describe('hosts', () => {
    it('listsEachHostThePluginServes_withHowItIsSignedIn', async () => {
      build({
        authStatus: {
          id: 1,
          ok: true,
          result: {
            authenticated: true,
            mode: 'cli',
            identity: { login: 'matthew', name: null },
            detail: "Signed in as matthew using the GitHub CLI's login.",
          },
        },
      });

      const hosts: readonly ForgeHostAccount[] = await manager.hosts();

      // www.github.com is an alias of github.com, so it is not a row of its own.
      expect(hosts).toEqual([
        {
          pluginId: 'onixlabs.github',
          provider: 'GitHub',
          host: 'github.com',
          authModes: ['cli', 'studio'],
          authMode: null,
          status: {
            mode: 'cli',
            authenticated: true,
            hasStoredToken: false,
            identity: { login: 'matthew', name: null },
            detail: "Signed in as matthew using the GitHub CLI's login.",
          },
          custom: false,
          customHosts: false,
        },
      ]);
      expect(endpoint.sent[0]).toEqual({ op: 'authStatus', params: { host: 'github.com' } });
    });

    it('listsNothing_whenNoHostingPluginIsInstalled', async () => {
      // Core names no host: with GitHub uninstalled there is nothing to sign in to.
      installed = false;

      expect(await manager.hosts()).toEqual([]);
    });
  });

  describe('addHost (#1233)', () => {
    /**
     * Gets the host names listed.
     * @returns Returns them.
     */
    async function listed(): Promise<readonly string[]> {
      return (await manager.hosts()).map((account: ForgeHostAccount): string => account.host);
    }

    /**
     * Adds a host, answering why it was refused.
     * @param typed The address typed.
     * @returns Returns the refusal, or null when it was added.
     */
    async function refusal(typed: string): Promise<string | null> {
      const result: AddHostResult = await manager.addHost('onixlabs.github', typed);
      return result.ok ? null : result.reason;
    }

    it('refusesAHost_forAPluginThatDoesNotAcceptThem', async () => {
      expect(await refusal('github.example.com')).toBe('not-accepted');
    });

    it('addsAnEnterpriseHost_listsIt_andRemovesIt', async () => {
      build({}, '1.0', true);

      const added: AddHostResult = await manager.addHost(
        'onixlabs.github',
        'https://GitHub.example.com/',
      );

      expect(added.ok && added.account.host).toBe('github.example.com');
      expect(added.ok && added.account.custom).toBe(true);
      expect(await listed()).toEqual(['github.com', 'github.example.com']);

      expect(manager.removeHost('onixlabs.github', 'github.example.com')).toBe(true);
      expect(await listed()).toEqual(['github.com']);
    });

    it('refusesAnAddress_sayingWhatIsWrongWithIt', async () => {
      // Refused rather than quietly changed into something else (#1320).
      build({}, '1.0', true);

      expect(await refusal('http://github.example.com')).toBe('insecure');
      expect(await refusal('gît.example.com')).toBe('unicode');
      expect(await refusal('git.example.com:0')).toBe('port');
      expect(await refusal('git.example.com:65536')).toBe('port');
      expect(await refusal('not a host')).toBe('not-a-host');
      expect(await refusal('github.com')).toBe('already-listed');
      expect(await listed()).toEqual(['github.com']);
    });

    it('refusesAHost_anotherInstalledPluginServes', async () => {
      build({}, '1.0', true);
      const github: HostingDescriptor = (
        manager as unknown as { host: HostingHost }
      ).host.preferredOrder()[0];
      const other: HostingDescriptor = {
        ...github,
        id: 'example.forgejo',
        displayName: 'Forgejo',
        priority: 50,
        hosts: ['git.example.com'],
      };
      const host: HostingHost = new HostingHost({
        descriptors: () => [github, other],
        authFor: (pluginId: string) => settings.authFor(pluginId),
        credential: () => Promise.resolve(null),
        createClient: () => endpoint,
      });
      const both: HostingManager = new HostingManager(
        host,
        new HostingCredentialStore({ load: () => null, save: () => undefined }),
        settings,
        new CustomHosts(path.join(directory, 'other-hosts.json')),
      );

      expect(await both.addHost('onixlabs.github', 'git.example.com')).toEqual({
        ok: false,
        reason: 'served-elsewhere',
        servedBy: 'Forgejo',
      });
    });

    it('remove_forgetsTheSavedTokenAndSignInChoice_soAddingAgainStartsAfresh', async () => {
      build({}, '1.0', true);
      await manager.addHost('onixlabs.github', 'github.example.com');
      await manager.setToken('onixlabs.github', 'github.example.com', 'ghp_secret');
      await manager.setAuthMode('onixlabs.github', 'github.example.com', 'studio');

      manager.removeHost('onixlabs.github', 'github.example.com');
      const again: AddHostResult = await manager.addHost('onixlabs.github', 'github.example.com');

      expect(blob ?? '').not.toContain('ghp_secret');
      expect(again.ok && again.account.status.hasStoredToken).toBe(false);
      expect(again.ok && again.account.authMode).toBeNull();
    });
  });

  describe('setAuthMode', () => {
    it('recordsTheChoiceForTheHostAndItsAlias_andRestartsThePlugin', async () => {
      await manager.hosts();
      const before: number = endpoint.starts;

      const account: ForgeHostAccount | null = await manager.setAuthMode(
        'onixlabs.github',
        'GitHub.com',
        'studio',
      );

      expect(account?.authMode).toBe('studio');
      expect(settings.authFor('onixlabs.github')).toEqual({
        'github.com': 'studio',
        'www.github.com': 'studio',
      });
      // The choice travels in the handshake, so the plugin is started afresh to receive it.
      expect(endpoint.starts).toBe(before + 1);
    });

    it('returnsToThePluginsDefault_givenNull', async () => {
      await manager.setAuthMode('onixlabs.github', 'github.com', 'cli');

      const account: ForgeHostAccount | null = await manager.setAuthMode(
        'onixlabs.github',
        'github.com',
        null,
      );

      expect(account?.authMode).toBeNull();
      expect(settings.authFor('onixlabs.github')).toEqual({});
    });

    it('refusesAModeThePluginDoesNotOffer_aHostItDoesNotServe_orAPluginNotInstalled', async () => {
      expect(await manager.setAuthMode('onixlabs.github', 'github.com', 'oauth')).toBeNull();
      expect(await manager.setAuthMode('onixlabs.github', 'gitlab.com', 'cli')).toBeNull();
      expect(await manager.setAuthMode('someone.else', 'github.com', 'cli')).toBeNull();
      installed = false;
      expect(await manager.setAuthMode('onixlabs.github', 'github.com', 'cli')).toBeNull();
      expect(settings.authFor('onixlabs.github')).toEqual({});
    });
  });

  describe('accounts and repositories', () => {
    it('askThePluginServingTheHost', async () => {
      build({
        listAccounts: { id: 1, ok: true, result: [{ login: 'matthew', name: null, kind: 'user' }] },
      });

      const accounts: Awaited<ReturnType<HostingManager['accounts']>> =
        await manager.accounts('GitHub.com');
      await manager.repositories('github.com', 'onix-labs');

      expect(accounts).toEqual({
        ok: true,
        value: [{ login: 'matthew', name: null, kind: 'user' }],
      });
      expect(endpoint.sent.map((entry: { op: string; params: unknown }) => entry.params)).toEqual(
        expect.arrayContaining([
          { host: 'github.com' },
          { host: 'github.com', account: 'onix-labs' },
        ]),
      );
    });

    it('refuseAHostNoInstalledPluginServes_andAnAccountThatCouldRedirectThePath', async () => {
      build();

      expect((await manager.accounts('gitlab.com')).ok).toBe(false);
      for (const account of ['', 'a/b', 'a?b', 'a b', 42]) {
        expect((await manager.repositories('github.com', account)).ok).toBe(false);
      }
      expect(endpoint.sent.some((entry: { op: string }) => entry.op === 'listRepositories')).toBe(
        false,
      );
    });

    it('createRepository_asksThePluginServingTheHost_asTheUser', async () => {
      build({
        createRepository: {
          id: 1,
          ok: true,
          result: { name: 'todo' } as unknown as HostedRepository,
        },
      });

      const made: Awaited<ReturnType<HostingManager['createRepository']>> =
        await manager.createRepository('GitHub.com', 'matthew', 'todo', true);

      expect(made).toEqual({ ok: true, value: { name: 'todo' } });
      expect(
        endpoint.sent.find((entry: { op: string }) => entry.op === 'createRepository')?.params,
      ).toEqual({ host: 'github.com', account: 'matthew', name: 'todo', private: true });
    });

    it('createRepository_refusesAHostNoPluginServes_andAnAccountThatCouldRedirectThePath', async () => {
      build();

      expect((await manager.createRepository('gitlab.com', 'matthew', 'todo', false)).ok).toBe(
        false,
      );
      expect((await manager.createRepository('github.com', 'a/b', 'todo', false)).ok).toBe(false);
      expect(endpoint.sent.some((entry: { op: string }) => entry.op === 'createRepository')).toBe(
        false,
      );
    });
  });

  describe('setToken', () => {
    it('storesTheTokenForTheHostAndItsAlias_andABlankOneClearsIt', async () => {
      const stored: ForgeHostAccount | null = await manager.setToken(
        'onixlabs.github',
        'github.com',
        'ghp_pasted',
      );
      expect(stored?.status.hasStoredToken).toBe(true);
      expect(blob).toBe(
        JSON.stringify({ 'github.com': 'ghp_pasted', 'www.github.com': 'ghp_pasted' }),
      );

      await manager.setToken('onixlabs.github', 'github.com', '   ');
      expect(blob).toBeNull();
    });

    it('storesNothing_forAHostThePluginDoesNotServe', async () => {
      expect(await manager.setToken('onixlabs.github', 'evil.example', 'ghp_pasted')).toBeNull();
      expect(blob).toBeNull();
    });
  });
});

describe('the renderer-input checks', () => {
  it('asRepository_acceptsAReference_andRefusesOneThatCouldRedirectThePath', () => {
    expect(asRepository({ host: 'GitHub.com', owner: 'a', name: 'b' })).toEqual({
      host: 'github.com',
      owner: 'a',
      name: 'b',
    });
    for (const owner of ['a/b', 'a\\b', 'a?b', 'a#b', '']) {
      expect(asRepository({ host: 'github.com', owner, name: 'b' })).toBeNull();
    }
    expect(asRepository(null)).toBeNull();
  });

  it('asIssueNumber_turnsAnythingButAPositiveWholeNumberIntoZero', () => {
    expect(asIssueNumber(12)).toBe(12);
    for (const value of [0, -1, 1.5, '12', Number.NaN, null]) {
      expect(asIssueNumber(value)).toBe(0);
    }
  });
});
