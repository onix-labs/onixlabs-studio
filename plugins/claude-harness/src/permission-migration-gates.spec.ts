// The settings migration of #1168, checked where it matters: at the gates. Each legacy setting is put
// through the real Claude gate (and Studio's hosting write gate and document-edit preview rule) before
// and after the migration, and no call may go further after it than before. Studio's model is
// imported here only by the spec; the harness itself still shares no code with the app.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  mergePermissionLevels,
  migratePermissions,
  runPermissions,
  type MigratedPermissions,
  type RunPermissions,
} from '@shared/api/ai-types';
import { hostingWriteDecision } from '@shared/electron/hosting/hosting-write-gate';
import { buildGate } from './options';
import type { GateContext } from './options';
import type { TurnRequest } from './protocol';

/**
 * The part of the SDK's permission callback the gate reads.
 */
type Gate = (toolName: string, input: Record<string, unknown>) => Promise<PermissionResult>;

/**
 * How far a call went: refused, put to the user, or run without asking. Ordered, so "further" is
 * "greater".
 */
type Reach = 0 | 1 | 2;

/**
 * One call put to the gate.
 */
interface Call {
  /**
   * Gets the SDK tool name.
   */
  readonly tool: string;

  /**
   * Gets the call's input.
   */
  readonly input: (workspace: string) => Record<string, unknown>;
}

/**
 * The calls every legacy setting is checked with.
 */
const CALLS: readonly Call[] = [
  {
    tool: 'Write',
    input: (root: string) => ({ file_path: path.join(root, 'a.txt'), content: '' }),
  },
  { tool: 'Edit', input: (root: string) => ({ file_path: path.join(root, 'a.txt') }) },
  {
    tool: 'NotebookEdit',
    input: (root: string) => ({ notebook_path: path.join(root, 'a.ipynb') }),
  },
  { tool: 'Bash', input: () => ({ command: 'make build' }) },
  { tool: 'Bash', input: () => ({ command: 'make build', dangerouslyDisableSandbox: true }) },
  { tool: 'WebFetch', input: () => ({ url: 'https://example.com' }) },
  { tool: 'WebSearch', input: () => ({ query: 'x' }) },
  { tool: 'mcp__other__tool', input: () => ({}) },
];

/**
 * The legacy settings checked: a posture and the per-tool policies an earlier build stored.
 */
const LEGACY: readonly { readonly posture: string; readonly policies: Record<string, string> }[] = [
  {
    posture: 'prompt',
    policies: { Write: 'allow', Edit: 'allow', MultiEdit: 'allow', NotebookEdit: 'allow' },
  },
  {
    posture: 'prompt',
    policies: {
      Write: 'allow',
      Edit: 'allow',
      MultiEdit: 'allow',
      NotebookEdit: 'allow',
      'Run outside the sandbox': 'allow',
    },
  },
  { posture: 'prompt', policies: { Bash: 'allow' } },
  { posture: 'prompt', policies: { Bash: 'allow', 'Run outside the sandbox': 'allow' } },
  { posture: 'prompt', policies: { mcp__other__tool: 'deny', WebSearch: 'allow' } },
  { posture: 'prompt', policies: { hosting_create_issue: 'deny', WebFetch: 'allow' } },
  { posture: 'prompt', policies: {} },
  {
    posture: 'auto-edits',
    policies: { Bash: 'allow', Write: 'deny', 'Run outside the sandbox': 'allow' },
  },
  { posture: 'auto-edits', policies: { 'Run outside the sandbox': 'allow' } },
  { posture: 'auto-all', policies: { WebSearch: 'deny', 'Run outside the sandbox': 'deny' } },
  { posture: 'auto-all', policies: { mcp__other__tool: 'deny' } },
];

