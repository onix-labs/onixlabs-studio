import { KeybindingCatalogueEntry } from '@shared/angular/services/keybindings/keybinding-catalogue';

/**
 * Catalogues the markdown editor's keyboard accelerators. Save is the pane's own: it reads its chord
 * from here and raises `saveRequested` (the view does not register it, so it never saves twice). Save,
 * Bold, Italic and Link are the menu's shortcuts too (#1036), so they can be rebound; the pane's own
 * formatting keys still compose underneath, and the menu stands back from a press the pane handled.
 */
export const MARKDOWN_KEYBINDINGS: KeybindingCatalogueEntry = {
  view: 'Markdown Editor',
  bindings: [
    { id: 'markdown.save', description: 'Save the document', chord: 'Mod+S' },
    { id: 'markdown.saveAs', description: 'Save the document as…', chord: 'Mod+Shift+S' },
    { id: 'markdown.find', description: 'Find & replace', chord: 'Mod+F' },
    { id: 'markdown.print', description: 'Print the document', chord: 'Mod+P' },
    { id: 'markdown.bold', description: 'Bold', chord: 'Mod+B' },
    { id: 'markdown.italic', description: 'Italic', chord: 'Mod+I' },
    { id: 'markdown.link', description: 'Insert a link', chord: 'Mod+K' },
  ],
};
