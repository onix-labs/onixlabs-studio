/**
 * How Studio keeps a project board on the repository's host (GitHub Projects) in step with its agent
 * work board (#1681): which column each card goes to, which fields it carries, and what changes a sync
 * makes. Pure, so it is specified against a fake project, and platform-neutral.
 *
 * The host's board is a window onto Studio's (ruled 2026-12-02). Several Studios may keep one project,
 * each knowing only its own agents' work, so each keeps only the cards its own agents work: it puts them
 * where its board has them as they move, and gives them their fields. Every other card it places only
 * when the card is in no column, and otherwise leaves alone. Someone moving a card on the host is then:
 * - for a card no agent is working (untracked): left where they put it;
 * - for a card an agent is working (tracked): put back where the agent has it, by that agent's Studio,
 *   with a note saying why. An agent is stopped by telling it, not by moving its card.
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
 * finished, which would only crowd the project's last columns with work it never saw. Nothing is added
 * to a project read only in part: an issue missing from what was read may only lie beyond it.
 * @param cards The cards.
 * @param board The project, as read.
 * @returns Returns the issues to add, in order.
 */
export function projectAdditions(
  cards: readonly ProjectCard[],
  board: HostedProjectBoard,
): readonly number[] {
  if (board.complete === false) {
    return [];
  }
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
 * Describes what a sync remembers of one card between runs.
 */
export interface ProjectCardMemory {
  /**
   * Gets the column Studio last put the card in, or found it in and left it. A card in another column
   * since was moved on the host; Studio's own board moving it changes what it should be.
   */
  readonly placed?: string;

  /**
   * Gets the note left when the card was last put back, if it was.
   */
  readonly movedBack?: ProjectMoveBack;

  /**
   * Gets whether this Studio keeps the card: one of its agents was working it at the last sync. Only a
   * card this Studio keeps has its column and fields kept by it; another's are left to the Studio whose
   * agent works it, or to the people moving it, so teammates' Studios never undo each other.
   */
  readonly kept?: boolean;

  /**
   * Gets the text this Studio last wrote to each of the card's fields, by field name. Only what it wrote
   * is ever cleared, and only while the card still shows it.
   */
  readonly written?: Readonly<Record<string, string>>;
}

/**
 * Describes what a sync remembers between runs, for one project: each card's memory, by issue.
 */
export type ProjectSyncMemory = ReadonlyMap<number, ProjectCardMemory>;

/**
 * What a sync remembers before its first run.
 */
export const EMPTY_PROJECT_SYNC_MEMORY: ProjectSyncMemory = new Map<number, ProjectCardMemory>();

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
   * Gets what to remember once they are made. A change not made leaves its card's memory as it was.
   */
  readonly memory: ProjectSyncMemory;

  /**
   * Gets what keeps the project from matching the board, in a sentence each: a column it lacks, say.
   */
  readonly problems: readonly string[];
}

/**
 * Plans a sync: for each card on the project, which column it goes to by the two rules, and which of
 * its fields need changing.
 *
 * Several Studios may keep one project, each knowing only its own agents' work. So a Studio keeps a card
 * — its column and fields — only while one of its own agents works it, and for the one sync after that
 * work finishes, to put it in its last column. Any other card it places only when it is in no column,
 * and otherwise leaves; and of a card it no longer keeps it clears only the text it wrote itself, where
 * the card still shows it.
 *
 * Of a card it keeps, the column is Studio's to set when Studio's own board moved it since the last
 * sync, or when it is new to this sync. A card in another column than Studio put it in was moved on the
 * host: one an agent is working is put back, with a note saying why.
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
  const problems: Set<string> = new Set<string>();
  if (status === undefined) {
    problems.add(`The project “${board.project.title}” has no Status field to keep columns in.`);
  }
  const byIssue: ReadonlyMap<number, ProjectCard> = new Map<number, ProjectCard>(
    cards.map((card: ProjectCard): [number, ProjectCard] => [card.issue, card]),
  );
  const next: Map<number, ProjectCardMemory> = new Map<number, ProjectCardMemory>();
  const changes: ProjectItemChange[] = [];
  for (const item of board.items) {
    if (item.issue === undefined) {
      continue;
    }
    const before: ProjectCardMemory = memory.get(item.issue) ?? {};
    const card: ProjectCard | undefined = byIssue.get(item.issue);
    const planned: CardPlan =
      card === undefined
        ? planLeft(item, before, board.fields)
        : planCard({ card, item, status, config, before, fields: board.fields });
    if (planned.problem !== undefined) {
      problems.add(planned.problem);
    }
    if (planned.memory !== null) {
      next.set(item.issue, planned.memory);
    }
    if (planned.values.length > 0) {
      changes.push({
        item: item.id,
        issue: item.issue,
        values: planned.values,
        movedBack: planned.movedBack,
      });
    }
  }
  return { changes, memory: next, problems: [...problems] };
}

/**
 * Describes what a sync plans for one card.
 */
