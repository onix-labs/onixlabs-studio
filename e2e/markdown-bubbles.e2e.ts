import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openAgent, replyBubble, requestBubble, send } from './agent-chat';
import { AA_CONTRAST, BubbleReport, measureBubble } from './bubble-visuals';
import { modalWindow, setWidth } from './helpers';
import { withSettings } from './markdown-editor';
import { adoptFakeHarnessConnection, seedFakeHarness } from './seeded-installs';

/**
 * How the conversation's bubbles draw markdown (#1609 item 10): a request and its reply, each holding
 * wide and nested content, in the light and dark themes and on two accents. Every bubble must keep its
 * content inside its column, with what is too wide scrolling inside it, and every kind of text in it
 * must read at WCAG AA against what it sits on.
 *
 * The fake harness echoes a prompt back as its reply, so the reply carries the same content as the
 * request it answers, drawn on the reply's surface instead of the accent.
 */

/**
 * A theme and an accent to draw the bubbles in.
 */
interface Look {
  /**
   * Gets the theme.
   */
  readonly mode: 'light' | 'dark';

  /**
   * Gets the accent preset's identifier.
   */
  readonly accent: string;

  /**
   * Gets the accent's colour, which the theme sets on the document once it has applied it.
   */
  readonly hex: string;
}

/**
 * Holds the looks the bubbles are drawn in: both themes, on the default blue accent and on yellow,
 * the lightest preset and so the hardest one for the near-white text of a request.
 */
const LOOKS: readonly Look[] = [
  { mode: 'light', accent: 'blue', hex: '#0D6EFD' },
  { mode: 'light', accent: 'yellow', hex: '#F79533' },
  { mode: 'dark', accent: 'blue', hex: '#0D6EFD' },
  { mode: 'dark', accent: 'yellow', hex: '#F79533' },
];

/**
 * A line of code far wider than any bubble.
 */
const WIDE_CODE: string = `const ${'veryLongIdentifier'.repeat(18)} = 1;`;

/**
 * A request holding wide and nested content: quotes holding lists and quotes, alerts holding a list,
 * a wide table, tasks, a fence with a wide line, inline code and links, and a long unbroken run.
 */
const CONTENT: string = [
  'Wide and nested content, with `inline code` and a [link](https://example.com).',
  '',
  '> A quote holding a list:',
  '>',
  '> - one',
  '>   - nested **bold** and `nested code`',
  '>     1. deeper, with a [nested link](https://example.com/nested)',
  '>',
  '> > A quote inside a quote.',
  '',
  '> [!NOTE]',
  '> A note holding a list:',
  '> - first',
  '> - second',
  '',
  '> [!TIP]',
  '> A tip.',
  '',
  '> [!IMPORTANT]',
  '> Something important.',
  '',
  '> [!WARNING]',
  '> A warning.',
  '',
  '> [!CAUTION]',
  '> A caution.',
  '',
  `| Column | ${'A very wide heading '.repeat(6)}| Third |`,
  '| --- | --- | --- |',
  `| one | ${'cellwithnobreaks'.repeat(12)} | three |`,
  '',
  '- [ ] a task to do',
  '- [x] a task done',
  '',
  '```ts',
  WIDE_CODE,
  '```',
  '',
  `The end of the message, then a long unbroken run: ${'x'.repeat(400)}`,
].join('\n');

/**
 * What a request and its reply measured in one look.
 */
interface Measured {
  /**
   * Gets the request's measurement.
   */
  readonly request: BubbleReport;

  /**
   * Gets the reply's measurement.
   */
  readonly reply: BubbleReport;
}

/**
 * Draws the content in a look: sets the theme and accent, opens a fresh agent, sends the content and
 * measures the request and the reply once both are drawn.
 * @param app The launched application.
 * @param page The main window.
 * @param look The theme and accent.
 * @param width The window's width, in pixels.
 * @returns Returns the measurements.
 */
