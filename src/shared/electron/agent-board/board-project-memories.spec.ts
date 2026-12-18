import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectCardMemory, ProjectSyncMemory } from '@shared/api/board-project';
import {
  BoardProjectMemories,
  CARD_MEMORY_LIMIT,
  PROJECT_MEMORY_LIMIT,
  projectMemoryKey,
} from './board-project-memories';

describe('BoardProjectMemories (#1681)', () => {
  let folder: string;
  let file: string;
  let clock: number;

  /**
   * Opens the store over the test's file.
   * @returns Returns the store.
   */
  function open(): BoardProjectMemories {
    return new BoardProjectMemories(file, (): number => clock);
  }

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'board-memories-'));
    file = join(folder, 'board-project-memories.json');
    clock = 1_000;
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('save_isReadBackAfterARestart_byFolderRepositoryAndProject', async () => {
    const key: string = projectMemoryKey('/work/app', 'github.com/octo/app', 'octo/3');
    const memory: ProjectSyncMemory = new Map<number, ProjectCardMemory>([
      [
        2,
        {
          placed: 'Testing',
          kept: true,
          written: { Agent: 'Agent 2' },
          movedBack: { note: 'Moved back', cardNote: undefined },
        },
      ],
    ]);

    await open().save(key, memory);

    expect([...(await open().load(key))]).toEqual([...memory]);
    expect(
      (await open().load(projectMemoryKey('/work/app', 'github.com/octo/app', 'octo/4'))).size,
    ).toBe(0);
  });

  it('save_keepsAtMostTheLimitOfProjects_forgettingTheOneUsedLongestAgo', async () => {
    const store: BoardProjectMemories = open();
    for (let index: number = 0; index <= PROJECT_MEMORY_LIMIT; index++) {
      clock += 1;
      await store.save(`project ${index}`, new Map([[1, { placed: 'Open' }]]));
    }

    const kept: Record<string, unknown> = JSON.parse(await readFile(file, 'utf8')) as Record<
      string,
      unknown
    >;

    expect(Object.keys(kept)).toHaveLength(PROJECT_MEMORY_LIMIT);
    expect(kept['project 0']).toBeUndefined();
  });

  it('save_keepsAtMostTheLimitOfCards', async () => {
    const memory: Map<number, ProjectCardMemory> = new Map<number, ProjectCardMemory>();
    for (let issue: number = 1; issue <= CARD_MEMORY_LIMIT + 10; issue++) {
      memory.set(issue, { placed: 'Open' });
    }

    await open().save('k', memory);

    expect((await open().load('k')).size).toBe(CARD_MEMORY_LIMIT);
  });

  it('load_ofAFileHoldingSomethingElse_keepsOnlyWhatStudioWrites', async () => {
    await writeFile(
      file,
      JSON.stringify({
        k: {
          at: 1,
          cards: { '2': { placed: 'Open', kept: 'yes', written: { Agent: 7 } }, x: {} },
        },
        broken: 'not a memory',
      }),
    );

    expect([...(await open().load('k'))]).toEqual([[2, { placed: 'Open' }]]);
  });
});
