import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  agentActionName,
  auditSource,
  CHANGE_FILES,
  chooseAskingMode,
  chooseOption,
  decideChange,
  decideCommand,
  decideFetch,
  decideToolCall,
  DELETE_FILES,
  FETCH_TOOL,
  hostMatches,
  hostOf,
  permissionName,
  type PermissionOption,
  refuseTurn,
  refuseWriteOutsideArea,
  RUN_UNSANDBOXED,
  type ToolRequest,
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

/**
 * Builds a permission request, as the harness reads one.
 * @param overrides The fields to change.
 * @returns Returns the request.
 */
function request(overrides: Partial<ToolRequest> = {}): ToolRequest {
  return {
    kind: 'other',
    title: 'Do something',
    command: null,
    url: null,
    paths: [],
    agent: 'Goose',
    ...overrides,
  };
}

describe('refuseTurn', () => {
  const allowAll: TurnRequest = turn({ permissionPosture: 'auto-all' });

  it('runsOnlyUnderAllowAll_onceTheUserHasAcknowledgedTheAgentsFullRights', () => {
    expect(refuseTurn(allowAll, true)).toBeNull();
    expect(refuseTurn(allowAll, false)).toContain('Runs With Your Full Rights');
    expect(refuseTurn(turn({ permissionPosture: 'prompt' }), true)).toContain('Allow All');
    expect(refuseTurn(turn({ permissionPosture: 'auto-edits' }), true)).toContain('Allow All');
  });

  it('refusesWhatAnUnconfinedAgentCannotPromise_whateverThePosture', () => {
    expect(refuseTurn({ ...allowAll, mode: 'chat' }, true)).toContain('chat mode');
    expect(refuseTurn({ ...allowAll, surface: 'terminal' }, true)).toContain('terminal');
    expect(refuseTurn({ ...allowAll, builtInTools: 'none' }, true)).toContain("this view's tools");
    expect(refuseTurn({ ...allowAll, projectSettings: false }, true)).toContain("isn't trusted");
  });
});

describe('decideToolCall', () => {
  it('allowsReadsAndSearches', () => {
    expect(decideToolCall(turn(), request({ kind: 'read' }))).toEqual({
      kind: 'accept',
      source: 'read',
    });
    expect(decideToolCall(turn(), request({ kind: 'search' }))).toEqual({
      kind: 'accept',
      source: 'read',
    });
  });

  it('routesEachKindToItsOwnDecision', () => {
    expect(decideToolCall(turn(), request({ kind: 'execute', command: 'ls' }))).toEqual({
      kind: 'ask',
      tool: RUN_UNSANDBOXED,
      detail: 'ls',
    });
    expect(decideToolCall(turn(), request({ kind: 'move', paths: ['/ws/a'] }))).toMatchObject({
      tool: CHANGE_FILES,
    });
    expect(decideToolCall(turn(), request({ kind: 'delete', paths: ['/ws/a'] }))).toMatchObject({
      tool: DELETE_FILES,
    });
    expect(
      decideToolCall(turn(), request({ kind: 'fetch', url: 'https://example.com/a' })),
    ).toMatchObject({ tool: FETCH_TOOL });
  });

  it('asksAboutAnUncoveredKindUnderTheAgentsName_neverUnderItsOwnTitle', () => {
    expect(decideToolCall(turn(), request({ kind: 'switch_mode', title: 'Bash' }))).toEqual({
      kind: 'ask',
      tool: 'ACP: Goose action',
      detail: 'Bash',
    });
    expect(
      decideToolCall(turn({ permissionPosture: 'auto-all' }), request({ kind: 'think' })),
    ).toEqual({ kind: 'accept', source: 'posture' });
  });
});

