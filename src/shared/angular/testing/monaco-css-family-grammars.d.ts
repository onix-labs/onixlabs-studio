// Monaco's own CSS and Less grammars, which ship without type declarations. Only specs import them: to
// hold Studio's copies, which replace them (#1657), to the originals.

declare module 'monaco-editor/languages/definitions/css/css.js' {
  import type * as MonacoApi from 'monaco-editor';

  /**
   * Monaco's Monarch grammar for CSS.
   */
  export const language: MonacoApi.languages.IMonarchLanguage;
}

declare module 'monaco-editor/languages/definitions/less/less.js' {
  import type * as MonacoApi from 'monaco-editor';

  /**
   * Monaco's Monarch grammar for Less.
   */
  export const language: MonacoApi.languages.IMonarchLanguage;
}
