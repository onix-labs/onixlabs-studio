import { describe, expect, it } from 'vitest';
import {
  auditSource,
  type CommandApproval,
  commandReach,
  decideCommand,
  decideCommandApproval,
  decideFileChange,
  decidePermissions,
  decideUnsandboxed,
  NETWORK_REQUEST_DETAIL,
  type PermissionsApproval,
  policyFor,
  RUN_UNSANDBOXED,
  SANDBOX_RETRY_REASON,
  unsandboxedAllowed,
  withholdsBuiltInTools,
  withSandboxGuidance,
} from './policy';
import type { TurnRequest } from './protocol';

/**
 * Builds a turn, as Studio sends one, with overrides.
 * @param overrides The fields to change.
 * @returns Returns the turn.
 */
function turn(overrides: Partial<TurnRequest> = {}): TurnRequest {
  return {
    requestId: 'run-1',
    prompt: 'hello',
    workspaceRoot: '/ws',
    model: 'gpt-5.6-terra',
    agentSessionId: 'agent-1',
    effort: null,
    mode: 'agent',
    surface: 'workspace',
    allowedWritePaths: [],
    deniedWritePaths: [],
    allowedNetworkLocations: [],
    deniedNetworkLocations: [],
    tokenCap: 0,
    resumeSessionId: null,
    forkSession: false,
    resumeSessionAt: null,
    permissionPosture: 'prompt',
    toolPolicies: {},
    images: [],
    contextPaths: [],
    remoteControl: 'off',
    agentShell: null,
    owningTabId: null,
    providerSettings: {},
    ...overrides,
  };
}

describe('policyFor', () => {
  it('anAgentTurn_writesInsideTheWorkspaceAndAllowedPaths_andAsksBeforeEverythingElse', () => {
    expect(policyFor(turn({ allowedWritePaths: ['/extra'] }))).toEqual({
      sandbox: 'workspace-write',
      writableRoots: ['/ws', '/extra'],
      networkAccess: true,
      approvalPolicy: 'untrusted',
      webSearch: 'default',
    });
  });

  it('everyPosture_routesEveryApprovalHere_soAllowAllCanLeaveTheSandboxAndADenyStillHolds', () => {
    // #1169: under `never` Codex neither asked to leave its sandbox nor let a Denied shell stop a
    // command, so Allow All meant something different from the Claude harness's.
    for (const posture of ['prompt', 'auto-edits', 'auto-all'] as const) {
      expect(policyFor(turn({ permissionPosture: posture })).approvalPolicy).toBe('untrusted');
    }
  });

  it('aChatTurn_isReadOnly', () => {
    expect(policyFor(turn({ mode: 'chat' }))).toMatchObject({
      sandbox: 'read-only',
      writableRoots: [],
      approvalPolicy: 'untrusted',
      webSearch: 'disabled',
    });
  });

  it('aConfinedTurn_isReadOnlyAndOffTheNetwork', () => {
    // #965: a tool view's agent, or a terminal's. Codex cannot drop its shell, so the shell is left
    // with nothing it can take anywhere.
    for (const confined of [
      turn({ builtInTools: 'none', surface: 'containers' }),
      turn({ surface: 'terminal' }),
    ]) {
      expect(withholdsBuiltInTools(confined)).toBe(true);
      expect(policyFor(confined)).toEqual({
        sandbox: 'read-only',
        writableRoots: [],
        networkAccess: false,
        approvalPolicy: 'untrusted',
        webSearch: 'disabled',
      });
    }
    expect(withholdsBuiltInTools(turn())).toBe(false);
  });

  it('anAllowListOfHosts_failsClosed_sinceCodexHasOneNetworkSwitch', () => {
    expect(policyFor(turn({ allowedNetworkLocations: ['api.example'] })).networkAccess).toBe(false);
    expect(policyFor(turn({ deniedNetworkLocations: ['evil.example'] })).networkAccess).toBe(true);
  });

  it('theTrustedHosts_onlyWiden_soTheyNeverTurnTheNetworkOff', () => {
    // #1161: the development hosts and the hosts allowed always arrive apart from the user's own list.
    expect(
      policyFor(turn({ trustedNetworkLocations: ['github.com', 'registry.npmjs.org'] }))
        .networkAccess,
    ).toBe(true);
  });

  it('aDeniedWebSearch_switchesTheToolOff', () => {
    expect(policyFor(turn({ toolPolicies: { WebSearch: 'deny' } })).webSearch).toBe('disabled');
  });

  it('noWorkspace_leavesNoRootsToName', () => {
    expect(policyFor(turn({ workspaceRoot: null })).writableRoots).toEqual([]);
  });
});

