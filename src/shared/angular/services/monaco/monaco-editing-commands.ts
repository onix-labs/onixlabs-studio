import type * as MonacoApi from 'monaco-editor';
import type { EditorKeybinding } from './monaco-keybindings';

/**
 * Names Monaco's Format Document action, which Studio's menus and right-click menu show with a
 * shortcut.
 */
export const MONACO_FORMAT_DOCUMENT_COMMAND: string = 'editor.action.formatDocument';

/**
 * Names Monaco's Format Selection action, which the right-click menu shows with a shortcut.
 */
export const MONACO_FORMAT_SELECTION_COMMAND: string = 'editor.action.formatSelection';

/**
 * Names Monaco's Toggle Line Comment action, which the right-click menu shows with a shortcut.
 */
export const MONACO_TOGGLE_COMMENT_COMMAND: string = 'editor.action.commentLine';

/**
 * Names the Monaco editing commands whose chords Studio shows in its menus, and so takes from the
 * keybinding registry rather than leaving them as Monaco wrote them.
 */
export const MONACO_EDITING_COMMANDS: readonly string[] = [
  MONACO_FORMAT_DOCUMENT_COMMAND,
  MONACO_FORMAT_SELECTION_COMMAND,
  MONACO_TOGGLE_COMMENT_COMMAND,
];

/**
 * Hands the chords of Monaco's own editing commands that Studio shows in its menus — Format Document,
 * Format Selection and Toggle Line Comment — to the keybinding registry (#1036), so they can be rebound
 * in Settings, and the code tab's Edit menu and the right-click menu show the chord that runs them.
 * The commands stay Monaco's: only their chords move. Monaco's own chords are removed and the
 * registry's added in their place, under the context Monaco gave each, preconditions included, so a
 * chord applies exactly where it did. Markdown code fences keep them too, as they always had them.
 * @param monaco The Monaco instance.
 * @returns Returns the commands to bind, their chords from the keybinding registry: ⇧⌥F (Ctrl+Shift+I
 * on Linux), ⌘K ⌘F and ⌘/ by default, as Monaco had them.
 */
export function installEditingCommands(monaco: typeof MonacoApi): readonly EditorKeybinding[] {
  // A removal with no chord drops every chord the command has, whichever platform Monaco runs on. It
  // removes only Monaco's defaults, so the registry's rules for the same commands stand.
  monaco.editor.addKeybindingRules(
    MONACO_EDITING_COMMANDS.map((command: string): MonacoApi.editor.IKeybindingRule => ({
      keybinding: 0,
      command: `-${command}`,
    })),
  );
  return [
    {
      id: 'editor.formatDocument',
      command: MONACO_FORMAT_DOCUMENT_COMMAND,
      when: 'editorTextFocus && !inCompositeEditor && !editorReadonly && editorHasDocumentFormattingProvider',
    },
    {
      id: 'editor.formatSelection',
      command: MONACO_FORMAT_SELECTION_COMMAND,
      when: 'editorTextFocus && !editorReadonly && editorHasDocumentSelectionFormattingProvider',
    },
    {
      id: 'editor.toggleComment',
      command: MONACO_TOGGLE_COMMENT_COMMAND,
      when: 'editorTextFocus && !editorReadonly',
    },
  ];
}
