import type { AgentBoardEntry } from './agent-board-channels';
import type { BoardConfig } from './board-config';
import {
  EMPTY_PROJECT_SYNC_MEMORY,
  missingProjectFields,
  type ProjectCard,
  type ProjectCardMemory,
  projectAdditions,
  projectCardsOf,
  projectStatusesOf,
  projectStatusOf,
  planProjectSync,
  type ProjectSyncMemory,
  type ProjectSyncPlan,
} from './board-project';
import type {
  HostedIssue,
  HostedProjectBoard,
  HostedProjectField,
  HostedProjectFieldValue,
  HostedPullRequest,
} from './hosting-protocol';

/**
 * Studio's own columns, one per stage, as a project Studio made has them.
 */
const STUDIO_COLUMNS: readonly string[] = projectStatusesOf({});

/**
 * The fields of a fake project made by Studio: Status, with a column per stage, and the text fields.
 */
const FIELDS: readonly HostedProjectField[] = [
  {
    id: 'status',
    name: 'Status',
    kind: 'singleSelect',
    options: STUDIO_COLUMNS.map((name: string) => ({ id: `option:${name}`, name })),
  },
  { id: 'agent', name: 'Agent', kind: 'text' },
  { id: 'branch', name: 'Branch', kind: 'text' },
  { id: 'pr', name: 'Pull request', kind: 'text' },
  { id: 'note', name: 'Note', kind: 'text' },
  { id: 'needs', name: 'Needs you', kind: 'text' },
  { id: 'title', name: 'Title', kind: 'other' },
];

/**
 * Builds a fake project holding one item per issue given, each in the column named.
 * @param columns Each issue's column, or undefined for an item in none.
 * @param values Each issue's text values, by field name.
 * @returns Returns the project.
 */
function project(
  columns: Readonly<Record<number, string | undefined>>,
  values: Readonly<Record<number, Readonly<Record<string, string>>>> = {},
): HostedProjectBoard {
  return {
    project: { id: 'P', owner: 'octo', number: 1, title: 'Agents', url: 'u', closed: false },
    fields: FIELDS,
    statusField: 'status',
    items: Object.entries(columns).map(([issue, column]: [string, string | undefined]) => ({
      id: `item:${issue}`,
      issue: Number(issue),
      values: { ...(column === undefined ? {} : { Status: column }), ...values[Number(issue)] },
    })),
  };
}

/**
 * Builds a card.
 * @param issue The issue.
 * @param stage Its stage.
 * @param extra The rest of it.
 * @returns Returns the card.
 */
function card(
  issue: number,
  stage: ProjectCard['stage'],
  extra: Partial<ProjectCard> = {},
): ProjectCard {
  return { issue, stage, tracked: false, ...extra };
}

/**
 * Builds a tracked card, worked by Agent 2.
 * @param issue The issue.
 * @param stage Its stage.
 * @param extra The rest of it.
 * @returns Returns the card.
 */
function tracked(
  issue: number,
  stage: ProjectCard['stage'],
  extra: Partial<ProjectCard> = {},
): ProjectCard {
  return card(issue, stage, { tracked: true, agent: 'Agent 2', ...extra });
}

/**
 * Remembers the cards as placed in the columns given.
 * @param placed Each issue's column.
 * @param kept Whether this Studio keeps them.
 * @returns Returns the memory.
 */
function remembered(
  placed: Readonly<Record<number, string>>,
  kept: boolean = false,
): ProjectSyncMemory {
  return new Map<number, ProjectCardMemory>(
    Object.entries(placed).map(([issue, column]: [string, string]) => [
      Number(issue),
      { placed: column, ...(kept ? { kept } : {}) },
    ]),
  );
}

/**
 * Reads the column a change sets, if any.
 * @param plan The plan.
 * @param issue The issue.
 * @returns Returns the option chosen, or undefined when the column is left.
 */
function columnSet(plan: ProjectSyncPlan, issue: number): string | undefined {
  const value: HostedProjectFieldValue | undefined = plan.changes
    .find((change) => change.issue === issue)
    ?.values.find((candidate) => candidate.field === 'status');
  return value !== undefined && 'option' in value ? value.option : undefined;
}

/**
 * Reads the text a change sets on a field, if any.
 * @param plan The plan.
 * @param issue The issue.
 * @param field The field's identifier.
 * @returns Returns the text, null when cleared, or undefined when the field is left.
 */
