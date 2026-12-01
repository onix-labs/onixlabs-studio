import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../../testing/boot-studio-crepe';
import type { BootedCrepe } from '../../testing/booted-crepe';
import { drainMilkdownTimers } from '../../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../../testing/stub-crepe-environment';

/**
 * Opens markdown, notes the text a reader sees, saves it, opens the save and checks the reader sees
 * the same text — and that saving again changes nothing.
 * @param source The markdown, escaped so its markdown characters are text.
 */
async function expectTextToSurviveASave(source: string): Promise<void> {
  const first: BootedCrepe = await bootStudioCrepe(source);
  const shown: string = first.view.state.doc.textContent;
  const saved: string = first.crepe.getMarkdown();
  await first.dispose();

  const second: BootedCrepe = await bootStudioCrepe(saved);
  const reshown: string = second.view.state.doc.textContent;
  const resaved: string = second.crepe.getMarkdown();
  await second.dispose();

  expect(reshown, `the text of ${JSON.stringify(source)} after a save and reopen`).toBe(shown);
  expect(resaved, `the second save of ${JSON.stringify(source)}`).toBe(saved);
}

// Faults the round-trip property and fuzzers found (#1609, filed as #1660), each pinned at its
// smallest. Every case is marked as failing, so the fix that mends it turns it red: change it to `it`
// with the fix, and widen the property's alphabet in markdown-round-trip.property.spec.ts once all of
// them pass.
describe('markdown escapes kept by a save (#1660)', () => {
  beforeAll(stubCrepeEnvironment);

  afterAll(drainMilkdownTimers);

  // Saved as "` **a** \`a": the first backtick's escape is dropped, so the reopened paragraph is a
  // code span holding " **a** \", and the bold is gone. Found by the property with seed 1609.
  it.fails('save_literalBacktickBeforeBold_keepsItsEscape (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\` **a** \\`a\n');
  });

  // Saved as "` `a`" and then as "` `a\`": the second save differs from the first. Found by the
  // property with seed 1609.
  it.fails('save_literalBacktickBeforeInlineCode_isStable (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\` `a`\n');
  });

  // Saved as "+ `a`", which reopens as a bullet list; "\# `a`" likewise reopens as a heading. Found
  // by the property with seed 1609.
  it.fails('save_leadingPlusBeforeInlineCode_staysAParagraph (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\+ `a`\n');
  });

  it.fails('save_leadingHashBeforeInlineCode_staysAParagraph (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\# `a`\n');
  });

  // Saved as "$\~\$a": the first dollar's escape is dropped, and the reopened text is inline math.
  // Found by the property with seed 1609.
  it.fails('save_literalDollars_keepTheirEscapes (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\$\\~\\$a\n');
  });

  // Saved as "|\$\$ <img …>" and then as "|$$ <img …>": the escapes the first save wrote go on the
  // second. Found by the raw-text fuzz with seed 1609 under STUDIO_FUZZ_RUNS=10.
  it.fails('save_dollarsBeforeInlineHtml_isStable (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('|$$\n<img src="a.png">');
  });
});
