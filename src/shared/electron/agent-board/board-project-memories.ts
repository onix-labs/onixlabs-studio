import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type {
  ProjectCardMemory,
  ProjectMoveBack,
  ProjectSyncMemory,
} from '@shared/api/board-project';
import { logger } from '../logger';

/**
 * The most projects whose sync memory is kept; past it, the one used longest ago is forgotten.
 */
export const PROJECT_MEMORY_LIMIT: number = 50;

/**
 * The most cards remembered for one project; past it, the remembered cards beyond it are dropped.
 */
export const CARD_MEMORY_LIMIT: number = 5_000;

/**
 * The longest text remembered for one field: as long as Studio ever writes to one.
 */
const TEXT_LIMIT: number = 1_000;

/**
 * Keeps what a project's sync remembers, so it outlives a restart.
 */
export interface BoardProjectMemorySource {
  /**
   * Reads what a sync remembered.
   * @param key The folder, repository and project it is of.
   * @returns Returns the memory, empty when there is none.
   */
  load(key: string): Promise<ProjectSyncMemory>;

  /**
   * Keeps what a sync remembers, in place of what it remembered before.
   * @param key The folder, repository and project it is of.
   * @param memory The memory.
   * @returns Returns a promise that settles once it is kept.
   */
  save(key: string, memory: ProjectSyncMemory): Promise<void>;
}

/**
 * Describes one project's memory as the file keeps it.
 */
interface StoredMemory {
  /**
   * Gets when it was last saved, in milliseconds since the epoch.
   */
  readonly at: number;

  /**
   * Gets each card's memory, by issue.
   */
  readonly cards: Readonly<Record<string, ProjectCardMemory>>;
}

/**
 * Keeps, in Studio's own data folder, what each project's sync remembers (#1681): where it put each
 * card, which cards it keeps, the notes it left and the text it wrote. Without it a restart would forget
 * which cards are this Studio's, so finished work would never reach its last column and text this Studio
 * wrote would never be cleared. Keyed by folder, repository and project, and bounded: at most
 * {@link PROJECT_MEMORY_LIMIT} projects of {@link CARD_MEMORY_LIMIT} cards each.
 */
export class BoardProjectMemories implements BoardProjectMemorySource {
  /**
   * Holds every project's memory, once read.
   */
  private memories: Map<string, StoredMemory> | null = null;

  /**
   * Holds the write in flight, so writes land in order.
   */
  private writing: Promise<void> = Promise.resolve();

  /**
   * Initialises a new instance of the {@link BoardProjectMemories} class.
   * @param file The file the memories are kept in.
   * @param now Reads the time, in milliseconds since the epoch.
   */
  public constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Reads what a sync remembered.
   * @param key The folder, repository and project it is of.
   * @returns Returns the memory, empty when there is none.
   */
  public async load(key: string): Promise<ProjectSyncMemory> {
    const stored: StoredMemory | undefined = (await this.read()).get(key);
    return new Map<number, ProjectCardMemory>(
      Object.entries(stored?.cards ?? {}).map(
        ([issue, card]: [string, ProjectCardMemory]): [number, ProjectCardMemory] => [
          Number(issue),
          card,
        ],
      ),
    );
  }

  /**
   * Keeps what a sync remembers, in place of what it remembered before.
   * @param key The folder, repository and project it is of.
   * @param memory The memory.
   * @returns Returns a promise that settles once it is kept.
   */
  public async save(key: string, memory: ProjectSyncMemory): Promise<void> {
    const memories: Map<string, StoredMemory> = await this.read();
    const cards: Record<string, ProjectCardMemory> = {};
    for (const [issue, card] of [...memory].slice(0, CARD_MEMORY_LIMIT)) {
      cards[String(issue)] = card;
    }
    memories.delete(key);
    memories.set(key, { at: this.now(), cards });
    while (memories.size > PROJECT_MEMORY_LIMIT) {
      const oldest: string | undefined = [...memories].sort(
        (left: [string, StoredMemory], right: [string, StoredMemory]): number =>
          left[1].at - right[1].at,
      )[0]?.[0];
      if (oldest === undefined) {
        break;
      }
      memories.delete(oldest);
    }
    const json: string = JSON.stringify(Object.fromEntries(memories));
    this.writing = this.writing.then(async (): Promise<void> => {
      try {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFile(`${this.file}.tmp`, json, 'utf8');
        await rename(`${this.file}.tmp`, this.file);
      } catch (error: unknown) {
        logger.error('BoardProjectMemories', 'Could not write the project sync memory', error);
      }
    });
    return this.writing;
  }

  /**
   * Reads the file the first time it is needed; a missing or unreadable one remembers nothing, and
   * anything in it that is not what Studio writes is dropped.
   * @returns Returns every project's memory.
   */
  private async read(): Promise<Map<string, StoredMemory>> {
    if (this.memories !== null) {
      return this.memories;
    }
    const memories: Map<string, StoredMemory> = new Map<string, StoredMemory>();
    try {
      const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'));
      for (const [key, value] of Object.entries(isRecord(raw) ? raw : {}).slice(
        0,
        PROJECT_MEMORY_LIMIT,
      )) {
        if (isRecord(value) && typeof value['at'] === 'number' && isRecord(value['cards'])) {
          memories.set(key, { at: value['at'], cards: cardsOf(value['cards']) });
        }
      }
    } catch (error: unknown) {
      if (!(isRecord(error) && error['code'] === 'ENOENT')) {
        logger.warn('BoardProjectMemories', 'Could not read the project sync memory', error);
      }
    }
    this.memories ??= memories;
    return this.memories;
  }
}

/**
 * Builds the key a project's memory is kept under.
 * @param root The folder.
 * @param repository The repository's board key.
 * @param project The project, as `owner/number`.
 * @returns Returns the key.
 */
export function projectMemoryKey(root: string, repository: string, project: string): string {
  return `${root}\u0000${repository}\u0000${project}`;
}

/**
 * Reads a project's cards out of the file, keeping only well-formed ones.
 * @param raw What the file held.
 * @returns Returns the cards, by issue.
 */
function cardsOf(raw: Record<string, unknown>): Record<string, ProjectCardMemory> {
  const cards: Record<string, ProjectCardMemory> = {};
  for (const [issue, value] of Object.entries(raw).slice(0, CARD_MEMORY_LIMIT)) {
    if (!/^\d{1,9}$/.test(issue) || !isRecord(value)) {
      continue;
    }
    const { placed, movedBack, kept, written } = value;
    const back: ProjectMoveBack | undefined =
      isRecord(movedBack) && typeof movedBack['note'] === 'string'
        ? {
            note: movedBack['note'].slice(0, TEXT_LIMIT),
            cardNote: typeof movedBack['cardNote'] === 'string' ? movedBack['cardNote'] : undefined,
          }
        : undefined;
    const texts: Record<string, string> = {};
    for (const [field, text] of Object.entries(isRecord(written) ? written : {}).slice(0, 10)) {
      if (typeof text === 'string') {
        texts[field] = text.slice(0, TEXT_LIMIT);
      }
    }
    cards[issue] = {
      ...(typeof placed === 'string' ? { placed: placed.slice(0, TEXT_LIMIT) } : {}),
      ...(back === undefined ? {} : { movedBack: back }),
      ...(kept === true ? { kept: true } : {}),
      ...(Object.keys(texts).length === 0 ? {} : { written: texts }),
    };
  }
  return cards;
}

/**
 * Determines whether a value is a plain record.
 * @param value The value.
 * @returns Returns true when it is.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