describe('the permission migration at the gates (#1168)', () => {
  let workspace: string = '';
  let current: TurnRequest;

  /**
   * Builds a turn with a run's posture and policies.
   * @param run The run's posture and policies.
   * @returns Returns the turn.
   */
  function turn(run: RunPermissions): TurnRequest {
    return {
      requestId: 'r1',
      prompt: 'go',
      workspaceRoot: workspace,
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
      permissionPosture: run.permissionPosture,
      toolPolicies: run.toolPolicies,
      images: [],
      contextPaths: [],
      remoteControl: 'off',
      agentShell: null,
      owningTabId: null,
      providerSettings: {},
    };
  }

  /**
   * Puts one call to the real gate for a run and says how far it went. Every prompt is declined, so a
   * call that asked is told apart from one that ran.
   * @param run The run's posture and policies.
   * @param call The call.
   * @returns Returns how far it went.
   */
  async function reach(run: RunPermissions, call: Call): Promise<Reach> {
    current = turn(run);
    let asked: boolean = false;
    const context: GateContext = {
      getTurn: (): TurnRequest => current,
      getBridge: (): never => null as never,
      askPermission: (): ReturnType<GateContext['askPermission']> => {
        asked = true;
        return { granted: Promise.resolve(false), withdraw: (): void => undefined };
      },
      askInput: (): ReturnType<GateContext['askInput']> => ({
        answer: Promise.resolve(null),
        withdraw: (): void => undefined,
      }),
      audit: (): void => undefined,
    };
    const gate: Gate = buildGate(context, current) as unknown as Gate;
    const outcome: PermissionResult = await gate(call.tool, call.input(workspace));
    if (asked) {
      return 1;
    }
    return outcome.behavior === 'allow' ? 2 : 0;
  }

  /**
   * Gives a hosting write's decision a reach.
   * @param run The run's posture and policies.
   * @returns Returns how far an agent's issue would go.
   */
  function hostingReach(run: RunPermissions): Reach {
    const decision: string = hostingWriteDecision(
      'hosting_create_issue',
      run.permissionPosture,
      run.toolPolicies,
    );
    return decision === 'allow' ? 2 : decision === 'ask' ? 1 : 0;
  }

  beforeEach((): void => {
    workspace = mkdtempSync(path.join(tmpdir(), 'studio-migration-'));
  });

  afterEach((): void => {
    rmSync(workspace, { recursive: true, force: true });
  });

  for (const legacy of LEGACY) {
    const name: string = `${legacy.posture} ${JSON.stringify(legacy.policies)}`;

    it(`noCallGoesFurtherAfterTheMigration: ${name}`, async () => {
      const before: RunPermissions = {
        permissionPosture: legacy.posture as RunPermissions['permissionPosture'],
        toolPolicies: legacy.policies as RunPermissions['toolPolicies'],
      };
      const migrated: MigratedPermissions = migratePermissions(legacy);
      const after: RunPermissions = runPermissions(
        migrated.posture,
        mergePermissionLevels(migrated.levels),
        migrated.deniedTools,
      );

      for (const call of CALLS) {
        const was: Reach = await reach(before, call);
        const now: Reach = await reach(after, call);
        expect(now, `${call.tool} ${JSON.stringify(call.input(''))}`).toBeLessThanOrEqual(was);
      }
      expect(hostingReach(after)).toBeLessThanOrEqual(hostingReach(before));
      // A document edit skips its preview off Prompt All, so Prompt All must stay Prompt All.
      if (before.permissionPosture === 'prompt') {
        expect(after.permissionPosture).toBe('prompt');
      }
    });
  }

  it('allowEdits_isUnchangedAtTheGates', async () => {
    const before: RunPermissions = {
      permissionPosture: 'auto-edits',
      toolPolicies: { Bash: 'allow', 'Run outside the sandbox': 'allow' },
    };
    const migrated: MigratedPermissions = migratePermissions({
      posture: 'auto-edits',
      policies: before.toolPolicies,
    });
    const after: RunPermissions = runPermissions(
      migrated.posture,
      mergePermissionLevels(migrated.levels),
    );

    for (const call of CALLS) {
      expect(await reach(after, call)).toBe(await reach(before, call));
    }
  });
});
