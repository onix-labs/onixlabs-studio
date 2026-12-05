import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AgentContextRef, AgentMode, AgentSurface } from '@shared/api/ai-types';
import type { GitOperationState } from '@shared/api/source-control-channels';
import { Agent } from '@shared/angular/services/agent/agent';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import { DockTabContext } from '@shared/angular/services/dock-layout/dock-tab-context';
import { Documents } from '@shared/angular/services/documents/documents';
import {
  CONFLICT_CONTEXT,
  ConflictContext,
} from '@shared/angular/services/repository/conflict-context';
import {
  ConflictSides,
  conflictVersions,
} from '@shared/angular/services/repository/conflict-resolution';
import { Repository } from '@shared/angular/services/repository/repository';
import { MergeAgent, MergeAgentRequest, mergeAgentContext, mergeAgentPrompt } from './merge-agent';
import { MergeToolOpener } from './merge-tool-opener';
import { MergeTools } from './merge-tools';

/**
 * A file as git leaves it after a merge stopped on one conflict.
 */
const CONFLICTED: string = [
  'before',
  '<<<<<<< HEAD',
  'mine',
  '=======',
  'theirs',
  '>>>>>>> topic',
  'after',
].join('\n');

/**
 * Stands in for the view's agent: records what it is asked and attached, and holds a mode.
 */
class FakeAgent {
  public readonly mode: WritableSignal<AgentMode> = signal<AgentMode>('agent');
  public readonly sent: { text: string; owner?: string; surface?: AgentSurface }[] = [];
  public readonly attached: AgentContextRef[] = [];
  public readonly notes: string[] = [];

  public send(text: string, owner?: string, surface?: AgentSurface): void {
    this.sent.push({ text, owner, surface });
  }

  public attachContext(reference: AgentContextRef): void {
    this.attached.push(reference);
  }

  public note(text: string): void {
    this.notes.push(text);
  }
}

describe('MergeAgent', () => {
  const path: string = '/repo/src/app.ts';
  let agent: FakeAgent;
  let documents: Documents;
  let tools: MergeTools;
  let revealed: string[];
  let opened: string[];
  let opens: boolean;
  let conflicted: Set<string>;
  let mergeAgent: MergeAgent;

  /**
   * Opens the file as a well document, as the merge tool's opener does.
   * @param content The file's content.
   * @returns Returns the document's id.
   */
  function openFile(content: string): string {
    return documents.createWellDocument({
      path,
      name: 'app.ts',
      content,
    } as Parameters<Documents['createWellDocument']>[0]);
  }

  beforeEach(() => {
    agent = new FakeAgent();
    revealed = [];
    opened = [];
    opens = true;
    conflicted = new Set<string>([path]);
    const context: ConflictContext = {
      conflictSides: signal<ConflictSides>({ yours: 'main', theirs: 'topic' }),
      conflictMarkersSwapped: signal<boolean>(false),
      isConflicted: (candidate: string): boolean => conflicted.has(candidate),
      markResolved: (): Promise<{ success: boolean }> => Promise.resolve({ success: true }),
    };
    TestBed.configureTestingModule({
      providers: [
        MergeAgent,
        { provide: Agent, useValue: agent },
        { provide: CONFLICT_CONTEXT, useValue: context },
        {
          provide: DockReveal,
          useValue: { reveal: (id: string): number => revealed.push(id) },
        },
        {
          provide: Repository,
          useValue: {
            operation: signal<GitOperationState>({ kind: 'merge', target: 'topic' }),
            currentBranch: signal<{ name: string }>({ name: 'main' }),
            info: signal<{ root: string }>({ root: '/repo' }),
          },
        },
        {
          provide: MergeToolOpener,
          useValue: {
            open: (candidate: string): Promise<boolean> => {
              opened.push(candidate);
              return Promise.resolve(opens);
            },
          },
        },
      ],
    });
    documents = TestBed.inject(Documents);
    tools = TestBed.inject(MergeTools);
    TestBed.inject(DockTabContext).setTabId('workspace-1');
    mergeAgent = TestBed.inject(MergeAgent);
  });

  describe('resolve', () => {
    it('opensTheMergeTool_andAsksTheWorkspaceAgent_withTheSidesAttached', async () => {
      openFile(CONFLICTED);

      expect(await mergeAgent.resolve(path)).toBe(true);

      expect(opened).toEqual([path]);
      expect(agent.sent).toHaveLength(1);
      expect(agent.sent[0].owner).toBe('workspace-1');
      expect(agent.sent[0].surface).toBe('workspace');
      expect(agent.sent[0].text).toContain('Resolve the merge conflicts in src/app.ts');
      expect(agent.attached.map((reference: AgentContextRef): string => reference.path)).toEqual([
        'src/app.ts — yours (main)',
        'src/app.ts — theirs (topic)',
      ]);
      expect(revealed).toEqual(['agent']);
    });

    it('aFileNotConflicted_isNotHandedOver', async () => {
      conflicted.clear();

      expect(await mergeAgent.resolve(path)).toBe(false);

      expect(opened).toEqual([]);
      expect(agent.sent).toEqual([]);
    });

    it('inChatMode_saysSoInTheTranscript_ratherThanAsking', async () => {
      openFile(CONFLICTED);
      agent.mode.set('chat');

      expect(await mergeAgent.resolve(path)).toBe(false);

      expect(agent.sent).toEqual([]);
      expect(agent.notes).toHaveLength(1);
      expect(revealed).toEqual(['agent']);
    });

    it('aFileTheMergeToolCannotShow_isNotHandedOver', async () => {
      opens = false;

      expect(await mergeAgent.resolve(path)).toBe(false);

      expect(agent.sent).toEqual([]);
    });
  });

  describe('receive', () => {
    it('putsTheProposalInTheFilesDocument_andRemembersWhatItReplaced', async () => {
      const id: string = openFile(CONFLICTED);

      expect(await mergeAgent.receive(path, 'before\nmerged\nafter')).toBeNull();

      expect(opened).toEqual([path]);
      expect(documents.get(id)?.content()).toBe('before\nmerged\nafter');
      // ⛔ In the document only: nothing is saved.
      expect(documents.get(id)?.dirty()).toBe(true);
      expect(tools.proposalFor(path)).toEqual({
        previous: CONFLICTED,
        proposed: 'before\nmerged\nafter',
      });
    });

    it('refusesAFileThatIsNotConflicted_leavingItAlone', async () => {
      const id: string = openFile('clean');
      conflicted.clear();

      const refusal: string | null = await mergeAgent.receive(path, 'changed');

      expect(refusal).toContain('not a conflicted file');
      expect(documents.get(id)?.content()).toBe('clean');
      expect(tools.proposalFor(path)).toBeNull();
    });

    it('refusesWhenTheMergeToolCannotBeOpened', async () => {
      opens = false;

      expect(await mergeAgent.receive(path, 'merged')).toContain('could not be opened');
    });
  });
});

