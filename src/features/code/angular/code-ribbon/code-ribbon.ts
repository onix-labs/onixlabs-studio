import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { EditorCommands } from '@shared/angular/services/editor-commands/editor-commands';
import { DocumentSorting } from '@shared/angular/services/document-sorting/document-sorting';
import {
  CODE_AGENT_PANEL_ID,
  CODE_GENERATED_PANEL_ID,
} from '@features/code/angular/code-dock-blueprint';
import { CodeRunner } from '@features/code/angular/code-runner/code-runner';
import { TabDocks } from '@shared/angular/services/dock-layout/tab-docks';
import { EDITOR_TERMINAL_PANEL_ID } from '@shared/angular/services/editor-terminals/editor-terminals';
import {
  CodeDocument,
  CodeViewToggles,
  Documents,
  effectiveViewToggles,
} from '@shared/angular/services/documents/documents';
import { LanguageInfo, Monaco } from '@shared/angular/services/monaco/monaco';
import { Settings } from '@shared/angular/services/settings/settings';
import { Printing } from '@shared/angular/services/printing/printing';
import { SHELL_WINDOW, Tabs } from '@shared/angular/services/tabs/tabs';
import { Icon } from '@shared/angular/icons/icon';
import { RibbonHost } from '@shared/angular/components/ribbon-strip/ribbon-host/ribbon-host';
import { RibbonStripButton } from '@shared/angular/components/ribbon-strip/ribbon-strip-button/ribbon-strip-button';
import { RibbonStripButtonSmall } from '@shared/angular/components/ribbon-strip/ribbon-strip-button-small/ribbon-strip-button-small';
import { RibbonStripCheck } from '@shared/angular/components/ribbon-strip/ribbon-strip-check/ribbon-strip-check';
import { contributeFeatureMenu } from '@shared/angular/services/app-menu/contribute-feature-menu';
import { MENU_SEPARATOR, MenuContribution } from '@shared/angular/services/app-menu/app-menu-model';
import { RibbonStripColumn } from '@shared/angular/components/ribbon-strip/ribbon-strip-column/ribbon-strip-column';
import { RibbonStripField } from '@shared/angular/components/ribbon-strip/ribbon-strip-field/ribbon-strip-field';
import { RibbonStripGroup } from '@shared/angular/components/ribbon-strip/ribbon-strip-group/ribbon-strip-group';
import { RibbonStripOverflow } from '@shared/angular/components/ribbon-strip/ribbon-strip-overflow/ribbon-strip-overflow';
import {
  RibbonStripMenuButton,
  RibbonMenuItem,
} from '@shared/angular/components/ribbon-strip/ribbon-strip-menu-button/ribbon-strip-menu-button';
import { RibbonStripRow } from '@shared/angular/components/ribbon-strip/ribbon-strip-row/ribbon-strip-row';
import {
  extensionPattern,
  FileAssociation,
  fileAssociations,
  withFileAssociation,
  withoutFileAssociation,
} from '@shared/angular/services/monaco/file-associations';
import { RememberLanguageModal } from './remember-language-modal/remember-language-modal';
import { RememberLanguageChoice } from './remember-language-modal/remember-language-choice';
import type { RememberLanguageOffer } from './remember-language-modal/remember-language-offer';

/**
 * Identifies the Monaco plain-text language, used as the syntax field's fallback when the active
 * document's language is unknown or its entry has not been created yet.
 */
const PLAIN_TEXT_LANGUAGE_ID: string = 'plaintext';

/**
 * Identifies the JSON language, whose documents the Edit menu offers Sort Document for (#1214).
 */
const JSON_LANGUAGE_ID: string = 'json';

/**
 * Identifies the Save-As item in the Save menu button's dropdown.
 */
const VARIANT_SAVE_AS: string = 'save-as';

/**
 * Identifies the Export-to-PDF item in the Print menu button's dropdown.
 */
const VARIANT_EXPORT_PDF: string = 'export-pdf';

