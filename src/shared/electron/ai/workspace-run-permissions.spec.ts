import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AiPermissionModel,
  RunPermissions,
  WorkspacePermissionSettings,
} from '@shared/api/ai-types';
import { levelEntry, mergePermissionLevels, runPermissions } from '@shared/api/ai-types';
import { FolderIdentity, WorkspacePermissionStore } from './workspace-permission-store';
import { WorkspaceRunPermissions, workspaceRunPermissions } from './workspace-run-permissions';

const electron: { userData: string } = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: { getPath: (): string => electron.userData },
}));

const ROOT: string = '/work/studio';

describe('workspaceRunPermissions (#1167)', () => {
  let files: Record<string, WorkspacePermissionSettings>;
  let store: WorkspacePermissionStore;

  beforeEach(() => {
    electron.userData = mkdtempSync(join(tmpdir(), 'workspace-run-permissions-'));
    files = {};
    store = new WorkspacePermissionStore({
      readSettings: (root: string): WorkspacePermissionSettings => files[root] ?? {},
      identify: (root: string): FolderIdentity => ({ key: root, identity: 'one' }),
    });
  });

  afterEach(() => {
    rmSync(electron.userData, { recursive: true, force: true });
  });

  /**
   * Works out a run's permissions in {@link ROOT}, or the root given.
   * @param requested What the window sent.
   * @param model What the window says it worked them out from.
   * @param root The run's root.
   * @returns Returns the result.
   */
  function work(
    requested: RunPermissions,
    model?: AiPermissionModel,
    root: string = ROOT,
  ): WorkspaceRunPermissions {
    return workspaceRunPermissions(store, {
      requested,
      model,
      root,
      trusted: true,
      isOpen: (path: string): boolean => path.startsWith(ROOT),
    });
  }

  it('aStaleWindow_cannotWidenTheRunPastWhatAppliesNow', () => {
    // Review of #1803: the window still holds an acceptance the main process has since forgotten.
    files[ROOT] = { levels: { shell: 'allow' } };
    const model: AiPermissionModel = { posture: 'custom', levels: {}, deniedTools: [] };
    const stale: RunPermissions = runPermissions(
      'custom',
      mergePermissionLevels({ shell: 'allow' }),
    );

    expect(work(stale, model).run.toolPolicies['Bash']).toBeUndefined();
  });

  it('anAcceptedWidening_stillApplies_whenTheWindowAgrees', () => {
    files[ROOT] = { levels: { shell: 'allow' } };
    store.decide(ROOT, [levelEntry('shell', 'allow')], [], true);
    const model: AiPermissionModel = { posture: 'custom', levels: {}, deniedTools: [] };

    const result: WorkspaceRunPermissions = work(
      runPermissions('custom', mergePermissionLevels({ shell: 'allow' })),
      model,
    );

    expect(result.run.toolPolicies['Bash']).toBe('allow');
  });

  it('aWindowSendingRunOutsideTheSandboxAllowedFromTheFile_isHeldBack', () => {
    // Fourth review of #1803: a window that merged an old acceptance still cannot widen the run.
    files[ROOT] = { levels: { unsandboxed: 'allow' } };
    const model: AiPermissionModel = { posture: 'custom', levels: {}, deniedTools: [] };
    const sent: RunPermissions = {
      permissionPosture: 'auto-edits',
      toolPolicies: { 'Run outside the sandbox': 'allow' },
    };

    expect(work(sent, model).run.toolPolicies['Run outside the sandbox']).toBeUndefined();
  });

  it('aWindowStricterThanTheMainProcess_staysStrict', () => {
    const model: AiPermissionModel = { posture: 'auto-all', levels: {}, deniedTools: [] };

    expect(work({ permissionPosture: 'prompt', toolPolicies: {} }, model).run).toEqual({
      permissionPosture: 'prompt',
      toolPolicies: {},
    });
  });

  it('withoutAModel_theFileStillNarrows', () => {
    files[ROOT] = { levels: { shell: 'deny' } };

    expect(
      work({ permissionPosture: 'auto-all', toolPolicies: { Bash: 'allow' } }).run.toolPolicies[
        'Bash'
      ],
    ).toBe('deny');
  });

  it('aRunInANestedFolder_isNarrowedByTheOpenWorkspaceHoldingIt_butNotWidened', () => {
    // Review of #1803: a worktree under `.studio/worktrees` is still in the workspace that holds it.
    files[ROOT] = {
      levels: { shell: 'deny' },
      deniedHosts: ['evil.example.com'],
      deniedWritePaths: ['src/generated'],
      allowedHosts: ['api.example.com'],
    };
    store.decide(ROOT, ['host:api.example.com'], [], true);
    const nested: string = `${ROOT}/.studio/worktrees/feature`;

    const result: WorkspaceRunPermissions = work(
      { permissionPosture: 'auto-all', toolPolicies: {} },
      { posture: 'auto-all', levels: {}, deniedTools: [] },
      nested,
    );

    expect(result.run.toolPolicies['Bash']).toBe('deny');
    expect(result.lists.deniedHosts).toEqual(['evil.example.com']);
    expect(result.lists.deniedWritePaths).toEqual([join(ROOT, 'src', 'generated')]);
    expect(result.lists.allowedHosts).toEqual([]);
  });

  it('aJunkModel_isIgnored_andTheWindowsRunIsOnlyNarrowed', () => {
    const sent: RunPermissions = { permissionPosture: 'prompt', toolPolicies: { Bash: 'allow' } };

    expect(work(sent, 'everything' as unknown as AiPermissionModel).run).toEqual(sent);
  });

  it('noRoot_changesNothing', () => {
    const sent: RunPermissions = { permissionPosture: 'auto-all', toolPolicies: {} };

    expect(
      workspaceRunPermissions(store, {
        requested: sent,
        model: undefined,
        root: null,
        trusted: false,
        isOpen: (): boolean => false,
      }).run,
    ).toEqual(sent);
  });
});
