import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  auditSource,
  chooseOption,
  decideFileChange,
  decideToolCall,
  permissionName,
  type PermissionOption,
  refuseWriteOutsideArea,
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
    model: 'default',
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

describe('decideToolCall', () => {
  it('allowsReadsAndSearches', () => {
    expect(decideToolCall(turn(), 'read', 'Read a')).toEqual({ kind: 'accept', source: 'read' });
    expect(decideToolCall(turn({ mode: 'chat' }), 'search', 'Find')).toEqual({
      kind: 'accept',
      source: 'read',
    });
  });

  it('decidesACommandAsTheShell', () => {
    expect(decideToolCall(turn(), 'execute', 'ls')).toEqual({ kind: 'ask', tool: 'Bash' });
    expect(decideToolCall(turn({ toolPolicies: { Bash: 'allow' } }), 'execute', 'ls')).toEqual({
      kind: 'accept',
      source: 'policy',
    });
    expect(decideToolCall(turn({ toolPolicies: { Bash: 'deny' } }), 'execute', 'ls')).toMatchObject(
      {
        kind: 'decline',
      },
    );
    expect(decideToolCall(turn({ permissionPosture: 'auto-all' }), 'execute', 'ls')).toEqual({
      kind: 'accept',
      source: 'posture',
    });
  });

  it('decidesAFetchAsWebFetch', () => {
    expect(decideToolCall(turn(), 'fetch', 'Get a page')).toEqual({
      kind: 'ask',
      tool: 'WebFetch',
    });
  });

  it('decidesEditsDeletesAndMovesAsFileChanges', () => {
    for (const kind of ['edit', 'delete', 'move']) {
      expect(decideToolCall(turn(), kind, 'x')).toEqual({ kind: 'ask', tool: 'Edit' });
    }
  });

  it('asksAboutAnUnknownKindByItsTitle_unlessEverythingIsAllowed', () => {
    expect(decideToolCall(turn(), 'switch_mode', 'Switch to auto')).toEqual({
      kind: 'ask',
      tool: 'Switch to auto',
    });
    expect(decideToolCall(turn(), 'other', '')).toEqual({ kind: 'ask', tool: 'Action' });
    expect(decideToolCall(turn({ permissionPosture: 'auto-all' }), 'other', 'x')).toEqual({
      kind: 'accept',
      source: 'posture',
    });
  });

  it('refusesEverythingButReadingInAChatTurn', () => {
    for (const kind of ['execute', 'edit', 'fetch', 'other']) {
      expect(
        decideToolCall(turn({ mode: 'chat', permissionPosture: 'auto-all' }), kind, 'x'),
      ).toMatchObject({
        kind: 'decline',
        reason: expect.stringContaining('Chat mode') as unknown,
      });
    }
  });

  it('refusesEverything_whenTheAgentIsKeptToStudiosTools', () => {
    expect(decideToolCall(turn({ surface: 'terminal' }), 'read', 'x')).toMatchObject({
      kind: 'decline',
      reason: 'This agent can only use the terminal.',
    });
    expect(decideToolCall(turn({ builtInTools: 'none' }), 'execute', 'x')).toMatchObject({
      kind: 'decline',
      reason: 'This agent can only use the tools of the view it is docked to.',
    });
  });
});

describe('decideFileChange', () => {
  it('refusesWhenAnyFileToolIsDenied', () => {
    expect(decideFileChange(turn({ toolPolicies: { MultiEdit: 'deny' } }))).toMatchObject({
      kind: 'decline',
      reason: expect.stringContaining('MultiEdit') as unknown,
    });
  });

  it('allowsUnderAnAutoPosture_orWhenEveryFileToolIsAllowed', () => {
    expect(decideFileChange(turn({ permissionPosture: 'auto-edits' }))).toEqual({
      kind: 'accept',
      source: 'posture',
    });
    expect(
      decideFileChange(
        turn({ toolPolicies: { Write: 'allow', Edit: 'allow', MultiEdit: 'allow' } }),
      ),
    ).toEqual({ kind: 'accept', source: 'policy' });
    expect(decideFileChange(turn({ toolPolicies: { Write: 'allow' } }))).toEqual({
      kind: 'ask',
      tool: 'Edit',
    });
  });
});

