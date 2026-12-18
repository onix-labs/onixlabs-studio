/**
 * How Studio keeps a project board on the repository's host (GitHub Projects) in step with its agent
 * work board (#1681): which column each card goes to, which fields it carries, and what changes a sync
 * makes. Pure, so it is specified against a fake project, and platform-neutral.
 *
 * The host's board is a window onto Studio's (ruled 2026-12-02). Studio puts every card where its own
 * board has it as the card moves. Someone moving a card on the host is then:
 * - for a card no agent is working (untracked): left where they put it, until Studio's own board next
 *   moves it;
 * - for a card an agent is working (tracked): put back where the agent has it, with a note saying why.
 *   An agent is stopped by telling it, not by moving its card.
 *
 * Only an issue's own card is kept on the host: the parts of an issue (#1756) share its one item there,
 * since the host holds each issue once.
 */
import type { AgentBoardEntry } from './agent-board-channels';
import {
  BOARD_STAGE_NAMES,
  BOARD_STAGES,
  type BoardColumnConfig,
  type BoardConfig,
  type BoardStage,
} from './board-config';
import { workPullRequestOf, workStageOf } from './board-stage';
import type {
  HostedIssue,
  HostedProjectBoard,
  HostedProjectField,
  HostedProjectFieldValue,
  HostedProjectItem,
  HostedProjectOption,
  HostedPullRequest,
} from './hosting-protocol';

/**
 * Names the text fields Studio keeps on each card beside its column.
 */
export type ProjectTextField = 'agent' | 'branch' | 'pullRequest' | 'note' | 'needsYou';

/**
 * The name each text field has on the project. Plain English, as they are shared by everyone who sees
 * the project, whatever language their Studio speaks.
 */
export const PROJECT_TEXT_FIELDS: Readonly<Record<ProjectTextField, string>> = {
  agent: 'Agent',
  branch: 'Branch',
  pullRequest: 'Pull request',
  note: 'Note',
  needsYou: 'Needs you',
};

/**
 * The text fields, in the order they are added to a project.
 */
const TEXT_FIELDS: readonly ProjectTextField[] = [
  'agent',
  'branch',
  'pullRequest',
  'note',
  'needsYou',
];

/**
 * The longest text Studio writes to a field: the host's own limit is a little over this.
 */
const TEXT_LIMIT: number = 1000;

/**
 * Describes a card as it is kept on the project: its issue, the stage Studio's board has it at, whether
 * an agent is working it, and what its text fields say.
 */
export interface ProjectCard {
  /**
   * Gets the issue's number.
   */
  readonly issue: number;

  /**
   * Gets the stage Studio's board has it at.
   */
  readonly stage: BoardStage;

  /**
   * Gets whether an agent is working it: it, or a part of it, is claimed, and it is not finished.
   */
  readonly tracked: boolean;

  /**
   * Gets who is working it, or undefined when nobody is.
   */
  readonly agent?: string;

  /**
   * Gets the branch its work is on, or undefined when none is known.
   */
  readonly branch?: string;

  /**
   * Gets its pull request's address, or undefined when it has none.
   */
  readonly pullRequest?: string;

  /**
   * Gets the latest thing its worker said, or undefined when there is nothing to say.
   */
  readonly note?: string;

  /**
   * Gets what it waits on the user for, or undefined when it waits on nothing.
   */
  readonly needsYou?: string;
}

/**
 * Describes what a repository's project cards are worked out from: what the host says, and what the
 * agents said.
 */
export interface ProjectCardSources {
  /**
   * Gets the repository's open issues.
   */
  readonly issues: readonly HostedIssue[];

  /**
   * Gets its recently updated issues of every state, to learn which claimed issues closed.
   */
  readonly recentIssues: readonly HostedIssue[];

  /**
   * Gets its recent pull requests of every state.
   */
  readonly pullRequests: readonly HostedPullRequest[];

  /**
   * Gets what the agents said about its issues and their parts.
   */
  readonly entries: readonly AgentBoardEntry[];
}