describe('decideCommand', () => {
  it('asksUnderThePromptPosture', () => {
    expect(decideCommand(turn())).toEqual({ kind: 'ask', tool: 'Bash' });
    expect(decideCommand(turn({ permissionPosture: 'auto-edits' }))).toEqual({
      kind: 'ask',
      tool: 'Bash',
    });
  });

  it('followsThePerToolPolicy_beforeThePosture', () => {
    expect(decideCommand(turn({ toolPolicies: { Bash: 'allow' } }))).toEqual({
      kind: 'accept',
      source: 'policy',
    });
    expect(
      decideCommand(turn({ toolPolicies: { Bash: 'deny' }, permissionPosture: 'auto-all' })),
    ).toMatchObject({ kind: 'decline' });
    expect(decideCommand(turn({ permissionPosture: 'auto-all' }))).toEqual({
      kind: 'accept',
      source: 'posture',
    });
  });

  it('refusesOutright_whenTheTurnMayNotAct', () => {
    expect(decideCommand(turn({ mode: 'chat' }))).toMatchObject({ kind: 'decline' });
    expect(decideCommand(turn({ surface: 'terminal', toolPolicies: { Bash: 'allow' } }))).toEqual({
      kind: 'decline',
      reason: 'This agent can only use the terminal.',
    });
    expect(
      decideCommand(
        turn({ builtInTools: 'none', surface: 'plugins', permissionPosture: 'auto-all' }),
      ),
    ).toMatchObject({ kind: 'decline' });
  });
});

describe('decideFileChange', () => {
  it('asksUnderThePromptPosture_andAcceptsUnderAutoEdits', () => {
    expect(decideFileChange(turn())).toEqual({ kind: 'ask', tool: 'Edit' });
    expect(decideFileChange(turn({ permissionPosture: 'auto-edits' }))).toEqual({
      kind: 'accept',
      source: 'posture',
    });
    expect(decideFileChange(turn({ permissionPosture: 'auto-all' }))).toEqual({
      kind: 'accept',
      source: 'posture',
    });
  });

  it('aDenyOnAnyFileTool_refuses_andAnAllowOnAllOfThem_accepts', () => {
    expect(
      decideFileChange(
        turn({ toolPolicies: { Write: 'allow', Edit: 'allow', MultiEdit: 'deny' } }),
      ),
    ).toEqual({
      kind: 'decline',
      reason: 'Blocked: the MultiEdit tool is set to Deny in your agent settings.',
    });
    expect(decideFileChange(turn({ toolPolicies: { Write: 'allow', Edit: 'allow' } }))).toEqual({
      kind: 'ask',
      tool: 'Edit',
    });
    expect(
      decideFileChange(
        turn({ toolPolicies: { Write: 'allow', Edit: 'allow', MultiEdit: 'allow' } }),
      ),
    ).toEqual({ kind: 'accept', source: 'policy' });
  });

  it('refusesOutright_whenTheTurnMayNotAct', () => {
    expect(decideFileChange(turn({ mode: 'chat', permissionPosture: 'auto-all' }))).toMatchObject({
      kind: 'decline',
    });
  });
});

