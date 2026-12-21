import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildGate, sandboxFor } from './options';
import type { GateContext } from './options';
import type { TurnRequest } from './protocol';

/**
 * The part of the SDK's permission callback the gate reads.
 */
type Gate = (toolName: string, input: Record<string, unknown>) => Promise<PermissionResult>;

/**
 * What a fake gate context recorded, and how it answers.
 */
interface Recorded {
  readonly permissions: string[];
  answers: Readonly<Record<string, boolean>>;
  drawsCard: boolean;
  turn: TurnRequest;
}

/**
 * Builds a turn that prompts for everything, with no lists.
 * @param overrides What differs.
 * @returns Returns the turn.
 */
function turn(overrides: Partial<TurnRequest> = {}): TurnRequest {
  return {
    requestId: 'r1',
    prompt: 'go',
    workspaceRoot: '/work',
    model: 'claude',
    agentSessionId: null,
    effort: null,
    mode: 'agent',
    surface: 'agent',
    allowedWritePaths: [],
    deniedWritePaths: [],
    allowedNetworkLocations: [],
    deniedNetworkLocations: [],
    tokenCap: 0,
    resumeSessionId: null,
    forkSession: false,
    resumeSessionAt: null,
    requireSandbox: false,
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

describe('the permission gate, for network hosts (#1161)', () => {
  let recorded: Recorded;

  /**
   * Builds the gate's context: a permission is answered by the host it names, or granted.
   * @returns Returns it.
   */
  function context(): GateContext {
    return {
      getTurn: (): TurnRequest => recorded.turn,
      getBridge: (): null => null,
      drawsNetworkCard: (): boolean => recorded.drawsCard,
      askPermission: (
        _id: string,
        name: string,
        detail: string,
      ): ReturnType<GateContext['askPermission']> => {
        recorded.permissions.push(`${name}: ${detail}`);
        return {
          granted: Promise.resolve(recorded.answers[detail] ?? true),
          withdraw: (): void => undefined,
        };
      },
      askInput: (): ReturnType<GateContext['askInput']> => ({
        answer: Promise.resolve(null),
        withdraw: (): void => undefined,
      }),
      audit: (): void => undefined,
    };
  }

  /**
   * Builds a gate for a turn.
   * @param overrides What differs from the default turn.
   * @returns Returns the gate.
   */
  function gate(overrides: Partial<TurnRequest> = {}): Gate {
    recorded.turn = turn(overrides);
    return buildGate(context(), recorded.turn) as unknown as Gate;
  }

  beforeEach(() => {
    recorded = { permissions: [], answers: {}, drawsCard: true, turn: turn() };
  });

  it('gate_hostOffTheList_asksTheNetworkCardForThatHost', async () => {
    const result: PermissionResult = await gate()('SandboxNetworkAccess', { host: 'example.org' });

    expect(result.behavior).toBe('allow');
    expect(recorded.permissions).toEqual(['Network: example.org']);
  });

  it('gate_hostOnTheAllowedList_isAllowedWithoutAsking', async () => {
    const result: PermissionResult = await gate({ allowedNetworkLocations: ['*.example.org'] })(
      'SandboxNetworkAccess',
      { host: 'api.example.org' },
    );

    expect(result.behavior).toBe('allow');
    expect(recorded.permissions).toEqual([]);
  });

  it('gate_hostAllowedAlwaysForTheWorkspace_isAllowedWithoutAsking', async () => {
    // Allow always in a workspace reaches the next turn as a trusted host.
    const result: PermissionResult = await gate({ trustedNetworkLocations: ['example.org'] })(
      'SandboxNetworkAccess',
      { host: 'example.org' },
    );

    expect(result.behavior).toBe('allow');
    expect(recorded.permissions).toEqual([]);
  });

  it('gate_hostAllowedAlwaysEverywhere_isAllowedWithoutAskingOnTheLiveTurn', async () => {
    // The session opened before the host was allowed: the live turn carries it, so it is not asked
    // about again before the session reopens.
    const opened: Gate = gate();
    recorded.turn = turn({ requestId: 'r2', allowedNetworkLocations: ['example.org'] });

    const result: PermissionResult = await opened('SandboxNetworkAccess', { host: 'example.org' });

    expect(result.behavior).toBe('allow');
    expect(recorded.permissions).toEqual([]);
  });

  it('gate_cloudMetadataHost_isRefusedWithoutAsking_evenUnderAllowAll', async () => {
    const allowAll: Gate = gate({
      permissionPosture: 'auto-all',
      allowedNetworkLocations: ['169.254.169.254'],
    });

    const results: readonly PermissionResult[] = [
      await allowAll('SandboxNetworkAccess', { host: '169.254.169.254' }),
      await allowAll('SandboxNetworkAccess', { host: 'metadata.google.internal' }),
      await allowAll('SandboxNetworkAccess', { host: '169.254.170.2' }),
    ];

    expect(results.map((result: PermissionResult): string => result.behavior)).toEqual([
      'deny',
      'deny',
      'deny',
    ]);
    expect(recorded.permissions).toEqual([]);
  });

  it('gate_deniedHost_isRefusedWithoutAsking', async () => {
    const result: PermissionResult = await gate({ deniedNetworkLocations: ['example.org'] })(
      'SandboxNetworkAccess',
      { host: 'example.org' },
    );

    expect(result.behavior).toBe('deny');
    expect(recorded.permissions).toEqual([]);
  });

  it('gate_malformedHost_isRefusedWithoutAsking', async () => {
    const check: Gate = gate();

    const results: readonly PermissionResult[] = [
      await check('SandboxNetworkAccess', { host: 'https://example.org/x' }),
      await check('SandboxNetworkAccess', { host: '*' }),
      await check('SandboxNetworkAccess', {}),
    ];

    expect(results.every((result: PermissionResult): boolean => result.behavior === 'deny')).toBe(
      true,
    );
    expect(recorded.permissions).toEqual([]);
  });

  it('gate_userDeniesTheHost_refusesIt', async () => {
    recorded.answers = { 'example.org': false };

    const result: PermissionResult = await gate()('SandboxNetworkAccess', { host: 'example.org' });

    expect(result.behavior).toBe('deny');
  });

  it('gate_studioWithoutTheCard_leavesTheHostToTheOldPrompt', async () => {
    recorded.drawsCard = false;

    await gate()('SandboxNetworkAccess', { host: 'example.org' });

    // Asked under the tool's own name, as before, never under the network's.
    expect(recorded.permissions).toEqual(['SandboxNetworkAccess: ']);
  });

  it('gate_requestedHostAllowedOnce_isKept_andTheSandboxDoesNotAskAgain', async () => {
    const check: Gate = gate();

    const shell: PermissionResult = await check('Bash', {
      command: 'curl https://example.org',
      allowed_domains: ['example.org'],
    });
    const reached: PermissionResult = await check('SandboxNetworkAccess', { host: 'example.org' });

    expect(shell.behavior === 'allow' ? shell.updatedInput?.['allowed_domains'] : null).toEqual([
      'example.org',
    ]);
    expect(reached.behavior).toBe('allow');
    expect(recorded.permissions).toEqual([
      'Network: example.org',
      'Bash: curl https://example.org',
    ]);
  });

  it('gate_requestedHostDenied_isStruck_andTheCommandRunsWithoutIt', async () => {
    recorded.answers = { 'example.org': false };
    const check: Gate = gate();

    const shell: PermissionResult = await check('Bash', {
      command: 'curl https://example.org https://github.com',
      allowed_domains: ['example.org', 'github.com'],
    });
    const reached: PermissionResult = await check('SandboxNetworkAccess', { host: 'example.org' });

    expect(shell.behavior).toBe('allow');
    expect(shell.behavior === 'allow' ? shell.updatedInput?.['allowed_domains'] : null).toEqual([
      'github.com',
    ]);
    // One host, one prompt: the sandbox's own question is answered with the user's answer.
    expect(reached.behavior).toBe('deny');
    expect(
      recorded.permissions.filter((line: string): boolean => line.startsWith('Network')),
    ).toEqual(['Network: example.org', 'Network: github.com']);
  });

  it('gate_requestedHostsThatAreRefused_areStruckWithoutAsking', async () => {
    const shell: PermissionResult = await gate({ deniedNetworkLocations: ['bad.example'] })(
      'Bash',
      {
        command: 'curl x',
        allowed_domains: ['169.254.169.254', 'bad.example', 'https://evil.example/', '*.com', '*'],
      },
    );

    expect(shell.behavior === 'allow' ? shell.updatedInput : null).toEqual({ command: 'curl x' });
    expect(recorded.permissions).toEqual(['Bash: curl x']);
  });

  it('gate_aDecisionLastsOneTurn', async () => {
    recorded.answers = { 'example.org': false };
    const check: Gate = gate();
    await check('SandboxNetworkAccess', { host: 'example.org' });
    recorded.turn = turn({ requestId: 'r2' });

    await check('SandboxNetworkAccess', { host: 'example.org' });

    expect(recorded.permissions).toEqual(['Network: example.org', 'Network: example.org']);
  });
});

describe('sandboxFor, with trusted hosts (#1161)', () => {
  it('sandboxFor_aWildcardCoveringMetadata_isOutvotedByTheDeniedNames', () => {
    const settings: ReturnType<typeof sandboxFor> = sandboxFor(
      turn({ allowedNetworkLocations: ['*.google.internal'] }),
    );

    expect(settings.network?.deniedDomains).toContain('metadata.google.internal');
    expect(settings.network?.deniedDomains).toEqual(
      expect.arrayContaining(['169.254.169.254', '100.100.100.200', '[fd00:ec2::254]']),
    );
  });

  it('sandboxFor_trustedHosts_joinTheAllowedDomains', () => {
    const settings: ReturnType<typeof sandboxFor> = sandboxFor(
      turn({
        allowedNetworkLocations: ['api.example.com'],
        trustedNetworkLocations: ['github.com', 'api.example.com'],
      }),
    );

    expect(settings.network?.allowedDomains).toEqual(['api.example.com', 'github.com']);
  });
});