/**
 * Works out the card each issue has on the project, as Studio's own board places it: every open issue,
 * and every issue an agent claimed, or claimed a part of (#1756). An issue only parts of which are
 * claimed is In Progress while its own facts say no more than Open, since agents are on it; its agent is
 * every part's worker still at it.
 * @param sources What the cards are worked out from.
 * @returns Returns the cards, in issue order.
 */
export function projectCardsOf(sources: ProjectCardSources): readonly ProjectCard[] {
  const own: Map<number, AgentBoardEntry> = new Map<number, AgentBoardEntry>();
  const parts: Map<number, AgentBoardEntry[]> = new Map<number, AgentBoardEntry[]>();
  for (const entry of sources.entries) {
    if (entry.part === undefined) {
      own.set(entry.issue, entry);
    } else if (entry.stage !== 'done') {
      parts.set(entry.issue, [...(parts.get(entry.issue) ?? []), entry]);
    }
  }
  const known: Map<number, HostedIssue> = new Map<number, HostedIssue>();
  for (const issue of [...sources.recentIssues, ...sources.issues]) {
    known.set(issue.number, issue);
  }
  const numbers: readonly number[] = [
    ...new Set<number>([
      ...sources.issues.map((issue: HostedIssue): number => issue.number),
      ...own.keys(),
      ...parts.keys(),
    ]),
  ].sort((left: number, right: number): number => left - right);
  return numbers.map((issue: number): ProjectCard =>
    cardOf(issue, known.get(issue), own.get(issue), parts.get(issue) ?? [], sources.pullRequests),
  );
}

/**
 * Works out one issue's card.
 * @param number The issue's number.
 * @param issue The issue, or undefined when it was not read.
 * @param entry What its worker said about it, or undefined when nobody claimed it.
 * @param parts Its parts still being worked.
 * @param pullRequests The repository's pull requests.
 * @returns Returns the card.
 */
function cardOf(
  number: number,
  issue: HostedIssue | undefined,
  entry: AgentBoardEntry | undefined,
  parts: readonly AgentBoardEntry[],
  pullRequests: readonly HostedPullRequest[],
): ProjectCard {
  const pullRequest: HostedPullRequest | undefined = workPullRequestOf(number, entry, pullRequests);
  const facts: BoardStage = workStageOf(issue, entry, pullRequest);
  const stage: BoardStage = facts === 'open' && parts.length > 0 ? 'in-progress' : facts;
  const finished: boolean = stage === 'merged' || stage === 'closed';
  const workers: readonly string[] = [
    ...new Set<string>([
      ...(entry === undefined ? [] : [entry.worker]),
      ...parts.map((part: AgentBoardEntry): string => part.worker),
    ]),
  ];
  const branch: string | undefined =
    entry?.branch ?? (pullRequest?.fromFork === true ? undefined : pullRequest?.headRef);
  const needsYou: string | undefined =
    entry?.needsYou ??
    parts.find((part: AgentBoardEntry): boolean => part.needsYou !== undefined)?.needsYou;
  return {
    issue: number,
    stage,
    tracked: !finished && workers.length > 0,
    ...(finished || workers.length === 0 ? {} : { agent: workers.join(', ') }),
    ...(branch === undefined ? {} : { branch }),
    ...(pullRequest === undefined
      ? {}
      : { pullRequest: pullRequest.url.length > 0 ? pullRequest.url : `#${pullRequest.number}` }),
    ...(finished || entry?.note === undefined ? {} : { note: entry.note }),
    ...(finished || needsYou === undefined ? {} : { needsYou }),
  };
}

/**
 * Works out the project column a stage goes to: the one the team named for it in `.studio/board.json`,
 * else the name of the team's column holding it, else Studio's own name for it.
 * @param stage The stage.
 * @param config The team's board settings.
 * @returns Returns the column's name.
 */
export function projectStatusOf(stage: BoardStage, config: BoardConfig): string {
  const named: string | undefined = config.project?.statuses?.[stage];
  if (named !== undefined) {
    return named;
  }
  const column: BoardColumnConfig | undefined = config.columns?.find(
    (candidate: BoardColumnConfig): boolean => candidate.stages.includes(stage),
  );
  return column?.name ?? BOARD_STAGE_NAMES[stage];
}

