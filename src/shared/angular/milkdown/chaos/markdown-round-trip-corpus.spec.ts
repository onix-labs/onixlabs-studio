import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createPatch } from 'diff';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainMilkdownTimers } from '../../testing/drain-milkdown-timers';
import { serializeThroughEditor } from '../../testing/serialize-through-editor';
import { stubCrepeEnvironment } from '../../testing/stub-crepe-environment';
import { markdownTortureSet } from './markdown-torture-set';

/**
 * Holds the folder this spec's fixtures live in.
 */
const CHAOS_FOLDER: string = join(process.cwd(), 'src/shared/angular/milkdown/chaos');

/**
 * Holds the frozen corpus: a snapshot of the repository's own markdown, taken once and never
 * reformatted (it is in `.prettierignore`), so its golden diffs change only when the editor does —
 * not every time someone edits the docs or adds a release note.
 */
const CORPUS_FOLDER: string = join(CHAOS_FOLDER, 'corpus');

/**
 * Holds the folder of golden diffs: one per corpus file and torture case, each the reviewed record of
 * what opening and saving that document unedited changes about it. Every change they hold is on the
 * "still normalised" list in `markdown-conventions.ts`, the reviewed decisions of #1608 and #1660.
 */
const GOLDEN_FOLDER: string = join(CHAOS_FOLDER, 'round-trip-golden');

/**
 * Holds whether this run rewrites the golden diffs instead of comparing against them. Set
 * `MARKDOWN_GOLDEN_UPDATE=1` after a change to the serialiser, then review the diffs it leaves in the
 * working tree like any other change.
 */
const UPDATING_GOLDENS: boolean = process.env['MARKDOWN_GOLDEN_UPDATE'] === '1';

/**
 * Holds the context lines either side of a change in a golden diff.
 */
const DIFF_CONTEXT_LINES: number = 2;

/**
 * Holds the folders the live-markdown walk never enters: dependencies, build output, git's own, and
 * other worktrees.
 */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set<string>([
  'node_modules',
  '.git',
  '.angular',
  'dist',
  'dist-electron',
  'release',
  'coverage',
  'worktrees',
  'corpus',
]);

/**
 * Lists the markdown under a folder, as paths relative to the repository root.
 * @param folder The folder to walk.
 * @returns Returns the paths, sorted.
 */
function markdownUnder(folder: string): readonly string[] {
  const found: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path: string = join(folder, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) {
        found.push(...markdownUnder(path));
      }
    } else if (entry.name.endsWith('.md')) {
      found.push(relative(process.cwd(), path));
    }
  }
  return found.sort();
}

/**
 * Reads a markdown file with Windows line endings made Unix ones, so a CRLF checkout reads the same.
 * @param path The file's path.
 * @returns Returns the text.
 */
