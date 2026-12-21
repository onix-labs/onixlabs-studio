import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  type AgentBoardEntry,
  type AgentBoardSnapshot,
  type BoardFinish,
  BOARD_PART_LIMIT,
  boardWorkKey,
  REPORTED_STAGES,
  type ReportedStage,
} from '@shared/api/agent-board-channels';
import { logger } from '@shared/electron/logger';

/**
 * The longest note, reason, name or branch kept, so an agent cannot fill the board with an essay.
 */
const TEXT_LIMIT: number = 500;

/**
 * The most entries still being worked — issues, and parts of issues not done (#1756) — one board holds,
 * so an agent claiming in a loop cannot grow it without end. Parts done are kept apart, within
 * {@link BOARD_DONE_PART_LIMIT}, so finished work never stops new work being claimed.
 */
export const BOARD_ENTRY_LIMIT: number = 500;

/**
 * The most parts done one board keeps (#1756). Past it, the part done longest ago is forgotten.
 */
export const BOARD_DONE_PART_LIMIT: number = 500;

/**
 * How long an issue's own entry is kept once its work finished (#1773), in milliseconds: long enough
 * for the card to be seen in Merged or Closed, short enough that the board does not fill with them.
 */
export const BOARD_FINISHED_KEEP_MS: number = 7 * 24 * 60 * 60 * 1_000;

/**
 * The highest issue number a board accepts.
 */
export const BOARD_ISSUE_LIMIT: number = 10_000_000;

/**
 * Describes an issue whose work the host says finished (#1773).
 */
export interface FinishedIssue {
  /**
   * Gets the issue's number.
   */
  readonly issue: number;

  /**
   * Gets how its own entry's work finished: merged when a pull request merged it, else closed.
   */
  readonly finished: BoardFinish;

  /**
   * Gets whether the issue itself is closed, which finishes its parts with it; false when only the
   * pull request for its own entry's branch merged, and the issue stays open.
   */
  readonly closed: boolean;

  /**
   * Gets when it finished, in milliseconds since the epoch, or undefined when the host did not say.
   */
  readonly at?: number;
}

/**
 * Describes a change an agent makes to an issue, or a part of one, on a board. Only what is present
 * changes; `needsYou` set to null clears it.
 */
export interface AgentBoardPatch {
  /**
   * Gets the stage the worker reports. `done` changes only a part (#1756): the issue's own entry
   * finishes when its pull request merges or it closes.
   */
  readonly stage?: ReportedStage;

  /**
   * Gets the name the worker goes by.
   */
  readonly worker?: string;

  /**
   * Gets the branch the work is on.
   */
  readonly branch?: string;

  /**
   * Gets the latest thing the worker says about it.
   */
  readonly note?: string;

  /**
   * Gets what it waits on the user for, or null when it no longer does.
   */
  readonly needsYou?: string | null;

  /**
   * Gets the issues the work waits on (#1693), replacing any named before, or null when it no longer
   * waits on any.
   */
  readonly blockedBy?: readonly number[] | null;

  /**
   * Gets the identifier of the agent session reporting, which replaces the one before (#1680).
   */
  readonly conversation?: string;
}

/**
 * The most issues one entry may say it waits on.
 */
const BLOCKER_LIMIT: number = 20;

/**
 * The longest an agent session's identifier may be: Studio's are UUIDs, so anything longer is not one.
 */
const CONVERSATION_LIMIT: number = 100;

/**
 * Hears that a repository's board changed.
 */
export type AgentBoardListener = (snapshot: AgentBoardSnapshot) => void;

/**
 * Keeps each repository's agent work board (#1683): what the agents have said about the issues they
 * work, and the parts of them (#1756), by repository key, in one file in Studio's own data folder. Studio's own board is local by
 * ruling — it is never committed — and a board kept in a GitHub project will hold its state there
 * instead (#1681).
 *
 * Every change is written through, and heard by the listeners, which tell the windows.
 */