/**
 * Lists the columns a project needs for the board, each once, in the order work reaches them: what a
 * project Studio creates is given.
 * @param config The team's board settings.
 * @returns Returns the columns' names.
 */
export function projectStatusesOf(config: BoardConfig): readonly string[] {
  return [
    ...new Set<string>(
      BOARD_STAGES.map((stage: BoardStage): string => projectStatusOf(stage, config)),
    ),
  ];
}

/**
 * Lists the text fields a project lacks, by name, so they can be added before a sync writes them.
 * @param fields The project's fields.
 * @returns Returns the names of those it lacks.
 */
export function missingProjectFields(fields: readonly HostedProjectField[]): readonly string[] {
  return TEXT_FIELDS.map((field: ProjectTextField): string => PROJECT_TEXT_FIELDS[field]).filter(
    (name: string): boolean => fieldNamed(fields, name, 'text') === undefined,
  );
}

/**
 * Lists the issues whose cards the project lacks and should have: every card but those whose work
 * finished, which would only crowd the project's last columns with work it never saw.
 * @param cards The cards.
 * @param board The project, as read.
 * @returns Returns the issues to add, in order.
 */
export function projectAdditions(
  cards: readonly ProjectCard[],
  board: HostedProjectBoard,
): readonly number[] {
  const held: ReadonlySet<number> = new Set<number>(
    board.items
      .map((item: HostedProjectItem): number | undefined => item.issue)
      .filter((issue: number | undefined): issue is number => issue !== undefined),
  );
  return cards
    .filter(
      (card: ProjectCard): boolean =>
        !held.has(card.issue) && card.stage !== 'merged' && card.stage !== 'closed',
    )
    .map((card: ProjectCard): number => card.issue);
}

/**
 * Describes a card put back after someone moved it on the host, and the note left on it.
 */
export interface ProjectMoveBack {
  /**
   * Gets the note left on the card.
   */
  readonly note: string;

  /**
   * Gets the card's own note when it was put back: once its worker says something new, that shows
   * instead.
   */
  readonly cardNote: string | undefined;
}

/**
 * Describes what a sync remembers between runs, for one project.
 */
export interface ProjectSyncMemory {
  /**
   * Gets, by issue, the column Studio last put the card in, or found it in and left it. A card in
   * another column since was moved on the host; Studio's own board moving it changes what it should be.
   */
  readonly placed: ReadonlyMap<number, string>;

  /**
   * Gets, by issue, the cards put back and the note left on each.
   */
  readonly movedBack: ReadonlyMap<number, ProjectMoveBack>;
}

/**
 * What a sync remembers before its first run.
 */
export const EMPTY_PROJECT_SYNC_MEMORY: ProjectSyncMemory = {
  placed: new Map<number, string>(),
  movedBack: new Map<number, ProjectMoveBack>(),
};

/**
 * Describes the change one card on the project needs.
 */
export interface ProjectItemChange {
  /**
   * Gets the item's identifier.
   */
  readonly item: string;

  /**
   * Gets the issue it holds.
   */
  readonly issue: number;

  /**
   * Gets the values to set.
   */
  readonly values: readonly HostedProjectFieldValue[];

  /**
   * Gets whether it is a tracked card being put back where its agent has it.
   */
  readonly movedBack: boolean;
}

/**
 * Describes what a sync is to do, and what it then remembers.
 */
export interface ProjectSyncPlan {
  /**
   * Gets the changes to make, one per card that needs any.
   */
  readonly changes: readonly ProjectItemChange[];

  /**
   * Gets what to remember once they are made.
   */
  readonly memory: ProjectSyncMemory;

  /**
   * Gets what keeps the project from matching the board, in a sentence each: a column it lacks, say.
   */
  readonly problems: readonly string[];
}

