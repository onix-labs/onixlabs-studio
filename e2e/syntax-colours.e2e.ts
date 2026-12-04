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
 * Reads the colour a code editor draws a keyword in.
 * @param page The main application window.
 * @param word The keyword.
 * @returns Returns the computed CSS colour.
 */
async function keywordColour(page: Page, word: string = 'const'): Promise<string> {
  const keyword: Locator = page
    .locator('app-code-view .monaco-editor .view-lines span span', {
      hasText: new RegExp(`^${word}$`),
    })
    .first();
  return keyword.evaluate((element: Element): string => getComputedStyle(element).color);
}

/**
 * Gives every open model a language, as the language picker would.
 * @param page The main application window.
 * @param language The Monaco language identifier.
 */
async function setLanguage(page: Page, language: string): Promise<void> {
  await page.evaluate((id: string): void => {
    const { editor } = (window as unknown as { monaco: MonacoEditorApi }).monaco;
    for (const model of editor.getModels()) {
      editor.setModelLanguage(model, id);
    }
  }, language);
}

/**
 * Opens Settings › Code › Appearance, where the syntax colours are chosen.
 * @param page The main application window.
 * @returns Returns the settings view.
 */
async function openCodeAppearance(page: Page): Promise<Locator> {
  // The Settings button stands disabled while Settings is open; its tab brings it back.
  const button: Locator = page.getByRole('button', { name: 'Settings', exact: true });
  if (await button.isEnabled()) {
    await button.click();
  } else {
    await page.locator('app-title-strip-tab [role="tab"]', { hasText: 'Settings' }).first().click();
  }
  const settings: Locator = page.locator('app-settings-view');
  await expect(settings).toBeVisible();
  await settings.getByRole('searchbox', { name: 'Search Settings' }).fill('Syntax Colours');
  // Searching leaves the sections that have it in the tree; Code › Appearance is the one.
  await settings.locator('[role="treeitem"][data-tree-id="code-appearance-leaf"]').click();
  return settings;
}

/**
 * Goes back to the new code file's tab.
 * @param page The main application window.
 */
async function backToTheCode(page: Page): Promise<void> {
  await page
    .locator('app-title-strip-tab [role="tab"]', { hasText: 'New Document' })
    .first()
    .click();
  await expect(page.locator('app-code-view .monaco-editor')).toBeVisible();
}

/**
 * Syntax colour themes (#1003): choosing another theme for the current mode recolours an open code
 * editor at once, while its background stays Studio's; and a language's own keyword colour recolours
 * that language's keywords alone.
 */
test.describe('syntax colours', () => {
  test('choosingASyntaxTheme_recoloursAnOpenCodeEditor', async ({ app, page }) => {
    await openTabFromWelcome(app, page, 'New Code File', 'app-code-view');
    const monaco: Locator = page.locator('app-code-view .monaco-editor');
    await expect(monaco).toBeVisible();
    // A new code file is plain text; JavaScript gives its keywords a colour of their own.
    await setLanguage(page, 'javascript');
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
    const settings: Locator = await openCodeAppearance(page);
    const choice: Locator = settings.getByRole('combobox', {
      name: dark ? /^Syntax Colours \(Dark Mode\)/ : /^Syntax Colours \(Light Mode\)/,
    });
    await choice.selectOption(dark ? 'dracula' : 'solarized-light');

    await backToTheCode(page);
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

  test('aLanguagesOwnKeywordColour_recoloursThatLanguageAlone', async ({ app, page }) => {
    await openTabFromWelcome(app, page, 'New Code File', 'app-code-view');
    const monaco: Locator = page.locator('app-code-view .monaco-editor');
    await expect(monaco).toBeVisible();
    await monaco.locator('.view-lines').click();
    await page.keyboard.type('class Cat {}');
    await expect(monaco.locator('.view-lines')).toContainText('class Cat {}');
    // `class` is a keyword in both; C#'s grammar names it after itself (`keyword.class.cs`).
    await setLanguage(page, 'typescript');
    await expect.poll((): Promise<string> => keywordColour(page, 'class')).not.toBe('');
    const typescript: string = await keywordColour(page, 'class');
    await setLanguage(page, 'csharp');
    await expect.poll((): Promise<string> => keywordColour(page, 'class')).toBe(typescript);

    const settings: Locator = await openCodeAppearance(page);
    await settings
      .locator('[data-testid="syntax-colours-language-picker"] select')
      .selectOption('csharp');
    await settings.locator('[data-testid="syntax-colours-add"] button').click();
    const csharp: Locator = settings.locator(
      '[data-testid="syntax-colours-language"][data-language="csharp"]',
    );
    await expect(csharp).toBeVisible();
    await csharp.locator('app-colour-field[data-category="keywords"] button').click();
    const picker: Locator = page.locator('app-colour-picker');
    await expect(picker).toBeVisible();
    await picker.getByRole('radio', { name: 'Hex' }).first().click();
    await picker.getByRole('textbox', { name: 'Hex' }).fill('#ff0000');
    await picker.getByRole('button', { name: 'Apply' }).click();
    await expect(picker).toBeHidden();
    await expect(csharp.locator('app-colour-field[data-category="keywords"]')).toContainText(
      '#ff0000',
    );

    await backToTheCode(page);
    await expect.poll((): Promise<string> => keywordColour(page, 'class')).toBe('rgb(255, 0, 0)');
    // TypeScript keeps the theme's colour.
    await setLanguage(page, 'typescript');
    await expect.poll((): Promise<string> => keywordColour(page, 'class')).toBe(typescript);

    // Use the theme sends C#'s keywords back to the theme's colour.
    const again: Locator = await openCodeAppearance(page);
    await again
      .locator('[data-testid="syntax-colours-language"][data-language="csharp"]')
      .getByRole('button', { name: /^Use the theme for Keywords/ })
      .click();
    await expect(
      again.locator(
        '[data-testid="syntax-colours-language"][data-language="csharp"] app-colour-field[data-category="keywords"]',
      ),
    ).toContainText('Theme');
    await backToTheCode(page);
    await setLanguage(page, 'csharp');
    await expect.poll((): Promise<string> => keywordColour(page, 'class')).toBe(typescript);
  });
});