function textSet(plan: ProjectSyncPlan, issue: number, field: string): string | null | undefined {
  const value: HostedProjectFieldValue | undefined = plan.changes
    .find((change) => change.issue === issue)
    ?.values.find((candidate) => candidate.field === field);
  return value !== undefined && 'text' in value ? value.text : undefined;
}

describe('the project mapping (#1681)', () => {
  const TEAM: BoardConfig = {
    columns: [
      { name: 'To do', stages: ['open'] },
      { name: 'Doing', stages: ['in-progress', 'testing'] },
      { name: 'Shipping', stages: ['done', 'pull-request', 'review'] },
      { name: 'Finished', stages: ['merged', 'closed'] },
    ],
  };

  it('statusOf_withNoSettings_isStudiosOwnNameForTheStage', () => {
    expect(projectStatusOf('in-progress', {})).toBe('In Progress');
    expect(projectStatusOf('pull-request', {})).toBe('Pull Request');
  });

  it('statusOf_withTeamColumns_isTheNameOfTheColumnHoldingTheStage', () => {
    expect(projectStatusOf('testing', TEAM)).toBe('Doing');
    expect(projectStatusOf('closed', TEAM)).toBe('Finished');
  });

  it('statusOf_aStageTheProjectSettingNames_goesWhereItSays', () => {
    const config: BoardConfig = {
      ...TEAM,
      project: { owner: 'octo', number: 1, statuses: { testing: 'QA' } },
    };

    expect(projectStatusOf('testing', config)).toBe('QA');
    expect(projectStatusOf('in-progress', config)).toBe('Doing');
  });

  it('statusesOf_studiosOwnBoard_isAColumnPerStage_inOrder', () => {
    expect(STUDIO_COLUMNS).toEqual([
      'Open',
      'In Progress',
      'Testing',
      'Done',
      'Pull Request',
      'Review',
      'Merged',
      'Closed',
    ]);
  });

  it('statusesOf_aTeamsBoard_isItsColumns_eachOnce', () => {
    expect(projectStatusesOf(TEAM)).toEqual(['To do', 'Doing', 'Shipping', 'Finished']);
  });

  it('missingFields_ofAProjectWithNone_areAllFive', () => {
    expect(missingProjectFields(FIELDS.slice(0, 1))).toEqual([
      'Agent',
      'Branch',
      'Pull request',
      'Note',
      'Needs you',
    ]);
    expect(missingProjectFields(FIELDS)).toEqual([]);
  });

  it('additions_areTheCardsTheProjectLacks_butNotFinishedWork', () => {
    const cards: readonly ProjectCard[] = [
      card(1, 'open'),
      card(2, 'in-progress'),
      card(3, 'merged'),
      card(4, 'closed'),
    ];

    expect(projectAdditions(cards, project({ 1: 'Open' }))).toEqual([2]);
  });
});

