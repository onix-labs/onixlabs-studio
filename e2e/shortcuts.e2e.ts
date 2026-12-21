import { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { modalWindow, openTabFromWelcome } from './helpers';

/**
 * Gets whether the suite drives a macOS build, where the `Mod` modifier is ⌘ and chords render as
 * symbols; elsewhere `Mod` is Ctrl and chords render in `Ctrl+Shift+S` style.
 */
const IS_MAC: boolean = process.platform === 'darwin';

/**
 * Holds the Playwright name of the platform's `Mod` modifier key.
 */
const MOD: string = IS_MAC ? 'Meta' : 'Control';

/**
 * Keyboard customisation: a capability's Keyboard page rebinds one of its commands, with the change
 * taking effect immediately.
 */
test.describe('keyboard shortcuts', () => {
  test('keyboardSettings_rebindsACommand_effectiveImmediately', async ({ app, page }) => {
    await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.locator('app-settings-view')).toBeVisible();

    // Shortcuts live on a Keyboard page under each capability. Searching for the command leaves the
    // Keyboard pages that have it in the tree, opened; Markdown's is the one this test rebinds.
    const settings: Locator = page.locator('app-settings-view');
    await settings.getByRole('searchbox', { name: 'Search Settings' }).fill('Save the document as');
    await settings.locator('[role="treeitem"][data-tree-id="markdown-keyboard"]').click();
    const section: Locator = page.locator('app-keyboard-settings');
    await expect(section).toContainText('Save the document as');

    // Rebind "Save the document as…" (markdown) from Mod+Shift+S to Mod+Alt+9 through Set Chord,
    // whose dialog reads the chord in its own window and applies it on Accept.
    const row: Locator = section.locator('.keyboard__row', { hasText: 'Save the document as' });
    const chord: Locator = row.locator('.keyboard__chord');
    const before: readonly Page[] = app.windows();
    await row.getByRole('button', { name: 'Set the shortcut for Save the document as' }).click();
    const dialog: Page = await modalWindow(app, before);
    const reading: Locator = dialog.getByTestId('chord-reading');
    await expect(reading).toBeFocused();
    await dialog.keyboard.press(`${MOD}+Alt+9`);
    await expect(reading.locator('kbd')).toHaveText([
      IS_MAC ? '⌘' : 'Ctrl',
      IS_MAC ? '⌥' : 'Alt',
      '9',
    ]);
    await dialog.getByTestId('chord-accept').getByRole('button').click();
    await expect(chord.locator('kbd')).toHaveText([
      IS_MAC ? '⌘' : 'Ctrl',
      IS_MAC ? '⌥' : 'Alt',
      '9',
    ]);

    // The reset affordance appears for the overridden chord, and restores the default.
    const reset: Locator = row.locator('.keyboard__reset');
    await expect(reset).toBeVisible();
    await reset.click();
    await expect(chord.locator('kbd')).toHaveText([
      IS_MAC ? '⌘' : 'Ctrl',
      IS_MAC ? '⇧' : 'Shift',
      'S',
    ]);
  });

  test('keyboardSettings_rebindsAnEditorChord_monacoFollows (#1036)', async ({ app, page }) => {
    // Show the Context Menu was a chord Monaco held (⇧F10) and nobody could move — out of reach on
    // a keyboard that remaps F10 (#1034). It now comes from the registry, so moving it here moves it
    // in the editor.
    await openTabFromWelcome(app, page, 'New Code File', 'app-code-view');
    const monaco: Locator = page.locator('app-code-view .monaco-editor');
    await expect(monaco).toBeVisible();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings: Locator = page.locator('app-settings-view');
    await expect(settings).toBeVisible();

    // The text editor's shortcuts sit on Code › Keyboard, under a heading of their own.
    await settings
      .getByRole('searchbox', { name: 'Search Settings' })
      .fill('Show the context menu');
    await settings.locator('[role="treeitem"][data-tree-id="code-keyboard"]').click();
    const section: Locator = page.locator('app-keyboard-settings');
    await expect(section.locator('.keyboard__view', { hasText: 'Text Editor' })).toBeVisible();
    const row: Locator = section.locator('.keyboard__row', { hasText: 'Show the context menu' });
    await expect(row.locator('.keyboard__chord kbd')).toHaveText([IS_MAC ? '⇧' : 'Shift', 'F10']);

    const before: readonly Page[] = app.windows();
    await row.getByRole('button', { name: 'Set the shortcut for Show the context menu' }).click();
    const dialog: Page = await modalWindow(app, before);
    const reading: Locator = dialog.getByTestId('chord-reading');
    await expect(reading).toBeFocused();
    await dialog.keyboard.press(`${MOD}+Alt+9`);
    await dialog.getByTestId('chord-accept').getByRole('button').click();
    await expect(row.locator('.keyboard__chord kbd')).toHaveText([
      IS_MAC ? '⌘' : 'Ctrl',
      IS_MAC ? '⌥' : 'Alt',
      '9',
    ]);

    await page
      .locator('app-title-strip-tab [role="tab"]', { hasText: 'New Document' })
      .first()
      .click();
    await expect(monaco).toBeVisible();
    await monaco.locator('.view-lines').click();
    const menuRow: Locator = page.locator('[role="menu"] [role="menuitem"]', {
      hasText: 'Select All',
    });

    // The new chord opens it. (Not asserted: that ⇧F10 no longer does — off a Mac, Chromium turns
    // an unhandled ⇧F10 into a context-menu event of its own, which opens the same menu.)
    await expect(menuRow).toHaveCount(0);
    await page.keyboard.press(`${MOD}+Alt+9`);
    await expect(menuRow).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('keyboardSettings_rebindsMonacosToggleComment_monacoFollows (#1036)', async ({
    app,
    page,
  }) => {
    // Toggle Line Comment is Monaco's own command; only its chord (⌘/) moved into the registry.
    await openTabFromWelcome(app, page, 'New Code File', 'app-code-view');
    const monaco: Locator = page.locator('app-code-view .monaco-editor');
    await expect(monaco).toBeVisible();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings: Locator = page.locator('app-settings-view');
    await settings
      .getByRole('searchbox', { name: 'Search Settings' })
      .fill('Comment or uncomment the line');
    await settings.locator('[role="treeitem"][data-tree-id="code-keyboard"]').click();
    const row: Locator = page.locator('app-keyboard-settings .keyboard__row', {
      hasText: 'Comment or uncomment the line',
    });
    const before: readonly Page[] = app.windows();
    await row
      .getByRole('button', { name: 'Set the shortcut for Comment or uncomment the line' })
      .click();
    const dialog: Page = await modalWindow(app, before);
    await expect(dialog.getByTestId('chord-reading')).toBeFocused();
    await dialog.keyboard.press(`${MOD}+Alt+8`);
    await dialog.getByTestId('chord-accept').getByRole('button').click();
    await expect(row.locator('.keyboard__chord kbd')).toHaveText([
      IS_MAC ? '⌘' : 'Ctrl',
      IS_MAC ? '⌥' : 'Alt',
      '8',
    ]);

    await page
      .locator('app-title-strip-tab [role="tab"]', { hasText: 'New Document' })
      .first()
      .click();
    await expect(monaco).toBeVisible();
    // A language with line comments, so the command has something to do.
    await page.evaluate((): void => {
      const api: {
        editor: {
          getEditors(): { getModel(): { setValue(value: string): void } | null; focus(): void }[];
          setModelLanguage(model: unknown, language: string): void;
        };
      } = (window as unknown as { monaco: typeof api }).monaco;
      const editor: ReturnType<typeof api.editor.getEditors>[number] = api.editor.getEditors()[0];
      api.editor.setModelLanguage(editor.getModel(), 'typescript');
      editor.getModel()?.setValue('const answer = 42;');
      editor.focus();
    });
    await monaco.locator('.view-lines').click();

    await page.keyboard.press(`${MOD}+Alt+8`);

    await expect(monaco.locator('.view-lines')).toContainText('// const answer = 42;');
  });
});