describe('decideCommand', () => {
  it('asksUnderRunOutsideTheSandbox_forTheExactCommand', () => {
    expect(decideCommand(turn(), 'npm test')).toEqual({
      kind: 'ask',
      tool: RUN_UNSANDBOXED,
      detail: 'npm test',
    });
  });

  it('isNotCoveredByAnAllowForTheSandboxedShell', () => {
    expect(decideCommand(turn({ toolPolicies: { Bash: 'allow' } }), 'npm test')).toMatchObject({
      kind: 'ask',
    });
    expect(
      decideCommand(
        turn({ permissionPosture: 'auto-edits', toolPolicies: { [RUN_UNSANDBOXED]: 'allow' } }),
        'npm test',
      ),
    ).toEqual({ kind: 'accept', source: 'policy' });
    // Prompt All asks for everything not Denied, an Allowed level included, as Studio's gate does.
    expect(
      decideCommand(turn({ toolPolicies: { [RUN_UNSANDBOXED]: 'allow' } }), 'npm test'),
    ).toMatchObject({ kind: 'ask' });
  });

  it('refusesWhenEitherShellPermissionIsDenied_evenUnderAllowAll', () => {
    for (const tool of ['Bash', RUN_UNSANDBOXED]) {
      expect(
        decideCommand(
          turn({ permissionPosture: 'auto-all', toolPolicies: { [tool]: 'deny' } }),
          'ls',
        ),
      ).toMatchObject({ kind: 'decline' });
    }
    expect(decideCommand(turn({ permissionPosture: 'auto-all' }), 'ls')).toEqual({
      kind: 'accept',
      source: 'posture',
    });
  });

  it('refusesACommandTheAgentDidNotName', () => {
    expect(decideCommand(turn({ permissionPosture: 'auto-all' }), null)).toMatchObject({
      kind: 'decline',
    });
    expect(decideCommand(turn({ permissionPosture: 'auto-all' }), '  ')).toMatchObject({
      kind: 'decline',
    });
  });

  it('refusesABlockedCommand_alsoWhenChainedAfterAnother', () => {
    const blocking: TurnRequest = turn({
      permissionPosture: 'auto-all',
      blockedCommands: ['git push:*', 'rm -rf'],
    });
    expect(decideCommand(blocking, 'git push origin main')).toMatchObject({ kind: 'decline' });
    expect(decideCommand(blocking, 'cd x && rm -rf /')).toMatchObject({ kind: 'decline' });
    expect(decideCommand(blocking, 'git status')).toMatchObject({ kind: 'accept' });
    expect(decideCommand(turn({ blockedCommands: [':*'] }), 'ls')).toMatchObject({ kind: 'ask' });
  });
});

describe('decideChange', () => {
  it('refusesAChangeThatNamesNoFiles', () => {
    expect(decideChange(turn({ permissionPosture: 'auto-all' }), [], CHANGE_FILES)).toMatchObject({
      kind: 'decline',
      reason: expect.stringContaining("didn't say which files") as unknown,
    });
  });

  it('refusesAChange_whenAnyFileItNamesIsOutsideTheWriteArea', () => {
    expect(
      decideChange(turn({ permissionPosture: 'auto-all' }), ['/ws/a', '/etc/passwd'], CHANGE_FILES),
    ).toMatchObject({ kind: 'decline', reason: expect.stringContaining('outside') as unknown });
  });

  it('refusesWhenAnyFileToolIsDenied', () => {
    expect(
      decideChange(turn({ toolPolicies: { MultiEdit: 'deny' } }), ['/ws/a'], CHANGE_FILES),
    ).toMatchObject({ kind: 'decline', reason: expect.stringContaining('MultiEdit') as unknown });
  });

  it('allowsUnderAnAutoPosture_orWhenEveryFileToolIsAllowed_andAsksOtherwise', () => {
    expect(
      decideChange(turn({ permissionPosture: 'auto-edits' }), ['/ws/a'], CHANGE_FILES),
    ).toEqual({ kind: 'accept', source: 'posture' });
    expect(
      decideChange(
        turn({
          toolPolicies: {
            Write: 'allow',
            Edit: 'allow',
            MultiEdit: 'allow',
            NotebookEdit: 'allow',
          },
        }),
        ['/ws/a'],
        CHANGE_FILES,
      ),
    ).toEqual({ kind: 'accept', source: 'policy' });
    expect(decideChange(turn(), ['/ws/a', '/ws/b'], DELETE_FILES)).toEqual({
      kind: 'ask',
      tool: DELETE_FILES,
      detail: '/ws/a, /ws/b',
    });
  });
});