/**
 * Plans a sync: for each card on the project, which column it goes to by the two rules, and which of
 * its text fields need changing.
 *
 * A card's column is Studio's to set when Studio's own board moved it since the last sync, or when it is
 * new to the project or to this sync. A card in another column than Studio put it in was moved on the
 * host: one an agent is working is put back, with a note saying why; any other stays where it was put,
 * and is remembered as left there.
 * @param cards The cards, as Studio's board has them.
 * @param board The project, as read.
 * @param config The team's board settings, which say which column each stage goes to.
 * @param memory What the last sync remembered.
 * @returns Returns the plan.
 */
export function planProjectSync(
  cards: readonly ProjectCard[],
  board: HostedProjectBoard,
  config: BoardConfig,
  memory: ProjectSyncMemory,
): ProjectSyncPlan {
  const status: HostedProjectField | undefined = board.fields.find(
    (field: HostedProjectField): boolean => field.id === board.statusField,
  );
  const items: ReadonlyMap<number, HostedProjectItem> = new Map<number, HostedProjectItem>(
    board.items
      .filter((item: HostedProjectItem): boolean => item.issue !== undefined)
      .map((item: HostedProjectItem): [number, HostedProjectItem] => [item.issue!, item]),
  );
  const problems: Set<string> = new Set<string>();
  if (status === undefined) {
    problems.add(`The project “${board.project.title}” has no Status field to keep columns in.`);
  }
  const placed: Map<number, string> = new Map<number, string>(memory.placed);
  const movedBack: Map<number, ProjectMoveBack> = new Map<number, ProjectMoveBack>(
    memory.movedBack,
  );
  const changes: ProjectItemChange[] = [];
  for (const card of cards) {
    const item: HostedProjectItem | undefined = items.get(card.issue);
    if (item === undefined) {
      continue;
    }
    const column: ColumnDecision = decideColumn({
      card,
      item,
      status,
      config,
      placed: memory.placed.get(card.issue),
      movedBack: movedBack.get(card.issue),
    });
    if (column.problem !== undefined) {
      problems.add(column.problem);
    }
    if (column.placed !== undefined) {
      placed.set(card.issue, column.placed);
    }
    if (column.note === null) {
      movedBack.delete(card.issue);
    } else if (column.note !== undefined) {
      movedBack.set(card.issue, { note: column.note, cardNote: card.note });
    }
    const note: string | undefined = movedBack.get(card.issue)?.note ?? card.note;
    const values: readonly HostedProjectFieldValue[] = [
      ...(column.value === undefined ? [] : [column.value]),
      ...textChanges(card, note, item, board.fields),
    ];
    if (values.length > 0) {
      changes.push({
        item: item.id,
        issue: card.issue,
        values,
        movedBack: column.note !== undefined && column.note !== null,
      });
    }
  }
  return { changes, memory: { placed, movedBack }, problems: [...problems] };
}

/**
 * Describes what a sync decides about a card's column.
 */
interface ColumnDecision {
  /**
   * Gets the column to set, or undefined to leave it.
   */
  readonly value?: HostedProjectFieldValue;

  /**
   * Gets the column to remember the card in, or undefined to remember what was remembered.
   */
  readonly placed?: string;

  /**
   * Gets the note to leave on a card put back, null to drop one left before, or undefined to keep any.
   */
  readonly note?: string | null;

  /**
   * Gets what kept the card from its column, or undefined when nothing did.
   */
  readonly problem?: string;
}

/**
 * Describes what a sync decides a card's column from.
 */
interface ColumnFacts {
  /**
   * Gets the card, as Studio's board has it.
   */
  readonly card: ProjectCard;

  /**
   * Gets its item on the project.
   */
  readonly item: HostedProjectItem;

  /**
   * Gets the project's Status field, or undefined when it has none.
   */
  readonly status: HostedProjectField | undefined;

  /**
   * Gets the team's board settings.
   */
  readonly config: BoardConfig;

  /**
   * Gets the column the last sync remembered the card in, or undefined when it remembers none.
   */
  readonly placed: string | undefined;

  /**
   * Gets the note left when the card was last put back, or undefined when it was not.
   */
  readonly movedBack: ProjectMoveBack | undefined;
}

/**
 * Decides a card's column by the two rules.
 * @param facts What it is decided from.
 * @returns Returns the decision.
 */