export class AgentBoardStore {
  /**
   * Holds each repository's entries, by key and then by issue and part (see {@link boardWorkKey}),
   * once read.
   */
  private boards: Map<string, Map<string, AgentBoardEntry>> | null = null;

  /**
   * Holds the read of the file in flight, so concurrent first uses read it once.
   */
  private loading: Promise<Map<string, Map<string, AgentBoardEntry>>> | null = null;

  /**
   * Holds the write in flight, so writes land in the order they were made.
   */
  private writing: Promise<void> = Promise.resolve();

  /**
   * Holds the listeners.
   */
  private readonly listeners: Set<AgentBoardListener> = new Set<AgentBoardListener>();

  /**
   * Initialises a new instance of the {@link AgentBoardStore} class.
   * @param file The file the boards are kept in.
   * @param now Reads the time, in milliseconds since the epoch.
   */
  public constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Listens for changes to any board.
   * @param listener The listener.
   * @returns Returns a function that stops it listening.
   */
  public onChange(listener: AgentBoardListener): () => void {
    this.listeners.add(listener);
    return (): void => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Reads the store's time, which its entries are dated by: what {@link settle} compares to.
   * @returns Returns the time, in milliseconds since the epoch.
   */
  public time(): number {
    return this.now();
  }

  /**
   * Reads a repository's board.
   * @param key The repository's key.
   * @returns Returns the board, with no entries when nothing has been said about it.
   */
  public async read(key: string): Promise<AgentBoardSnapshot> {
    const boards: Map<string, Map<string, AgentBoardEntry>> = await this.load();
    return snapshotOf(key, boards.get(key));
  }

  /**
   * Changes what is said about an issue, or a part of one, claiming it when nobody has. A part's name is
   * matched trimmed and in any case (#1756), and keeps the spelling it was first claimed with.
   * @param key The repository's key.
   * @param issue The issue's number.
   * @param patch The change.
   * @param part The part's name, or undefined (or blank) for the issue's own entry.
   * @returns Returns the entry as it now stands, or null when the board would not take it: an issue
   * number out of range, or a new entry on a board already holding {@link BOARD_ENTRY_LIMIT}.
   */
  public async update(
    key: string,
    issue: number,
    patch: AgentBoardPatch,
    part?: string,
  ): Promise<AgentBoardEntry | null> {
    if (!Number.isInteger(issue) || issue <= 0 || issue > BOARD_ISSUE_LIMIT) {
      return null;
    }
    const boards: Map<string, Map<string, AgentBoardEntry>> = await this.load();
    const board: Map<string, AgentBoardEntry> =
      boards.get(key) ?? new Map<string, AgentBoardEntry>();
    const name: string | undefined = partOf(part);
    const work: string = boardWorkKey(issue, name);
    const current: AgentBoardEntry | undefined = board.get(work);
    if (current === undefined && liveCount(board) >= BOARD_ENTRY_LIMIT) {
      return null;
    }
    const next: AgentBoardEntry = applyPatch(
      current ?? {
        issue,
        ...(name === undefined ? {} : { part: name }),
        stage: 'in-progress',
        worker: 'Agent',
        updatedAt: 0,
      },
      patch,
      this.now(),
    );
    board.set(work, next);
    forgetOldDoneParts(board);
    boards.set(key, board);
    this.changed(key, board);
    return next;
  }

  /**
   * Finishes the work the host says is finished, as its card already shows: each part of a closed issue
   * not yet done becomes done (#1756), and each issue's own entry not yet finished is marked merged or
   * closed (#1773). Neither counts towards {@link BOARD_ENTRY_LIMIT} any more, and an issue's own entry
   * is forgotten once it has been finished for {@link BOARD_FINISHED_KEEP_MS}. An issue's own entry
   * finished whose issue the host says is open again is put back to work.
   * @param key The repository's key.
   * @param issues The issues whose work finished.
   * @param reopened The issues the host says are open.
   * @param since When the host began to be read, from {@link time}, or undefined to change every entry:
   * an entry reported on since then is left as its worker last put it, for the next settling.
   * @returns Returns how many entries it finished, put back to work or forgot.
   */
  public async settle(
    key: string,
    issues: readonly FinishedIssue[],
    reopened: readonly number[] = [],
    since?: number,
  ): Promise<number> {
    const boards: Map<string, Map<string, AgentBoardEntry>> = await this.load();
    const board: Map<string, AgentBoardEntry> | undefined = boards.get(key);
    if (board === undefined) {
      return 0;
    }
    const finished: ReadonlyMap<number, FinishedIssue> = new Map<number, FinishedIssue>(
      issues.map((issue: FinishedIssue): [number, FinishedIssue] => [issue.issue, issue]),
    );
    const open: ReadonlySet<number> = new Set<number>(reopened);
    let settled: number = 0;
    for (const [work, entry] of board) {
      if (entry.part === undefined && entry.finished !== undefined && open.has(entry.issue)) {
        const working: { -readonly [K in keyof AgentBoardEntry]: AgentBoardEntry[K] } = {
          ...entry,
          updatedAt: this.now(),
        };
        delete working.finished;
        board.set(work, working);
        settled += 1;
        continue;
      }
      const finish: FinishedIssue | undefined = finished.get(entry.issue);
      // Reported on while the host was read: what the host said may be older than the report.
      if (finish === undefined || (since !== undefined && entry.updatedAt > since)) {
        continue;
      }
      if (entry.part !== undefined) {
        if (finish.closed && entry.stage !== 'done') {
          board.set(work, { ...entry, stage: 'done', updatedAt: this.now() });
          settled += 1;
        }
      } else if (entry.finished === undefined) {
        // Dated when it finished, where the host said, so work that finished long ago is forgotten at
        // once rather than kept another week; never before the worker's own last word on it.
        board.set(work, {
          ...entry,
          finished: finish.finished,
          updatedAt: Math.max(entry.updatedAt, finish.at ?? 0),
        });
        settled += 1;
      }
    }
    settled += forgetFinished(board, this.now());
    if (settled > 0) {
      forgetOldDoneParts(board);
      if (board.size === 0) {
        boards.delete(key);
      }
      this.changed(key, board);
    }
    return settled;
  }

  /**
   * Waits for the writes in flight to land.
   * @returns Returns a promise that resolves once they have.
   */
  public flush(): Promise<void> {
    return this.writing;
  }

  /**
   * Lets an issue, or one part of it, go: nobody is working it any more, and what was said about it is
   * forgotten. The issue's other parts, and its own entry, stay (#1756).
   * @param key The repository's key.
   * @param issue The issue's number.
   * @param part The part's name, or undefined (or blank) for the issue's own entry.
   * @returns Returns true when the board had it.
   */
  public async release(key: string, issue: number, part?: string): Promise<boolean> {
    const boards: Map<string, Map<string, AgentBoardEntry>> = await this.load();
    const board: Map<string, AgentBoardEntry> | undefined = boards.get(key);
    if (board?.delete(boardWorkKey(issue, partOf(part))) !== true) {
      return false;
    }
    if (board.size === 0) {
      boards.delete(key);
    }
    this.changed(key, board);
    return true;
  }

  /**
   * Writes the boards through and tells the listeners.
   * @param key The repository whose board changed.
   * @param board Its entries.
   */
  private changed(key: string, board: ReadonlyMap<string, AgentBoardEntry>): void {
    this.save();
    const snapshot: AgentBoardSnapshot = snapshotOf(key, board);
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  /**
   * Reads the file the first time it is needed. A missing or unreadable file is an empty set of boards.
   * @returns Returns the boards.
   */
  private async load(): Promise<Map<string, Map<string, AgentBoardEntry>>> {
    if (this.boards !== null) {
      return this.boards;
    }
    this.loading ??= (async (): Promise<Map<string, Map<string, AgentBoardEntry>>> => {
      const boards: Map<string, Map<string, AgentBoardEntry>> = new Map<
        string,
        Map<string, AgentBoardEntry>
      >();
      let forgotten: number = 0;
      try {
        const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'));
        for (const [key, entries] of Object.entries(isRecord(raw) ? raw : {})) {
          // An entry from before parts (#1756) has none, and reads as its issue's own entry.
          const board: Map<string, AgentBoardEntry> = new Map<string, AgentBoardEntry>();
          for (const entry of Array.isArray(entries) ? entries : []) {
            const read: AgentBoardEntry | null = readEntry(entry);
            if (read !== null) {
              board.set(boardWorkKey(read.issue, read.part), read);
            }
          }
          // Work that finished while Studio was closed is forgotten as the boards load.
          forgotten += forgetFinished(board, this.now());
          if (board.size > 0) {
            boards.set(key, board);
          }
        }
      } catch (error: unknown) {
        if (!isMissing(error)) {
          // Kept aside rather than overwritten by the next save, so nothing is lost for good.
          const aside: string = `${this.file}.corrupt-${this.now()}`;
          logger.warn(
            'AgentBoardStore',
            `Could not read the agent boards; moved to ${aside}`,
            error,
          );
          await rename(this.file, aside).catch((renameError: unknown): void => {
            logger.error('AgentBoardStore', 'Could not move the agent boards aside', renameError);
          });
        }
      }
      this.boards = boards;
      if (forgotten > 0) {
        this.save();
      }
      return boards;
    })();
    return this.loading;
  }

  /**
   * Writes the boards, after any write already in flight, through a temporary file so a crash never
   * leaves half a file.
   */
  private save(): void {
    const boards: Map<string, Map<string, AgentBoardEntry>> | null = this.boards;
    if (boards === null) {
      return;
    }
    const json: string = JSON.stringify(
      Object.fromEntries(
        [...boards].map(
          ([key, board]: [string, Map<string, AgentBoardEntry>]): [string, AgentBoardEntry[]] => [
            key,
            [...board.values()],
          ],
        ),
      ),
    );
    this.writing = this.writing.then(async (): Promise<void> => {
      try {
        await mkdir(dirname(this.file), { recursive: true });
        const temporary: string = `${this.file}.tmp`;
        await writeFile(temporary, json, 'utf8');
        await rename(temporary, this.file);
      } catch (error: unknown) {
        logger.error('AgentBoardStore', 'Could not write the agent boards', error);
      }
    });
  }
}

/**
 * Applies a change to an entry.
 * @param entry The entry.
 * @param patch The change.
 * @param now The time, in milliseconds since the epoch.
 * @returns Returns the changed entry.
 */
function applyPatch(entry: AgentBoardEntry, patch: AgentBoardPatch, now: number): AgentBoardEntry {
  const next: {
    -readonly [K in keyof AgentBoardEntry]: AgentBoardEntry[K];
  } = { ...entry, updatedAt: now };
  // Only a part is reported done: the issue's own entry is finished by its pull request or its closing.
  if (patch.stage !== undefined && (patch.stage !== 'done' || entry.part !== undefined)) {
    next.stage = patch.stage;
    // A stage reported, or a claim, is work on the issue again (#1773): reopened, say, after it closed.
    // A note alone is only a word about the work that finished.
    delete next.finished;
  }
  if (patch.worker !== undefined) {
    next.worker = clip(patch.worker) ?? next.worker;
  }
  if (patch.branch !== undefined) {
    next.branch = clip(patch.branch);
  }
  if (patch.note !== undefined) {
    next.note = clip(patch.note);
  }
  if (patch.conversation !== undefined) {
    next.conversation = conversationOf(patch.conversation);
  }
  if (patch.needsYou === null) {
    delete next.needsYou;
  } else if (patch.needsYou !== undefined) {
    next.needsYou = clip(patch.needsYou);
    // Waiting on the user is work on the issue too, which a card already finished would hide.
    delete next.finished;
  }
  if (patch.blockedBy === null) {
    delete next.blockedBy;
  } else if (patch.blockedBy !== undefined) {
    // A list left empty once the issue itself and the numbers out of range are dropped is ignored rather
    // than read as a clearing: only null clears.
    next.blockedBy = blockersOf(patch.blockedBy, entry.issue) ?? next.blockedBy;
  }
  for (const key of ['branch', 'note', 'needsYou', 'blockedBy', 'conversation'] as const) {
    if (next[key] === undefined) {
      delete next[key];
    }
  }
  return next;
}

/**
 * Keeps the issues an entry may say it waits on: whole issue numbers within the limit, not itself,
 * each once, at most {@link BLOCKER_LIMIT}.
 * @param numbers The numbers given.
 * @param issue The entry's own issue.
 * @returns Returns the blockers, or undefined when none is left.
 */
function blockersOf(numbers: readonly unknown[], issue: number): readonly number[] | undefined {
  const kept: readonly number[] = [
    ...new Set<number>(
      numbers.filter(
        (number: unknown): number is number =>
          typeof number === 'number' &&
          Number.isInteger(number) &&
          number > 0 &&
          number <= BOARD_ISSUE_LIMIT &&
          number !== issue,
      ),
    ),
  ].slice(0, BLOCKER_LIMIT);
  return kept.length === 0 ? undefined : kept;
}

/**
 * Reads the name of a part as it is kept (#1756): one line, cut to {@link BOARD_PART_LIMIT}.
 * @param part The name given, or undefined for none.
 * @returns Returns the name, or undefined for the issue's own entry: none given, or a blank one.
 */
function partOf(part: string | undefined): string | undefined {
  // Composed, so a name typed with a separate accent is the same part as one typed precomposed.
  const trimmed: string | undefined = part === undefined ? undefined : clip(part.normalize('NFC'));
  return trimmed?.slice(0, BOARD_PART_LIMIT).trim();
}

/**
 * Counts a board's entries still being worked: every entry but the parts done and the issues finished.
 * @param board The board's entries.
 * @returns Returns the count.
 */
function liveCount(board: ReadonlyMap<string, AgentBoardEntry>): number {
  let count: number = 0;
  for (const entry of board.values()) {
    count += isDonePart(entry) || entry.finished !== undefined ? 0 : 1;
  }
  return count;
}

/**
 * Forgets the issues' own entries finished longer ago than {@link BOARD_FINISHED_KEEP_MS} (#1773).
 * @param board The board's entries, changed in place.
 * @param now The time, in milliseconds since the epoch.
 * @returns Returns how many it forgot.
 */
function forgetFinished(board: Map<string, AgentBoardEntry>, now: number): number {
  let forgotten: number = 0;
  for (const [work, entry] of board) {
    if (entry.finished !== undefined && now - entry.updatedAt > BOARD_FINISHED_KEEP_MS) {
      board.delete(work);
      forgotten += 1;
    }
  }
  return forgotten;
}

/**
 * Forgets the parts done longest ago, once a board holds more than {@link BOARD_DONE_PART_LIMIT}.
 * @param board The board's entries, changed in place.
 */
function forgetOldDoneParts(board: Map<string, AgentBoardEntry>): void {
  const done: readonly [string, AgentBoardEntry][] = [...board].filter(
    ([, entry]: [string, AgentBoardEntry]): boolean => isDonePart(entry),
  );
  if (done.length <= BOARD_DONE_PART_LIMIT) {
    return;
  }
  const oldest: readonly [string, AgentBoardEntry][] = [...done]
    .sort(
      (left: [string, AgentBoardEntry], right: [string, AgentBoardEntry]): number =>
        left[1].updatedAt - right[1].updatedAt,
    )
    .slice(0, done.length - BOARD_DONE_PART_LIMIT);
  for (const [work] of oldest) {
    board.delete(work);
  }
}

/**
 * Determines whether an entry is a part done.
 * @param entry The entry.
 * @returns Returns true when it is.
 */
function isDonePart(entry: AgentBoardEntry): boolean {
  return entry.part !== undefined && entry.stage === 'done';
}

/**
 * Trims a piece of text to what is kept: one line, its runs of whitespace single spaces.
 * @param text The text.
 * @returns Returns it trimmed and cut to {@link TEXT_LIMIT}, or undefined when nothing is left.
 */
function clip(text: string): string | undefined {
  // One line: what an agent writes is shown on a card and read back to other agents, where a line of
  // its own could pass for another entry.
  const trimmed: string = text.replace(/\s+/g, ' ').trim().slice(0, TEXT_LIMIT);
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * Builds a board's snapshot, its entries most recently changed first.
 * @param key The repository's key.
 * @param board Its entries, or undefined for none.
 * @returns Returns the snapshot.
 */
function snapshotOf(
  key: string,
  board: ReadonlyMap<string, AgentBoardEntry> | undefined,
): AgentBoardSnapshot {
  return {
    key,
    entries: [...(board?.values() ?? [])].sort(
      (left: AgentBoardEntry, right: AgentBoardEntry): number => right.updatedAt - left.updatedAt,
    ),
  };
}

/**
 * Reads an entry out of the file, dropping one that is not well formed.
 * @param value What the file held.
 * @returns Returns the entry, or null when it is not one.
 */
function readEntry(value: unknown): AgentBoardEntry | null {
  if (!isRecord(value)) {
    return null;
  }
  const {
    issue,
    part,
    stage,
    worker,
    branch,
    note,
    needsYou,
    blockedBy,
    conversation,
    finished,
    updatedAt,
  } = value;
  const name: string | undefined = typeof part === 'string' ? partOf(part) : undefined;
  // Only a part may be done; an issue's own entry said to be is not one Studio wrote.
  const reported: ReportedStage | undefined = REPORTED_STAGES.find(
    (candidate: ReportedStage): boolean =>
      candidate === stage && (candidate !== 'done' || name !== undefined),
  );
  if (
    typeof issue !== 'number' ||
    !Number.isInteger(issue) ||
    issue <= 0 ||
    reported === undefined ||
    typeof worker !== 'string' ||
    typeof updatedAt !== 'number'
  ) {
    return null;
  }
  return {
    issue,
    ...(name === undefined ? {} : { part: name }),
    stage: reported,
    worker,
    updatedAt,
    ...(typeof branch === 'string' ? { branch } : {}),
    ...(typeof note === 'string' ? { note } : {}),
    ...(typeof needsYou === 'string' ? { needsYou } : {}),
    ...readBlockers(blockedBy, issue),
    ...(typeof conversation === 'string' && conversationOf(conversation) !== undefined
      ? { conversation }
      : {}),
    // Only an issue's own entry finishes this way; a part finishes as done.
    ...(name === undefined && (finished === 'merged' || finished === 'closed') ? { finished } : {}),
  };
}

/**
 * Keeps an agent session's identifier only when it could be one: short, and nothing but letters, digits
 * and dashes, since it is matched against Studio's open conversations and nothing else.
 * @param value The identifier.
 * @returns Returns it, or undefined when it is not one.
 */
function conversationOf(value: string): string | undefined {
  return value.length <= CONVERSATION_LIMIT && /^[A-Za-z0-9-]+$/.test(value) ? value : undefined;
}

/**
 * Reads an entry's blockers out of the file.
 * @param value What the file held.
 * @param issue The entry's own issue.
 * @returns Returns the blockers as a field, or nothing when there are none.
 */
function readBlockers(value: unknown, issue: number): { readonly blockedBy?: readonly number[] } {
  const blockers: readonly number[] | undefined = Array.isArray(value)
    ? blockersOf(value, issue)
    : undefined;
  return blockers === undefined ? {} : { blockedBy: blockers };
}

/**
 * Determines whether a value is a plain record.
 * @param value The value.
 * @returns Returns true when it is.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Determines whether a read failed because the file does not exist yet.
 * @param error The failure.
 * @returns Returns true when it did.
 */
function isMissing(error: unknown): boolean {
  return isRecord(error) && error['code'] === 'ENOENT';
}
