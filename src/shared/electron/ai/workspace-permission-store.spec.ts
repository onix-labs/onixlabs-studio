import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiWorkspacePermissions, WorkspacePermissionSettings } from '@shared/api/ai-types';
import { hostEntry, levelEntry, writePathEntry } from '@shared/api/ai-types';
import {
  readWorkspacePermissions,
  WorkspacePermissionStore,
  WorkspaceRunLists,
} from './workspace-permission-store';

const electron: { userData: string } = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: { getPath: (): string => electron.userData },
}));

const ROOT: string = '/work/studio';

describe('WorkspacePermissionStore', () => {
  let file: WorkspacePermissionSettings;

  beforeEach(() => {
    electron.userData = mkdtempSync(join(tmpdir(), 'workspace-permissions-'));
    file = {};
  });

  afterEach(() => {
    rmSync(electron.userData, { recursive: true, force: true });
  });

  /**
   * Builds a store whose workspaces' files hold whatever {@link file} holds.
   * @returns Returns the store.
   */
  function store(): WorkspacePermissionStore {
    return new WorkspacePermissionStore(() => file);
  }

  it('describe_aCommittedFileThatWidens_appliesNothingUntilAccepted', () => {
    // The bug this guards: a cloned repository letting its agents do more on its own say-so.
    file = { levels: { shell: 'allow' }, allowedHosts: ['example.com'] };

    const described: AiWorkspacePermissions = store().describe(ROOT, true);

    expect(described).toMatchObject({ accepted: [], applying: [], trusted: true });
    expect(store().runLists(ROOT, true).allowedHosts).toEqual([]);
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
    file = { levels: { shell: 'allow' }, allowedWritePaths: ['/opt/shared'] };
    store().decide(ROOT, [levelEntry('shell', 'allow'), writePathEntry('/opt/shared')], [], true);

    const described: AiWorkspacePermissions = store().describe(ROOT, false);

    expect([described.accepted.length, described.applying]).toEqual([2, []]);
    expect(store().runLists(ROOT, false).allowedWritePaths).toEqual([]);
  });

  it('decide_forget_stopsAcceptingSoTheValueWaitsIfItComesBack', () => {
    file = { allowedHosts: ['example.com'] };
    store().decide(ROOT, [hostEntry('example.com')], [], true);

    store().decide(ROOT, [], [hostEntry('example.com')], true);

    expect(store().describe(ROOT, true).applying).toEqual([]);
  });

  it('describe_anAcceptedValueTheFileNoLongerHolds_doesNotApply_butReturnsWithIt', () => {
    // A branch without the value and one with it can be switched between without asking again.
    file = { allowedHosts: ['example.com'] };
    store().decide(ROOT, [hostEntry('example.com')], [], true);

    file = {};
    expect(store().describe(ROOT, true).applying).toEqual([]);
    file = { allowedHosts: ['example.com'] };
    expect(store().describe(ROOT, true).applying).toEqual([hostEntry('example.com')]);
  });

  it('runLists_whatNarrowsAlwaysApplies_evenUntrustedAndUnaccepted', () => {
    file = { deniedHosts: ['evil.example.com'], deniedWritePaths: ['.env', 'src/gen', '/etc'] };

    const lists: WorkspaceRunLists = store().runLists(ROOT, false);

    expect(lists.deniedHosts).toEqual(['evil.example.com']);
    expect(lists.deniedWritePaths).toEqual(['.env', join(ROOT, 'src', 'gen'), '/etc']);
  });

  it('runLists_allowsOnlyAcceptedHostsAndPaths', () => {
    file = {
      allowedHosts: ['a.example.com', 'b.example.com'],
      allowedWritePaths: ['/opt/a', '/opt/b'],
    };
    store().decide(ROOT, [hostEntry('a.example.com'), writePathEntry('/opt/b')], [], true);

    const lists: WorkspaceRunLists = store().runLists(ROOT, true);

    expect([lists.allowedHosts, lists.allowedWritePaths]).toEqual([['a.example.com'], ['/opt/b']]);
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

  it('load_ignoresARelativeRootInTheFile', () => {
    file = { allowedHosts: ['example.com'] };
    writeFileSync(
      join(electron.userData, 'agent-workspace-permissions.json'),
      JSON.stringify({ workspaces: { studio: { accepted: [hostEntry('example.com')] } } }),
    );

    expect(store().describe('studio', true).applying).toEqual([]);
  });

  it('persist_keepsTheAcceptancesInStudiosOwnData', () => {
    file = { allowedHosts: ['example.com'] };

    store().decide(ROOT, [hostEntry('example.com')], [], true);

    expect(
      JSON.parse(readFileSync(join(electron.userData, 'agent-workspace-permissions.json'), 'utf8')),
    ).toEqual({ workspaces: { [ROOT]: { accepted: [hostEntry('example.com')] } } });
  });
});

describe('readWorkspacePermissions', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workspace-permissions-root-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('read_takesThePermissionsFromTheWorkspaceFile_throughTheDefensiveParser', () => {
    mkdirSync(join(root, '.studio'));
    writeFileSync(
      join(root, '.studio', 'workspace.json'),
      JSON.stringify({
        version: 1,
        runConfigurations: [],
        permissions: { levels: { shell: 'allow', bogus: 'allow' }, allowedHosts: ['*'] },
      }),
    );

    expect(readWorkspacePermissions(root)).toEqual({ levels: { shell: 'allow' } });
  });

  it('read_withNoFileOrAnUnreadableOne_isEmpty', () => {
    expect(readWorkspacePermissions(root)).toEqual({});
    mkdirSync(join(root, '.studio'));
    writeFileSync(join(root, '.studio', 'workspace.json'), '{');
    expect(readWorkspacePermissions(root)).toEqual({});
    expect(readWorkspacePermissions('relative')).toEqual({});
  });
});