interface CardPlan {
  /**
   * Gets the values to set.
   */
  readonly values: readonly HostedProjectFieldValue[];

  /**
   * Gets what to remember of the card, or null for nothing.
   */
  readonly memory: ProjectCardMemory | null;

  /**
   * Gets whether the card is being put back where its agent has it.
   */
  readonly movedBack: boolean;

  /**
   * Gets what kept the card from its column, if anything did.
   */
  readonly problem?: string;
}

/**
 * Describes what a sync plans one card from.
 */
interface CardFacts {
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
   * Gets what the last sync remembered of it.
   */
  readonly before: ProjectCardMemory;

  /**
   * Gets the project's fields.
   */
  readonly fields: readonly HostedProjectField[];
}

/**
 * Plans a card that is on Studio's board.
 * @param facts What it is planned from.
 * @returns Returns the plan.
 */
function planCard(facts: CardFacts): CardPlan {
  const { card, item, before, fields } = facts;
  const finished: boolean = card.stage === 'merged' || card.stage === 'closed';
  // Kept while an agent here works it, and for the sync that puts its finished work in its last column.
  const keeps: boolean = card.tracked || (before.kept === true && finished);
  // Another Studio's agent on the same issue (parts claimed on two computers, say) writes its own
  // words on the card: this Studio then leaves the card alone rather than each overwriting the other
  // every minute, and says so.
  if (keeps && isContested(card, item, fields, before)) {
    return {
      values: [],
      memory: before,
      movedBack: false,
      problem: `Another Studio is working #${card.issue} too, so this one leaves its card on GitHub alone.`,
    };
  }
  const column: ColumnDecision = decideColumn(facts, keeps);
  const movedBack: ProjectMoveBack | undefined =
    column.note === null
      ? undefined
      : column.note !== undefined
        ? { note: column.note, cardNote: card.note }
        : before.movedBack;
  const text: TextPlan = keeps
    ? keptText(card, movedBack?.note ?? card.note, item, fields, before.written ?? {})
    : releasedText(item, fields, before.written ?? {});
  const memory: ProjectCardMemory = {
    ...(column.placed === undefined ? {} : { placed: column.placed }),
    ...(keeps && movedBack !== undefined ? { movedBack } : {}),
    ...(card.tracked ? { kept: true } : {}),
    ...(Object.keys(text.written).length === 0 ? {} : { written: text.written }),
  };
  return {
    values: [...(column.value === undefined ? [] : [column.value]), ...text.values],
    memory,
    movedBack: column.note !== undefined && column.note !== null,
    ...(column.problem === undefined ? {} : { problem: column.problem }),
  };
}

/**
 * Plans a card no longer on Studio's board: what this Studio wrote on it is cleared, where it still
 * shows, and it is forgotten.
 * @param item Its item on the project.
 * @param before What the last sync remembered of it.
 * @param fields The project's fields.
 * @returns Returns the plan.
 */