async function drawIn(
  app: ElectronApplication,
  page: Page,
  look: Look,
  width: number,
): Promise<Measured> {
  // The theme keeps its choices under keys of its own, not in the settings map.
  await page.evaluate(
    ([mode, accent]: readonly [string, string]): void => {
      localStorage.setItem('theme.mode', JSON.stringify(mode));
      localStorage.setItem('theme.accent', JSON.stringify({ kind: 'preset', id: accent }));
    },
    [look.mode, look.accent] as const,
  );
  const welcome: Page = await withSettings(app, page, {});
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', look.mode);
  await expect(page.locator('html')).toHaveAttribute(
    'style',
    new RegExp(`--accent-color: ${look.hex}`, 'i'),
  );
  const chat: Locator = await openAgent(app, page, welcome);
  // Sized once the agent's tab shows the main window: until then the welcome screen is the only
  // window showing, and the one a resize would reach.
  if ((await page.evaluate((): number => innerWidth)) !== width) {
    await setWidth(app, page, width);
  }
  await send(chat, CONTENT);
  for (const bubble of [requestBubble(chat), replyBubble(chat)]) {
    await expect(bubble).toContainText('The end of the message');
    // The fence's tokens are coloured once its highlighter has run.
    await expect(bubble.locator('.code-block__pre span[class*="mtk"]').first()).toBeVisible();
  }
  return {
    request: await measureBubble(requestBubble(chat), '.agent__message-body'),
    reply: await measureBubble(replyBubble(chat), '.agent__row-content'),
  };
}

/**
 * Holds the measurements taken so far in this worker, by width and look. Drawing a look takes a reload
 * and a conversation, so each is drawn once and every test that asks after it reads the same
 * measurement. A worker that restarts (after a failure) starts empty and draws them again.
 */
const MEASURED: Map<string, Measured> = new Map<string, Measured>();

/**
 * Gets the measurements of the looks at a width, drawing any not yet measured.
 * @param app The launched application.
 * @param page The main window.
 * @param looks The looks.
 * @param width The window's width, in pixels.
 * @returns Returns each look with its measurements.
 */
async function measured(
  app: ElectronApplication,
  page: Page,
  looks: readonly Look[],
  width: number,
): Promise<readonly (readonly [Look, Measured])[]> {
  const found: (readonly [Look, Measured])[] = [];
  let connected: boolean = false;
  for (const look of looks) {
    const key: string = `${width} ${look.mode} ${look.accent}`;
    let measurement: Measured | undefined = MEASURED.get(key);
    if (measurement === undefined) {
      if (!connected) {
        await adoptFakeHarnessConnection(await modalWindow(app));
        connected = true;
      }
      measurement = await drawIn(app, page, look, width);
      MEASURED.set(key, measurement);
      console.log(`BUBBLES ${key} ${JSON.stringify(measurement)}`);
    }
    found.push([look, measurement]);
  }
  return found;
}

/**
 * Names a look and a bubble, for a failure's message.
 * @param look The look.
 * @param side Which bubble.
 * @returns Returns the name.
 */
function named(look: Look, side: keyof Measured): string {
  return `${side} in ${look.mode} on ${look.accent}`;
}

/**
 * Picks out a kind of text in a bubble whose contrast is pinned below AA by a test of its own.
 * @param look The look.
 * @param side Which bubble.
 * @param kind The kind of text.
 * @returns Returns true when the kind is pinned.
 */
type Pinned = (look: Look, side: keyof Measured, kind: string) => boolean;

/**
 * Text on the accent: everything in a request but its code, which keeps the editor's own panel.
 */
const ON_THE_ACCENT: Pinned = (_: Look, side: keyof Measured, kind: string): boolean =>
  side === 'request' && !kind.startsWith('code');

/**
 * A link in a reply, drawn in the accent on the reply's surface.
 */
const REPLY_LINKS: Pinned = (_: Look, side: keyof Measured, kind: string): boolean =>
  side === 'reply' && kind === 'link';

/**
 * An alert in a reply, drawn in its own hue on a tint of it.
 */
const REPLY_ALERTS: Pinned = (_: Look, side: keyof Measured, kind: string): boolean =>
  side === 'reply' && kind.endsWith(' alert');

/**
 * Code in the light theme: its green tokens on a pale panel, and its faded footer.
 */
const LIGHT_CODE: Pinned = (look: Look, _: keyof Measured, kind: string): boolean =>
  look.mode === 'light' && kind.startsWith('code');

/**
 * Holds every kind of text pinned below AA, which the passing test leaves to the pins.
 */
const PINNED: readonly Pinned[] = [ON_THE_ACCENT, REPLY_LINKS, REPLY_ALERTS, LIGHT_CODE];

/**
 * Expects the kinds of text a pin picks out to read at AA in every look, which today they do not.
 * @param looks The looks with their measurements.
 * @param pinned The pin.
 */
function expectPinnedAtAA(looks: readonly (readonly [Look, Measured])[], pinned: Pinned): void {
  const below: string[] = [];
  for (const [look, measurement] of looks) {
    for (const side of ['request', 'reply'] as const) {
      const report: BubbleReport = measurement[side];
      for (const [kind, ratio] of Object.entries(report.contrast)) {
        if (pinned(look, side, kind) && ratio < AA_CONTRAST) {
          below.push(`${named(look, side)}: ${kind} ${ratio} (${report.colours[kind]})`);
        }
      }
    }
  }
  expect(below).toEqual([]);
}