describe('a deletion', () => {
  it('isDecidedByTheDeleteFilesPermission_notByAllowEdits', () => {
    expect(
      decideChange(turn({ permissionPosture: 'auto-edits' }), ['/ws/a'], DELETE_FILES),
    ).toEqual({ kind: 'ask', tool: DELETE_FILES, detail: '/ws/a' });
    expect(
      decideChange(
        turn({ permissionPosture: 'auto-edits', toolPolicies: { delete_path: 'allow' } }),
        ['/ws/a'],
        DELETE_FILES,
      ),
    ).toEqual({ kind: 'accept', source: 'policy' });
    // Prompt All asks for everything not Denied, an Allowed level included, as Studio's gate does.
    expect(
      decideChange(turn({ toolPolicies: { delete_path: 'allow' } }), ['/ws/a'], DELETE_FILES),
    ).toEqual({ kind: 'ask', tool: DELETE_FILES, detail: '/ws/a' });
    expect(
      decideChange(
        turn({ permissionPosture: 'auto-all', toolPolicies: { delete_path: 'deny' } }),
        ['/ws/a'],
        DELETE_FILES,
      ),
    ).toMatchObject({ kind: 'decline' });
    expect(decideChange(turn({ permissionPosture: 'auto-all' }), ['/ws/a'], DELETE_FILES)).toEqual({
      kind: 'accept',
      source: 'posture',
    });
  });

  it('isStillHeldToTheWriteArea', () => {
    expect(
      decideChange(turn({ toolPolicies: { delete_path: 'allow' } }), ['/etc/hosts'], DELETE_FILES),
    ).toMatchObject({ kind: 'decline' });
  });
});

describe('decideFetch', () => {
  it('refusesCloudMetadataAddresses_underAnyPosture', () => {
    const allowAll: TurnRequest = turn({ permissionPosture: 'auto-all' });
    for (const url of [
      'http://169.254.169.254/latest/meta-data',
      'http://metadata.google.internal/',
      'http://[fd00:ec2::254]/',
      'http://169.254.1.1/',
    ]) {
      expect(decideFetch(allowAll, url), url).toMatchObject({ kind: 'decline' });
    }
  });

  it('holdsAFetchToTheNetworkLists', () => {
    const listed: TurnRequest = turn({
      permissionPosture: 'auto-all',
      allowedNetworkLocations: ['*.example.com'],
      trustedNetworkLocations: ['docs.trusted.dev'],
      deniedNetworkLocations: ['bad.example.com'],
    });
    expect(decideFetch(listed, 'https://example.com/')).toMatchObject({ kind: 'accept' });
    expect(decideFetch(listed, 'https://api.example.com/')).toMatchObject({ kind: 'accept' });
    expect(decideFetch(listed, 'https://docs.trusted.dev/')).toMatchObject({ kind: 'accept' });
    expect(decideFetch(listed, 'https://bad.example.com/')).toMatchObject({ kind: 'decline' });
    expect(decideFetch(listed, 'https://elsewhere.org/')).toMatchObject({ kind: 'decline' });
  });

  it('refusesAFetchWithNoUsableUrl', () => {
    expect(decideFetch(turn(), null)).toMatchObject({ kind: 'decline' });
    expect(decideFetch(turn(), 'file:///etc/passwd')).toMatchObject({ kind: 'decline' });
    expect(decideFetch(turn(), 'not a url')).toMatchObject({ kind: 'decline' });
  });

  it('followsTheWebFetchPolicy_thenThePosture', () => {
    expect(
      decideFetch(turn({ toolPolicies: { WebFetch: 'deny' } }), 'https://a.org'),
    ).toMatchObject({ kind: 'decline' });
    expect(decideFetch(turn({ toolPolicies: { WebFetch: 'allow' } }), 'https://a.org')).toEqual({
      kind: 'accept',
      source: 'policy',
    });
    expect(decideFetch(turn(), 'https://a.org/x')).toEqual({
      kind: 'ask',
      tool: FETCH_TOOL,
      detail: 'https://a.org/x',
    });
  });
});

