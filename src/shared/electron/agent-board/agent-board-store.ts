import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  type AgentBoardEntry,
  type AgentBoardSnapshot,
  REPORTED_STAGES,
  type ReportedStage,
} from '@shared/api/agent-board-channels';
import { logger } from '@shared/electron/logger';

/**
 * The longest note, reason, name or branch kept, so an agent cannot fill the board with an essay.
 */
const TEXT_LIMIT: number = 500;

/**
 * The most issues one board holds, so an agent claiming in a loop cannot grow it without end.
 */
export const BOARD_ENTRY_LIMIT: number = 500;

/**
 * The highest issue number a board accepts.
 */
export const BOARD_ISSUE_LIMIT: number = 10_000_000;

/**
 * Describes a change an agent makes to an issue on a board. Only what is present changes; `needsYou`
 * set to null clears it.
 */
export interface AgentBoardPatch {
  /**
   * Gets the stage the worker reports.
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
 * work, by repository key, in one file in Studio's own data folder. Studio's own board is local by
 * ruling — it is never committed — and a board kept in a GitHub project will hold its state there
 * instead (#1681).
 *
 * Every change is written through, and heard by the listeners, which tell the windows.
 */
export class AgentBoardStore {
  /**
   * Holds each repository's entries, by key and then by issue, once read.
   */
  private boards: Map<string, Map<number, AgentBoardEntry>> | null = null;

  /**
   * Holds the read of the file in flight, so concurrent first uses read it once.
   */
  private loading: Promise<Map<string, Map<number, AgentBoardEntry>>> | null = null;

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
   * Reads a repository's board.
   * @param key The repository's key.
   * @returns Returns the board, with no entries when nothing has been said about it.
   */
  public async read(key: string): Promise<AgentBoardSnapshot> {
    const boards: Map<string, Map<number, AgentBoardEntry>> = await this.load();
    return snapshotOf(key, boards.get(key));
  }

  /**
   * Changes what is said about an issue, claiming it when nobody has.
   * @param key The repository's key.
   * @param issue The issue's number.
   * @param patch The change.
   * @returns Returns the issue's entry as it now stands, or null when the board would not take it: an
   * issue number out of range, or a new issue on a board already holding {@link BOARD_ENTRY_LIMIT}.
   */
  public async update(
    key: string,
    issue: number,
    patch: AgentBoardPatch,
  ): Promise<AgentBoardEntry | null> {
    if (!Number.isInteger(issue) || issue <= 0 || issue > BOARD_ISSUE_LIMIT) {
      return null;
    }
    const boards: Map<string, Map<number, AgentBoardEntry>> = await this.load();
    const board: Map<number, AgentBoardEntry> =
      boards.get(key) ?? new Map<number, AgentBoardEntry>();
    const current: AgentBoardEntry | undefined = board.get(issue);
    if (current === undefined && board.size >= BOARD_ENTRY_LIMIT) {
      return null;
    }
    const next: AgentBoardEntry = applyPatch(
      current ?? { issue, stage: 'in-progress', worker: 'Agent', updatedAt: 0 },
      patch,
      this.now(),
    );
    board.set(issue, next);
    boards.set(key, board);
    this.changed(key, board);
    return next;
  }

  /**
   * Waits for the writes in flight to land.
   * @returns Returns a promise that resolves once they have.
   */
  public flush(): Promise<void> {
    return this.writing;
  }

  /**
   * Lets an issue go: nobody is working it any more, and what was said about it is forgotten.
   * @param key The repository's key.
   * @param issue The issue's number.
   * @returns Returns true when the board had it.
   */
  public async release(key: string, issue: number): Promise<boolean> {
    const boards: Map<string, Map<number, AgentBoardEntry>> = await this.load();
    const board: Map<number, AgentBoardEntry> | undefined = boards.get(key);
    if (board?.delete(issue) !== true) {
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
  private changed(key: string, board: ReadonlyMap<number, AgentBoardEntry>): void {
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
  private async load(): Promise<Map<string, Map<number, AgentBoardEntry>>> {
    if (this.boards !== null) {
      return this.boards;
    }
    this.loading ??= (async (): Promise<Map<string, Map<number, AgentBoardEntry>>> => {
      const boards: Map<string, Map<number, AgentBoardEntry>> = new Map<
        string,
        Map<number, AgentBoardEntry>
      >();
      try {
        const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'));
        for (const [key, entries] of Object.entries(isRecord(raw) ? raw : {})) {
          const board: Map<number, AgentBoardEntry> = new Map<number, AgentBoardEntry>();
          for (const entry of Array.isArray(entries) ? entries : []) {
            const read: AgentBoardEntry | null = readEntry(entry);
            if (read !== null) {
              board.set(read.issue, read);
            }
          }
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
      return boards;
    })();
    return this.loading;
  }

  /**
   * Writes the boards, after any write already in flight, through a temporary file so a crash never
   * leaves half a file.
   */
  private save(): void {
    const boards: Map<string, Map<number, AgentBoardEntry>> | null = this.boards;
    if (boards === null) {
      return;
    }
    const json: string = JSON.stringify(
      Object.fromEntries(
        [...boards].map(
          ([key, board]: [string, Map<number, AgentBoardEntry>]): [string, AgentBoardEntry[]] => [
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
  if (patch.stage !== undefined) {
    next.stage = patch.stage;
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
  board: ReadonlyMap<number, AgentBoardEntry> | undefined,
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
  const { issue, stage, worker, branch, note, needsYou, blockedBy, conversation, updatedAt } =
    value;
  const reported: ReportedStage | undefined = REPORTED_STAGES.find(
    (candidate: ReportedStage): boolean => candidate === stage,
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
