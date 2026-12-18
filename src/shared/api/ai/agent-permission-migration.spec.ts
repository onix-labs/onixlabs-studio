import { describe, expect, it } from 'vitest';
import { MigratedPermissions, migratePermissions } from './agent-permission-migration';
import { mergePermissionLevels, RunPermissions, runPermissions } from './agent-permissions';

/**
 * The four edit tools, each Allowed.
 */
const EDITS_ALLOWED: Readonly<Record<string, string>> = {
  Write: 'allow',
  Edit: 'allow',
  MultiEdit: 'allow',
  NotebookEdit: 'allow',
};

/**
 * Migrates, then turns the result into what a run would carry.
 * @param posture The stored posture.
 * @param policies The stored per-tool policies.
 * @returns Returns what a run carries after the migration.
 */
function runAfter(posture: unknown, policies: unknown): RunPermissions {
  const migrated: MigratedPermissions = migratePermissions({ posture, policies });
  return runPermissions(
    migrated.posture,
    mergePermissionLevels(migrated.levels),
    migrated.deniedTools,
  );
}

describe('migratePermissions', () => {
  it('migrate_allowEdits_becomesCustomWithNothingStored', () => {
    expect(migratePermissions({ posture: 'auto-edits', policies: undefined })).toEqual({
      posture: 'custom',
      levels: {},
      deniedTools: [],
    });
  });

  it('migrate_allowEdits_sendsWhatItSentBefore', () => {
    const policies: Record<string, string> = { Bash: 'allow', WebFetch: 'deny' };

    expect(runAfter('auto-edits', policies)).toEqual({
      permissionPosture: 'auto-edits',
      toolPolicies: policies,
    });
  });

  it('migrate_promptAllWithNoAllow_staysPromptAll', () => {
    expect(migratePermissions({ posture: 'prompt', policies: { WebSearch: 'deny' } })).toEqual({
      posture: 'prompt',
      levels: { webSearch: 'deny' },
      deniedTools: [],
    });
  });

  it('migrate_anUnsetPosture_isPromptAll', () => {
    expect(migratePermissions({ posture: undefined, policies: { Bash: 'allow' } }).posture).toBe(
      'custom',
    );
  });

  it('migrate_promptAllWithABashAllow_movesToCustom_andSendsWhatItSentBefore', () => {
    const policies: Record<string, string> = { Bash: 'allow', 'Run outside the sandbox': 'deny' };

    const migrated: MigratedPermissions = migratePermissions({ posture: 'prompt', policies });

    expect(migrated.posture).toBe('custom');
    expect(migrated.levels.fileEdits).toBe('ask');
    expect(runAfter('prompt', policies)).toEqual({
      permissionPosture: 'prompt',
      toolPolicies: policies,
    });
  });

  it('migrate_promptAllWithEveryEditAllowed_neverReachesAllowEdits', () => {
    // Under Prompt All a document edit was previewed and a run outside the sandbox asked; Custom with
    // File Edits Allowed would send `auto-edits` and do neither.
    const run: RunPermissions = runAfter('prompt', {
      ...EDITS_ALLOWED,
      'Run outside the sandbox': 'allow',
    });

    expect(run.permissionPosture).toBe('prompt');
    expect(run.toolPolicies).toEqual({});
  });

  it('migrate_promptAllWithEveryEditAllowed_keepsFileEditsAndRunOutsideAtAsk', () => {
    const migrated: MigratedPermissions = migratePermissions({
      posture: 'prompt',
      policies: { ...EDITS_ALLOWED, 'Run outside the sandbox': 'allow' },
    });

    expect(migrated.levels.fileEdits).toBe('ask');
    expect(migrated.levels.unsandboxed).toBeUndefined();
  });

  it('migrate_promptAllWithOnlyAnOpenedSandbox_staysPromptAll', () => {
    // An Allowed part of the sandbox still opens under Prompt All, so nothing needs to move.
    const policies: Record<string, string> = { 'Docker socket': 'allow' };

    expect(migratePermissions({ posture: 'prompt', policies }).posture).toBe('prompt');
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
    expect(
      migratePermissions({ posture: 'auto-edits', policies: { Write: 'deny' } }).levels.fileEdits,
    ).toBe('deny');
    expect(
      migratePermissions({ posture: 'auto-all', policies: { Write: 'allow', Edit: 'deny' } }).levels
        .fileEdits,
    ).toBe('deny');
  });

  it('migrate_aHostingWritesDeny_becomesCodeHostWritesDenied', () => {
    expect(
      migratePermissions({ posture: 'prompt', policies: { hosting_create_issue: 'deny' } }).levels
        .codeHostWrites,
    ).toBe('deny');
  });

  it('migrate_aDenyNoPermissionCovers_isKept', () => {
    const migrated: MigratedPermissions = migratePermissions({
      posture: 'auto-all',
      policies: { mcp__other__tool: 'deny', mcp__kept__tool: 'allow' },
      deniedTools: ['earlier_tool'],
    });

    expect([...migrated.deniedTools].sort()).toEqual(['earlier_tool', 'mcp__other__tool']);
    expect(runAfter('auto-all', { mcp__other__tool: 'deny' }).toolPolicies).toEqual({
      mcp__other__tool: 'deny',
    });
  });

  it('migrate_levelsAlreadyStored_mergeAtTheStrictest', () => {
    // A downgrade, a newer Deny under the old build, then an upgrade: the Deny must win.
    const migrated: MigratedPermissions = migratePermissions({
      posture: 'auto-all',
      policies: { Bash: 'deny' },
      levels: { shell: 'allow', webSearch: 'deny' },
    });

    expect(migrated.levels).toEqual({ shell: 'deny', webSearch: 'deny' });
  });

  it('migrate_whenPoliciesAreMalformed_ignoresThem', () => {
    expect(migratePermissions({ posture: 'auto-all', policies: ['Bash'] })).toEqual({
      posture: 'auto-all',
      levels: {},
      deniedTools: [],
    });
    expect(
      migratePermissions({ posture: 'auto-all', policies: { Bash: 'sometimes', '': 'deny' } }),
    ).toEqual({ posture: 'auto-all', levels: {}, deniedTools: [] });
  });
});