describe('commandReach', () => {
  it('anOrdinaryCommand_runsInsideTheSandbox', () => {
    expect(commandReach({ command: 'npm test' })).toBe('sandboxed');
    expect(commandReach({ command: 'npm test', reason: null, approvalId: null })).toBe('sandboxed');
    expect(commandReach({ command: 'npm test', reason: '   ' })).toBe('sandboxed');
  });

  it('aRetryAfterTheSandboxStoppedIt_isReadEveryWayCodexMarksOne', () => {
    // The bundled Codex marks it by its reason; a later one by its approval id; a managed-network
    // prompt by the host it was stopped at.
    expect(commandReach({ command: 'npm i', reason: SANDBOX_RETRY_REASON })).toBe('retry');
    expect(commandReach({ command: 'npm i', approvalId: 'sandbox-retry:1f2e' })).toBe('retry');
    expect(
      commandReach({
        command: 'npm i',
        networkApprovalContext: { host: 'registry.npmjs.org', protocol: 'https' },
      }),
    ).toBe('retry');
  });

  it('aCommandAskingToLeaveFromTheStart_carriesItsJustification', () => {
    expect(
      commandReach({ command: 'npx ng build', reason: 'ng build crashes in the sandbox' }),
    ).toBe('escalated');
    expect(
      commandReach({ command: 'curl x', additionalPermissions: { network: { enabled: true } } }),
    ).toBe('escalated');
  });

  it('theUsersOwnCodexRuleAskingForApproval_leavesTheSandboxAsItWas', () => {
    expect(
      commandReach({ command: 'rm -rf x', reason: '`rm -rf x` requires approval by policy' }),
    ).toBe('sandboxed');
    expect(
      commandReach({ command: 'make deploy', reason: '`make deploy` requires approval: it ships' }),
    ).toBe('sandboxed');
  });

  it('anOtherApprovalId_isNotARetry', () => {
    // A human-only prompt or a subcommand callback carries an id of its own.
    expect(commandReach({ command: 'ls', approvalId: '6b1d6c2a-0000' })).toBe('sandboxed');
  });
});

describe('unsandboxedAllowed', () => {
  it('promptAllAlwaysAsks_allowAllAlwaysGrants_andCustomFollowsTheLevel', () => {
    expect(unsandboxedAllowed('allow', 'prompt')).toBe(false);
    expect(unsandboxedAllowed('ask', 'auto-all')).toBe(true);
    expect(unsandboxedAllowed('allow', 'auto-edits')).toBe(true);
    expect(unsandboxedAllowed('ask', 'auto-edits')).toBe(false);
  });
});

describe('decideUnsandboxed', () => {
  it('ask_putsItToTheUserOnTheCardForARunOutsideTheSandbox', () => {
    expect(decideUnsandboxed(turn(), true)).toEqual({ kind: 'ask', tool: RUN_UNSANDBOXED });
    // D4: Prompt All asks even for a permission set to Allowed.
    expect(decideUnsandboxed(turn({ toolPolicies: { [RUN_UNSANDBOXED]: 'allow' } }), true)).toEqual(
      { kind: 'ask', tool: RUN_UNSANDBOXED },
    );
  });

  it('allowed_grantsItOutsidePromptAll_andAllowAllGrantsIt', () => {
    expect(
      decideUnsandboxed(
        turn({ permissionPosture: 'auto-edits', toolPolicies: { [RUN_UNSANDBOXED]: 'allow' } }),
        true,
      ),
    ).toEqual({ kind: 'accept', source: 'policy' });
    expect(decideUnsandboxed(turn({ permissionPosture: 'auto-all' }), true)).toEqual({
      kind: 'accept',
      source: 'posture',
    });
  });

  it('denied_declines_evenUnderAllowAll', () => {
    expect(
      decideUnsandboxed(
        turn({ permissionPosture: 'auto-all', toolPolicies: { [RUN_UNSANDBOXED]: 'deny' } }),
        true,
      ),
    ).toEqual({
      kind: 'decline',
      reason: 'Blocked: Run outside the sandbox is set to Deny in your agent settings.',
    });
  });

  it('nothingGrantedToTheShell_coversIt', () => {
    expect(decideUnsandboxed(turn({ toolPolicies: { Bash: 'allow' } }), true)).toEqual({
      kind: 'ask',
      tool: RUN_UNSANDBOXED,
    });
  });

  it('aDeniedShell_orATurnThatMayNotAct_declines', () => {
    expect(
      decideUnsandboxed(
        turn({ permissionPosture: 'auto-all', toolPolicies: { Bash: 'deny' } }),
        true,
      ),
    ).toMatchObject({ kind: 'decline' });
    expect(
      decideUnsandboxed(turn({ mode: 'chat', permissionPosture: 'auto-all' }), true),
    ).toMatchObject({ kind: 'decline' });
  });

  it('aStudioThatCannotDrawTheCard_isNotAsked', () => {
    // An older Studio would draw an ordinary tool card and offer to allow it always.
    expect(decideUnsandboxed(turn(), false)).toMatchObject({ kind: 'decline' });
    expect(decideUnsandboxed(turn({ permissionPosture: 'auto-all' }), false)).toEqual({
      kind: 'accept',
      source: 'posture',
    });
  });
});

