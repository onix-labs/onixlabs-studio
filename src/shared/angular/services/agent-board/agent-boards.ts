import { computed, inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import type { Bridge } from '@shared/api/bridge';
import {
  AgentBoardChannel,
  type AgentBoardEntry,
  type AgentBoardSnapshot,
} from '@shared/api/agent-board-channels';
import { Log } from '@shared/angular/services/log/log';

/**
 * The entries of a board nobody has said anything about, shared so a computed reading one sees no change.
 */
const NO_ENTRIES: readonly AgentBoardEntry[] = [];

/**
 * Reads the agent work boards Studio keeps in its main process (#1683): what the agents have said about
 * each repository's issues. A board is read the first time it is asked for and followed from then on,
 * as the agents' board tools change it, so every surface showing it moves together.
 */
@Service()
export class AgentBoards {
  /**
   * Holds the transport to the main process, absent outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds each board read so far, by repository key.
   */
  private readonly boards: WritableSignal<ReadonlyMap<string, readonly AgentBoardEntry[]>> = signal<
    ReadonlyMap<string, readonly AgentBoardEntry[]>
  >(new Map<string, readonly AgentBoardEntry[]>());

  /**
   * Holds the keys of the boards read or being read, so each is read once.
   */
  private readonly asked: Set<string> = new Set<string>();

  /**
   * Holds the keys of the boards a change has been heard for, whose reads, answered late, are older.
   */
  private readonly heard: Set<string> = new Set<string>();

  public constructor() {
    this.bridge?.on(AgentBoardChannel.Changed, (snapshot: unknown): void => {
      if (isSnapshot(snapshot)) {
        this.heard.add(snapshot.key);
        this.put(snapshot);
      }
    });
  }

  /**
   * Gets what the agents have said about a repository's issues, reading it the first time it is asked
   * for. Reactive: a computed reading it follows every change.
   * @param key The repository's key: see
   * {@link import('@shared/api/agent-board-channels').agentBoardKey}.
   * @returns Returns the entries, empty until the board has been read.
   */
  public entries(key: string): readonly AgentBoardEntry[] {
    if (!this.asked.has(key)) {
      this.asked.add(key);
      void this.read(key);
    }
    return this.boards().get(key) ?? NO_ENTRIES;
  }

  /**
   * Gets the entries of a repository's board as a signal.
   * @param key Resolves the repository's key, or null for none.
   * @returns Returns the signal.
   */
  public watch(key: () => string | null): Signal<readonly AgentBoardEntry[]> {
    return computed((): readonly AgentBoardEntry[] => {
      const resolved: string | null = key();
      return resolved === null ? NO_ENTRIES : this.entries(resolved);
    });
  }

  /**
   * Reads a board from the main process.
   * @param key The repository's key.
   */
  private async read(key: string): Promise<void> {
    if (this.bridge === undefined) {
      return;
    }
    try {
      const snapshot: unknown = await this.bridge.invoke<unknown>(AgentBoardChannel.Read, key);
      // A change heard while the read was answered is newer than the read.
      if (isSnapshot(snapshot) && !this.heard.has(key)) {
        this.put(snapshot);
      }
    } catch (error: unknown) {
      this.asked.delete(key);
      this.log.warn('AgentBoards', `Could not read the board of ${key}`, error);
    }
  }

  /**
   * Records a board as it now stands.
   * @param snapshot The board.
   */
  private put(snapshot: AgentBoardSnapshot): void {
    this.boards.update(
      (
        current: ReadonlyMap<string, readonly AgentBoardEntry[]>,
      ): ReadonlyMap<string, readonly AgentBoardEntry[]> =>
        new Map<string, readonly AgentBoardEntry[]>(current).set(snapshot.key, snapshot.entries),
    );
  }
}

/**
 * Determines whether what the main process sent is a board.
 * @param value What was sent.
 * @returns Returns true when it is.
 */
function isSnapshot(value: unknown): value is AgentBoardSnapshot {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record: Record<string, unknown> = value as Record<string, unknown>;
  return typeof record['key'] === 'string' && Array.isArray(record['entries']);
}
