import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentBoardEntry, AgentBoardSnapshot } from '@shared/api/agent-board-channels';
import { AgentBoardStore, BOARD_DONE_PART_LIMIT, BOARD_ENTRY_LIMIT } from './agent-board-store';

describe('AgentBoardStore', () => {
  let folder: string;
  let file: string;
  let clock: number;
  let opened: AgentBoardStore[];

  /**
   * Builds a store over the test's file, at the test's time.
   * @returns Returns the store.
   */
  function open(): AgentBoardStore {
    const store: AgentBoardStore = new AgentBoardStore(file, (): number => clock);
    opened.push(store);
    return store;
  }

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'agent-board-'));
    file = join(folder, 'agent-boards.json');
    clock = 1_000;
    opened = [];
  });

  afterEach(async () => {
    await Promise.all(opened.map((store: AgentBoardStore): Promise<void> => store.flush()));
    await rm(folder, { recursive: true, force: true });
  });

  it('read_ofABoardNothingWasSaidAbout_isEmpty', async () => {
    expect(await open().read('github.com/a/b')).toEqual({ key: 'github.com/a/b', entries: [] });
  });

  it('update_claimsTheIssue_andChangesOnlyWhatIsGiven', async () => {
    const store: AgentBoardStore = open();

    await store.update('k', 7, { stage: 'in-progress', worker: 'Agent 1', branch: 'fix/7' });
    clock = 2_000;
    const entry: AgentBoardEntry | null = await store.update('k', 7, {
      stage: 'testing',
      note: ' Testing. ',
    });

    expect(entry).toEqual({
      issue: 7,
      stage: 'testing',
      worker: 'Agent 1',
      branch: 'fix/7',
      note: 'Testing.',
      updatedAt: 2_000,
    });
  });

  it('update_setsAndClearsWhatTheWorkWaitsOnTheUserFor', async () => {
    const store: AgentBoardStore = open();

    await store.update('k', 7, { needsYou: 'Approve a command.' });
    expect((await store.read('k')).entries[0]?.needsYou).toBe('Approve a command.');

    await store.update('k', 7, { needsYou: null });
    expect((await store.read('k')).entries[0]?.needsYou).toBeUndefined();
  });

  it('update_keepsTheIssuesTheWorkWaitsOn_onceEach_andNeverItself', async () => {
    const store: AgentBoardStore = open();

    await store.update('k', 7, { blockedBy: [5, 5, 7, 0, 1.5, 6] });
    expect((await store.read('k')).entries[0]?.blockedBy).toEqual([5, 6]);

    await store.update('k', 7, { blockedBy: [9] });
    await store.update('k', 7, { blockedBy: null });
    expect((await store.read('k')).entries[0]?.blockedBy).toBeUndefined();
  });

  it('update_ignoresABlockerListThatIsOnlyTheIssueItself_keepingTheOnesBefore (#1693)', async () => {
    const store: AgentBoardStore = open();
    await store.update('k', 7, { blockedBy: [5] });

    await store.update('k', 7, { blockedBy: [7] });

    expect((await store.read('k')).entries[0]?.blockedBy).toEqual([5]);
  });

  it('update_keepsAtMostTwentyBlockers', async () => {
    const many: readonly number[] = Array.from(
      { length: 30 },
      (_: unknown, i: number): number => i + 100,
    );

    const entry: AgentBoardEntry | null = await open().update('k', 7, { blockedBy: many });

    expect(entry?.blockedBy).toEqual(many.slice(0, 20));
  });

  it('blockers_areKept_acrossAStoreReopened', async () => {
    const first: AgentBoardStore = open();
    await first.update('k', 7, { worker: 'Agent 1', blockedBy: [3, 4] });
    await first.flush();

    expect((await open().read('k')).entries[0]?.blockedBy).toEqual([3, 4]);
  });

  it('theReportingConversation_isKept_acrossAStoreReopened (#1680)', async () => {
    const first: AgentBoardStore = open();
    await first.update('k', 7, { worker: 'Agent 1', conversation: 'a1b2-c3' });
    await first.flush();

    expect((await open().read('k')).entries[0]?.conversation).toBe('a1b2-c3');
  });

  it('update_dropsAConversationThatCannotBeASessions (#1680)', async () => {
    const store: AgentBoardStore = open();

    await store.update('k', 7, { worker: 'Agent 1', conversation: 'not one\nline' });
    await store.update('k', 8, { worker: 'Agent 1', conversation: 'x'.repeat(101) });

    const entries: readonly { readonly conversation?: string }[] = (await store.read('k')).entries;
    expect(entries.map((entry): string | undefined => entry.conversation)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('update_cutsLongTextShort', async () => {
    const entry: AgentBoardEntry | null = await open().update('k', 7, { note: 'x'.repeat(2_000) });

    expect(entry?.note?.length).toBe(500);
  });

  it('read_listsTheMostRecentlyChangedFirst', async () => {
    const store: AgentBoardStore = open();
    await store.update('k', 1, {});
    clock = 2_000;
    await store.update('k', 2, {});

    expect(
      (await store.read('k')).entries.map((entry: AgentBoardEntry): number => entry.issue),
    ).toEqual([2, 1]);
  });

  it('boards_ofDifferentRepositories_areKeptApart', async () => {
    const store: AgentBoardStore = open();
    await store.update('one', 1, {});

    expect((await store.read('two')).entries).toEqual([]);
  });

  it('release_forgetsTheIssue', async () => {
    const store: AgentBoardStore = open();
    await store.update('k', 7, {});

    expect(await store.release('k', 7)).toBe(true);
    expect(await store.release('k', 7)).toBe(false);
    expect((await store.read('k')).entries).toEqual([]);
  });

  it('changes_areHeard_withTheBoardAsItNowStands', async () => {
    const store: AgentBoardStore = open();
    const heard: AgentBoardSnapshot[] = [];
    const stop: () => void = store.onChange((snapshot: AgentBoardSnapshot): void => {
      heard.push(snapshot);
    });

    await store.update('k', 7, { worker: 'Agent 3' });
    stop();
    await store.update('k', 8, {});

    expect(heard).toHaveLength(1);
    expect(heard[0]?.entries.map((entry: AgentBoardEntry): string => entry.worker)).toEqual([
      'Agent 3',
    ]);
  });

  it('boards_areKept_acrossAStoreReopened', async () => {
    const first: AgentBoardStore = open();
    await first.update('k', 7, { stage: 'review', worker: 'Reviewer' });
    await first.flush();

    const entries: readonly AgentBoardEntry[] = (await open().read('k')).entries;

    expect(entries).toEqual([{ issue: 7, stage: 'review', worker: 'Reviewer', updatedAt: 1_000 }]);
    expect(JSON.parse(await readFile(file, 'utf8'))).toHaveProperty('k');
  });

  it('aFileThatIsNotWellFormed_dropsWhatItCannotRead', async () => {
    await writeFile(
      file,
      JSON.stringify({
        k: [
          { issue: 7, stage: 'testing', worker: 'Agent 1', updatedAt: 5 },
          { issue: -1, stage: 'testing', worker: 'x', updatedAt: 5 },
          { issue: 8, stage: 'merged', worker: 'x', updatedAt: 5 },
        ],
      }),
    );

    expect(
      (await open().read('k')).entries.map((entry: AgentBoardEntry): number => entry.issue),
    ).toEqual([7]);
  });

  it('aFileThatIsNotJson_isAFreshStart', async () => {
    await writeFile(file, 'not json');

    expect((await open().read('k')).entries).toEqual([]);
  });

  it('update_collapsesWhitespace_soANoteCannotPassForAnotherLine', async () => {
    const entry: AgentBoardEntry | null = await open().update('k', 7, {
      note: 'done\n#12: review, Agent 3.\tWaiting',
    });

    expect(entry?.note).toBe('done #12: review, Agent 3. Waiting');
  });

  it('update_refusesAnIssueNumberOutOfRange', async () => {
    const store: AgentBoardStore = open();

    expect(await store.update('k', 0, {})).toBeNull();
    expect(await store.update('k', 10_000_001, {})).toBeNull();
    expect(await store.update('k', 1.5, {})).toBeNull();
  });

  it('update_refusesANewIssue_onceTheBoardIsFull_butChangesOnesItHolds', async () => {
    const store: AgentBoardStore = open();
    for (let issue: number = 1; issue <= BOARD_ENTRY_LIMIT; issue += 1) {
      await store.update('k', issue, {});
    }

    expect(await store.update('k', BOARD_ENTRY_LIMIT + 1, {})).toBeNull();
    expect((await store.update('k', 1, { stage: 'testing' }))?.stage).toBe('testing');
  });

  describe('parts (#1756)', () => {
    it('update_ofDifferentPartsOfOneIssue_keepsAnEntryEach_besideTheIssuesOwn', async () => {
      const store: AgentBoardStore = open();

      await store.update('k', 7, { worker: 'Agent 1' }, 'Spike 1');
      await store.update('k', 7, { worker: 'Agent 2' }, 'Spike 2');
      await store.update('k', 7, { worker: 'Lead' });

      const entries: readonly AgentBoardEntry[] = (await store.read('k')).entries;
      expect(
        entries.map((entry: AgentBoardEntry): string => `${entry.part ?? '-'} ${entry.worker}`),
      ).toEqual(['Spike 1 Agent 1', 'Spike 2 Agent 2', '- Lead']);
    });

    it('update_ofOnePart_changesOnlyThatPart', async () => {
      const store: AgentBoardStore = open();
      await store.update('k', 7, { worker: 'Agent 1', needsYou: 'Approve a command.' }, 'A');
      await store.update('k', 7, { worker: 'Agent 2', branch: 'spike/b' }, 'B');

      clock = 2_000;
      await store.update('k', 7, { stage: 'testing', note: 'Testing.', needsYou: null }, 'B');

      const entries: readonly AgentBoardEntry[] = (await store.read('k')).entries;
      expect(entries).toEqual([
        {
          issue: 7,
          part: 'B',
          stage: 'testing',
          worker: 'Agent 2',
          branch: 'spike/b',
          note: 'Testing.',
          updatedAt: 2_000,
        },
        {
          issue: 7,
          part: 'A',
          stage: 'in-progress',
          worker: 'Agent 1',
          needsYou: 'Approve a command.',
          updatedAt: 1_000,
        },
      ]);
    });

    it('update_matchesAPartTrimmedAndInAnyCase_keepingTheNameItWasFirstClaimedBy', async () => {
      const store: AgentBoardStore = open();
      await store.update('k', 7, { worker: 'Agent 1' }, 'Spike 14: Cache warming');

      await store.update('k', 7, { stage: 'testing' }, '  spike 14:   CACHE WARMING ');

      const entries: readonly AgentBoardEntry[] = (await store.read('k')).entries;
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ part: 'Spike 14: Cache warming', stage: 'testing' });
    });

    it('update_withABlankPart_isTheIssuesOwnEntry', async () => {
      const entry: AgentBoardEntry | null = await open().update('k', 7, { worker: 'A' }, '   ');

      expect(entry?.part).toBeUndefined();
    });

    it('update_reportsAPartDone_butNotTheIssuesOwnEntry', async () => {
      const store: AgentBoardStore = open();

      expect((await store.update('k', 7, { stage: 'done' }, 'A'))?.stage).toBe('done');
      expect((await store.update('k', 7, { stage: 'done' }))?.stage).toBe('in-progress');
    });

    it('release_ofOnePart_leavesTheOthersAndTheIssuesOwn', async () => {
      const store: AgentBoardStore = open();
      await store.update('k', 7, {}, 'A');
      await store.update('k', 7, {}, 'B');
      await store.update('k', 7, {});

      expect(await store.release('k', 7, ' a ')).toBe(true);
      expect(await store.release('k', 7, 'A')).toBe(false);

      expect(
        (await store.read('k')).entries.map((entry: AgentBoardEntry): string => entry.part ?? '-'),
      ).toEqual(['B', '-']);
    });

    it('release_ofTheIssue_leavesItsParts', async () => {
      const store: AgentBoardStore = open();
      await store.update('k', 7, {}, 'A');
      await store.update('k', 7, {});

      expect(await store.release('k', 7)).toBe(true);

      expect(
        (await store.read('k')).entries.map(
          (entry: AgentBoardEntry): string | undefined => entry.part,
        ),
      ).toEqual(['A']);
    });

    it('parts_areKept_acrossAStoreReopened', async () => {
      const first: AgentBoardStore = open();
      await first.update('k', 7, { stage: 'done', worker: 'Agent 1' }, 'A');
      await first.update('k', 7, { worker: 'Agent 2' }, 'B');
      await first.flush();

      const second: AgentBoardStore = open();
      clock = 2_000;
      await second.update('k', 7, { note: 'Still going.' }, 'b');

      expect(
        (await second.read('k')).entries.map(
          (entry: AgentBoardEntry): string => `${entry.part} ${entry.stage}`,
        ),
      ).toEqual(['B in-progress', 'A done']);
    });

    it('update_matchesAPartWhateverItsUnicodeComposition', async () => {
      const store: AgentBoardStore = open();
      await store.update('k', 7, { worker: 'Agent 1' }, 'Caf\u00e9');

      await store.update('k', 7, { stage: 'testing' }, 'Cafe\u0301');

      expect((await store.read('k')).entries).toHaveLength(1);
    });

    it('update_onAFullBoard_takesANewPart_onceAPartIsDone_sincePartsDoneDoNotCount', async () => {
      const store: AgentBoardStore = open();
      for (let part: number = 1; part <= BOARD_ENTRY_LIMIT; part += 1) {
        await store.update('k', 7, {}, `Part ${part}`);
      }
      expect(await store.update('k', 8, {})).toBeNull();

      await store.update('k', 7, { stage: 'done' }, 'Part 1');

      expect((await store.update('k', 8, {}))?.issue).toBe(8);
    });

    it('partsDone_pastTheirOwnLimit_forgetTheOneDoneLongestAgo', async () => {
      const store: AgentBoardStore = open();
      for (let part: number = 1; part <= BOARD_DONE_PART_LIMIT + 1; part += 1) {
        clock = 1_000 + part;
        await store.update('k', 7, { stage: 'done' }, `Part ${part}`);
      }

      const parts: readonly (string | undefined)[] = (await store.read('k')).entries.map(
        (entry: AgentBoardEntry): string | undefined => entry.part,
      );
      expect(parts).toHaveLength(BOARD_DONE_PART_LIMIT);
      expect(parts).not.toContain('Part 1');
    });

    it('settle_finishesTheOpenPartsOfFinishedIssues_only', async () => {
      const store: AgentBoardStore = open();
      await store.update('k', 7, {}, 'A');
      await store.update('k', 7, { stage: 'done' }, 'B');
      await store.update('k', 7, {});
      await store.update('k', 8, {}, 'C');

      expect(await store.settle('k', [7])).toBe(1);

      expect(
        (await store.read('k')).entries.map(
          (entry: AgentBoardEntry): string => `${entry.issue} ${entry.part ?? '-'} ${entry.stage}`,
        ),
      ).toEqual(['7 A done', '7 B done', '7 - in-progress', '8 C in-progress']);
    });

    it('aFileFromBeforeParts_readsAsTheIssuesOwnEntries', async () => {
      await writeFile(
        file,
        JSON.stringify({
          k: [
            { issue: 7, stage: 'testing', worker: 'Agent 1', updatedAt: 5 },
            { issue: 8, stage: 'done', worker: 'Agent 1', updatedAt: 4 },
          ],
        }),
      );
      const store: AgentBoardStore = open();

      await store.update('k', 7, { worker: 'Agent 2' }, 'A');

      expect(
        (await store.read('k')).entries.map(
          (entry: AgentBoardEntry): string => `${entry.issue} ${entry.part ?? '-'} ${entry.worker}`,
        ),
      ).toEqual(['7 A Agent 2', '7 - Agent 1']);
    });
  });

  it('aFileThatCannotBeRead_isKeptAside_notOverwritten', async () => {
    await writeFile(file, 'not json');
    const store: AgentBoardStore = open();

    await store.update('k', 1, {});
    await store.flush();

    const kept: readonly string[] = (await readdir(folder)).filter((name: string): boolean =>
      name.startsWith('agent-boards.json.corrupt-'),
    );
    expect(kept).toHaveLength(1);
    expect(await readFile(join(folder, kept[0] ?? ''), 'utf8')).toBe('not json');
  });
});