describe('the project cards (#1681)', () => {
  /**
   * Builds an open issue.
   * @param number Its number.
   * @param state Its state.
   * @returns Returns the issue.
   */
  function issue(number: number, state: 'open' | 'closed' = 'open'): HostedIssue {
    return {
      number,
      title: `Issue ${number}`,
      author: 'a',
      url: `https://github.com/o/r/issues/${number}`,
      labels: [],
      assignees: [],
      state,
      body: '',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      commentCount: 0,
    };
  }

  /**
   * Builds an entry an agent reported.
   * @param issueNumber The issue.
   * @param extra The rest of it.
   * @returns Returns the entry.
   */
  function entry(issueNumber: number, extra: Partial<AgentBoardEntry> = {}): AgentBoardEntry {
    return { issue: issueNumber, stage: 'in-progress', worker: 'Agent 1', updatedAt: 1, ...extra };
  }

  const PULL: HostedPullRequest = {
    number: 9,
    state: 'open',
    title: 'Fix',
    author: 'a',
    url: 'https://github.com/o/r/pull/9',
    draft: false,
    headRef: 'fix/2',
    fetchRef: 'refs/pull/9/head',
    checks: 'none',
  };

  it('cardsOf_anIssueNobodyClaimed_isOpenAndUntracked', () => {
    expect(
      projectCardsOf({ issues: [issue(1)], recentIssues: [], pullRequests: [], entries: [] }),
    ).toEqual([{ issue: 1, stage: 'open', tracked: false }]);
  });

  it('cardsOf_aClaimedIssue_isTracked_atItsReportedStage_withItsWorkersWords', () => {
    expect(
      projectCardsOf({
        issues: [issue(2)],
        recentIssues: [],
        pullRequests: [],
        entries: [
          entry(2, { stage: 'testing', branch: 'fix/2', note: 'Testing', needsYou: 'A key' }),
        ],
      }),
    ).toEqual([
      {
        issue: 2,
        stage: 'testing',
        tracked: true,
        agent: 'Agent 1',
        branch: 'fix/2',
        note: 'Testing',
        needsYou: 'A key',
      },
    ]);
  });

  it('cardsOf_aClaimedIssueWithAPullRequest_isAtPullRequest_withItsAddress', () => {
    const [cardOf]: readonly ProjectCard[] = projectCardsOf({
      issues: [issue(2)],
      recentIssues: [],
      pullRequests: [PULL],
      entries: [entry(2, { branch: 'fix/2' })],
    });

    expect(cardOf).toMatchObject({
      stage: 'pull-request',
      tracked: true,
      pullRequest: 'https://github.com/o/r/pull/9',
    });
  });

  it('cardsOf_anIssueOnlyPartsOfWhichAreClaimed_isInProgressAndTracked_byEveryWorker', () => {
    const [cardOf]: readonly ProjectCard[] = projectCardsOf({
      issues: [issue(3)],
      recentIssues: [],
      pullRequests: [],
      entries: [
        entry(3, { part: 'Spike 1', worker: 'Agent 1' }),
        entry(3, { part: 'Spike 2', worker: 'Agent 2' }),
        entry(3, { part: 'Spike 3', worker: 'Agent 3', stage: 'done' }),
      ],
    });

    expect(cardOf).toEqual({
      issue: 3,
      stage: 'in-progress',
      tracked: true,
      agent: 'Agent 1, Agent 2',
    });
  });

  it('cardsOf_workStudioFoundFinished_staysFinished_onceTheHostsListsNoLongerReachIt', () => {
    expect(
      projectCardsOf({
        issues: [],
        recentIssues: [],
        pullRequests: [],
        entries: [entry(5, { finished: 'merged' })],
      }),
    ).toEqual([{ issue: 5, stage: 'merged', tracked: false }]);
  });

  it('cardsOf_workFoundFinished_thatTheHostSaysIsOpenAgain_isNotFinished', () => {
    const [cardOf]: readonly ProjectCard[] = projectCardsOf({
      issues: [issue(5)],
      recentIssues: [],
      pullRequests: [],
      entries: [entry(5, { finished: 'closed' })],
    });

    expect(cardOf).toMatchObject({ stage: 'in-progress', tracked: true });
  });

  it('cardsOf_aClaimedIssueSinceClosed_isClosedAndNoLongerTracked', () => {
    expect(
      projectCardsOf({
        issues: [],
        recentIssues: [issue(4, 'closed')],
        pullRequests: [],
        entries: [entry(4, { note: 'Nearly' })],
      }),
    ).toEqual([{ issue: 4, stage: 'closed', tracked: false }]);
  });
});