function decideColumn(facts: ColumnFacts): ColumnDecision {
  const { card, item, status, config, placed, movedBack } = facts;
  if (status === undefined) {
    return {};
  }
  const wanted: string = projectStatusOf(card.stage, config);
  const option: HostedProjectOption | undefined = status.options?.find(
    (candidate: HostedProjectOption): boolean => sameName(candidate.name, wanted),
  );
  if (option === undefined) {
    return {
      problem: `The project's Status has no “${wanted}” column. Add it on GitHub, or name another for it in .studio/board.json.`,
    };
  }
  const current: string | undefined = item.values[status.name];
  // The card's own note moved on since it was put back, so the note about putting it back goes.
  const stale: boolean = movedBack !== undefined && movedBack.cardNote !== card.note;
  const forget: { readonly note?: null } =
    stale || (movedBack !== undefined && !card.tracked) ? { note: null } : {};
  const set: HostedProjectFieldValue = { field: status.id, option: option.id };
  if (current !== undefined && sameName(current, wanted)) {
    return { placed: wanted, ...forget };
  }
  if (current === undefined || placed === undefined || !sameName(placed, wanted)) {
    // New to the project, or Studio's own board moved it: Studio puts it where its board has it. What
    // a sync starting afresh finds a tracked card elsewhere is a move on the host all the same.
    const firstSight: boolean = current !== undefined && placed === undefined;
    if (firstSight && !card.tracked) {
      return { placed: wanted, ...forget };
    }
    return firstSight
      ? { value: set, placed: wanted, note: moveBackNote(card, wanted) }
      : { value: set, placed: wanted, note: null };
  }
  // Moved on the host since Studio put it there.
  return card.tracked
    ? { value: set, placed: wanted, note: moveBackNote(card, wanted) }
    : { placed: wanted, ...forget };
}

/**
 * Words the note left on a card put back where its agent has it.
 * @param card The card.
 * @param column The column it is put back in.
 * @returns Returns the note.
 */
function moveBackNote(card: ProjectCard, column: string): string {
  return `Moved back to ${column}: ${card.agent ?? 'an agent'} is working this. To stop an agent, tell it; moving its card doesn't.`;
}

/**
 * Works out which of a card's text fields need changing.
 * @param card The card.
 * @param note The note to show: one left on putting it back, or its own.
 * @param item Its item on the project.
 * @param fields The project's fields.
 * @returns Returns the values to set.
 */
function textChanges(
  card: ProjectCard,
  note: string | undefined,
  item: HostedProjectItem,
  fields: readonly HostedProjectField[],
): readonly HostedProjectFieldValue[] {
  const wanted: Readonly<Record<ProjectTextField, string | undefined>> = {
    agent: card.agent,
    branch: card.branch,
    pullRequest: card.pullRequest,
    note,
    needsYou: card.needsYou,
  };
  const values: HostedProjectFieldValue[] = [];
  for (const key of TEXT_FIELDS) {
    const field: HostedProjectField | undefined = fieldNamed(
      fields,
      PROJECT_TEXT_FIELDS[key],
      'text',
    );
    if (field === undefined) {
      continue;
    }
    const text: string | undefined = wanted[key]?.slice(0, TEXT_LIMIT);
    const current: string | undefined = item.values[field.name];
    if ((text ?? '') !== (current ?? '')) {
      values.push({ field: field.id, text: text === undefined || text === '' ? null : text });
    }
  }
  return values;
}

/**
 * Finds a field of a kind by its name, in any case.
 * @param fields The fields.
 * @param name The name.
 * @param kind The kind.
 * @returns Returns the field, or undefined when there is none.
 */
function fieldNamed(
  fields: readonly HostedProjectField[],
  name: string,
  kind: HostedProjectField['kind'],
): HostedProjectField | undefined {
  return fields.find(
    (field: HostedProjectField): boolean => field.kind === kind && sameName(field.name, name),
  );
}

/**
 * Determines whether two column or field names are the same, in any case and with spaces around them
 * trimmed, as the host shows them.
 * @param left One name.
 * @param right The other.
 * @returns Returns true when they are.
 */
function sameName(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}
