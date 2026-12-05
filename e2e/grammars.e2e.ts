import * as fs from 'node:fs';
import * as path from 'node:path';
import { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openTabFromWelcome } from './helpers';

/**
 * The sideloaded plugin's identifier.
 */
const PLUGIN_ID: string = 'e2e-grammars';

/**
 * The longest line a plugin grammar's patterns are run on (`PLUGIN_GRAMMAR_MAX_LINE_LENGTH`).
 */
const MAX_LINE_LENGTH: number = 5000;

/**
 * A grammar for a language Studio does not know: a section header is a tag, a `;` line a comment. It
 * claims CSS's postfix, as a grammar copied from another would, which Studio replaces with its own.
 */
const DEMO_INI: Record<string, unknown> = {
  defaultToken: '',
  tokenPostfix: '.css',
  tokenizer: {
    root: [
      ['^\\[[^\\]]*\\]', 'tag'],
      ['[;#].*$', 'comment'],
      ['[a-z]+(?=\\s*=)', 'attribute.name'],
    ],
  },
};

/**
 * A grammar for Less, which a sideloaded plugin may not replace: every word is a token no built-in
 * grammar emits, so whether it took is plain.
 */
const LESS: Record<string, unknown> = {
  tokenizer: { root: [['[a-z-]+', 'string.e2e']] },
};

/**
 * A grammar for CSS that must be refused: it repeats a repetition and then asks for more.
 */
const BAD_CSS: Record<string, unknown> = {
  tokenizer: { root: [['(a+)+$', 'string.e2e']] },
};

/**
 * Writes a plugin that contributes nothing but grammars into a profile's sideload directory, its
 * grammar files beside its manifest.
 * @param userDataDir The isolated userData directory.
 */
function seedGrammarPlugin(userDataDir: string): void {
  const target: string = path.join(userDataDir, 'plugins', PLUGIN_ID);
  fs.mkdirSync(path.join(target, 'grammars'), { recursive: true });
  for (const [file, grammar] of [
    ['demo-ini.json', DEMO_INI],
    ['less.json', LESS],
    ['css.json', BAD_CSS],
  ] as const) {
    fs.writeFileSync(path.join(target, 'grammars', file), JSON.stringify(grammar), 'utf8');
  }
  fs.writeFileSync(
    path.join(target, 'plugin.json'),
    JSON.stringify({
      id: PLUGIN_ID,
      name: 'E2E Grammars',
      description: 'Grammars, for end-to-end tests.',
      version: '1.0.0',
      apiVersion: '1.35.0',
      // The payload beside the manifest is what resolves, so the URL is never fetched.
      provision: {
        kind: 'archive',
        downloads: Object.fromEntries(
          ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'].map(
            (platform: string): [string, unknown] => [
              platform,
              {
                url: 'https://example.invalid/never-published.tar.gz',
                sha256: '0'.repeat(64),
                archive: 'tar.gz',
                executablePath: 'grammars/demo-ini.json',
              },
            ],
          ),
        ),
      },
      contributes: {
        grammars: [
          {
            language: 'demo-ini',
            extensions: ['.demoini'],
            displayName: 'Demo INI',
            grammar: 'grammars/demo-ini.json',
          },
          { language: 'less', grammar: 'grammars/less.json' },
          { language: 'css', grammar: 'grammars/css.json' },
        ],
      },
    }),
    'utf8',
  );
}

/**
 * Tokenizes text as a language through the main window's Monaco, returning each token's type.
 * @param page The main window.
 * @param language The language.
 * @param text The text.
 * @returns Returns the token types, line by line.
 */
function tokenTypes(page: Page, language: string, text: string): Promise<string[][]> {
  return page.evaluate(
    ([id, value]: readonly string[]): string[][] =>
      (
        window as unknown as {
          monaco: { editor: { tokenize(text: string, language: string): { type: string }[][] } };
        }
      ).monaco.editor
        .tokenize(value, id)
        .map((line: { type: string }[]): string[] => line.map((token) => token.type)),
    [language, text],
  );
}

/**
 * A plugin contributing only grammars recolours the editor with no core change (#765): a language
 * Studio did not know gains a grammar; a sideloaded plugin may not replace the grammar of a language
 * Studio has (only a plugin from the curated index may); and a grammar that fails validation is
 * refused, leaving the built-in one in force.
 */
test.describe('plugin grammars (#765)', () => {
  test.use({ seedUserData: { write: seedGrammarPlugin } });

  test('aGrammarOnlyPlugin_coloursANewLanguage_butMayNotReplaceOneStudioHas_andIsRefusedWhenUnsound', async ({
    app,
    page,
  }) => {
    await openTabFromWelcome(app, page, 'New Code File', 'app-code-view');
    await expect(page.locator('app-code-view .monaco-editor')).toBeVisible();

    // The grammars arrive from the main process once Monaco has loaded, so wait for them.
    await expect
      .poll(async (): Promise<string[]> =>
        (await tokenTypes(page, 'demo-ini', '[server]\n; a comment\nport = 80')).map(
          (line: string[]): string => line[0] ?? '',
        ),
      )
      .toEqual(['tag.demo-ini', 'comment.demo-ini', 'attribute.name.demo-ini']);
    const languages: { id: string; aliases?: string[] }[] = await page.evaluate(
      (): { id: string; aliases?: string[] }[] =>
        (
          window as unknown as {
            monaco: { languages: { getLanguages(): { id: string; aliases?: string[] }[] } };
          }
        ).monaco.languages.getLanguages(),
    );
    expect(languages.find((language) => language.id === 'demo-ini')?.aliases).toEqual(['Demo INI']);

    // A line up to the cap is coloured by the plugin's rules; a longer one is drawn as plain text.
    const header: (length: number) => string = (length: number): string =>
      `[${'a'.repeat(length - 2)}]`;
    const capped: string[][] = await tokenTypes(
      page,
      'demo-ini',
      `${header(MAX_LINE_LENGTH - 1)}\n${header(MAX_LINE_LENGTH)}`,
    );
    expect(capped.map((line: string[]): string => line[0] ?? '')).toEqual(['tag.demo-ini', '']);

    // Sideloaded, so reviewed by nobody: it may bring a language, not replace Less's grammar.
    const less: string[][] = await tokenTypes(page, 'less', 'mix-blend-mode');
    expect(less.flat().some((type: string): boolean => type.includes('e2e'))).toBe(false);

    const css: string[][] = await tokenTypes(page, 'css', 'aaaa { color: red; }');
    expect(css.flat().some((type: string): boolean => type.includes('e2e'))).toBe(false);
  });
});
