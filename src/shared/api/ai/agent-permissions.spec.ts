import { describe, expect, it } from 'vitest';
import {
  AGENT_PERMISSIONS,
  AgentPermission,
  decidePermission,
  mergePermissionLevels,
  MigratedPermissions,
  migratePermissions,
  PermissionLevels,
  readPosture,
  RunPermissions,
  runPermissions,
} from './agent-permissions';

/**
 * Every permission at its default: File Edits Allowed, the rest Ask.
 */
const DEFAULTS: PermissionLevels = mergePermissionLevels({});

/**
 * Returns the defaults with some levels changed.
 * @param changes The levels to change.
 * @returns Returns the levels.
 */
function levels(changes: Partial<Record<keyof PermissionLevels, string>>): PermissionLevels {
  return mergePermissionLevels(changes);
}

describe('AGENT_PERMISSIONS', () => {
  it('defaults_matchAllowEdits_fileEditsAllowedAndEverythingElseAsk', () => {
    // D1: a fresh install's Custom levels are today's Allow Edits, so pressing Custom changes nothing.
    for (const permission of AGENT_PERMISSIONS) {
      expect(permission.defaultLevel).toBe(permission.id === 'fileEdits' ? 'allow' : 'ask');
    }
  });

  it('names_neverShareATool', () => {
    const tools: string[] = AGENT_PERMISSIONS.flatMap(
      (permission: AgentPermission): readonly string[] => permission.tools,
    );

    expect(new Set(tools).size).toBe(tools.length);
  });
});

describe('readPosture', () => {
  it('readPosture_whenNotAPosture_isPromptAll', () => {
    expect(readPosture('custom')).toBe('custom');
    expect(readPosture('auto-all')).toBe('auto-all');
    expect(readPosture('auto-edits')).toBe('prompt');
    expect(readPosture(undefined)).toBe('prompt');
  });
});

describe('mergePermissionLevels', () => {
  it('merge_whenNothingIsStored_givesEveryDefault', () => {
    expect(DEFAULTS.fileEdits).toBe('allow');
    expect(DEFAULTS.unsandboxed).toBe('ask');
    expect(Object.keys(DEFAULTS).length).toBe(AGENT_PERMISSIONS.length);
  });

  it('merge_whenAWorkspaceSetsALevel_itWinsOverTheGlobalOne', () => {
    const merged: PermissionLevels = mergePermissionLevels(
      { shell: 'allow', webSearch: 'deny' },
      { shell: 'deny' },
    );

    expect(merged.shell).toBe('deny');
    expect(merged.webSearch).toBe('deny');
  });

  it('merge_whenAStoredValueIsNotALevelOrPermission_ignoresIt', () => {
    const merged: PermissionLevels = mergePermissionLevels(
      { shell: 'always', Bash: 'allow', fileEdits: 7 },
      'not a map',
    );

    expect(merged).toEqual(DEFAULTS);
  });
});

describe('decidePermission', () => {
  it('decide_whenDenied_refusesUnderEveryPosture', () => {
    const denied: PermissionLevels = levels({ shell: 'deny' });

    expect(decidePermission('prompt', denied, 'shell')).toBe('deny');
    expect(decidePermission('custom', denied, 'shell')).toBe('deny');
    expect(decidePermission('auto-all', denied, 'shell')).toBe('deny');
  });

  it('decide_underPromptAll_asksEvenWhenAllowed', () => {
    // D4: Prompt All means what it says.
    expect(decidePermission('prompt', levels({ shell: 'allow' }), 'shell')).toBe('ask');
  });

  it('decide_underPromptAll_opensAnAllowedPartOfTheSandbox', () => {
    // Ruled on #1162 (#1439): it has no prompt, so Allowed opens it under every posture.
    expect(decidePermission('prompt', levels({ dockerSocket: 'allow' }), 'dockerSocket')).toBe(
      'allow',
    );
  });

  it('decide_underCustom_usesTheLevel', () => {
    const set: PermissionLevels = levels({ shell: 'allow' });

    expect(decidePermission('custom', set, 'shell')).toBe('allow');
    expect(decidePermission('custom', set, 'webSearch')).toBe('ask');
  });

  it('decide_underAllowAll_allowsWhatIsNotDenied', () => {
    expect(decidePermission('auto-all', DEFAULTS, 'unsandboxed')).toBe('allow');
  });

  it('decide_underAllowAll_keepsAnAskedPartOfTheSandboxClosed_whenLeavingItIsDenied', () => {
    const set: PermissionLevels = levels({ unsandboxed: 'deny' });

    expect(decidePermission('auto-all', set, 'localNetwork')).toBe('ask');
    expect(
      decidePermission(
        'auto-all',
        levels({ unsandboxed: 'deny', localNetwork: 'allow' }),
        'localNetwork',
      ),
    ).toBe('allow');
  });
});