describe('the name a fetch is asked under', () => {
  it('isACPSpecific_soAGrantIsRememberedForTheSessionAtMost', () => {
    expect(FETCH_TOOL).toBe('ACP: fetch web pages');
    expect(FETCH_TOOL.startsWith('ACP: ')).toBe(true);
  });

  it('stillFollowsTheWebFetchLevel', () => {
    expect(
      decideFetch(
        turn({ permissionPosture: 'auto-all', toolPolicies: { WebFetch: 'deny' } }),
        'https://a.org',
      ),
    ).toMatchObject({ kind: 'decline', reason: expect.stringContaining('Web Fetch') as unknown });
  });
});

describe('hostOf and hostMatches', () => {
  it('readsAndMatchesHosts', () => {
    expect(hostOf('https://Example.COM:8080/x')).toBe('example.com');
    expect(hostOf('http://[::1]/')).toBe('::1');
    expect(hostMatches('example.com', '*.example.com')).toBe(true);
    expect(hostMatches('notexample.com', '*.example.com')).toBe(false);
    expect(hostMatches('example.com', ' Example.com ')).toBe(true);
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
  it('namesAnActionByThePermissionItIsDecidedUnder', () => {
    expect(permissionName('execute', 'Goose')).toBe(RUN_UNSANDBOXED);
    expect(permissionName('edit', 'Goose')).toBe(CHANGE_FILES);
    expect(permissionName('move', 'Goose')).toBe(CHANGE_FILES);
    expect(permissionName('delete', 'Goose')).toBe(DELETE_FILES);
    expect(permissionName('fetch', 'Goose')).toBe(FETCH_TOOL);
    expect(permissionName('think', 'Goose')).toBe(agentActionName('Goose'));
  });
});

describe('auditSource', () => {
  it('namesWhyAnActionWasAllowed', () => {
    expect(auditSource({ kind: 'accept', source: 'policy' })).toBe('policy');
    expect(auditSource({ kind: 'ask', tool: 'x', detail: '' })).toBe('gated-or-auto');
  });
});

describe('chooseAskingMode', () => {
  it('picksTheModeThatAsksMost_byWhatItIsCalled', () => {
    expect(
      chooseAskingMode(
        [
          { id: 'yolo', name: 'YOLO' },
          { id: 'default', name: 'Default' },
          { id: 'ask', name: 'Always ask' },
        ],
        'yolo',
      ),
    ).toBe('ask');
    expect(
      chooseAskingMode(
        [
          { id: 'auto_edit', name: 'Auto edit' },
          { id: 'default', name: 'Default' },
        ],
        'auto_edit',
      ),
    ).toBe('default');
  });

  it('keepsTheCurrentMode_whenNothingSaysItAsks_unlessItActsWithoutAsking', () => {
    expect(
      chooseAskingMode(
        [
          { id: 'code', name: 'Code' },
          { id: 'architect', name: 'Architect' },
        ],
        'architect',
      ),
    ).toBe('architect');
    expect(
      chooseAskingMode(
        [
          { id: 'bypassPermissions', name: 'Bypass' },
          { id: 'code', name: 'Code' },
        ],
        'bypassPermissions',
      ),
    ).toBe('code');
  });

  it('choosesNothing_whenEveryModeActsWithoutAsking', () => {
    expect(chooseAskingMode([{ id: 'yolo', name: 'YOLO' }], 'yolo')).toBeNull();
  });
});
