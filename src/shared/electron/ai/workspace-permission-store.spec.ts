import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  Stats,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';
import type { AiWorkspacePermissions, WorkspacePermissionSettings } from '@shared/api/ai-types';
import { hostEntry, levelEntry } from '@shared/api/ai-types';
import {
  FolderIdentity,
  folderIdentity,
  readWorkspacePermissions,
  WorkspacePermissionStore,
  WorkspaceRunLists,
} from './workspace-permission-store';
import { MAX_STUDIO_FILE_BYTES } from '../studio/read-studio-file';

const electron: { userData: string } = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: { getPath: (): string => electron.userData },
}));

const ROOT: string = '/work/studio';

const SHARED: string = `${ROOT}/shared`;

describe('WorkspacePermissionStore', () => {
  let file: WorkspacePermissionSettings | undefined;
  let identity: string;
  let existing: Set<string>;
  let clock: number;

  beforeEach(() => {
    electron.userData = mkdtempSync(join(tmpdir(), 'workspace-permissions-'));
    file = {};
    identity = 'folder-1';
    existing = new Set<string>([ROOT]);
    clock = 0;
  });

  afterEach(() => {
    rmSync(electron.userData, { recursive: true, force: true });
  });

  /**
   * Builds a store whose workspaces' files hold whatever {@link file} holds, in a folder identified by
   * {@link identity}.
   * @returns Returns the store.
   */
  function store(): WorkspacePermissionStore {
    return new WorkspacePermissionStore({
      readSettings: (): WorkspacePermissionSettings | undefined => file,
      identify: (root: string): FolderIdentity => ({ key: root, identity }),
      exists: (path: string): boolean => existing.has(path),
      now: (): number => clock,
    });
  }

  /**
   * Reads the lists a run in {@link ROOT} gets.
   * @param trusted Whether the folder is trusted.
   * @returns Returns the lists.
   */
  function lists(trusted: boolean = true): WorkspaceRunLists {
    return store().snapshot(ROOT, trusted).lists;
  }

  it('describe_aCommittedFileThatWidens_appliesNothingUntilAccepted', () => {
    // The bug this guards: a cloned repository letting its agents do more on its own say-so.
    file = { levels: { shell: 'allow' }, allowedHosts: ['example.com'] };

    const described: AiWorkspacePermissions = store().describe(ROOT, true);

    expect(described).toMatchObject({ accepted: [], applying: [], trusted: true, refused: [] });
    expect(lists().allowedHosts).toEqual([]);
  });

  it('decide_acceptsWhatTheFileHolds_andKeepsItAcrossALaunch', () => {
    file = { levels: { shell: 'allow' }, allowedHosts: ['example.com'] };

    store().decide(ROOT, [levelEntry('shell', 'allow'), hostEntry('example.com')], [], true);

    expect(store().describe(ROOT, true).applying).toEqual([
      levelEntry('shell', 'allow'),
      hostEntry('example.com'),
    ]);
    expect(store().describe('/work/other', true).applying).toEqual([]);
  });

  it('decide_neverAcceptsAValueTheFileDoesNotHold', () => {
    // Accepting ahead of the file would let a later commit land on an approval it never had.
    file = { levels: { shell: 'ask' } };
    const accepting: WorkspacePermissionStore = store();

    accepting.decide(ROOT, [levelEntry('shell', 'allow'), hostEntry('example.com')], [], true);
    file = { levels: { shell: 'allow' }, allowedHosts: ['example.com'] };

    expect(store().describe(ROOT, true).applying).toEqual([]);
  });

  it('decide_inAnUntrustedFolder_acceptsNothing', () => {
    file = { levels: { shell: 'allow' } };

    store().decide(ROOT, [levelEntry('shell', 'allow')], [], false);

    expect(store().describe(ROOT, true).accepted).toEqual([]);
  });

  it('describe_inAnUntrustedFolder_appliesNothingAccepted', () => {
    file = { levels: { shell: 'allow' }, allowedHosts: ['example.com'] };
    store().decide(ROOT, [levelEntry('shell', 'allow'), hostEntry('example.com')], [], true);

    const described: AiWorkspacePermissions = store().describe(ROOT, false);

    expect([described.accepted.length, described.applying]).toEqual([2, []]);
    expect(lists(false).allowedHosts).toEqual([]);
  });

  it('decide_forget_stopsAcceptingSoTheValueWaitsIfItComesBack', () => {
    file = { allowedHosts: ['example.com'] };
    store().decide(ROOT, [hostEntry('example.com')], [], true);

    store().decide(ROOT, [], [hostEntry('example.com')], true);

    expect(store().describe(ROOT, true).applying).toEqual([]);
  });

  it('attack_anAgentRemovesAnAcceptedValue_thenWritesItBack_itAsksAgain', () => {
    // Review of #1803: an accepted value that left the file must not come back armed, whoever writes
    // it back (an agent, a later commit, a branch switch).
    file = { levels: { unsandboxed: 'allow' }, allowedHosts: ['example.com'] };
    store().decide(ROOT, [levelEntry('unsandboxed', 'allow'), hostEntry('example.com')], [], true);

    file = {};
    expect(store().describe(ROOT, true).applying).toEqual([]);
    file = { levels: { unsandboxed: 'allow' }, allowedHosts: ['example.com'] };

    expect(store().describe(ROOT, true).applying).toEqual([]);
    expect(lists().allowedHosts).toEqual([]);
  });

  it('attack_aRunReadingTheFileWithoutTheValue_alsoForgetsIt', () => {
    file = { allowedHosts: ['example.com'] };
    store().decide(ROOT, [hostEntry('example.com')], [], true);

    file = {};
    lists();
    file = { allowedHosts: ['example.com'] };

    expect(lists().allowedHosts).toEqual([]);
  });

  it('attack_aDifferentFolderAtTheSamePath_inheritsNothing', () => {
    // Review of #1803: a different repository cloned where an accepted one was.
    file = { allowedHosts: ['example.com'] };
    store().decide(ROOT, [hostEntry('example.com')], [], true);

    identity = 'folder-2';

    expect(store().describe(ROOT, true).applying).toEqual([]);
    identity = 'folder-1';
    expect(store().describe(ROOT, true).applying).toEqual([]);
  });

  it('load_forgetsFoldersThatNoLongerExist', () => {
    file = { allowedHosts: ['example.com'] };
    store().decide(ROOT, [hostEntry('example.com')], [], true);
    existing.clear();
    store().describe('/work/other', true);

    existing.add(ROOT);

    expect(store().describe(ROOT, true).applying).toEqual([]);
  });

  it('attack_aCommittedAllowedWritePath_neverReachesARun_acceptedOrNot', () => {
    // Third review of #1803: the write gate resolves its roots on every write, so an agent could re-point
    // a link under an accepted path between two writes. A workspace allows no write paths at all.
    file = { allowedWritePaths: [SHARED, '/Users/me/.ssh'] };

    const described: AiWorkspacePermissions = store().decide(
      ROOT,
      [`write:${SHARED}`, 'write:/Users/me/.ssh'],
      [],
      true,
    );

    expect([described.accepted, described.applying]).toEqual([[], []]);
    expect(Object.keys(lists())).not.toContain('allowedWritePaths');
  });

  it('attack_anOlderAcceptanceOfRunOutsideTheSandbox_isDropped_andNeverApplies', () => {
    // Fourth review of #1803: only Settings may turn on what reaches outside the sandbox.
    file = { levels: { unsandboxed: 'allow', dockerSocket: 'allow' } };
    writeFileSync(
      join(electron.userData, 'agent-workspace-permissions.json'),
      JSON.stringify({
        workspaces: {
          [ROOT]: { identity, accepted: ['level:unsandboxed:allow', 'level:dockerSocket:allow'] },
        },
      }),
    );

    const described: AiWorkspacePermissions = store().describe(ROOT, true);

    expect([described.accepted, described.applying]).toEqual([[], []]);
    expect(store().decide(ROOT, ['level:unsandboxed:allow'], [], true).accepted).toEqual([]);
  });

  it('attack_anOlderAcceptanceOfAWritePath_neverApplies', () => {
    file = { allowedWritePaths: [SHARED] };
    writeFileSync(
      join(electron.userData, 'agent-workspace-permissions.json'),
      JSON.stringify({ workspaces: { [ROOT]: { identity, accepted: [`write:${SHARED}`] } } }),
    );

    expect(store().describe(ROOT, true).applying).toEqual([]);
  });

  it('transient_aReadThatFails_keepsTheLastGoodRead_andForgetsNothing', () => {
    // Review of #1803: a write in progress is not the values leaving the file.
    file = { allowedHosts: ['example.com'] };
    const kept: WorkspacePermissionStore = store();
    kept.decide(ROOT, [hostEntry('example.com')], [], true);

    file = undefined;
    clock = 30_000;
    const during: AiWorkspacePermissions = kept.describe(ROOT, true);
    file = { allowedHosts: ['example.com'] };

    expect(during.applying).toEqual([hostEntry('example.com')]);
    expect(kept.describe(ROOT, true).applying).toEqual([hostEntry('example.com')]);
  });

  it('transient_aFailureLongerThanAMinute_appliesNothing_butStillForgetsNothing', () => {
    file = { allowedHosts: ['example.com'] };
    const kept: WorkspacePermissionStore = store();
    kept.decide(ROOT, [hostEntry('example.com')], [], true);

    file = undefined;
    clock = 120_000;
    const during: AiWorkspacePermissions = kept.describe(ROOT, true);
    file = { allowedHosts: ['example.com'] };

    expect(during.applying).toEqual([]);
    expect(kept.describe(ROOT, true).applying).toEqual([hostEntry('example.com')]);
  });

  it('transient_nothingIsAcceptedAgainstAFileThatCouldNotBeRead', () => {
    file = undefined;

    expect(store().decide(ROOT, [hostEntry('example.com')], [], true).accepted).toEqual([]);
  });

  it.each(['*.co.uk', '*.amazonaws.com', '*.ngrok-free.app', 'trycloudflare.com'])(
    'decide_refusesToAcceptAWideHost_%s',
    (host: string) => {
      file = { allowedHosts: [host] };

      const described: AiWorkspacePermissions = store().decide(ROOT, [hostEntry(host)], [], true);

      expect([described.refused, described.applying]).toEqual([[hostEntry(host)], []]);
    },
  );

  it('snapshot_whatNarrowsAlwaysApplies_evenUntrustedAndUnaccepted', () => {
    file = { deniedHosts: ['evil.example.com'], deniedWritePaths: ['.env', 'src/gen', '/etc'] };

    const narrowing: WorkspaceRunLists = lists(false);

    expect(narrowing.deniedHosts).toEqual(['evil.example.com']);
    expect(narrowing.deniedWritePaths).toEqual(['.env', join(ROOT, 'src', 'gen'), '/etc']);
  });

  it('snapshot_allowsOnlyAcceptedHosts', () => {
    file = { allowedHosts: ['a.example.com', 'b.example.com'] };
    store().decide(ROOT, [hostEntry('a.example.com')], [], true);

    expect(lists().allowedHosts).toEqual(['a.example.com']);
  });

  it('snapshot_readsTheFileOnce', () => {
    const read: Mock<(root: string) => WorkspacePermissionSettings | undefined> = vi.fn(
      (): WorkspacePermissionSettings | undefined => file,
    );
    const once: WorkspacePermissionStore = new WorkspacePermissionStore({
      readSettings: read,
      identify: (root: string): FolderIdentity => ({ key: root, identity }),
    });

    once.snapshot(ROOT, true);

    expect(read).toHaveBeenCalledTimes(1);
  });

  it('containing_readsTheOpenWorkspacesHoldingANestedRoot_andStopsAtTheFirstThatIsNot', () => {
    const files: Record<string, WorkspacePermissionSettings> = {
      '/work/studio': { deniedHosts: ['evil.example.com'], allowedHosts: ['a.example.com'] },
      '/work': { deniedHosts: ['never.example.com'] },
    };
    const nested: WorkspacePermissionStore = new WorkspacePermissionStore({
      readSettings: (root: string): WorkspacePermissionSettings => files[root] ?? {},
      identify: (root: string): FolderIdentity => ({ key: root, identity }),
    });

    const found: readonly WorkspacePermissionSettings[] = nested.containing(
      '/work/studio/.studio/worktrees/feature',
      (path: string): boolean => path.startsWith('/work/studio'),
    );

    expect(found.map((settings: WorkspacePermissionSettings) => settings.deniedHosts)).toEqual([
      ['evil.example.com'],
    ]);
  });

  it('decide_junkInTheRequest_isIgnored', () => {
    file = { allowedHosts: ['example.com'] };

    store().decide(ROOT, 'host:example.com', { forget: true }, true);

    expect(store().describe(ROOT, true).accepted).toEqual([]);
  });

  it('load_aCorruptFile_forgetsAndAcceptsNothing', () => {
    file = { allowedHosts: ['example.com'] };
    writeFileSync(join(electron.userData, 'agent-workspace-permissions.json'), '{not json');

    expect(store().describe(ROOT, true).applying).toEqual([]);
  });

  it('load_ignoresARelativeKeyOrOneWithoutAnIdentity', () => {
    file = { allowedHosts: ['example.com'] };
    existing.add('studio');
    writeFileSync(
      join(electron.userData, 'agent-workspace-permissions.json'),
      JSON.stringify({
        workspaces: {
          studio: { identity, accepted: [hostEntry('example.com')] },
          [ROOT]: { accepted: [hostEntry('example.com')] },
        },
      }),
    );

    expect(store().describe('studio', true).applying).toEqual([]);
    expect(store().describe(ROOT, true).applying).toEqual([]);
  });

  it('persist_keepsTheAcceptancesInStudiosOwnData_withTheFoldersIdentity', () => {
    file = { allowedHosts: ['example.com'] };

    store().decide(ROOT, [hostEntry('example.com')], [], true);

    expect(
      JSON.parse(readFileSync(join(electron.userData, 'agent-workspace-permissions.json'), 'utf8')),
    ).toEqual({ workspaces: { [ROOT]: { identity, accepted: [hostEntry('example.com')] } } });
  });
});