/**
 * Represents the contextual ribbon shown when a code tab is active. File actions act on the active
 * document, editor commands route through the {@link EditorCommands} registry, the language field sets
 * the active document's syntax, and Start/Terminal drive the docked run terminal.
 */
@Component({
  selector: 'app-code-ribbon',
  imports: [
    RibbonStripOverflow,
    RibbonStripGroup,
    RibbonStripColumn,
    RibbonStripRow,
    RibbonStripButton,
    RibbonStripButtonSmall,
    RibbonStripMenuButton,
    RibbonStripCheck,
    RibbonStripField,
    RememberLanguageModal,
  ],
  templateUrl: './code-ribbon.html',
  hostDirectives: [RibbonHost],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CodeRibbon {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the structured logger for the code ribbon's user actions.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the code command registry editor commands route through.
   */
  private readonly commands: EditorCommands = inject(EditorCommands);

  /**
   * Holds the documents service handling open, save and language.
   */
  private readonly documents: Documents = inject(Documents);

  /**
   * Holds the tabs registry, used to resolve the active code document.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Gets the active tab of the window this ribbon belongs to, which its commands act on (#1587).
   */
  private readonly windowTabId: Signal<string | undefined> = this.tabs.activeTabIdIn(
    inject(SHELL_WINDOW),
  );

  /**
   * Holds the printing service backing the Print and Export-to-PDF actions.
   */
  private readonly printing: Printing = inject(Printing);

  /**
   * Holds the Monaco service supplying the language list.
   */
  private readonly monaco: Monaco = inject(Monaco);

  /**
   * Holds the code runner driving the Start action.
   */
  private readonly runner: CodeRunner = inject(CodeRunner);

  /**
   * Holds the tabs' docks, which the Terminal, Agent and Generated Code toggles show and hide panels in.
   */
  private readonly docks: TabDocks = inject(TabDocks);

  /**
   * Holds the settings service backing the view toggles.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds Sort Document, whose name the Edit menu shows (#1214).
   */
  private readonly sorting: DocumentSorting = inject(DocumentSorting);

  /**
   * Gets the language list, in display order: every language a file can be associated with (#1068),
   * so a file a user association gives a language only Monaco knows (`*.cls` as Apex) is named rightly
   * rather than read as Plain Text. A document in a language the list lacks altogether — one an agent
   * set by id — is offered under that id, so the field never misnames it.
   */
  private readonly languages: Signal<readonly LanguageInfo[]> = computed(
    (): readonly LanguageInfo[] => {
      const known: readonly LanguageInfo[] = this.monaco.associableLanguages();
      const current: string | undefined = this.activeDocument()?.language();
      return current === undefined ||
        known.some((info: LanguageInfo): boolean => info.id === current)
        ? known
        : [...known, { id: current, name: current }];
    },
  );

  /**
   * Maps a language display name to its identifier.
   */
  private readonly idByName: Signal<ReadonlyMap<string, string>> = computed(
    (): ReadonlyMap<string, string> =>
      new Map<string, string>(
        this.languages().map((info: LanguageInfo): [string, string] => [info.name, info.id]),
      ),
  );

  /**
   * Maps a language identifier to its display name.
   */
  private readonly nameById: Signal<ReadonlyMap<string, string>> = computed(
    (): ReadonlyMap<string, string> =>
      new Map<string, string>(
        this.languages().map((info: LanguageInfo): [string, string] => [info.id, info.name]),
      ),
  );

  /**
   * Gets the language display names offered by the syntax field.
   */
  protected readonly languageOptions: Signal<readonly string[]> = computed((): readonly string[] =>
    this.languages().map((info: LanguageInfo): string => info.name),
  );

  /**
   * Holds the open offer to remember a language chosen by hand, or undefined while none is open.
   */
  protected readonly rememberOffer: WritableSignal<RememberLanguageOffer | undefined> = signal<
    RememberLanguageOffer | undefined
  >(undefined);

  /**
   * Gets the active document, or undefined when no code document is active.
   */
  private readonly activeDocument: Signal<CodeDocument | undefined> = computed(
    (): CodeDocument | undefined => {
      const id: string | undefined = this.windowTabId();
      return id === undefined ? undefined : this.documents.get(id);
    },
  );

  /**
   * Gets the display name of the active document's language.
   */
  protected readonly languageName: Signal<string> = computed((): string => {
    const language: string = this.activeDocument()?.language() ?? PLAIN_TEXT_LANGUAGE_ID;
    const names: ReadonlyMap<string, string> = this.nameById();
    return names.get(language) ?? names.get(PLAIN_TEXT_LANGUAGE_ID) ?? '';
  });

  /**
   * Gets a value indicating whether the active document is in a programming language rather than plain
   * text: only then does it have symbols for Go to Symbol to list.
   */
  protected readonly hasSymbols: Signal<boolean> = computed(
    (): boolean =>
      (this.activeDocument()?.language() ?? PLAIN_TEXT_LANGUAGE_ID) !== PLAIN_TEXT_LANGUAGE_ID,
  );

  /**
   * Gets a value indicating whether the active document can be sorted (#1214): it is JSON, and the
   * JSON server serves it, as the editor's right-click menu asks. Only then does the Edit menu offer
   * Sort Document.
   */
  protected readonly canSort: Signal<boolean> = computed(
    (): boolean =>
      this.activeDocument()?.language() === JSON_LANGUAGE_ID && this.commands.canSortDocument(),
  );

  /**
   * Gets a value indicating whether the active document's language can be run.
   */
  protected readonly canRun: Signal<boolean> = computed((): boolean =>
    this.runner.canRun(this.activeDocument()?.language() ?? ''),
  );

  /**
   * Gets the view toggles in force in the active tab: those it set for itself, otherwise the settings
   * as they apply to its file. With no document they are the global settings.
   */
  private readonly viewToggles: Signal<Required<CodeViewToggles>> = computed(
    (): Required<CodeViewToggles> => {
      const document: CodeDocument | undefined = this.activeDocument();
      return effectiveViewToggles(
        document?.view() ?? {},
        document === undefined
          ? this.settings.globalTextEditor()
          : this.settings.resolveSettingsForLanguage(document.language()),
      );
    },
  );

  /**
   * Gets a value indicating whether long lines are wrapped in the active tab.
   */
  protected readonly wordWrap: Signal<boolean> = computed(
    (): boolean => this.viewToggles().wordWrap,
  );

  /**
   * Gets a value indicating whether the active tab shows the minimap.
   */
  protected readonly minimap: Signal<boolean> = computed((): boolean => this.viewToggles().minimap);

  /**
   * Gets a value indicating whether the active tab shows line numbers.
   */
  protected readonly lineNumbers: Signal<boolean> = computed(
    (): boolean => this.viewToggles().lineNumbers,
  );

  /**
   * Contributes this tab's menu for as long as the code ribbon is mounted: the File, Edit and Language
   * commands the ribbon offers, folded into the core's sections.
   */
  private readonly menu: void = contributeFeatureMenu('code', (): readonly MenuContribution[] => [
    {
      id: 'file',
      label: 'File',
      items: [
        {
          id: 'code.save',
          label: 'Save',
          binding: 'code.save',
          run: (): void => this.onSave(),
        },
        {
          id: 'code.saveAs',
          label: 'Save As',
          binding: 'code.saveAs',
          run: (): void => this.onSaveVariant(VARIANT_SAVE_AS),
        },
        MENU_SEPARATOR,
        {
          id: 'code.print',
          label: 'Print',
          binding: 'code.print',
          run: (): void => this.onPrint(),
        },
        { id: 'code.exportPdf', label: 'Export to PDF', run: (): void => this.onExportPdf() },
      ],
    },
    {
      id: 'edit',
      label: 'Edit',
      items: [
        // Undo, Redo, Cut, Copy and Paste are deliberately not here. The core contributes them once
        // as native roles, which Chromium routes to whatever holds focus — so Monaco serves its own
        // history and clipboard, and a composer docked beside it serves its own. A feature entry
        // claiming one of those accelerators replaces the core's and takes the chord from every other
        // control on the tab. The ribbon's clipboard and history buttons remain, since pressing one is
        // an explicit instruction to act on the editor.
        // The editor's own Find and Format Document chords, from the keybinding registry, so the menu
        // shows whatever the user has set them to (#1036). The editor serves both itself, so the window
        // never runs them: a press in a terminal or composer docked beside it (Ctrl+F; Ctrl+Shift+I,
        // Format Document on Linux) stays with that terminal or composer.
        {
          id: 'code.find',
          label: 'Find',
          binding: 'editor.find',
          servedInEditor: true,
          run: (): void => this.onFind(),
        },
        // No accelerators: ⌘⇧O and ⌃G are bound inside the editor (#1009), and a menu accelerator
        // would take Ctrl+G from a terminal or composer docked beside it.
        { id: 'code.goToLine', label: 'Go to Line', run: (): void => this.onGoToLine() },
        {
          id: 'code.goToSymbol',
          label: 'Go to Symbol',
          enabled: this.hasSymbols(),
          run: (): void => this.onGoToSymbol(),
        },
        {
          id: 'code.format',
          label: 'Format Document',
          binding: 'editor.formatDocument',
          servedInEditor: true,
          run: (): void => this.onFormat(),
        },
        // Only for a JSON file its server serves (#1214). No accelerator: VS Code gives it none.
        ...(this.canSort()
          ? [
              {
                id: 'code.sortDocument',
                label: this.sorting.label,
                run: (): void => this.onSortDocument(),
              },
            ]
          : []),
      ],
    },
    {
      id: 'view',
      label: 'View',
      items: [
        {
          id: 'code.wordWrap',
          label: 'Word Wrap',
          kind: 'checkbox',
          checked: this.wordWrap(),
          run: (): void => this.onWordWrap(!this.wordWrap()),
        },
        {
          id: 'code.minimap',
          label: 'Minimap',
          kind: 'checkbox',
          checked: this.minimap(),
          run: (): void => this.onMinimap(!this.minimap()),
        },
        {
          id: 'code.lineNumbers',
          label: 'Line Numbers',
          kind: 'checkbox',
          checked: this.lineNumbers(),
          run: (): void => this.onLineNumbers(!this.lineNumbers()),
        },
      ],
    },
    {
      id: 'code',
      label: 'Code',
      items: [
        {
          id: 'code.run',
          label: 'Start',
          binding: 'code.run',
          enabled: this.canRun(),
          run: (): void => this.onRun(),
        },
        MENU_SEPARATOR,
        { id: 'code.terminal', label: 'Open Terminal', run: (): void => this.onTerminal() },
        { id: 'code.agent', label: 'Ask the Agent', run: (): void => this.onAgent() },
      ],
    },
  ]);

  /**
   * Gets the extra actions offered by the Save menu button's dropdown.
   */
  protected readonly saveItems: readonly RibbonMenuItem[] = [
    { id: VARIANT_SAVE_AS, label: 'Save As', icon: Icon.SAVE_AS },
  ];

  /**
   * Gets the extra actions offered by the Print menu button's dropdown.
   */
  protected readonly printItems: readonly RibbonMenuItem[] = [
    { id: VARIANT_EXPORT_PDF, label: 'Export to PDF', icon: Icon.EXPORT_PDF },
  ];

  /**
   * Saves the active document.
   */
  protected onSave(): void {
    this.log.info('code.ribbon', 'Save active document requested');
    void this.documents.saveActive();
  }

  /**
   * Runs the action chosen from the Save menu button's dropdown.
   * @param id The chosen save variant's identifier.
   */
  protected onSaveVariant(id: string): void {
    this.log.info('code.ribbon', 'Save variant chosen', id);
    if (id === VARIANT_SAVE_AS) {
      void this.documents.saveActiveAs();
    } else {
      void this.documents.saveActive();
    }
  }

  /**
   * Prints the active document via the browser print dialog.
   */
  protected onPrint(): void {
    this.log.info('code.ribbon', 'Print requested');
    void this.printing.print(
      this.activeDocument()?.fileName() ?? '',
      this.settings.get('textEditor.printMargin'),
    );
  }

  /**
   * Runs the action chosen from the Print menu button's dropdown.
   * @param id The chosen print variant's identifier.
   */
  protected onPrintVariant(id: string): void {
    if (id === VARIANT_EXPORT_PDF) {
      this.onExportPdf();
    } else {
      this.onPrint();
    }
  }

  /**
   * Exports the active document to PDF, prompting for a destination and opening the result.
   */
  protected onExportPdf(): void {
    this.log.info(
      'code.ribbon',
      'Export to PDF requested',
      this.activeDocument()?.fileName() ?? '',
    );
    void this.printing.exportPdf(
      this.activeDocument()?.fileName() ?? '',
      this.settings.get('textEditor.printMargin'),
    );
  }

  /**
   * Formats the active document.
   */
  protected onFormat(): void {
    this.log.info('code.ribbon', 'Format document requested');
    this.commands.formatDocument();
  }

  /**
   * Sorts the active document's keys, through its language server (#1214).
   */
  protected onSortDocument(): void {
    this.log.info('code.ribbon', 'Sort document requested');
    void this.commands.sortDocument();
  }

  /**
   * Cuts the selection to the clipboard.
   */
  protected onCut(): void {
    this.commands.cut();
  }

  /**
   * Copies the selection to the clipboard.
   */
  protected onCopy(): void {
    this.commands.copy();
  }

  /**
   * Pastes the clipboard contents.
   */
  protected onPaste(): void {
    this.commands.paste();
  }

  /**
   * Undoes the last edit.
   */
  protected onUndo(): void {
    this.commands.undo();
  }

  /**
   * Redoes the last undone edit.
   */
  protected onRedo(): void {
    this.commands.redo();
  }

  /**
   * Opens Studio's find for the active editor, scoped to its file.
   */
  protected onFind(): void {
    this.log.info('code.ribbon', 'Find requested');
    this.commands.find();
  }

  /**
   * Opens Studio's Go to Symbol for the active editor (#1009).
   */
  protected onGoToSymbol(): void {
    this.log.info('code.ribbon', 'Go to Symbol requested');
    this.commands.goToSymbol();
  }

  /**
   * Opens Studio's Go to Line for the active editor (#1009).
   */
  protected onGoToLine(): void {
    this.log.info('code.ribbon', 'Go to Line requested');
    this.commands.goToLine();
  }

  /**
   * Applies the language chosen in the syntax field to the active document.
   * @param name The selected language display name.
   */
  protected onLanguageChange(name: string): void {
    const id: string | undefined = this.windowTabId();
    const language: string | undefined = this.idByName().get(name);
    if (id !== undefined && language !== undefined) {
      this.log.info('code.ribbon', 'Language changed', language);
      this.documents.setLanguage(id, language);
      this.offerToRemember(id, language, name);
    }
  }

  /**
   * Offers to remember a language chosen by hand (#1068), for a file on disk whose language its
   * associations and Studio's rules would not give it. An untitled document has nothing to remember it
   * by, and a choice the resolver already makes needs no remembering.
   * @param id The document's identifier.
   * @param language The language chosen.
   * @param languageName Its display name.
   */
  private offerToRemember(id: string, language: string, languageName: string): void {
    const document: CodeDocument | undefined = this.documents.get(id);
    const path: string | null | undefined = document?.filePath();
    if (document === undefined || path === null || path === undefined) {
      return;
    }
    if (this.monaco.getLanguageForFileName(path, document.content()) === language) {
      return;
    }
    this.rememberOffer.set({
      documentId: id,
      path,
      fileName: document.fileName(),
      language,
      languageName,
      extensionPattern: extensionPattern(path),
    });
  }

  /**
   * Acts on the answer to the Remember Language modal: writes the association it asks for, or
   * nothing. Remembering for every file with the ending drops an entry for this one file's path, so
   * the newer answer is the one that holds for it.
   * @param choice The user's answer.
   */
  protected onRememberChosen(choice: RememberLanguageChoice): void {
    const offer: RememberLanguageOffer | undefined = this.rememberOffer();
    this.rememberOffer.set(undefined);
    if (offer === undefined || choice === RememberLanguageChoice.None) {
      this.log.info('code.ribbon', 'Language not remembered');
      return;
    }
    const current: readonly FileAssociation[] = fileAssociations(
      this.settings.get('textEditor.fileAssociations'),
    );
    const pattern: string | undefined =
      choice === RememberLanguageChoice.ThisFile ? offer.path : offer.extensionPattern;
    if (pattern === undefined) {
      return;
    }
    const others: readonly FileAssociation[] =
      choice === RememberLanguageChoice.Extension
        ? withoutFileAssociation(current, offer.path)
        : current;
    this.settings.set(
      'textEditor.fileAssociations',
      withFileAssociation(others, { pattern, language: offer.language }),
    );
    this.log.info('code.ribbon', 'Language remembered', pattern, offer.language);
  }

  /**
   * Runs the active document in its docked terminal.
   */
  protected onRun(): void {
    const id: string | undefined = this.windowTabId();
    const document: CodeDocument | undefined = this.activeDocument();
    if (id !== undefined && document !== undefined) {
      this.log.info('code.ribbon', 'Run active document from ribbon', document.language());
      void this.runner.run(id, document.language(), document.content());
    }
  }

  /**
   * Toggles the docked terminal for the active tab.
   */
  protected onTerminal(): void {
    const id: string | undefined = this.windowTabId();
    this.log.debug('code.ribbon', 'Toggle docked terminal', id);
    this.docks.toggle(id, EDITOR_TERMINAL_PANEL_ID);
  }

  /**
   * Toggles the docked agent panel for the active tab.
   */
  protected onAgent(): void {
    const id: string | undefined = this.windowTabId();
    this.log.debug('code.ribbon', 'Toggle docked agent panel', id);
    this.docks.toggle(id, CODE_AGENT_PANEL_ID);
  }

  /**
   * Toggles the docked generated-code panel for the active tab.
   */
  protected onGeneratedCode(): void {
    const id: string | undefined = this.windowTabId();
    this.log.debug('code.ribbon', 'Toggle docked generated-code panel', id);
    this.docks.toggle(id, CODE_GENERATED_PANEL_ID);
  }

  /**
   * Toggles word wrap in the active tab only; the setting is left alone.
   * @param value The new word-wrap state.
   */
  protected onWordWrap(value: boolean): void {
    this.setViewToggle({ wordWrap: value });
  }

  /**
   * Toggles the minimap in the active tab only; the setting is left alone.
   * @param value The new minimap state.
   */
  protected onMinimap(value: boolean): void {
    this.setViewToggle({ minimap: value });
  }

  /**
   * Toggles line numbers in the active tab only; the setting is left alone.
   * @param value The new line-numbers state.
   */
  protected onLineNumbers(value: boolean): void {
    this.setViewToggle({ lineNumbers: value });
  }

  /**
   * Records a view toggle on the active tab, for as long as the tab is open.
   * @param toggle The toggle and its new state.
   */
  private setViewToggle(toggle: CodeViewToggles): void {
    this.activeDocument()?.view.update((current: CodeViewToggles): CodeViewToggles => ({
      ...current,
      ...toggle,
    }));
  }
}