describe('mergeAgentPrompt', () => {
  /**
   * Builds a request over the conflicted file.
   * @param overrides The fields to change.
   * @returns Returns the request.
   */
  function request(overrides: Partial<MergeAgentRequest> = {}): MergeAgentRequest {
    return {
      path: 'src/app.ts',
      operation: { kind: 'merge', target: 'topic' },
      currentBranch: 'main',
      sides: { yours: 'main', theirs: 'topic' },
      swapped: false,
      versions: conflictVersions(CONFLICTED, false),
      ...overrides,
    };
  }

  it('namesTheOperationAndTheSides', () => {
    const text: string = mergeAgentPrompt(request());

    expect(text).toContain('Merging topic into main');
    expect(text).toContain('"Yours" is main');
    expect(text).toContain('"theirs" is topic');
    expect(text).toContain('(1 conflict)');
  });

  it('pointsAtGitsIndexStages_theRightWayRound_inARebase', () => {
    const merge: string = mergeAgentPrompt(request());
    const rebase: string = mergeAgentPrompt(
      request({
        operation: { kind: 'rebase', branch: 'topic', target: 'main' },
        sides: { yours: 'topic', theirs: 'main' },
        swapped: true,
      }),
    );

    expect(merge).toContain('`:2:` is yours and `:3:` is theirs');
    // In a rebase git's `ours` (stage 2) is the branch being replayed onto: the user's theirs.
    expect(rebase).toContain('`:3:` is yours and `:2:` is theirs');
    expect(rebase).toContain('below');
  });

  it('asksForAProposalThroughTheMergeTool_andNothingOnDisk', () => {
    const text: string = mergeAgentPrompt(request());

    expect(text).toContain('propose_merge_resolution');
    expect(text).toContain('Do not edit the file on disk, stage it or mark it resolved');
  });
});

describe('mergeAgentContext', () => {
  it('attachesTheCommonAncestor_whenGitWroteOne', () => {
    const diff3: string = [
      '<<<<<<< HEAD',
      'mine',
      '||||||| base',
      'original',
      '=======',
      'theirs',
      '>>>>>>> topic',
    ].join('\n');

    const references: readonly AgentContextRef[] = mergeAgentContext({
      path: 'a.ts',
      operation: { kind: 'merge' },
      currentBranch: null,
      sides: { yours: null, theirs: null },
      swapped: false,
      versions: conflictVersions(diff3, false),
    });

    expect(references.map((reference: AgentContextRef): string => reference.path)).toEqual([
      'a.ts — yours',
      'a.ts — theirs',
      'a.ts — common ancestor',
    ]);
    expect(references[2].content).toBe('original');
  });

  it('leavesOutASideTooLongToSend', () => {
    const long: string = `${'x'.repeat(70_000)}\n${CONFLICTED}`;

    const references: readonly AgentContextRef[] = mergeAgentContext({
      path: 'a.ts',
      operation: { kind: 'merge' },
      currentBranch: null,
      sides: { yours: null, theirs: null },
      swapped: false,
      versions: conflictVersions(long, false),
    });

    expect(references).toEqual([]);
  });
});
