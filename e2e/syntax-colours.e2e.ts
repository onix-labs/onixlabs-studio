import { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openTabFromWelcome } from './helpers';

/**
 * The part of Monaco's API the test uses to give the new file a language, as the page exposes it.
 */
interface MonacoEditorApi {
  readonly editor: {
    getModels(): readonly object[];
    setModelLanguage(model: object, language: string): void;
  };
}

/**
 * Reads the colour a code editor draws the `const` keyword in.
 * @param page The main application window.
 * @returns Returns the computed CSS colour.
 */
async function keywordColour(page: Page): Promise<string> {
  const keyword: Locator = page
    .locator('app-code-view .monaco-editor .view-lines span span', { hasText: /^const$/ })
    .first();
  return keyword.evaluate((element: Element): string => getComputedStyle(element).color);
}

/**
 * Syntax colour themes (#1003): choosing another theme for the current mode recolours an open code
 * editor at once, while its background stays Studio's.
 */
test.describe('syntax colours', () => {
  test('choosingASyntaxTheme_recoloursAnOpenCodeEditor', async ({ app, page }) => {
    await openTabFromWelcome(app, page, 'New Code File', 'app-code-view');
    const monaco: Locator = page.locator('app-code-view .monaco-editor');
    await expect(monaco).toBeVisible();
    // A new code file is plain text; JavaScript gives its keywords a colour of their own.
    await page.evaluate((): void => {
      const { editor } = (window as unknown as { monaco: MonacoEditorApi }).monaco;
      for (const model of editor.getModels()) {
        editor.setModelLanguage(model, 'javascript');
      }
    });
    await monaco.locator('.view-lines').click();
    await page.keyboard.type('const answer = 42;');
    await expect(monaco.locator('.view-lines')).toContainText('const answer = 42;');
    const before: string = await keywordColour(page);
    const background: string = await monaco
      .locator('.monaco-editor-background')
      .first()
      .evaluate((element: Element): string => getComputedStyle(element).backgroundColor);

    // The setting for whichever mode Studio is showing: Dracula is a dark theme, Solarized Light a light
    // one, and each colours keywords differently from Dark+ and Light+.
    const mode: string | undefined = await page.evaluate(
      (): string | undefined => document.documentElement.dataset['themeMode'],
    );
    const dark: boolean = mode === 'dark';
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings: Locator = page.locator('app-settings-view');
    await expect(settings).toBeVisible();
    await settings.getByRole('searchbox', { name: 'Search Settings' }).fill('Syntax Colours');
    // Searching leaves the sections that have it in the tree; Code › Appearance is the one.
    await settings.locator('[role="treeitem"][data-tree-id="code-appearance-leaf"]').click();
    const choice: Locator = settings.getByRole('combobox', {
      name: dark ? /^Syntax Colours \(Dark Mode\)/ : /^Syntax Colours \(Light Mode\)/,
    });
    await choice.selectOption(dark ? 'dracula' : 'solarized-light');

    await page
      .locator('app-title-strip-tab [role="tab"]', { hasText: 'New Document' })
      .first()
      .click();
    await expect(monaco).toBeVisible();
    await expect.poll((): Promise<string> => keywordColour(page)).not.toBe(before);
    expect(await keywordColour(page)).toBe(dark ? 'rgb(255, 121, 198)' : 'rgb(133, 153, 0)');
    // Studio keeps the editor's background.
    expect(
      await monaco
        .locator('.monaco-editor-background')
        .first()
        .evaluate((element: Element): string => getComputedStyle(element).backgroundColor),
    ).toBe(background);
  });
});
