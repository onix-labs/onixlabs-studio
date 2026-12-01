import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPatch } from 'diff';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainMilkdownTimers } from '../../testing/drain-milkdown-timers';
import { serializeThroughEditor } from '../../testing/serialize-through-editor';
import { stubCrepeEnvironment } from '../../testing/stub-crepe-environment';
import { markdownTortureSet } from './markdown-torture-set';

/**
 * Holds the folder of golden diffs: one per document, each the reviewed record of what opening and
 * saving that document unedited changes about it.
 */
const GOLDEN_FOLDER: string = join(
  process.cwd(),
  'src/shared/angular/milkdown/chaos/round-trip-golden',
);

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
 * Lists every markdown file the repository tracks — documentation, release notes, templates and
 * skills — as paths relative to its root.
 * @returns Returns the paths, sorted.
 */
function repositoryMarkdownFiles(): readonly string[] {
  const listed: string = execFileSync('git', ['ls-files', '-z', '--', '*.md'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  return listed
    .split('\0')
    .filter((path: string): boolean => path.length > 0)
    .sort();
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
 * @param name The document's name: a repository path, or a torture case's name.
 * @returns Returns the golden file's name.
 */
function goldenFileOf(name: string): string {
  return `${name.replace(/^\./, 'dot-').replace(/[/\\]/g, '__')}.diff`;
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
 * Round-trips a document through the editor twice and checks both legs: the second trip changes
 * nothing (an opened-and-saved file is stable from then on), and the first trip's changes match the
 * reviewed golden diff.
 * @param name The document's name.
 * @param source The document as written.
 */
async function expectStableRoundTrip(name: string, source: string): Promise<void> {
  const once: string = await serializeThroughEditor(source);
  const twice: string = await serializeThroughEditor(once);

  expect(twice, `${name} changes again on its second open and save`).toBe(once);
  expectGolden(name, goldenOf(name, source, once));
}

describe('markdown round-trip corpus (#1609)', () => {
  beforeAll(stubCrepeEnvironment);

  // Every round trip boots an editor whose timer watchdogs outlive it; let them fire before teardown.
  afterAll(drainMilkdownTimers);

  describe('the repository’s own markdown', () => {
    const files: readonly string[] = repositoryMarkdownFiles();

    it('finds_theRepositorysMarkdown', () => {
      expect(files).toContain('README.md');
    });

    it.each(files)('roundTrip_%s_isStableAndMatchesItsGolden', async (path: string) => {
      const source: string = readFileSync(join(process.cwd(), path), 'utf8');

      await expectStableRoundTrip(path, source);
    });
  });

  describe('the torture set', () => {
    it.each([...markdownTortureSet.keys()])(
      'roundTrip_%s_isStableAndMatchesItsGolden',
      async (name: string) => {
        const source: string = markdownTortureSet.get(name) ?? '';

        await expectStableRoundTrip(`torture/${name}`, source);
      },
    );
  });
});