describe('readWorkspacePermissions', () => {
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'workspace-permissions-root-')));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /**
   * Writes a workspace file into a folder.
   * @param folder The folder to hold `workspace.json`.
   * @param permissions The `permissions` value, or raw text.
   */
  function writeFile(folder: string, permissions: unknown): void {
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'workspace.json'),
      typeof permissions === 'string'
        ? permissions
        : JSON.stringify({ version: 1, runConfigurations: [], permissions }),
    );
  }

  it('read_takesThePermissionsFromTheWorkspaceFile_throughTheDefensiveParser', () => {
    writeFile(join(root, '.studio'), {
      levels: { shell: 'allow', bogus: 'allow' },
      allowedHosts: ['*'],
    });

    expect(readWorkspacePermissions(root)).toEqual({ levels: { shell: 'allow' } });
  });

  it('read_withNoFile_isEmpty_andOneThatCannotBeParsedJustNow_isUndefined', () => {
    expect(readWorkspacePermissions(root)).toEqual({});
    writeFile(join(root, '.studio'), '{');
    expect(readWorkspacePermissions(root)).toBeUndefined();
    expect(readWorkspacePermissions('relative')).toEqual({});
  });

  it('attack_aWorkspaceFileThatIsALink_isNotFollowed', () => {
    const elsewhere: string = join(root, 'elsewhere');
    writeFile(elsewhere, { levels: { shell: 'deny' } });
    mkdirSync(join(root, '.studio'));
    symlinkSync(join(elsewhere, 'workspace.json'), join(root, '.studio', 'workspace.json'));

    expect(readWorkspacePermissions(root)).toEqual({});
  });

  it('attack_aStudioFolderThatIsALink_isNotFollowed', () => {
    const elsewhere: string = join(root, 'elsewhere');
    writeFile(elsewhere, { levels: { shell: 'deny' } });
    symlinkSync(elsewhere, join(root, '.studio'));

    expect(readWorkspacePermissions(root)).toEqual({});
  });

  it('attack_anOversizedFile_isNotRead', () => {
    const padding: string = ' '.repeat(MAX_STUDIO_FILE_BYTES);
    writeFile(
      join(root, '.studio'),
      `{"version":1,"runConfigurations":[],"permissions":{"levels":{"shell":"deny"}}}${padding}`,
    );

    expect(readWorkspacePermissions(root)).toEqual({});
  });

  it('attack_prototypeKeysInTheLevels_meanNothing', () => {
    writeFile(
      join(root, '.studio'),
      '{"permissions":{"levels":{"__proto__":{"shell":"allow"},"constructor":{"shell":"allow"}}}}',
    );

    expect(readWorkspacePermissions(root)).toEqual({});
  });
});