function readMarkdown(path: string): string {
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

/**
 * Shows carriage returns as a visible mark, so a golden diff records a CRLF change as text a reviewer
 * can see and git cannot normalise away.
 * @param text The text.
 * @returns Returns the text with each carriage return made visible.
 */
function showCarriageReturns(text: string): string {
  return text.replace(/\r/g, '␍');
}

/**
 * Renders what the round trip did to a document as the golden text: a unified diff from the source to
 * the saved form, or a one-line note when the two are identical.
 * @param name The document's name.
 * @param source The document as written.
 * @param saved The document as the editor saves it.
 * @returns Returns the golden text.
 */
function goldenOf(name: string, source: string, saved: string): string {
  if (source === saved) {
    return `Unchanged: ${name}\n`;
  }
  return createPatch(
    name,
    showCarriageReturns(source),
    showCarriageReturns(saved),
    'as written',
    'as saved',
    { context: DIFF_CONTEXT_LINES },
  );
}

/**
 * Turns a document's name into its golden file's name.
 * @param name The document's name: `corpus/<file>` or `torture/<case>`.
 * @returns Returns the golden file's name.
 */
function goldenFileOf(name: string): string {
  return `${name.replace(/[/\\]/g, '__')}.diff`;
}

/**
 * Compares the golden text with the one on disk, or writes it when the run is updating goldens.
 * @param name The document's name.
 * @param golden The golden text this run produced.
 */
function expectGolden(name: string, golden: string): void {
  const path: string = join(GOLDEN_FOLDER, goldenFileOf(name));
  if (UPDATING_GOLDENS) {
    mkdirSync(GOLDEN_FOLDER, { recursive: true });
    writeFileSync(path, golden, 'utf8');
    return;
  }
  if (!existsSync(path)) {
    throw new Error(
      `No golden diff for ${name}. Run the corpus with MARKDOWN_GOLDEN_UPDATE=1 and review the ` +
        `diff it writes to ${goldenFileOf(name)}.`,
    );
  }
  expect(
    golden,
    `${name} round-trips differently from its golden diff. If the change is intended, rerun with ` +
      'MARKDOWN_GOLDEN_UPDATE=1 and review the new diff.',
  ).toBe(readFileSync(path, 'utf8'));
}

/**
 * Round-trips a document through the editor twice, checking the second trip changes nothing — an
 * opened-and-saved file is stable from then on.
 * @param name The document's name.
 * @param source The document as written.
 * @returns Returns the first trip's output.
 */
async function expectStableRoundTrip(name: string, source: string): Promise<string> {
  const once: string = await serializeThroughEditor(source);
  const twice: string = await serializeThroughEditor(once);

  expect(twice, `${name} changes again on its second open and save`).toBe(once);
  return once;
}

describe('markdown round-trip corpus (#1609)', () => {
  const corpus: readonly string[] = readdirSync(CORPUS_FOLDER)
    .filter((file: string): boolean => file.endsWith('.md'))
    .sort();
  const torture: readonly string[] = [...markdownTortureSet.keys()];

  beforeAll(stubCrepeEnvironment);

  // Every round trip boots an editor whose timer watchdogs outlive it; let them fire before teardown.
  afterAll(drainMilkdownTimers);

  describe('the frozen corpus', () => {
    it('holds_theSnapshotOfTheRepositorysMarkdown', () => {
      expect(corpus).toContain('README.md');
    });

    it.each(corpus)('roundTrip_%s_isStableAndMatchesItsGolden', async (file: string) => {
      const name: string = `corpus/${file}`;
      const source: string = readMarkdown(join(CORPUS_FOLDER, file));

      const once: string = await expectStableRoundTrip(name, source);

      expectGolden(name, goldenOf(name, source, once));
    });
  });

  describe('the torture set', () => {
    it.each(torture)('roundTrip_%s_isStableAndMatchesItsGolden', async (key: string) => {
      const name: string = `torture/${key}`;
      const source: string = markdownTortureSet.get(key) ?? '';

      const once: string = await expectStableRoundTrip(name, source);

      expectGolden(name, goldenOf(name, source, once));
    });
  });

  describe('the goldens', () => {
    it('everyGolden_belongsToACorpusFileOrTortureCase', () => {
      const expected: ReadonlySet<string> = new Set<string>([
        ...corpus.map((file: string): string => goldenFileOf(`corpus/${file}`)),
        ...torture.map((key: string): string => goldenFileOf(`torture/${key}`)),
      ]);

      const orphans: readonly string[] = readdirSync(GOLDEN_FOLDER).filter(
        (file: string): boolean => !expected.has(file),
      );

      expect(orphans, 'golden diffs whose document is gone; delete them').toEqual([]);
    });
  });

  // The repository's live markdown changes with every doc edit and release note, so it is held only
  // to stability — no golden to update each time.
  describe('the repository’s live markdown', () => {
    const live: readonly string[] = markdownUnder(process.cwd());

    it('finds_theRepositorysMarkdown', () => {
      expect(live).toContain('README.md');
    });

    it.each(live)('roundTrip_%s_isStable', async (path: string) => {
      await expectStableRoundTrip(path, readMarkdown(join(process.cwd(), path)));
    });
  });
});