describe('planning a sync against a fake project (#1681)', () => {
  const NOTE: string =
    "Moved back to Testing: Agent 2 is working this. To stop an agent, tell it; moving its card doesn't.";

  it('plan_aNewItemInNoColumn_isPutWhereStudiosBoardHasIt_withItsFields', () => {
    const plan: ProjectSyncPlan = planProjectSync(
      [tracked(1, 'testing', { branch: 'fix/1', note: 'Running the specs' })],
      project({ 1: undefined }),
      {},
      EMPTY_PROJECT_SYNC_MEMORY,
    );

    expect(columnSet(plan, 1)).toBe('option:Testing');
    expect(textSet(plan, 1, 'agent')).toBe('Agent 2');
    expect(textSet(plan, 1, 'branch')).toBe('fix/1');
    expect(textSet(plan, 1, 'note')).toBe('Running the specs');
    expect(plan.memory.get(1)).toEqual({
      placed: 'Testing',
      kept: true,
      written: { Agent: 'Agent 2', Branch: 'fix/1', Note: 'Running the specs' },
    });
    expect(plan.problems).toEqual([]);
  });

  it('plan_anUntrackedCardInNoColumn_isPlacedToo_butGetsNoFields', () => {
    const plan: ProjectSyncPlan = planProjectSync(
      [card(1, 'open', { pullRequest: '#9' })],
      project({ 1: undefined }),
      {},
      EMPTY_PROJECT_SYNC_MEMORY,
    );

    expect(columnSet(plan, 1)).toBe('option:Open');
    expect(textSet(plan, 1, 'pr')).toBeUndefined();
  });

  it('plan_aCardAlreadyWhereItBelongs_withItsFields_changesNothing', () => {
    const plan: ProjectSyncPlan = planProjectSync(
      [card(1, 'open')],
      project({ 1: 'Open' }),
      {},
      remembered({ 1: 'Open' }),
    );

    expect(plan.changes).toEqual([]);
  });

  it('plan_aCardStudiosBoardMoved_isMovedOnTheProject', () => {
    const plan: ProjectSyncPlan = planProjectSync(
      [tracked(1, 'review')],
      project({ 1: 'Testing' }, { 1: { Agent: 'Agent 2' } }),
      {},
      remembered({ 1: 'Testing' }, true),
    );

    expect(columnSet(plan, 1)).toBe('option:Review');
    expect(plan.changes[0].movedBack).toBe(false);
    expect(plan.memory.get(1)?.placed).toBe('Review');
  });

  it('plan_finishedWorkThisStudioKept_goesToItsLastColumnOnce_thenIsLetGo', () => {
    const first: ProjectSyncPlan = planProjectSync(
      [card(1, 'merged')],
      project({ 1: 'Review' }, { 1: { Agent: 'Agent 2' } }),
      {},
      new Map([[1, { placed: 'Review', kept: true, written: { Agent: 'Agent 2' } }]]),
    );

    expect(columnSet(first, 1)).toBe('option:Merged');
    expect(textSet(first, 1, 'agent')).toBeNull();
    expect(first.memory.get(1)?.kept).toBeUndefined();
  });

  it('plan_aTeamsColumnsAndNames_mapTheStageOntoTheProjectsColumn', () => {
    const config: BoardConfig = {
      columns: [
        { name: 'Backlog', stages: ['open'] },
        { name: 'Doing', stages: ['in-progress', 'testing', 'done', 'pull-request', 'review'] },
        { name: 'Shipped', stages: ['merged', 'closed'] },
      ],
      project: { owner: 'octo', number: 1, statuses: { open: 'Todo' } },
    };
    const board: HostedProjectBoard = {
      ...project({ 1: undefined, 2: undefined }),
      fields: [
        {
          id: 'status',
          name: 'Status',
          kind: 'singleSelect',
          options: [
            { id: 'todo', name: 'Todo' },
            { id: 'doing', name: 'doing' },
            { id: 'shipped', name: 'Shipped' },
          ],
        },
      ],
    };

    const plan: ProjectSyncPlan = planProjectSync(
      [card(1, 'open'), tracked(2, 'testing')],
      board,
      config,
      EMPTY_PROJECT_SYNC_MEMORY,
    );

    expect(columnSet(plan, 1)).toBe('todo');
    // Matched in any case, as GitHub shows its columns.
    expect(columnSet(plan, 2)).toBe('doing');
  });

  it('plan_aColumnTheProjectLacks_isAProblem_andTheCardIsLeft', () => {
    const board: HostedProjectBoard = {
      ...project({ 1: 'Todo' }),
      fields: [
        {
          id: 'status',
          name: 'Status',
          kind: 'singleSelect',
          options: [{ id: 'todo', name: 'Todo' }],
        },
      ],
    };

    const plan: ProjectSyncPlan = planProjectSync(
      [tracked(1, 'review')],
      board,
      {},
      remembered({ 1: 'Todo' }, true),
    );

    expect(columnSet(plan, 1)).toBeUndefined();
    expect(plan.problems).toEqual([
      "The project's Status has no “Review” column. Add it on GitHub, or name another for it in .studio/board.json.",
    ]);
  });

  it('plan_aProjectWithNoStatusField_isAProblem', () => {
    const plan: ProjectSyncPlan = planProjectSync(
      [card(1, 'open')],
      { ...project({ 1: undefined }), statusField: undefined },
      {},
      EMPTY_PROJECT_SYNC_MEMORY,
    );

    expect(plan.problems[0]).toContain('has no Status field');
  });

  describe('rule 1: an untracked card moved on GitHub', () => {
    it('plan_isLeftWhereItWasPut', () => {
      const plan: ProjectSyncPlan = planProjectSync(
        [card(1, 'open')],
        project({ 1: 'Review' }),
        {},
        remembered({ 1: 'Open' }),
      );

      expect(plan.changes).toEqual([]);
      expect(plan.memory.get(1)?.placed).toBe('Open');
    });

    it('plan_staysLeft_onTheNextSync', () => {
      const first: ProjectSyncPlan = planProjectSync(
        [card(1, 'open')],
        project({ 1: 'Review' }),
        {},
        remembered({ 1: 'Open' }),
      );

      const second: ProjectSyncPlan = planProjectSync(
        [card(1, 'open')],
        project({ 1: 'Review' }),
        {},
        first.memory,
      );

      expect(second.changes).toEqual([]);
    });

    it('plan_staysLeft_evenWhenItsFactsMove_sinceNoAgentHereWorksIt', () => {
      const plan: ProjectSyncPlan = planProjectSync(
        [card(1, 'pull-request', { pullRequest: '#9' })],
        project({ 1: 'Review' }),
        {},
        remembered({ 1: 'Open' }),
      );

      expect(plan.changes).toEqual([]);
    });

    it('plan_foundElsewhereOnAFreshStart_isLeftWhereItIs', () => {
      const plan: ProjectSyncPlan = planProjectSync(
        [card(1, 'open')],
        project({ 1: 'Testing' }),
        {},
        EMPTY_PROJECT_SYNC_MEMORY,
      );

      expect(plan.changes).toEqual([]);
      expect(plan.memory.get(1)?.placed).toBe('Open');
    });
  });

  describe('rule 2: a tracked card moved on GitHub', () => {
    it('plan_isPutBackWhereItsAgentHasIt_withANoteSayingWhy', () => {
      const plan: ProjectSyncPlan = planProjectSync(
        [tracked(1, 'testing', { note: 'Running the specs' })],
        project({ 1: 'Closed' }, { 1: { Agent: 'Agent 2', Note: 'Running the specs' } }),
        {},
        remembered({ 1: 'Testing' }, true),
      );

      expect(columnSet(plan, 1)).toBe('option:Testing');
      expect(plan.changes[0].movedBack).toBe(true);
      expect(textSet(plan, 1, 'note')).toBe(NOTE);
    });

    it('plan_keepsTheNote_untilTheAgentSaysSomethingNew', () => {
      const first: ProjectSyncPlan = planProjectSync(
        [tracked(1, 'testing', { note: 'Running the specs' })],
        project({ 1: 'Closed' }),
        {},
        remembered({ 1: 'Testing' }, true),
      );
      const settled: HostedProjectBoard = project(
        { 1: 'Testing' },
        { 1: { Agent: 'Agent 2', Note: NOTE } },
      );

      const unchanged: ProjectSyncPlan = planProjectSync(
        [tracked(1, 'testing', { note: 'Running the specs' })],
        settled,
        {},
        first.memory,
      );
      const said: ProjectSyncPlan = planProjectSync(
        [tracked(1, 'testing', { note: 'Specs pass' })],
        settled,
        {},
        unchanged.memory,
      );

      expect(unchanged.changes).toEqual([]);
      expect(textSet(said, 1, 'note')).toBe('Specs pass');
      expect(said.memory.get(1)?.movedBack).toBeUndefined();
    });

    it('plan_foundElsewhereOnAFreshStart_isPutRight_withoutANote', () => {
      const plan: ProjectSyncPlan = planProjectSync(
        [tracked(1, 'in-progress')],
        project({ 1: 'Open' }, { 1: { Agent: 'Agent 2' } }),
        {},
        EMPTY_PROJECT_SYNC_MEMORY,
      );

      expect(columnSet(plan, 1)).toBe('option:In Progress');
      expect(plan.changes[0].movedBack).toBe(false);
    });

    it('plan_onceItsWorkFinishes_isNoLongerPutBack', () => {
      const plan: ProjectSyncPlan = planProjectSync(
        [card(1, 'merged')],
        project({ 1: 'Testing' }),
        {},
        remembered({ 1: 'Merged' }),
      );

      expect(plan.changes).toEqual([]);
    });
  });

  describe('two Studios on one project', () => {
    it('plan_anotherStudiosCard_isNeitherMovedNorHasItsFieldsCleared', () => {
      // Machine A's agent works #1; machine B knows nothing of it.
      const board: HostedProjectBoard = project(
        { 1: 'Testing' },
        { 1: { Agent: 'Agent 7', Note: 'On machine A' } },
      );

      const onB: ProjectSyncPlan = planProjectSync(
        [card(1, 'open')],
        board,
        {},
        EMPTY_PROJECT_SYNC_MEMORY,
      );
      const onBAgain: ProjectSyncPlan = planProjectSync([card(1, 'open')], board, {}, onB.memory);

      expect(onB.changes).toEqual([]);
      expect(onBAgain.changes).toEqual([]);
    });

    it('plan_aCardThisStudioLetGo_clearsOnlyWhatItWrote_whereItStillShows', () => {
      const memory: ProjectSyncMemory = new Map([
        [1, { placed: 'Testing', kept: true, written: { Agent: 'Agent 2', Note: 'Mine' } }],
      ]);

      const plan: ProjectSyncPlan = planProjectSync(
        [card(1, 'open')],
        project({ 1: 'Testing' }, { 1: { Agent: 'Agent 2', Note: 'Someone else’s' } }),
        {},
        memory,
      );

      expect(textSet(plan, 1, 'agent')).toBeNull();
      expect(textSet(plan, 1, 'note')).toBeUndefined();
      expect(columnSet(plan, 1)).toBeUndefined();
      expect(plan.memory.get(1)?.written).toBeUndefined();
    });

    it('plan_aKeptCardsEmptyField_isClearedOnlyWhenItShowsWhatThisStudioWrote', () => {
      const memory: ProjectSyncMemory = new Map([
        [1, { placed: 'Testing', kept: true, written: { 'Needs you': 'A key' } }],
      ]);

      const plan: ProjectSyncPlan = planProjectSync(
        [tracked(1, 'testing')],
        project({ 1: 'Testing' }, { 1: { Agent: 'Agent 2', 'Needs you': 'A key' } }),
        {},
        memory,
      );

      expect(textSet(plan, 1, 'needs')).toBeNull();
    });

    it('plan_aCardShowingWordsThisStudioNeitherWroteNorWouldWrite_isLeftAlone_andSaysWhy', () => {
      // Two computers' agents on parts of one issue: the other Studio's words are on the card.
      const plan: ProjectSyncPlan = planProjectSync(
        [tracked(1, 'review', { note: 'Mine' })],
        project({ 1: 'Testing' }, { 1: { Agent: 'Agent 7', Note: 'Theirs' } }),
        {},
        remembered({ 1: 'Testing' }, true),
      );

      expect(plan.changes).toEqual([]);
      expect(plan.problems).toEqual([
        'Another Studio is working #1 too, so this one leaves its card on GitHub alone.',
      ]);
      expect(plan.memory.get(1)).toEqual({ placed: 'Testing', kept: true });
    });

    it('plan_aCardShowingOnlyWhatThisStudioWroteOrWants_isNotContested', () => {
      const memory: ProjectSyncMemory = new Map([
        [1, { placed: 'Testing', kept: true, written: { Note: 'Old words' } }],
      ]);

      const plan: ProjectSyncPlan = planProjectSync(
        [tracked(1, 'testing', { note: 'New words' })],
        project({ 1: 'Testing' }, { 1: { Agent: 'Agent 2', Note: 'Old words' } }),
        {},
        memory,
      );

      expect(textSet(plan, 1, 'note')).toBe('New words');
      expect(plan.problems).toEqual([]);
    });

    it('plan_aCardThatLeftTheBoard_clearsWhatThisStudioWrote_andIsForgotten', () => {
      const memory: ProjectSyncMemory = new Map([
        [1, { placed: 'Testing', kept: true, written: { Agent: 'Agent 2' } }],
      ]);

      const plan: ProjectSyncPlan = planProjectSync(
        [],
        project({ 1: 'Testing' }, { 1: { Agent: 'Agent 2' } }),
        {},
        memory,
      );

      expect(textSet(plan, 1, 'agent')).toBeNull();
      expect(plan.memory.has(1)).toBe(false);
    });
  });

  it('additions_ofAProjectReadOnlyInPart_areNone', () => {
    expect(projectAdditions([card(1, 'open')], { ...project({}), complete: false })).toEqual([]);
  });

  it('plan_leavesItemsOfIssuesNotOnTheBoard', () => {
    const plan: ProjectSyncPlan = planProjectSync(
      [card(1, 'open')],
      project({ 1: 'Open', 99: 'Review' }),
      {},
      remembered({ 1: 'Open' }),
    );

    expect(plan.changes).toEqual([]);
  });
});
