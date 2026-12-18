import * as fs from 'node:fs';
import { ConsoleMessage, ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerMessageBoxWith, documentTab, explorerRow, messageBoxesAsked, MOD } from './helpers';
import { CaretKind, steadyCaretsIn } from './markdown-caret';
import {
  caretPlace,
  CaretPlace,
  liveFenceEditors,
  markdownEditor,
  openMarkdownFile,
  saveDocument,
} from './markdown-editor';
import { closeDocument } from './markdown-scale';
import { SOAK, SOAK_MINUTES, SOAK_SEED } from './soak';

/**
 * The command fuzzer's soak against the real editor (#1609 item 11): a seeded random walk of typing,
 * input rules, Enter, Backspace, arrows with and without Shift, undo, redo, pasted markdown, fences
 * entered and left, and saves, for ten minutes, in the real window with the real Monaco. Runs on a
 * schedule, not with every pull request (see `soak.ts` for the switches).
 *
 * Checked every few steps: nothing reached the window's console as an error and no page error was
 * thrown, at most one fence has a live Monaco, and with a caret in the editor exactly one caret shows.
 * Every so often the document is saved, closed and reopened from the disk, and must open clean; in the
 * second walk it must also read the same. A failure names its seed and
 * the steps that led to it, ready to replay, and a changed reopen keeps what the editor showed and what
 * it saved beside the run's results.
 */

/**
 * The name of the file the soak edits.
 */
const NAME: string = 'SOAK.md';

/**
 * The document the soak starts from.
 */
const START: string = [
  '# Soak',
  '',
  'A paragraph with **bold**, *italic* and `code` in it.',
  '',
  '- a list item',
  '- another',
  '',
  '```ts',
  'const answer: number = 42;',
  '```',
  '',
  '> A quote.',
  '',
  'The end.',
  '',
].join('\n');

/**
 * How many steps go between the cheap checks.
 */
const CHECK_EVERY: number = 20;

/**
 * How many steps go between saving, closing and reopening the document.
 */
const REOPEN_EVERY: number = 150;

/**
 * Words the soak types: plain, so none opens a menu (`/`) or a popover (`[`).
 */
const WORDS: readonly string[] = [
  'alpha',
  'bravo',
  'charlie',
  'delta',
  'echo',
  'foxtrot',
  'golf',
  'hotel',
  'naïve',
  'café',
  '42',
  'x',
];

/**
 * Markdown the soak pastes.
 */
const FRAGMENTS: readonly string[] = [
  '| a | b |\n| --- | --- |\n| 1 | 2 |',
  '> [!NOTE]\n> pasted note',
  '- outer\n  - inner\n    - innermost',
  '```js\nconsole.log("pasted");\n```',
  '> quoted\n>\n> > nested quote',
  'Some **bold *and italic*** with ~~strike~~ and `code`.',
  '1. one\n2. two\n3. three',
  '- [ ] to do\n- [x] done',
];

/**
 * Starts a block by its input rule, typed at the start of a line.
 */
const BLOCK_RULES: readonly string[] = ['# ', '## ', '### ', '- ', '1. ', '> ', '- [ ] '];

/**
 * Wraps a word in a mark by its input rule.
 *
 * With a Backspace or an undo among its keys, strikethrough's `~~` can leave a single `~` pair, which
 * makes a subscript: text in and after a subscript was lost on save until #1748 was fixed (seed 1609
 * found it at step 300, where `- [ ] al<sub>café </sub>` was saved for a task the editor showed as
 * "alcafébravo").
 */
const MARK_RULES: readonly ((word: string) => string)[] = [
  (word: string): string => `**${word}** `,
  (word: string): string => `*${word}* `,
  (word: string): string => `\`${word}\` `,
  (word: string): string => `~~${word}~~ `,
];

/**
 * Makes a seeded random number source (mulberry32), so a sequence replays exactly from its seed.
 * @param seed The seed.
 * @returns Returns a function giving the next number, 0 inclusive to 1 exclusive.
 */