describe('refuseWriteOutsideArea', () => {
  let root: string;

  beforeEach((): void => {
    root = mkdtempSync(join(tmpdir(), 'acp-area-'));
    mkdirSync(join(root, 'ws'));
    mkdirSync(join(root, 'extra'));
    mkdirSync(join(root, 'elsewhere'));
  });

  afterEach((): void => {
    rmSync(root, { recursive: true, force: true });
  });

  it('allowsTheWorkspaceAndTheAllowedPaths', () => {
    const area: TurnRequest = turn({
      workspaceRoot: join(root, 'ws'),
      allowedWritePaths: [join(root, 'extra')],
    });
    expect(refuseWriteOutsideArea(area, join(root, 'ws', 'a', 'b.txt'))).toBeNull();
    expect(refuseWriteOutsideArea(area, join(root, 'extra', 'c.txt'))).toBeNull();
  });

  it('refusesEverywhereElse_includingThroughALink', () => {
    const area: TurnRequest = turn({ workspaceRoot: join(root, 'ws') });
    symlinkSync(join(root, 'elsewhere'), join(root, 'ws', 'link'));
    expect(refuseWriteOutsideArea(area, join(root, 'elsewhere', 'x'))).toContain('outside');
    expect(refuseWriteOutsideArea(area, join(root, 'ws', '..', 'elsewhere', 'x'))).toContain(
      'outside',
    );
    expect(refuseWriteOutsideArea(area, join(root, 'ws', 'link', 'x'))).toContain('outside');
  });

  it('refusesEverything_whenThereIsNoWriteArea', () => {
    expect(refuseWriteOutsideArea(turn({ workspaceRoot: null }), join(root, 'ws', 'x'))).toContain(
      'outside',
    );
  });

  it('refusesTheDeniedPaths', () => {
    const area: TurnRequest = turn({ workspaceRoot: join(root, 'ws'), deniedWritePaths: ['.git'] });
    expect(refuseWriteOutsideArea(area, join(root, 'ws', '.git', 'config'))).toContain('denied');
  });
});

describe('chooseOption', () => {
  const all: PermissionOption[] = [
    { optionId: 'always', kind: 'allow_always' },
    { optionId: 'once', kind: 'allow_once' },
    { optionId: 'never', kind: 'reject_always' },
    { optionId: 'no', kind: 'reject_once' },
  ];

  it('grantsOnceOnly', () => {
    expect(chooseOption(all, true)).toBe('once');
    expect(chooseOption([{ optionId: 'always', kind: 'allow_always' }], true)).toBeNull();
  });

  it('rejectsOnce_orAlwaysWhenThatIsAllThereIs', () => {
    expect(chooseOption(all, false)).toBe('no');
    expect(chooseOption([{ optionId: 'never', kind: 'reject_always' }], false)).toBe('never');
    expect(chooseOption([], false)).toBeNull();
  });
});

describe('permissionName', () => {
  it('namesAnActionByTheGateableToolItsKindStandsFor', () => {
    expect(permissionName('execute', 'ls')).toBe('Bash');
    expect(permissionName('move', 'mv')).toBe('Edit');
    expect(permissionName('fetch', 'get')).toBe('WebFetch');
    expect(permissionName('think', 'Ponder')).toBe('Ponder');
    expect(permissionName('other', '')).toBe('Action');
  });
});

describe('auditSource', () => {
  it('namesWhyAnActionWasAllowed', () => {
    expect(auditSource({ kind: 'accept', source: 'policy' })).toBe('policy');
    expect(auditSource({ kind: 'ask', tool: 'Bash' })).toBe('gated-or-auto');
  });
});