test.describe('the conversation bubbles', () => {
  test.use({ seedUserData: { write: (dir: string): void => seedFakeHarness(dir) } });

  test('requestsAndReplies_keepWideAndNestedContentInsideTheirColumn', async ({ app, page }) => {
    test.setTimeout(180_000);
    for (const [look, measurement] of await measured(app, page, LOOKS, 1280)) {
      for (const side of ['request', 'reply'] as const) {
        const report: BubbleReport = measurement[side];
        // The bubble stays inside its column, nothing in it reaches past it or past what clips it,
        // and the wide line of code scrolls inside its own block, so the transcript never scrolls
        // sideways.
        expect.soft(report.pastColumn, named(look, side)).toBeLessThanOrEqual(1);
        expect.soft(report.bleeding, named(look, side)).toEqual([]);
        expect.soft(report.codeScrolls, named(look, side)).toBe(true);
        expect.soft(report.transcriptScrollsSideways, named(look, side)).toBe(false);
        expect.soft(report.unreadable, named(look, side)).toEqual([]);
      }
    }
  });

  test('requestsAndReplies_readAtAA_inBothThemesOnBothAccents', async ({ app, page }) => {
    test.setTimeout(180_000);
    for (const [look, measurement] of await measured(app, page, LOOKS, 1280)) {
      for (const side of ['request', 'reply'] as const) {
        const report: BubbleReport = measurement[side];
        for (const [kind, ratio] of Object.entries(report.contrast)) {
          if (!PINNED.some((pinned: Pinned): boolean => pinned(look, side, kind))) {
            expect
              .soft(ratio, `${named(look, side)}: ${kind} (${report.colours[kind]})`)
              .toBeGreaterThanOrEqual(AA_CONTRAST);
          }
        }
      }
    }
  });

  // The pins below are each a filed bug. Each fails today, as named; the fix turns it red, and
  // then it becomes a plain `test` (and leaves PINNED).

  // #1745: a request's text on the accent reads below AA. The near-white text is 4.27:1 on
  // the default blue and 2.14:1 on yellow, and quotes, alerts and table headers on yellow 3.28:1.
  test.fail(
    'textOnTheAccent_readsAtAA (#1745: request text on the accent reads below AA)',
    async ({ app, page }) => {
      test.setTimeout(180_000);
      expectPinnedAtAA(await measured(app, page, LOOKS, 1280), ON_THE_ACCENT);
    },
  );

  // #1745: a link in a reply is drawn in the accent, which reads below AA on the reply's
  // surface: 3.8:1 (blue) and 1.9:1 (yellow) in the light theme, 2.16:1 (blue) in the dark.
  test.fail(
    'linksInAReply_readAtAA (#1745: reply links in the accent read below AA)',
    async ({ app, page }) => {
      test.setTimeout(180_000);
      expectPinnedAtAA(await measured(app, page, LOOKS, 1280), REPLY_LINKS);
    },
  );

  // #1745: a GitHub alert in a reply draws its text in its own hue on a tint of it, which
  // reads below AA: 1.63:1 (warning) to 3.17:1 in the light theme, 2.53:1 to 3.95:1 in the dark.
  test.fail(
    'alertsInAReply_readAtAA (#1745: reply alerts read below AA)',
    async ({ app, page }) => {
      test.setTimeout(180_000);
      expectPinnedAtAA(await measured(app, page, LOOKS, 1280), REPLY_ALERTS);
    },
  );

  // #1745: in the light theme a fence's green tokens (#098658) read below AA on the code
  // panel: 4.37:1 in a request and 3.63:1 in a reply. So does its footer, faded by its opacity:
  // 3.83:1 in a request and 3.89:1 in a reply.
  test.fail(
    'codeInTheLightTheme_readsAtAA (#1745: light-theme code tokens and footer read below AA)',
    async ({ app, page }) => {
      test.setTimeout(180_000);
      expectPinnedAtAA(await measured(app, page, LOOKS, 1280), LIGHT_CODE);
    },
  );

  // #1746: in a 720 px window a request with wide content keeps its full width (724 px)
  // rather than narrowing with the column, so the transcript scrolls sideways.
  test.fail(
    'aRequestWithWideContent_narrowsWithANarrowWindow (#1746: the transcript scrolls sideways at 720 px)',
    async ({ app, page }) => {
      test.setTimeout(120_000);
      const [[, measurement]] = await measured(app, page, [LOOKS[0]], 720);

      expect(measurement.request.transcriptScrollsSideways).toBe(false);
    },
  );
});