describe('runPermissions', () => {
  it('run_underCustomWithTheDefaults_isExactlyAllowEdits', () => {
    const run: RunPermissions = runPermissions('custom', DEFAULTS);

    expect(run).toEqual({ permissionPosture: 'auto-edits', toolPolicies: {} });
  });

  it('run_underCustomWithFileEditsAsk_promptsForEdits', () => {
    const run: RunPermissions = runPermissions('custom', levels({ fileEdits: 'ask' }));

    expect(run).toEqual({ permissionPosture: 'prompt', toolPolicies: {} });
  });

  it('run_whenFileEditsDenied_deniesEveryEditTool', () => {
    const run: RunPermissions = runPermissions('custom', levels({ fileEdits: 'deny' }));

    expect(run.permissionPosture).toBe('prompt');
    expect(run.toolPolicies).toEqual({
      Write: 'deny',
      Edit: 'deny',
      MultiEdit: 'deny',
      NotebookEdit: 'deny',
    });
  });

  it('run_underCustom_sendsEachLevelUnderItsToolsNames', () => {
    const run: RunPermissions = runPermissions(
      'custom',
      levels({ shell: 'allow', unsandboxed: 'deny', codeHostWrites: 'allow', deleteFiles: 'deny' }),
    );

    expect(run.toolPolicies).toEqual({
      Bash: 'allow',
      'Run outside the sandbox': 'deny',
      'Code-host writes': 'allow',
      delete_path: 'deny',
    });
  });

  it('run_underPromptAll_dropsAllowedButKeepsDeniedAndAnOpenedSandbox', () => {
    const run: RunPermissions = runPermissions(
      'prompt',
      levels({ shell: 'allow', webSearch: 'deny', localNetwork: 'allow' }),
    );

    expect(run).toEqual({
      permissionPosture: 'prompt',
      toolPolicies: { WebSearch: 'deny', 'Local network': 'allow' },
    });
  });

  it('run_underAllowAll_carriesTheLevels', () => {
    const run: RunPermissions = runPermissions('auto-all', levels({ unsandboxed: 'deny' }));

    expect(run).toEqual({
      permissionPosture: 'auto-all',
      toolPolicies: { 'Run outside the sandbox': 'deny' },
    });
  });
});

describe('migratePermissions', () => {
  /**
   * Migrates, then turns the result into what a run would carry, which is what must not change.
   * @param posture The stored posture.
   * @param policies The stored per-tool policies.
   * @returns Returns what a run carries after the migration.
   */
  function runAfter(posture: unknown, policies: unknown): RunPermissions {
    const migrated: MigratedPermissions = migratePermissions(posture, policies);
    return runPermissions(migrated.posture, mergePermissionLevels(migrated.levels));
  }

  it('migrate_allowEdits_becomesCustomWithNothingStored', () => {
    expect(migratePermissions('auto-edits', undefined)).toEqual({ posture: 'custom', levels: {} });
  });

  it('migrate_allowEdits_sendsWhatItSentBefore', () => {
    const policies: Record<string, string> = { Bash: 'allow', WebFetch: 'deny' };

    expect(runAfter('auto-edits', policies)).toEqual({
      permissionPosture: 'auto-edits',
      toolPolicies: policies,
    });
  });

  it('migrate_promptAllWithNoAllow_staysPromptAll', () => {
    expect(migratePermissions('prompt', { WebSearch: 'deny' })).toEqual({
      posture: 'prompt',
      levels: { webSearch: 'deny' },
    });
  });

  it('migrate_anUnsetPosture_isPromptAll', () => {
    expect(migratePermissions(undefined, { Bash: 'allow' }).posture).toBe('custom');
  });

  it('migrate_promptAllWithAnAllow_movesToCustom_andSendsWhatItSentBefore', () => {
    // D4 stops Prompt All honouring an Allow; Custom with the same levels is what this user had.
    const policies: Record<string, string> = { Bash: 'allow', 'Run outside the sandbox': 'deny' };

    const migrated: MigratedPermissions = migratePermissions('prompt', policies);

    expect(migrated.posture).toBe('custom');
    expect(migrated.levels.fileEdits).toBe('ask');
    expect(runAfter('prompt', policies)).toEqual({
      permissionPosture: 'prompt',
      toolPolicies: policies,
    });
  });

  it('migrate_promptAllWithOnlyAnOpenedSandbox_staysPromptAll', () => {
    // An Allowed part of the sandbox still opens under Prompt All, so nothing needs to move.
    const policies: Record<string, string> = { 'Docker socket': 'allow' };

    expect(migratePermissions('prompt', policies).posture).toBe('prompt');
    expect(runAfter('prompt', policies)).toEqual({
      permissionPosture: 'prompt',
      toolPolicies: policies,
    });
  });

  it('migrate_allowAll_staysAllowAll_withItsDenials', () => {
    const policies: Record<string, string> = { WebSearch: 'deny', 'Local network': 'allow' };

    expect(runAfter('auto-all', policies)).toEqual({
      permissionPosture: 'auto-all',
      toolPolicies: policies,
    });
  });

  it('migrate_editToolsThatDisagree_takeTheStrictest', () => {
    expect(migratePermissions('auto-edits', { Write: 'deny' }).levels.fileEdits).toBe('deny');
    expect(migratePermissions('prompt', { Write: 'allow', Edit: 'allow' }).levels.fileEdits).toBe(
      'ask',
    );
    expect(
      migratePermissions('prompt', {
        Write: 'allow',
        Edit: 'allow',
        MultiEdit: 'allow',
        NotebookEdit: 'allow',
      }).levels.fileEdits,
    ).toBeUndefined();
  });

  it('migrate_whenPoliciesAreMalformed_ignoresThem', () => {
    expect(migratePermissions('auto-all', ['Bash'])).toEqual({ posture: 'auto-all', levels: {} });
    expect(migratePermissions('auto-all', { Bash: 'sometimes', '': 'deny' })).toEqual({
      posture: 'auto-all',
      levels: {},
    });
  });
});