function planLeft(
  item: HostedProjectItem,
  before: ProjectCardMemory,
  fields: readonly HostedProjectField[],
): CardPlan {
  const text: TextPlan = releasedText(item, fields, before.written ?? {});
  return { values: text.values, memory: null, movedBack: false };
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
   * Gets the column to remember the card in, or undefined for none.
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
 * Decides a card's column by the two rules.
 * @param facts What it is decided from.
 * @param keeps Whether this Studio keeps the card.
 * @returns Returns the decision.
 */
function decideColumn(facts: CardFacts, keeps: boolean): ColumnDecision {
  const { card, item, status, config, before } = facts;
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
  const current: string | undefined = valueNamed(item, status.name);
  // The card's own note moved on since it was put back, so the note about putting it back goes.
  const stale: { readonly note?: null } =
    before.movedBack !== undefined && before.movedBack.cardNote !== card.note ? { note: null } : {};
  const set: HostedProjectFieldValue = { field: status.id, option: option.id };
  if (current !== undefined && sameName(current, wanted)) {
    return { placed: wanted, ...stale };
  }
  // A card in no column is placed by whichever Studio finds it first: there is nothing to undo.
  if (current === undefined) {
    return { value: set, placed: wanted, note: null };
  }
  // Another Studio's card, or nobody's: left where it is.
  if (!keeps) {
    return { placed: wanted, note: null };
  }
  const placed: string | undefined = before.placed;
  if (placed === undefined || !sameName(placed, wanted)) {
    // Studio's own board moved it, or this Studio has only now come to keep it (its agent just claimed
    // it, or Studio started afresh): put where it belongs, with no talk of anyone having moved it.
    return { value: set, placed: wanted, note: null };
  }
  // Moved on the host since Studio put it there: an agent here is working it, so it goes back; finished
  // work this Studio kept is left where someone put it.
  return card.tracked
    ? { value: set, placed: wanted, note: moveBackNote(card, wanted) }
    : { placed: wanted, ...stale };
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
 * Describes the text changes planned for a card, and what this Studio has then written on it.
 */
interface TextPlan {
  /**
   * Gets the values to set.
   */
  readonly values: readonly HostedProjectFieldValue[];

  /**
   * Gets the text this Studio has written on the card once they are set, by field name.
   */
  readonly written: Readonly<Record<string, string>>;
}

/**
 * Works out the text fields of a card this Studio keeps: each set to what the card says, and one the
 * card says nothing for cleared only where it still shows what this Studio wrote.
 * @param card The card.
 * @param note The note to show: one left on putting it back, or its own.
 * @param item Its item on the project.
 * @param fields The project's fields.
 * @param written What this Studio wrote on it before, by field name.
 * @returns Returns the plan.
 */
function keptText(
  card: ProjectCard,
  note: string | undefined,
  item: HostedProjectItem,
  fields: readonly HostedProjectField[],
  written: Readonly<Record<string, string>>,
): TextPlan {
  const wanted: Readonly<Record<ProjectTextField, string | undefined>> = wantedText(card, note);
  const values: HostedProjectFieldValue[] = [];
  const now: Record<string, string> = {};
  for (const key of TEXT_FIELDS) {
    const field: HostedProjectField | undefined = fieldNamed(
      fields,
      PROJECT_TEXT_FIELDS[key],
      'text',
    );
    if (field === undefined) {
      continue;
    }
    const text: string = wanted[key]?.slice(0, TEXT_LIMIT) ?? '';
    const current: string = valueNamed(item, field.name) ?? '';
    const mine: string | undefined = written[field.name];
    if (text !== '') {
      now[field.name] = text;
      if (text !== current) {
        values.push({ field: field.id, text });
      }
    } else if (mine !== undefined && current === mine) {
      values.push({ field: field.id, text: null });
    }
  }
  return { values, written: now };
}

/**
 * Works out what a card's text fields should say.
 * @param card The card.
 * @param note The note to show: one left on putting it back, or its own.
 * @returns Returns the text, by field.
 */
function wantedText(
  card: ProjectCard,
  note: string | undefined,
): Readonly<Record<ProjectTextField, string | undefined>> {
  return {
    agent: card.agent,
    branch: card.branch,
    pullRequest: card.pullRequest,
    note,
    needsYou: card.needsYou,
  };
}

/**
 * Determines whether a card shows words this Studio neither wrote nor would write: another Studio is
 * keeping it too.
 * @param card The card.
 * @param item Its item on the project.
 * @param fields The project's fields.
 * @param before What the last sync remembered of it.
 * @returns Returns true when it does.
 */
function isContested(
  card: ProjectCard,
  item: HostedProjectItem,
  fields: readonly HostedProjectField[],
  before: ProjectCardMemory,
): boolean {
  const wanted: Readonly<Record<ProjectTextField, string | undefined>> = wantedText(
    card,
    before.movedBack?.note ?? card.note,
  );
  const written: Readonly<Record<string, string>> = before.written ?? {};
  return TEXT_FIELDS.some((key: ProjectTextField): boolean => {
    const field: HostedProjectField | undefined = fieldNamed(
      fields,
      PROJECT_TEXT_FIELDS[key],
      'text',
    );
    const current: string = field === undefined ? '' : (valueNamed(item, field.name) ?? '');
    return (
      field !== undefined &&
      current !== '' &&
      current !== written[field.name] &&
      current !== wanted[key]?.slice(0, TEXT_LIMIT)
    );
  });
}

/**
 * Works out the text fields of a card this Studio no longer keeps: what it wrote is cleared where the
 * card still shows it, and anything else is left as someone else wrote it.
 * @param item Its item on the project.
 * @param fields The project's fields.
 * @param written What this Studio wrote on it before, by field name.
 * @returns Returns the plan, with nothing left written.
 */
function releasedText(
  item: HostedProjectItem,
  fields: readonly HostedProjectField[],
  written: Readonly<Record<string, string>>,
): TextPlan {
  const values: HostedProjectFieldValue[] = [];
  for (const [name, text] of Object.entries(written)) {
    const field: HostedProjectField | undefined = fieldNamed(fields, name, 'text');
    if (field !== undefined && valueNamed(item, field.name) === text) {
      values.push({ field: field.id, text: null });
    }
  }
  return { values, written: {} };
}

/**
 * Reads an item's value of a field by the field's name, in any case.
 * @param item The item.
 * @param name The field's name.
 * @returns Returns the value, or undefined when it has none.
 */
function valueNamed(item: HostedProjectItem, name: string): string | undefined {
  const key: string | undefined = Object.keys(item.values).find((candidate: string): boolean =>
    sameName(candidate, name),
  );
  return key === undefined ? undefined : item.values[key];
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