describe('decideCommandApproval', () => {
  it('aSandboxedCommand_isDecidedAsTheShell', () => {
    expect(decideCommandApproval(turn(), { command: 'npm test' }, false, true)).toEqual({
      decision: { kind: 'ask', tool: 'Bash' },
      detail: 'npm test',
      outside: false,
      excluded: false,
    });
  });

  it('aRetryWithoutTheSandbox_isARunOutsideIt_andShowsTheWholeCommand', () => {
    const long: string = `npm install ${'some-package '.repeat(20)}`.trim();
    const approval: CommandApproval = decideCommandApproval(
      turn({ toolPolicies: { Bash: 'allow' } }),
      { command: long, reason: SANDBOX_RETRY_REASON },
      true,
      true,
    );
    expect(approval).toEqual({
      decision: { kind: 'ask', tool: RUN_UNSANDBOXED },
      detail: long,
      outside: true,
      excluded: false,
    });
  });

  it('aRunOutsideTheSandbox_followsItsOwnLevel', () => {
    const escalated: Record<string, unknown> = { command: 'make', reason: 'it needs the keychain' };
    expect(
      decideCommandApproval(
        turn({ toolPolicies: { [RUN_UNSANDBOXED]: 'deny' } }),
        escalated,
        false,
        true,
      ).decision,
    ).toMatchObject({ kind: 'decline' });
    expect(
      decideCommandApproval(turn({ permissionPosture: 'auto-all' }), escalated, false, true)
        .decision,
    ).toEqual({ kind: 'accept', source: 'posture' });
  });

  it('anExcludedCommandAskingToLeave_isDecidedAsTheShell_notTheCard', () => {
    // #1163: the exclusion is the user's standing yes to running it outside; it still asks as any
    // command does.
    const escalated: Record<string, unknown> = { command: 'npx ng build', reason: 'crashes' };
    expect(
      decideCommandApproval(turn({ excludedCommands: ['npx ng:*'] }), escalated, false, true),
    ).toEqual({
      decision: { kind: 'ask', tool: 'Bash' },
      detail: 'npx ng build',
      outside: true,
      excluded: true,
    });
    expect(
      decideCommandApproval(
        turn({ excludedCommands: ['npx ng:*'], toolPolicies: { Bash: 'allow' } }),
        escalated,
        false,
        true,
      ).decision,
    ).toEqual({ kind: 'accept', source: 'excluded' });
  });

  it('anExcludedCommandsRetry_isNotAskedAboutTwice', () => {
    const excluded: TurnRequest = turn({ excludedCommands: ['npx ng:*'] });
    const retry: Record<string, unknown> = { command: 'npx ng test', reason: SANDBOX_RETRY_REASON };
    expect(decideCommandApproval(excluded, retry, true, true).decision).toEqual({
      kind: 'accept',
      source: 'excluded',
    });
    expect(decideCommandApproval(excluded, retry, false, true).decision).toEqual({
      kind: 'ask',
      tool: 'Bash',
    });
  });

  it('anExcludedCommand_staysUnderADeniedShell_andAReadOnlyTurn', () => {
    const retry: Record<string, unknown> = { command: 'npx ng test', reason: SANDBOX_RETRY_REASON };
    expect(
      decideCommandApproval(
        turn({ excludedCommands: ['npx ng:*'], toolPolicies: { Bash: 'deny' } }),
        retry,
        false,
        true,
      ).decision,
    ).toMatchObject({ kind: 'decline' });
    expect(
      decideCommandApproval(
        turn({ excludedCommands: ['npx ng:*'], mode: 'chat' }),
        retry,
        true,
        true,
      ).decision,
    ).toMatchObject({ kind: 'decline' });
  });

  it('aCommandNotExcluded_isNotCoveredByAnotherCommandsExclusion', () => {
    expect(
      decideCommandApproval(
        turn({ excludedCommands: ['npx ng:*'] }),
        { command: 'npx ngrok http 80', reason: SANDBOX_RETRY_REASON },
        true,
        true,
      ).decision,
    ).toEqual({ kind: 'ask', tool: RUN_UNSANDBOXED });
  });
});

