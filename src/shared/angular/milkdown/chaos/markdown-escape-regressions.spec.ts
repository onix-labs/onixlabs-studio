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

// Faults the round-trip property and fuzzers found (#1609), each pinned at its smallest. Every case
// is skipped until its fault is fixed: un-skip it with the fix, and widen the property's alphabet in
// markdown-round-trip.property.spec.ts once all of them pass.
describe('markdown escapes kept by a save (#1609 findings)', () => {
  beforeAll(stubCrepeEnvironment);

  afterAll(drainMilkdownTimers);

  // Saved as "` **a** \`a": the first backtick's escape is dropped, so the reopened paragraph is a
  // code span holding " **a** \", and the bold is gone. Found by the property with seed 1609.
  it.skip('save_literalBacktickBeforeBold_keepsItsEscape (#1609 finding 1)', async () => {
    await expectTextToSurviveASave('\\` **a** \\`a\n');
  });

  // Saved as "` `a`" and then as "` `a\`": the second save differs from the first. Found by the
  // property with seed 1609.
  it.skip('save_literalBacktickBeforeInlineCode_isStable (#1609 finding 1)', async () => {
    await expectTextToSurviveASave('\\` `a`\n');
  });

  // Saved as "+ `a`", which reopens as a bullet list; "\# `a`" likewise reopens as a heading. Found
  // by the property with seed 1609.
  it.skip('save_leadingPlusBeforeInlineCode_staysAParagraph (#1609 finding 1)', async () => {
    await expectTextToSurviveASave('\\+ `a`\n');
  });

  it.skip('save_leadingHashBeforeInlineCode_staysAParagraph (#1609 finding 1)', async () => {
    await expectTextToSurviveASave('\\# `a`\n');
  });

  // Saved as "$\~\$a": the first dollar's escape is dropped, and the reopened text is inline math.
  // Found by the property with seed 1609.
  it.skip('save_literalDollars_keepTheirEscapes (#1609 finding 1)', async () => {
    await expectTextToSurviveASave('\\$\\~\\$a\n');
  });

  // Saved as "|\$\$ <img …>" and then as "|$$ <img …>": the escapes the first save wrote go on the
  // second. Found by the raw-text fuzz with seed 1609 under STUDIO_FUZZ_RUNS=10.
  it.skip('save_dollarsBeforeInlineHtml_isStable (#1609 finding 1)', async () => {
    await expectTextToSurviveASave('|$$\n<img src="a.png">');
  });
});
