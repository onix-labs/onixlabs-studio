import { describe, expect, it } from 'vitest';
import {
  AGENT_PERMISSIONS,
  AgentPermission,
  AgentPosture,
  mergePermissionLevels,
  PermissionLevels,
  permissionOutcome,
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
      (permission: AgentPermission): readonly string[] => [
        ...permission.tools,
        ...permission.deniedAlso,
      ],
    );

    expect(new Set(tools).size).toBe(tools.length);
  });
});

describe('readPosture', () => {
  it('readPosture_whenNotAPosture_isPromptAll', () => {
    expect(readPosture('custom')).toBe('custom');
    expect(readPosture('auto-all')).toBe('auto-all');
    expect(readPosture('auto-edits')).toBe('prompt');
    expect(readPosture('auto_all')).toBe('prompt');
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

describe('runPermissions', () => {
  it('run_underCustomWithTheDefaults_isExactlyAllowEdits', () => {
    const run: RunPermissions = runPermissions('custom', DEFAULTS);

    expect(run).toEqual({ permissionPosture: 'auto-edits', toolPolicies: {} });
  });

  it('run_underCustomWithFileEditsAsk_promptsForEdits', () => {
    const run: RunPermissions = runPermissions('custom', levels({ fileEdits: 'ask' }));

    expect(run).toEqual({ permissionPosture: 'prompt', toolPolicies: {} });
  });

  it('run_whenFileEditsDenied_deniesTheEditToolsAndStudiosOwn', () => {
    const run: RunPermissions = runPermissions('custom', levels({ fileEdits: 'deny' }));

    expect(run.permissionPosture).toBe('prompt');
    expect(run.toolPolicies['Write']).toBe('deny');
    expect(run.toolPolicies['NotebookEdit']).toBe('deny');
    expect(run.toolPolicies['edit_active_document']).toBe('deny');
    expect(run.toolPolicies['create_file']).toBe('deny');
    expect(run.toolPolicies['save_document']).toBe('deny');
    expect(run.toolPolicies['save_run_configurations']).toBe('deny');
    expect(run.toolPolicies['delete_run_configurations']).toBe('deny');
    expect(run.toolPolicies['propose_merge_resolution']).toBe('deny');
  });

  it('run_whenShellDenied_deniesStudiosTerminalAndRunTools', () => {
    const run: RunPermissions = runPermissions('custom', levels({ shell: 'deny' }));

    expect(run.toolPolicies).toMatchObject({
      Bash: 'deny',
      open_terminal: 'deny',
      write_terminal_input: 'deny',
      run_active_document: 'deny',
      run_container: 'deny',
      control_container: 'deny',
      pull_image: 'deny',
      remove_container: 'deny',
      remove_image: 'deny',
      remove_volume: 'deny',
      run_api_collection: 'deny',
      script_api_request: 'deny',
      run_database_query: 'deny',
    });
  });

  it('run_whenShellAllowed_leavesStudiosTerminalAndRunToolsAsking', () => {
    const run: RunPermissions = runPermissions('custom', levels({ shell: 'allow' }));

    expect(run.toolPolicies).toEqual({ Bash: 'allow' });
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

  it('run_whenThePostureIsNotOne_isPromptAll', () => {
    // A corrupt stored value must not send Allowed levels that main would then read under Prompt All.
    const run: RunPermissions = runPermissions(
      'auto_all' as AgentPosture,
      levels({ shell: 'allow' }),
    );

    expect(run).toEqual({ permissionPosture: 'prompt', toolPolicies: {} });
  });

  it('run_whenTheDeniedToolsAreNotAList_ignoresThem', () => {
    // A hand-edited setting must not stop a run from being made.
    const stored: unknown = { mcp__other__tool: true };

    expect(runPermissions('auto-all', DEFAULTS, stored as readonly string[]).toolPolicies).toEqual(
      {},
    );
    expect(runPermissions('auto-all', DEFAULTS, null as unknown as readonly string[])).toEqual({
      permissionPosture: 'auto-all',
      toolPolicies: {},
    });
  });

  it('run_carriesTheToolsDeniedOutright', () => {
    const run: RunPermissions = runPermissions('auto-all', DEFAULTS, ['mcp__other__tool']);

    expect(run.toolPolicies).toEqual({ mcp__other__tool: 'deny' });
  });
});

describe('permissionOutcome', () => {
  it('outcome_whenDenied_refusesUnderEveryPosture', () => {
    const denied: PermissionLevels = levels({ shell: 'deny' });

    expect(permissionOutcome('prompt', denied, 'shell')).toBe('deny');
    expect(permissionOutcome('custom', denied, 'shell')).toBe('deny');
    expect(permissionOutcome('auto-all', denied, 'shell')).toBe('deny');
  });

  it('outcome_underPromptAll_asksEvenWhenAllowed', () => {
    // D4: Prompt All means what it says.
    expect(permissionOutcome('prompt', levels({ shell: 'allow' }), 'shell')).toBe('ask');
    expect(permissionOutcome('prompt', DEFAULTS, 'fileEdits')).toBe('ask');
  });

  it('outcome_underPromptAll_opensAnAllowedPartOfTheSandbox', () => {
    // Ruled on #1162 (#1439): it has no prompt, so Allowed opens it under every posture.
    expect(permissionOutcome('prompt', levels({ dockerSocket: 'allow' }), 'dockerSocket')).toBe(
      'allow',
    );
  });

  it('outcome_underCustom_usesTheLevel', () => {
    const set: PermissionLevels = levels({ shell: 'allow' });

    expect(permissionOutcome('custom', set, 'shell')).toBe('allow');
    expect(permissionOutcome('custom', set, 'webSearch')).toBe('ask');
    expect(permissionOutcome('custom', set, 'fileEdits')).toBe('allow');
  });

  it('outcome_runOutsideAllowed_asksWhileFileEditsIsNotAllowed', () => {
    // The gate honours it only off the wire's Prompt All, which Custom sends unless File Edits is
    // Allowed; the table must not say otherwise.
    const set: PermissionLevels = levels({ fileEdits: 'ask', unsandboxed: 'allow' });

    expect(permissionOutcome('custom', set, 'unsandboxed')).toBe('ask');
    expect(permissionOutcome('custom', levels({ unsandboxed: 'allow' }), 'unsandboxed')).toBe(
      'allow',
    );
  });

  it('outcome_underAllowAll_allowsWhatIsNotDenied', () => {
    expect(permissionOutcome('auto-all', DEFAULTS, 'unsandboxed')).toBe('allow');
  });

  it('outcome_underAllowAll_keepsAnAskedPartOfTheSandboxClosed_whenLeavingItIsDenied', () => {
    expect(permissionOutcome('auto-all', levels({ unsandboxed: 'deny' }), 'localNetwork')).toBe(
      'ask',
    );
    expect(
      permissionOutcome(
        'auto-all',
        levels({ unsandboxed: 'deny', localNetwork: 'allow' }),
        'localNetwork',
      ),
    ).toBe('allow');
  });

  it('outcome_autoAllowSandboxedShell_runsTheShellWithoutAskingEvenUnderPromptAll', () => {
    expect(permissionOutcome('prompt', DEFAULTS, 'shell', { autoAllowSandboxedShell: true })).toBe(
      'allow',
    );
    expect(
      permissionOutcome('prompt', levels({ shell: 'deny' }), 'shell', {
        autoAllowSandboxedShell: true,
      }),
    ).toBe('deny');
  });
});