describe('folderIdentity', () => {
  let parent: string;

  beforeEach(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'workspace-identity-')));
  });

  afterEach(() => {
    rmSync(parent, { recursive: true, force: true });
  });

  it('identity_ofACheckoutWithAnotherOriginAtTheSamePath_differs', () => {
    const folder: string = join(parent, 'repo');
    mkdirSync(join(folder, '.git'), { recursive: true });
    writeFileSync(
      join(folder, '.git', 'config'),
      '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/acme/one.git\n',
    );
    const first: FolderIdentity | undefined = folderIdentity(folder);
    writeFileSync(
      join(folder, '.git', 'config'),
      '[remote "origin"]\n\turl = https://github.com/evil/two.git\n',
    );

    const second: FolderIdentity | undefined = folderIdentity(folder);

    expect(first?.key).toBe(folder);
    expect(first?.identity).toContain('acme/one');
    expect(second?.identity).not.toBe(first?.identity);
  });

  it('identity_ofAFolderMadeAgainAtTheSamePath_differs', async () => {
    const folder: string = join(parent, 'again');
    mkdirSync(folder);
    const first: FolderIdentity | undefined = folderIdentity(folder);
    rmSync(folder, { recursive: true });
    await new Promise<void>((resolve: () => void): void => void setTimeout(resolve, 20));
    mkdirSync(join(parent, 'spacer'));
    mkdirSync(folder);

    expect(folderIdentity(folder)?.identity).not.toBe(first?.identity);
  });

  it('identity_onAFileSystemWithoutInodes_isNothing (FAT, exFAT, network shares)', () => {
    const folder: string = join(parent, 'fat');
    mkdirSync(folder);

    expect(
      folderIdentity(folder, (path: string): Stats => ({ ...lstatSync(path), ino: 0 })),
    ).toBeUndefined();
  });

  it('identity_isTheRealPath_andNothingForAFolderThatIsGone', () => {
    const folder: string = join(parent, 'real');
    mkdirSync(folder);
    symlinkSync(folder, join(parent, 'link'));

    expect(folderIdentity(join(parent, 'link'))?.key).toBe(folder);
    expect(folderIdentity(join(parent, 'gone'))).toBeUndefined();
  });
});