describe('decidePermissions', () => {
  it('moreNetwork_isARunOutsideTheSandbox_andTheCardSaysCodexCannotLimitItToOneHost', () => {
    const closed: TurnRequest = turn({ allowedNetworkLocations: ['api.example'] });
    const approval: PermissionsApproval = decidePermissions(
      closed,
      policyFor(closed),
      { permissions: { network: { enabled: true } }, reason: 'npm install' },
      true,
    );
    expect(approval).toEqual({
      decision: { kind: 'ask', tool: RUN_UNSANDBOXED },
      detail: NETWORK_REQUEST_DETAIL,
      grant: { network: { enabled: true } },
    });
    expect(approval.detail).toContain('cannot limit that to one host');
  });

  it('moreNetwork_followsTheLevelAndThePosture', () => {
    const network: Record<string, unknown> = { permissions: { network: { enabled: true } } };
    const denied: TurnRequest = turn({
      allowedNetworkLocations: ['api.example'],
      toolPolicies: { [RUN_UNSANDBOXED]: 'deny' },
      permissionPosture: 'auto-all',
    });
    expect(decidePermissions(denied, policyFor(denied), network, true).decision).toMatchObject({
      kind: 'decline',
    });
    const relaxed: TurnRequest = turn({
      allowedNetworkLocations: ['api.example'],
      permissionPosture: 'auto-all',
    });
    expect(decidePermissions(relaxed, policyFor(relaxed), network, true).decision).toEqual({
      kind: 'accept',
      source: 'posture',
    });
  });

  it('moreNetwork_whenTheTurnAlreadyHasIt_widensNothing_soIsNotAsked', () => {
    const network: Record<string, unknown> = { permissions: { network: { enabled: true } } };
    expect(decidePermissions(turn(), policyFor(turn()), network, true).decision).toEqual({
      kind: 'accept',
      source: 'policy',
    });
  });

  it('neverWidensTheWriteArea', () => {
    const relaxed: TurnRequest = turn({
      permissionPosture: 'auto-all',
      allowedNetworkLocations: ['a.example'],
    });
    const writes: PermissionsApproval = decidePermissions(
      relaxed,
      policyFor(relaxed),
      { permissions: { fileSystem: { write: ['/etc'] } } },
      true,
    );
    expect(writes.decision).toMatchObject({ kind: 'decline' });
    expect(writes.grant).toEqual({});
    // Asked for both, only the network is granted.
    expect(
      decidePermissions(
        relaxed,
        policyFor(relaxed),
        { permissions: { network: { enabled: true }, fileSystem: { write: ['/etc'] } } },
        true,
      ).grant,
    ).toEqual({ network: { enabled: true } });
  });

  it('aTurnThatMayNotAct_declines', () => {
    const confined: TurnRequest = turn({ surface: 'terminal', permissionPosture: 'auto-all' });
    expect(
      decidePermissions(
        confined,
        policyFor(confined),
        { permissions: { network: { enabled: true } } },
        true,
      ).decision,
    ).toMatchObject({ kind: 'decline' });
  });
});

describe('withSandboxGuidance', () => {
  it('namesTheExcludedCommands_andHowToRunThem', () => {
    const guided: string = withSandboxGuidance(
      'Studio says.',
      turn({ excludedCommands: ['npx ng:*', 'dotnet:*'] }),
    );
    expect(guided.startsWith('Studio says.\n\n')).toBe(true);
    expect(guided).toContain('npx ng:*, dotnet:*');
    expect(guided).toContain('"require_escalated"');
  });

  it('changesNothing_withoutExcludedCommands_orForAnAgentWithoutTheShell', () => {
    expect(withSandboxGuidance('Studio says.', turn())).toBe('Studio says.');
    expect(
      withSandboxGuidance('Studio says.', turn({ excludedCommands: ['make'], mode: 'chat' })),
    ).toBe('Studio says.');
    expect(
      withSandboxGuidance(
        'Studio says.',
        turn({ excludedCommands: ['make'], surface: 'terminal' }),
      ),
    ).toBe('Studio says.');
    expect(withSandboxGuidance('', turn({ excludedCommands: ['make'] }))).toContain('make');
  });
});

describe('auditSource', () => {
  it('namesWhyAnActionWasAllowed', () => {
    expect(auditSource({ kind: 'accept', source: 'policy' })).toBe('policy');
    expect(auditSource({ kind: 'accept', source: 'posture' })).toBe('posture');
    expect(auditSource({ kind: 'accept', source: 'excluded' })).toBe('excluded');
    expect(auditSource({ kind: 'ask', tool: 'Bash' })).toBe('gated-or-auto');
  });
});
