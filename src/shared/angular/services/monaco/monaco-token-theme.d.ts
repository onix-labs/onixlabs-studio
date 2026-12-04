/**
 * Type declarations for the two Monaco modules the syntax colour specs read directly, so the token
 * rules Studio builds are checked against Monaco's own rule matching rather than a copy of it. Monaco
 * ships these modules without types; only what the specs use is declared.
 */

declare module 'monaco-editor/editor/common/languages/supports/tokenization.js' {
  /**
   * A token rule as a theme gives it.
   */
  export interface RawTokenThemeRule {
    /**
     * Gets the token name the rule colours.
     */
    readonly token: string;

    /**
     * Gets the colour, as bare `rrggbb`.
     */
    readonly foreground?: string;

    /**
     * Gets the font style.
     */
    readonly fontStyle?: string;
  }

  /**
   * Monaco's resolved token theme: its rules in a trie, matched a dot-separated segment at a time.
   */
  export class TokenTheme {
    /**
     * Resolves a theme from its rules.
     * @param source The rules, base theme's first.
     * @param customTokenColors The colours to number first.
     * @returns Returns the theme.
     */
    public static createFromRawTokenTheme(
      source: readonly RawTokenThemeRule[],
      customTokenColors: readonly string[],
    ): TokenTheme;

    /**
     * Gets the theme's colours, by the numbers token metadata holds.
     * @returns Returns the colours; the first slot is empty.
     */
    public getColorMap(): readonly ({ toString(): string } | undefined)[];

    /**
     * Matches a token name to its metadata: its colour's number and its font style among it.
     * @param languageId The encoded language, which only marks the result.
     * @param token The token name.
     * @returns Returns the metadata.
     */
    public match(languageId: number, token: string): number;
  }
}

declare module 'monaco-editor/editor/standalone/common/themes.js' {
  /**
   * A built-in standalone theme's data.
   */
  export interface BuiltInThemeData {
    /**
     * Gets its token rules.
     */
    readonly rules: readonly { readonly token: string; readonly foreground?: string }[];
  }

  /**
   * Monaco's `vs` theme.
   */
  export const vs: BuiltInThemeData;

  /**
   * Monaco's `vs-dark` theme.
   */
  export const vs_dark: BuiltInThemeData;
}

declare module 'monaco-editor/editor/editor.api.js' {
  import type * as MonacoApi from 'monaco-editor';

  /**
   * Monaco's languages namespace.
   */
  export const languages: typeof MonacoApi.languages;
}

/**
 * Registers Monaco's C and C++ languages, each with the loader of its grammar.
 */
declare module 'monaco-editor/languages/definitions/cpp/register.js';
