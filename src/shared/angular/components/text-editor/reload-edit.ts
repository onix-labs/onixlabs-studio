import type * as MonacoApi from 'monaco-editor';
import { LspContentEdit, minimalReplaceEdit } from '@shared/angular/services/lsp/lsp-text-sync';

/**
 * Describes the one ranged edit that turns an editor's text into a new one, in the editor's terms.
 */
export interface ReloadEdit {
  /**
   * Gets the one-based range of the editor's text the edit replaces.
   */
  readonly range: MonacoApi.IRange;

  /**
   * Gets the replacement text, with `\n` line breaks, which the editor turns into its own.
   */
  readonly text: string;
}

/**
 * Works out the smallest single edit that turns the text an editor holds into a new text, so that
 * replacing it (a file reloaded from disk, a save that trimmed whitespace) touches only what changed:
 * the caret, breakpoints and every other mark on the untouched lines move with their text rather than
 * staying at the same line number. Line endings are compared as `\n`, since the editor keeps one ending
 * of its own whatever the text it is given has.
 * @param current The text the editor holds.
 * @param next The text it is to hold.
 * @returns Returns the edit, or null when the two texts differ in their line endings at most.
 */
export function reloadEdit(current: string, next: string): ReloadEdit | null {
  const edit: LspContentEdit | null = minimalReplaceEdit(toLf(current), toLf(next));
  if (edit === null) {
    return null;
  }
  return {
    range: {
      startLineNumber: edit.range.start.line + 1,
      startColumn: edit.range.start.character + 1,
      endLineNumber: edit.range.end.line + 1,
      endColumn: edit.range.end.character + 1,
    },
    text: edit.text,
  };
}

/**
 * Converts a text's line endings to `\n`.
 * @param text The text.
 * @returns Returns the text with `\n` line endings.
 */
function toLf(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}