function seeded(seed: number): () => number {
  let state: number = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t: number = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * One kind of step, with how often it is chosen relative to the others.
 */
interface Action {
  /**
   * Gets how often the step is chosen, relative to the others.
   */
  readonly weight: number;

  /**
   * Takes the step.
   * @param pick Picks a whole number below a bound.
   * @returns Returns the step's description, for the log.
   */
  run(pick: (below: number) => number): Promise<string>;
}

/**
 * Reads the editor's text without its whitespace, which a save and reopen must not change. Whitespace
 * is left out because a save drops spaces at the end of a line by design (see the reviewed
 * normalisations in `markdown-conventions.ts`), and a block typed with one ends in it until then.
 * A list item's marker is left out too: it is drawn, not written, and an item turned into a numbered
 * one inside a bulleted list shows `3.` but is saved as a bullet, since a markdown list has one kind of
 * marker (seed 1609 found that at step 300). So are fences: a live one shows only the lines Monaco
 * draws, and an idle one its whole code, so the same code reads differently either side of a reopen.
 * A fence's code is covered by the round-trip corpus instead.
 * @param editor The editor's document.
 * @returns Returns the text.
 */
function proseText(editor: Locator): Promise<string> {
  return editor.evaluate((root: Element): string => {
    const copy: Element = root.cloneNode(true) as Element;
    for (const drawn of copy.querySelectorAll('.label-wrapper, .milkdown-monaco-code-block')) {
      drawn.remove();
    }
    return (copy.textContent ?? '').replace(/\s+/g, '');
  });
}

/**
 * Shows where two texts first differ, with a little of each around it, so a failure points at the
 * change rather than printing two whole documents.
 * @param expected The text expected.
 * @param actual The text found.
 * @returns Returns the difference, or an empty string when they are the same.
 */
function difference(expected: string, actual: string): string {
  if (expected === actual) {
    return '';
  }
  let at: number = 0;
  while (at < expected.length && expected[at] === actual[at]) {
    at++;
  }
  const around: (text: string) => string = (text: string): string =>
    JSON.stringify(text.slice(Math.max(0, at - 40), at + 40));
  return `at character ${at}: expected ${around(expected)}, found ${around(actual)}`;
}

/**
 * Runs the soak: the seeded walk for a while, with the checks every few steps and a save, close and
 * reopen every so often.
 * @param app The launched application.
 * @param page The main application window.
 * @param scratch The folder to work in.
 * @param minutes How long to run, in minutes.
 * @param sameText Whether a reopened document must read as it did before the save, or only open clean.
 */
async function soak(
  app: ElectronApplication,
  page: Page,
  scratch: string,
  minutes: number,
  sameText: boolean,
): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', (error: Error): void => {
    errors.push(`page error: ${error.message}`);
  });
  page.on('console', (message: ConsoleMessage): void => {
    // Monaco reports a paste it cancels, when another paste reaches a fence before the first has
    // finished, as an error naming `Canceled`. That is noise about the paste, not the document, which
    // the reopen checks cover (#1748: the noise itself).
    if (message.type() === 'error' && !message.text().startsWith('ERROR Canceled: Canceled')) {
      errors.push(`console error: ${message.text()}`);
    }
  });
  const opened: { file: string; editor: Locator } = await openMarkdownFile(
    app,
    page,
    scratch,
    NAME,
    START,
    'The end.',
  );
  const file: string = opened.file;
  let editor: Locator = opened.editor;
  await editor.click();
  // Closing a document with unsaved changes asks in a native box the page cannot see. Each reopen
  // saves first, so none should ask; one that does is cancelled and reported, not left hanging.
  await answerMessageBoxWith(app, 'Cancel');

  const random: () => number = seeded(SOAK_SEED);
  const pick: (below: number) => number = (below: number): number => Math.floor(random() * below);
  const word: () => string = (): string => WORDS[pick(WORDS.length)];
  const actions: readonly Action[] = [
    {
      weight: 30,
      run: async (): Promise<string> => {
        const text: string = `${word()} `;
        await page.keyboard.type(text);
        return `type "${text}"`;
      },
    },
    {
      weight: 8,
      run: async (): Promise<string> => {
        const text: string = MARK_RULES[pick(MARK_RULES.length)](word());
        await page.keyboard.type(text);
        return `type "${text}"`;
      },
    },
    {
      weight: 10,
      run: async (): Promise<string> => {
        await page.keyboard.press('Enter');
        return 'Enter';
      },
    },
    {
      weight: 8,
      run: async (): Promise<string> => {
        const text: string = `${BLOCK_RULES[pick(BLOCK_RULES.length)]}${word()}`;
        await page.keyboard.press('Enter');
        await page.keyboard.type(text);
        return `Enter, type "${text}"`;
      },
    },
    {
      weight: 3,
      run: async (): Promise<string> => {
        await page.keyboard.press('Enter');
        await page.keyboard.type('```ts ');
        await page.keyboard.type(`let ${word().replace(/\W/g, '')}1 = 1;`);
        return 'Enter, type a fence and code';
      },
    },
    {
      weight: 3,
      run: async (): Promise<string> => {
        await page.keyboard.press(`${MOD}+Enter`);
        return `${MOD}+Enter`;
      },
    },
    {
      weight: 10,
      run: async (): Promise<string> => {
        const times: number = 1 + pick(4);
        for (let i: number = 0; i < times; i++) {
          await page.keyboard.press('Backspace');
        }
        return `Backspace ×${times}`;
      },
    },
    {
      weight: 12,
      run: async (): Promise<string> => {
        const key: string = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'][pick(4)];
        const shift: boolean = pick(5) === 0;
        const times: number = 1 + pick(6);
        for (let i: number = 0; i < times; i++) {
          await page.keyboard.press(shift ? `Shift+${key}` : key);
        }
        return `${shift ? 'Shift+' : ''}${key} ×${times}`;
      },
    },
    {
      weight: 3,
      run: async (): Promise<string> => {
        const key: string = pick(2) === 0 ? 'Home' : 'End';
        await page.keyboard.press(key);
        return key;
      },
    },
    {
      weight: 5,
      run: async (): Promise<string> => {
        await page.keyboard.press(`${MOD}+z`);
        return 'undo';
      },
    },
    {
      weight: 3,
      run: async (): Promise<string> => {
        await page.keyboard.press(`${MOD}+Shift+z`);
        return 'redo';
      },
    },
    {
      weight: 4,
      run: async (): Promise<string> => {
        const fragment: string = FRAGMENTS[pick(FRAGMENTS.length)];
        // Pasted where the keyboard is: into the prose, or into a fence's Monaco.
        await page.evaluate((text: string): void => {
          const data: DataTransfer = new DataTransfer();
          data.setData('text/plain', text);
          document.activeElement?.dispatchEvent(
            new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
          );
        }, fragment);
        return `paste ${JSON.stringify(fragment)}`;
      },
    },
    {
      weight: 3,
      run: async (): Promise<string> => {
        await page.keyboard.press(`${MOD}+s`);
        return 'save';
      },
    },
  ];
  const total: number = actions.reduce(
    (sum: number, action: Action): number => sum + action.weight,
    0,
  );

  /**
   * Saves, closes and reopens the document from the disk, which must read the same and open clean.
   * @returns Returns the reopened editor.
   */
  const reopen: () => Promise<Locator> = async (): Promise<Locator> => {
    await saveDocument(page, NAME);
    const before: string = await proseText(editor);
    // Kept for the report: what the editor showed, and what it wrote, should the two disagree.
    const shown: string = await editor.evaluate((root: Element): string => root.outerHTML);
    const saved: string = fs.readFileSync(file, 'utf8');
    try {
      await closeDocument(page, NAME);
    } catch (error: unknown) {
      const asked: readonly string[] = await messageBoxesAsked(app);
      throw new Error(
        `${(error as Error).message}\nNative prompts asked: ${JSON.stringify(asked)}`,
        { cause: error },
      );
    }
    await explorerRow(page, file).dblclick();
    const again: Locator = markdownEditor(page);
    await expect(again).toBeVisible();
    try {
      await expect
        .poll(
          async (): Promise<string> => (sameText ? difference(before, await proseText(again)) : ''),
          { message: 'the reopened document reads differently' },
        )
        .toBe('');
    } catch (error: unknown) {
      // Written beside the run's other results as well as attached: a console reporter cuts an
      // attachment short, and the whole file is what shows where the text went.
      for (const [name, body] of [
        ['shown-before-saving.html', shown],
        ['saved.md', saved],
      ] as const) {
        const kept: string = test.info().outputPath(name);
        fs.writeFileSync(kept, body);
        await test.info().attach(name, { path: kept });
      }
      throw error;
    }
    await expect(documentTab(page, NAME).locator('.dock-tab__dirty')).toBeHidden();
    await again.click();
    return again;
  };

  /**
   * Checks what must hold after any step.
   * @param at The step's number.
   */
  const check: (at: number) => Promise<void> = async (at: number): Promise<void> => {
    expect(errors, `step ${at}`).toEqual([]);
    // Waited for briefly: leaving one fence for the next can hold both for a moment as one editor
    // goes and the other comes. Two that stay are a leak.
    await expect
      .poll((): Promise<number> => liveFenceEditors(editor), {
        message: `step ${at}: live fences`,
        timeout: 2_000,
      })
      .toBeLessThanOrEqual(1);
    const place: CaretPlace = await caretPlace(page);
    const collapsed: boolean = await page.evaluate(
      (): boolean => document.getSelection()?.isCollapsed !== false,
    );
    if (place.in === 'prose' && collapsed) {
      const carets: readonly CaretKind[] | string = await steadyCaretsIn(page);
      expect(typeof carets === 'string' ? carets : carets.length, `step ${at}: carets`).toBe(1);
    }
    if (place.in === 'elsewhere') {
      // A step can move the keyboard out of the editor (a save's notice, say); bring it back.
      await editor.click();
    }
  };

  const deadline: number = Date.now() + minutes * 60_000;
  const log: string[] = [];
  let step: number = 0;
  try {
    while (Date.now() < deadline) {
      step++;
      let roll: number = pick(total);
      const action: Action =
        actions.find((candidate: Action): boolean => (roll -= candidate.weight) < 0) ?? actions[0];
      log.push(`${step}: ${await action.run(pick)}`);
      if (step % CHECK_EVERY === 0) {
        await check(step);
      }
      if (step % REOPEN_EVERY === 0) {
        log.push(`${step}: save, close and reopen`);
        editor = await reopen();
      }
    }
    await check(step);
    editor = await reopen();
  } catch (error: unknown) {
    throw new Error(
      `Seed ${SOAK_SEED} failed at step ${step}: ${(error as Error).message}\n` +
        `The last steps:\n${log.slice(-40).join('\n')}`,
      { cause: error },
    );
  }
  const measured: string = `${step} steps in ${minutes} minutes, seed ${SOAK_SEED}`;
  console.log(`SOAK ${measured}`);
  test.info().annotations.push({ type: 'measured', description: measured });
}

test.describe('the markdown editor soak', () => {
  test('theCommandFuzzer_runsForTenMinutes_andKeepsItsInvariants', async ({
    app,
    page,
    scratch,
  }) => {
    test.skip(!SOAK, 'Runs on a schedule: set STUDIO_SOAK=1.');
    test.setTimeout(SOAK_MINUTES * 60_000 + 300_000);

    await soak(app, page, scratch, SOAK_MINUTES, false);
  });

  // What a save and reopen must not change is the text. The test above keeps every other check
  // running for the whole ten minutes; this one stops at the first change. It was pinned as failing
  // until #1748 mended the faults it found: emphasis holding nothing a file can show saved as `**`
  // (`lpha1. ae<em> </em>` saved as `lpha1. ae**`, at step 750), and text in and after a subscript
  // lost (see MARK_RULES, at step 300).
  test('theCommandFuzzer_savesAndReopensWithoutChangingTheText', async ({ app, page, scratch }) => {
    test.skip(!SOAK, 'Runs on a schedule: set STUDIO_SOAK=1.');
    test.setTimeout(SOAK_MINUTES * 60_000 + 300_000);

    await soak(app, page, scratch, SOAK_MINUTES, true);
  });
});
