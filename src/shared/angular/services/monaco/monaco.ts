import {
  computed,
  effect,
  inject,
  Injector,
  Service,
  signal,
  Signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import type * as MonacoApi from 'monaco-editor';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { EditorKeybinding, toMonacoKeybinding } from './monaco-keybindings';
import {
  CurrentLineHighlightStyle,
  FoldingProvider,
  Settings,
  TextEditorSettings,
} from '@shared/angular/services/settings/settings';
import { Accessibility } from '@shared/angular/services/accessibility/accessibility';
import { ResolvedThemeMode, Theme } from '@shared/angular/services/theme/theme';
import { Log } from '@shared/angular/services/log/log';
import type { FindMode } from '@shared/angular/components/find-panel/find-request';
import {
  extensionForLanguage,
  LanguageInfo,
  languageForFileName,
  setContributedLanguages,
  supportedLanguages,
  type ContributedLanguages,
  type EditorLanguages,
} from './monaco-languages';
import { fileAssociations } from './file-associations';
import {
  buildHeuristicSemanticTokens,
  HEURISTIC_SEMANTIC_TOKEN_LANGUAGES,
  HEURISTIC_SEMANTIC_TOKEN_LEGEND,
} from './monaco-heuristic-tokens';
import { defineThemes, SyntaxThemePair } from './monaco-themes';
import { resolveSyntaxTheme } from './syntax-themes';
import {
  builtInLanguageGrammar,
  ColourableLanguage,
  joinedLanguageGrammar,
  LanguageGrammar,
  languageSemanticLegend,
  monarchLanguageGrammar,
  parseSyntaxColourOverrides,
  readMonacoGrammar,
  SyntaxColourGroup,
  syntaxColourGroups,
  SyntaxColourOverrides,
  syntaxColourOverrideRules,
  withLanguageModifiers,
} from './syntax-colour-overrides';
import { editorAppearanceOptions } from './editor-appearance-options';
import { editorSuggestOptions, wordSuggestionsOption } from './editor-suggest-options';
import { editorTypingOptions } from './editor-typing-options';
import { registerAsmLanguage } from './monaco-asm-language';
import { registerCsharpLanguage } from './monaco-csharp-language';
import { registerCssLanguage } from './monaco-css-language';
import { registerLessLanguage } from './monaco-less-language';
import { registerScssLanguage } from './monaco-scss-language';
import { registerCypherLanguage } from './monaco-cypher-language';
import { registerGoModuleLanguages } from './monaco-go-module-language';
import { registerSvelteLanguage } from './monaco-svelte-language';
import { captureBuiltInFormatters } from './monaco-formatting-route';
import { installFileLinkOpener } from './monaco-link-opener';
import { registerTomlLanguage } from './monaco-toml-language';
import { AppliedGrammar, applyPluginGrammars, coreGrammar } from './monaco-plugin-grammars';
import { PluginGrammars } from './plugin-grammars';
import type { ContributedGrammar } from '@shared/api/plugin-channels';
import { registerDocCommentRules } from './monaco-doc-comment-rules';
import { registerBraceFolding } from './monaco-folding';
import { installFindCommands } from './monaco-find-commands';
import { installGoToCommands } from './monaco-goto-commands';
import {
  installNavigationCommands,
  NAVIGATION_EDITOR_OPTIONS,
  NavigationMode,
} from './monaco-navigation-commands';
import { installRenameCommands } from './monaco-rename-commands';
import { AutoInsertHandler, installAutoInsert } from './monaco-auto-insert';
import { installQuickFixCommands, QUICK_FIX_EDITOR_OPTIONS } from './monaco-quick-fix-commands';
import {
  HOVER_EDITOR_OPTIONS,
  installHoverCommands,
  ProblemDirection,
} from './monaco-hover-commands';
import {
  IDLE_PARAMETER_HINTS_PRESENTER,
  IDLE_SUGGEST_PRESENTER,
  installSuggestCommands,
  ParameterHintsPresenter,
  SuggestPresenter,
  WordSuggestionsOption,
} from './monaco-suggest-commands';
import {
  DIFF_GUARD_EDITOR_OPTIONS,
  installWidgetGuard,
  WIDGET_GUARD_EDITOR_OPTIONS,
} from './monaco-widget-guard';
import { captureDocumentSymbolProviders } from './monaco-symbol-providers';
import { captureEditorCapabilities } from './monaco-editor-capabilities';
import { Studio } from '@shared/angular/services/studio/studio';
import { FindRouter } from '@shared/angular/services/find-router/find-router';
import { GoToRouter } from '@shared/angular/services/go-to/go-to-router';
import type { GoToMode } from '@shared/angular/services/go-to/go-to-model';
import { EditorNavigation } from '@shared/angular/services/references/editor-navigation';
import type {
  CodeLocation,
  ReferenceListKind,
} from '@shared/angular/services/references/reference-list';
import { RenameSymbol } from '@shared/angular/services/rename/rename-symbol';
import { QuickFixes } from '@shared/angular/services/quick-fix/quick-fixes';
import { HoverCards } from '@shared/angular/services/hover/hover-cards';
import { EditorContextMenu } from '@shared/angular/services/editor-context-menu/editor-context-menu';
import { ReadOnlyNotice } from '@shared/angular/services/read-only-notice/read-only-notice';
import { LineTerminatorsConfirmation } from '@shared/angular/services/line-terminators/line-terminators-confirmation';

// Re-exported so consumers keep importing these from `./monaco` (the split is internal): `LanguageInfo`
// is used by the code ribbon, and `MonarchToken`/`buildHeuristicSemanticTokens` by the spec.
export type { LanguageInfo } from './monaco-languages';
export type { MonarchToken } from './monaco-heuristic-tokens';
export { buildHeuristicSemanticTokens } from './monaco-heuristic-tokens';

declare global {
  /**
   * Augments the global window with the Monaco loader hooks and the loaded instance.
   */
  interface Window {
    /**
     * Holds the Monaco worker environment configuration.
     */
    MonacoEnvironment?: {
      /**
       * Resolves the worker script URL for a given Monaco language label.
       */
      getWorkerUrl?: (moduleId: string, label: string) => string;
    };

    /**
     * Holds the loaded Monaco namespace.
     */
    monaco?: typeof MonacoApi;
  }
}

/**
 * A minimal view of a Monaco language's service defaults, exposing only the diagnostics toggle. The
 * `monaco-editor` ESM type for `languages.typescript` is `any`, so this typed shape lets the
 * application turn diagnostics off without resorting to unsafe member access.
 */
interface MonacoDiagnosticsDefaults {
  /**
   * Sets the diagnostics options for the language.
   * @param options The diagnostics toggles to apply.
   */
  setDiagnosticsOptions(options: {
    readonly noSemanticValidation: boolean;
    readonly noSyntaxValidation: boolean;
    readonly noSuggestionDiagnostics: boolean;
  }): void;
}

/**
 * The shape of Monaco's TypeScript/JavaScript language contribution used to disable their built-in
 * diagnostics.
 */
interface MonacoTypescriptContribution {
  /**
   * Gets the TypeScript language service defaults.
   */
  readonly typescriptDefaults: MonacoDiagnosticsDefaults;

  /**
   * Gets the JavaScript language service defaults.
   */
  readonly javascriptDefaults: MonacoDiagnosticsDefaults;
}

/**
 * A minimal view of a stylesheet language's service defaults, exposing only its options. Monaco's
 * types declare `languages.css` a deprecated stub in favour of a top-level `css` namespace, but the AMD
 * build the application loads assigns the real contribution there, so this typed shape reaches it.
 */
interface MonacoStylesheetDefaults {
  /**
   * Gets the language's options.
   */
  readonly options: Readonly<Record<string, unknown>>;

  /**
   * Sets the language's options.
   * @param options The options, replacing the current ones.
   */
  setOptions(options: Readonly<Record<string, unknown>>): void;
}

/**
 * The shape of Monaco's CSS language contribution used to disable the built-in diagnostics of CSS,
 * SCSS and Less, which share one worker.
 */
interface MonacoCssContribution {
  /**
   * Gets the CSS language service defaults.
   */
  readonly cssDefaults: MonacoStylesheetDefaults;

  /**
   * Gets the SCSS language service defaults.
   */
  readonly scssDefaults: MonacoStylesheetDefaults;

  /**
   * Gets the Less language service defaults.
   */
  readonly lessDefaults: MonacoStylesheetDefaults;
}

/**
 * A minimal view of Monaco's JSON language defaults, exposing only its diagnostics options. Like the
 * stylesheet contribution, the AMD build assigns the real contribution to `languages.json`.
 */
interface MonacoJsonDefaults {
  /**
   * Gets the JSON worker's diagnostics options.
   */
  readonly diagnosticsOptions: Readonly<Record<string, unknown>>;

  /**
   * Sets the JSON worker's diagnostics options.
   * @param options The options, replacing the current ones.
   */
  setDiagnosticsOptions(options: Readonly<Record<string, unknown>>): void;
}

/**
 * The shape of Monaco's JSON language contribution used to disable its built-in diagnostics.
 */
interface MonacoJsonContribution {
  /**
   * Gets the JSON language service defaults.
   */
  readonly jsonDefaults: MonacoJsonDefaults;
}

/**
 * Resolves a path under the application's served assets to an absolute URL, against the main
 * document's base. A child window's document is `about:blank`, so a relative asset path handed to it
 * (a script, a worker) would resolve against nothing; the main document is where the assets live.
 * @param path The asset path, relative to the application root.
 * @returns Returns the absolute URL.
 */
function assetUrl(path: string): string {
  return new URL(path, document.baseURI).href;
}

/**
 * Loads and configures Monaco for the code editor: bootstraps the AMD loader, wires the worker
 * environment, registers the application's themes (built from the `--gray-*` palette), and exposes
 * language detection and default editor options derived from settings.
 *
 * Monaco is consumed through its runtime AMD loader rather than bundled, so the heavy editor never
 * enters the application's JavaScript bundle; only its type definitions are imported. The language
 * tables, the heuristic semantic-token scan, and the theme definitions live in sibling modules
 * (`monaco-languages`, `monaco-heuristic-tokens`, `monaco-themes`); this service loads Monaco and
 * orchestrates them.
 */
@Service()
export class Monaco {
  /**
   * Holds the settings service supplying editor preferences.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the theme service supplying the resolved light/dark mode.
   */
  private readonly theme: Theme = inject(Theme);

  /**
   * Holds the accessibility settings, read for Reduce Motion.
   */
  private readonly accessibility: Accessibility = inject(Accessibility);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the host-platform accessor, which decides the find-and-replace chord.
   */
  private readonly studio: Studio = inject(Studio);

  /**
   * Holds the find router Studio's ⌘F / ⌘⌥F commands hand the focused editor to (#1007).
   */
  private readonly findRouter: FindRouter = inject(FindRouter);

  /**
   * Holds the go-to router Studio's ⌘⇧O / ⌃G commands hand the focused editor to (#1009).
   */
  private readonly goToRouter: GoToRouter = inject(GoToRouter);

  /**
   * Holds the injector Studio's F12 / ⇧F12 / ⌘-click navigation is resolved from as it runs (#1014).
   * Resolved then rather than injected here: the navigation reaches the language-server features,
   * which inject this service.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds a value indicating whether Monaco has finished loading.
   */
  private readonly loadedSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the in-flight load promise, so concurrent callers share a single load.
   */
  private loadPromise: Promise<void> | null = null;

  /**
   * Holds the Monaco instance loaded into each child window, by window, so a window asks for it once
   * and every fence in that window shares it. Weak, so a closed window's entry goes with it.
   */
  private readonly childLoads: WeakMap<Window, Promise<typeof MonacoApi>> = new WeakMap<
    Window,
    Promise<typeof MonacoApi>
  >();

  /**
   * Holds the loaded child-window instances, so a theme change reaches every window's editors.
   */
  private readonly childInstances: Set<typeof MonacoApi> = new Set<typeof MonacoApi>();

  /**
   * Holds the window each child-window instance was loaded into, so a grammar change reaches it.
   */
  private readonly childRealms: Map<typeof MonacoApi, Window> = new Map<typeof MonacoApi, Window>();

  /**
   * Holds predicates that suppress the heuristic semantic tokens for the models they own. A language
   * server registers one (via {@link suppressHeuristicTokensWhen}) so its accurate tokens are never
   * second-guessed by the heuristic for documents it serves.
   */
  /**
   * Holds the predicates that leave a document's folding to its language server (#1147).
   */
  private readonly braceFoldingSuppressors: Set<(model: MonacoApi.editor.ITextModel) => boolean> =
    new Set<(model: MonacoApi.editor.ITextModel) => boolean>();

  /**
   * Reads Large File Feature Threshold: the line count above which a file loses the heavier editor
   * features, folding among them.
   * @returns Returns the threshold.
   */
  public readonly largeFileLines: () => number = (): number =>
    this.settings.get('textEditor.largeFileLineThreshold');

  /**
   * Determines whether a document's folding is left to its language server, for the brace folding.
   * @param model The document.
   * @returns Returns true when a server folds it.
   */
  private readonly braceFoldingSuppressed: (model: MonacoApi.editor.ITextModel) => boolean = (
    model: MonacoApi.editor.ITextModel,
  ): boolean =>
    [...this.braceFoldingSuppressors].some(
      (predicate: (model: MonacoApi.editor.ITextModel) => boolean): boolean => predicate(model),
    );

  /**
   * Reads a document's Folding Provider setting.
   * @param model The document.
   * @returns Returns what folds its language.
   */
  private readonly foldingProvider: (model: MonacoApi.editor.ITextModel) => FoldingProvider = (
    model: MonacoApi.editor.ITextModel,
  ): FoldingProvider =>
    this.settings.resolveSettingsForLanguage(model.getLanguageId()).foldingProvider;

  /**
   * Holds the functions that fold open documents again, one per loaded Monaco.
   */
  private readonly foldingRefreshers: (() => void)[] = [];

  private readonly heuristicTokenSuppressors: Set<(model: MonacoApi.editor.ITextModel) => boolean> =
    new Set<(model: MonacoApi.editor.ITextModel) => boolean>();

  /**
   * Holds the emitter asking Monaco for the heuristic semantic tokens again, or null before Monaco
   * loads.
   */
  private heuristicTokensChanged: MonacoApi.Emitter<void> | null = null;

  /**
   * Holds predicates that leave Monaco's word-based suggestions out of the completion list for the
   * documents they own. A language server registers one (via {@link suppressWordSuggestionsWhen}), so
   * a document it serves lists only what the server suggests (#1021).
   */
  private readonly wordSuggestionSuppressors: Set<(model: MonacoApi.editor.ITextModel) => boolean> =
    new Set<(model: MonacoApi.editor.ITextModel) => boolean>();

  /**
   * Holds what draws the completion list and the signature card (#1021): the `Autocomplete` service,
   * which hands itself over as it is made — the first editor that shows makes it — or null before
   * then, when nothing is drawn. Handed over rather than injected: the service's components reach
   * back here through the markdown renderer's code blocks.
   */
  private assist: (SuggestPresenter & ParameterHintsPresenter) | null = null;

  /**
   * Holds what is told of each character typed, for a language server's auto-insert (#1148), or null
   * until the language-server features hand theirs over.
   */
  private autoInsert: AutoInsertHandler | null = null;

  /**
   * Holds the syntax grammars installed plugins contribute (#765).
   */
  private readonly pluginGrammars: PluginGrammars = inject(PluginGrammars);

  /**
   * Holds the installed plugin grammars, each with only the file endings it may claim.
   */
  private acceptedGrammars: readonly ContributedGrammar[] = [];

  /**
   * Holds what the editor knew before any plugin grammar — its languages and their endings — read
   * from the first Monaco instance to load, or undefined before one has. Plugin grammars are only
   * taken once it is known, since which ones a plugin may claim depends on it.
   */
  private editorLanguages: EditorLanguages | undefined;

  /**
   * Holds, per Monaco instance, the plugin grammars registered with it, by language.
   */
  private readonly appliedGrammars: WeakMap<typeof MonacoApi, Map<string, AppliedGrammar>> =
    new WeakMap<typeof MonacoApi, Map<string, AppliedGrammar>>();

  /**
   * Holds the keybinding registry, which Studio's editor commands take their chords from (#1036).
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds, per Monaco instance, Studio's editor commands and the rules currently binding them, so the
   * rules can be replaced when a chord changes. Each instance has its own keybinding service.
   */
  private readonly editorKeybindings: Map<
    typeof MonacoApi,
    { readonly bindings: readonly EditorKeybinding[]; rules: MonacoApi.IDisposable | null }
  > = new Map<
    typeof MonacoApi,
    { readonly bindings: readonly EditorKeybinding[]; rules: MonacoApi.IDisposable | null }
  >();

  /**
   * Gets a value indicating whether Monaco has finished loading.
   */
  public readonly isLoaded: Signal<boolean> = this.loadedSignal.asReadonly();

  /**
   * Gets the syntax colour themes chosen for light and dark mode (#1003), each falling back to its
   * mode's default when the setting names no theme for it. Read by a surface that has to redraw its
   * own colorized code when the choice changes.
   */
  public readonly syntaxThemes: Signal<SyntaxThemePair> = computed((): SyntaxThemePair => ({
    light: resolveSyntaxTheme(this.settings.value('textEditor.syntaxColours.light')(), 'light'),
    dark: resolveSyntaxTheme(this.settings.value('textEditor.syntaxColours.dark')(), 'dark'),
  }));

  /**
   * Gets the identifier of the syntax colour theme in force: the one chosen for the mode Studio is
   * showing. Changes only when the code on screen would look different, so choosing a theme for the
   * other mode leaves the surfaces that redraw colorized code alone.
   */
  public readonly activeSyntaxThemeId: Signal<string> = computed(
    (): string => this.syntaxThemes()[this.theme.resolvedMode()].id,
  );

  /**
   * Gets each language's own syntax colours (#1003), as the setting holds them; anything malformed in
   * it is left out, so a bad value never stops the editor drawing.
   */
  public readonly syntaxColourOverrides: Signal<SyntaxColourOverrides> = computed(
    (): SyntaxColourOverrides =>
      parseSyntaxColourOverrides(this.settings.value('textEditor.syntaxColours.languages')()),
  );

  /**
   * Holds what has been read of Monaco's own grammars for the languages given colours of their own,
   * by language: read from each grammar's definition, which Monaco loads only when asked.
   */
  private readonly builtInGrammars: WritableSignal<ReadonlyMap<string, LanguageGrammar>> = signal<
    ReadonlyMap<string, LanguageGrammar>
  >(new Map<string, LanguageGrammar>());

  /**
   * Holds the languages whose Monaco grammar has been asked for, so each is read once.
   */
  private readonly builtInGrammarReads: Set<string> = new Set<string>();

  /**
   * Gets the token rules for each language's own colours, which follow the theme's in every window.
   */
  public readonly syntaxColourRules: Signal<readonly MonacoApi.editor.ITokenThemeRule[]> = computed(
    (): readonly MonacoApi.editor.ITokenThemeRule[] => {
      const overrides: SyntaxColourOverrides = this.syntaxColourOverrides();
      // Read so an installed or removed plugin grammar, whose token names may differ, rebuilds them.
      this.pluginGrammars.grammars();
      const builtIn: ReadonlyMap<string, LanguageGrammar> = this.builtInGrammars();
      const groups: ReadonlyMap<string, SyntaxColourGroup> = new Map<string, SyntaxColourGroup>(
        this.syntaxColourGroups().map((group: SyntaxColourGroup): [string, SyntaxColourGroup] => [
          group.id,
          group,
        ]),
      );
      // A group's colours reach the names every one of its grammars gives, and each member's
      // semantic tokens.
      return syntaxColourOverrideRules(
        overrides,
        (language: string): LanguageGrammar => {
          const group: SyntaxColourGroup | undefined = groups.get(language);
          return group === undefined
            ? this.languageGrammar(language, builtIn)
            : joinedLanguageGrammar(
                group.members.map((member: ColourableLanguage): LanguageGrammar =>
                  this.languageGrammar(member.id, builtIn),
                ),
              );
        },
        (language: string): readonly string[] => this.membersOf(language, groups),
      );
    },
  );

  /**
   * Holds a number for each set of language rules built, so a surface can tell a new set from the
   * last without comparing them whole.
   */
  private readonly ruleSetNumbers: WeakMap<object, number> = new WeakMap<object, number>();

  /**
   * Holds the number the next set of language rules built is given.
   */
  private nextRuleSetNumber: number = 1;

  /**
   * Gets what identifies the colours code is drawn in now: the syntax colour theme in force and each
   * language's own colours. A surface that keeps colorized code redraws it when this changes.
   */
  public readonly activeSyntaxColours: Signal<string> = computed((): string => {
    const rules: readonly MonacoApi.editor.ITokenThemeRule[] = this.syntaxColourRules();
    const id: string = this.activeSyntaxThemeId();
    if (rules.length === 0) {
      return id;
    }
    // The rules are rebuilt only when what they come from changes, so a new set is told by identity.
    let number: number | undefined = this.ruleSetNumbers.get(rules);
    if (number === undefined) {
      number = this.nextRuleSetNumber++;
      this.ruleSetNumbers.set(rules, number);
    }
    return `${id}#${number}`;
  });

  /**
   * Initialises the service, asking for the heuristic tokens again when Semantic Highlighting changes,
   * repainting every window's editors when a syntax colour theme or a language's own colours are
   * chosen, and binding Studio's editor commands afresh whenever a chord in the registry changes.
   */
  public constructor() {
    // Re-registering the theme in use repaints its editors, so a new choice reaches every editor, diff
    // and colorized block in every window at once (#1003).
    effect((): void => {
      this.syntaxThemes();
      this.syntaxColourRules();
      untracked((): void => this.refreshThemes());
    });
    // A language given colours of its own has its Monaco grammar read for the token names it gives,
    // once Monaco has loaded.
    effect((): void => {
      const languages: readonly string[] = Object.keys(this.syntaxColourOverrides());
      if (this.loadedSignal()) {
        untracked((): void => {
          const groups: ReadonlyMap<string, SyntaxColourGroup> = new Map<string, SyntaxColourGroup>(
            this.syntaxColourGroups().map(
              (group: SyntaxColourGroup): [string, SyntaxColourGroup] => [group.id, group],
            ),
          );
          for (const language of languages) {
            this.membersOf(language, groups).forEach((member: string): void =>
              this.readBuiltInGrammar(member),
            );
          }
        });
      }
    });
    effect((): void => {
      this.settings.semanticHighlightingChoices();
      this.heuristicTokensChanged?.fire();
    });
    effect((): void => {
      this.settings.foldingProviderChoices();
      this.foldingRefreshers.forEach((refresh: () => void): void => refresh());
    });
    // An installed or removed grammar recolours every window's editors at once (#765).
    effect((): void => {
      this.pluginGrammars.grammars();
      untracked((): void => {
        this.takeGrammars();
        if (window.monaco !== undefined) {
          this.applyGrammars(window.monaco, undefined);
        }
        for (const [monaco, realm] of this.childRealms) {
          this.applyGrammars(monaco, realm);
        }
      });
    });
    // An override, a cleared shortcut or a restored default reaches every editor at once (#1036).
    effect((): void => {
      this.keybindings.resolvedCatalogue();
      untracked((): void => {
        for (const monaco of this.editorKeybindings.keys()) {
          this.applyEditorKeybindings(monaco);
        }
      });
    });
  }

  /**
   * Records an instance's editor commands and binds them to the chords the registry holds.
   * @param monaco The Monaco instance.
   * @param bindings The commands its installers registered.
   */
  private bindEditorKeybindings(
    monaco: typeof MonacoApi | undefined,
    bindings: readonly EditorKeybinding[],
  ): void {
    if (monaco === undefined) {
      return;
    }
    this.editorKeybindings.set(monaco, { bindings, rules: null });
    this.applyEditorKeybindings(monaco);
  }

  /**
   * Replaces an instance's rules for Studio's editor commands with ones made from the chords now in
   * effect. The old rules are disposed rather than overridden with removals: a removal would stay in
   * Monaco's registry, and would silently remove the same chord if the user later bound it back.
   * @param monaco The Monaco instance.
   */
  private applyEditorKeybindings(monaco: typeof MonacoApi): void {
    const record:
      | { readonly bindings: readonly EditorKeybinding[]; rules: MonacoApi.IDisposable | null }
      | undefined = this.editorKeybindings.get(monaco);
    if (record === undefined) {
      return;
    }
    record.rules?.dispose();
    const rules: MonacoApi.editor.IKeybindingRule[] = [];
    for (const binding of record.bindings) {
      const keybinding: number | null = toMonacoKeybinding(
        monaco,
        this.keybindings.chordFor(binding.id) ?? '',
      );
      if (keybinding !== null) {
        rules.push({ keybinding, command: binding.command, when: binding.when });
      }
    }
    record.rules = monaco.editor.addKeybindingRules(rules);
  }

  /**
   * Ensures Monaco is loaded, configuring the worker environment and registering themes on first
   * call. Subsequent calls share the original load.
   * @returns Returns a promise that resolves once Monaco is ready.
   */
  public ensureLoaded(): Promise<void> {
    this.loadPromise ??= this.loadForgettingFailure();
    return this.loadPromise;
  }

  /**
   * Loads Monaco into the main window, forgetting a load that fails. Kept, a failure would answer
   * every later editor for the rest of the session, when the file it wanted may be back by then.
   * @returns Returns a promise that resolves once Monaco is ready.
   */
  private async loadForgettingFailure(): Promise<void> {
    try {
      await this.load();
    } catch (error: unknown) {
      this.loadPromise = null;
      throw error;
    }
  }

  /**
   * Ensures Monaco is loaded into the window that owns a document, and returns that window's
   * instance.
   *
   * Monaco is not multi-window aware: it settles focus — and with it the caret, the selection colour
   * and whether its keybindings fire at all — against the document it was loaded into, and the
   * `monaco-editor` build exposes no way to register another window. So an editor created in a child
   * window (a modal, a popped-out panel) with the main window's instance is forever "unfocused":
   * hidden caret, inactive selection, Home/End/undo dead. The remedy is an instance per window, each
   * loaded into its own document, so that every window's editors resolve focus natively. For the main
   * document this is {@link ensureLoaded}; a child window gets its own loader, worker environment,
   * themes and languages, once, and shares them across its editors.
   * @param ownerDocument The document the editor will be created in.
   * @returns Returns a promise that resolves to the Monaco namespace loaded into that document's
   * window.
   */
  public async ensureLoadedIn(ownerDocument: Document): Promise<typeof MonacoApi> {
    if (ownerDocument === document) {
      await this.ensureLoaded();
      const main: typeof MonacoApi | undefined = window.monaco;
      if (main === undefined) {
        throw new Error('Monaco did not load into the main window.');
      }
      return main;
    }
    const target: Window | null = ownerDocument.defaultView;
    if (target === null) {
      throw new Error('The document has no window to load Monaco into.');
    }
    let load: Promise<typeof MonacoApi> | undefined = this.childLoads.get(target);
    if (load === undefined) {
      load = this.loadIntoChildForgettingFailure(target);
      this.childLoads.set(target, load);
    }
    return load;
  }

  /**
   * Loads Monaco into a child window, forgetting a load that fails (see
   * {@link loadForgettingFailure}).
   * @param target The child window.
   * @returns Returns a promise that resolves to the window's Monaco namespace.
   */
  private async loadIntoChildForgettingFailure(target: Window): Promise<typeof MonacoApi> {
    try {
      return await this.loadIntoChild(target);
    } catch (error: unknown) {
      this.childLoads.delete(target);
      throw error;
    }
  }

  /**
   * Gets the loaded Monaco namespace, or undefined when it has not loaded yet.
   * @returns Returns the Monaco namespace, or undefined.
   */
  public getMonaco(): typeof MonacoApi | undefined {
    return window.monaco;
  }

  /**
   * Resolves the Monaco language identifier for a file through the one shared resolver (#1068): the
   * user's own associations, then whole file names that are their type (`Dockerfile`, `nuget.config`),
   * then the ending, then — for an ending such as `.config` that says nothing certain — the content,
   * when it is given.
   * @param fileName The file's path, or its name when it has none; a path lets path associations match.
   * @param content The file's text, when the caller has it.
   * @returns Returns the Monaco language identifier, or `plaintext` when nothing matches.
   */
  public getLanguageForFileName(fileName: string, content?: string): string {
    return languageForFileName(
      fileName,
      content,
      fileAssociations(this.settings.get('textEditor.fileAssociations')),
    );
  }

  /**
   * Gets every language a file can be associated with, by display name: Studio's own, and — once
   * Monaco has loaded — every language Monaco knows, named by its first alias. Reactive to the load, so
   * a list read before Monaco is ready fills in when it is.
   * @returns Returns the languages, sorted by display name.
   */
  public associableLanguages(): readonly LanguageInfo[] {
    const known: readonly LanguageInfo[] = supportedLanguages();
    if (!this.loadedSignal()) {
      return known;
    }
    const byId: Map<string, LanguageInfo> = new Map<string, LanguageInfo>(
      known.map((language: LanguageInfo): [string, LanguageInfo] => [language.id, language]),
    );
    for (const language of window.monaco?.languages.getLanguages() ?? []) {
      const alias: string | undefined = language.aliases?.[0];
      if (!byId.has(language.id) && alias !== undefined && alias.trim() !== '') {
        byId.set(language.id, { id: language.id, name: alias });
      }
    }
    return [...byId.values()].sort((a: LanguageInfo, b: LanguageInfo): number =>
      a.name.localeCompare(b.name),
    );
  }

  /**
   * Resolves the canonical file extension for a Monaco language identifier (the first extension
   * registered for it), used to suggest a file name when saving a new document.
   * @param language The Monaco language identifier.
   * @returns Returns the extension with a leading dot, or an empty string for plaintext or a language
   * with no registered extension.
   */
  public getExtensionForLanguage(language: string): string {
    return extensionForLanguage(language);
  }

  /**
   * Disables Monaco's built-in diagnostics for a language, so a language server can be the sole
   * source of that language's diagnostics. TypeScript and JavaScript have a built-in diagnostics
   * worker, as do CSS, SCSS and Less; other languages have none, so this is a no-op for them. JSON's
   * worker keeps checking syntax, for a JSON file no server serves, but stops loading schemas (#1214):
   * it cannot read one named by a relative `$schema`, and said so as an error on a file the JSON
   * server checks against that very schema. The
   * change is global (Monaco's language defaults are process-wide) and idempotent, and only takes
   * effect once Monaco has loaded.
   * @param languageId The Monaco language identifier whose built-in diagnostics are disabled.
   */
  public suppressBuiltInDiagnostics(languageId: string): void {
    const monaco: typeof MonacoApi | undefined = window.monaco;
    if (monaco === undefined) {
      return;
    }
    const css: Partial<MonacoCssContribution> | undefined = (
      monaco.languages as unknown as { css?: Partial<MonacoCssContribution> }
    ).css;
    const stylesheet: MonacoStylesheetDefaults | undefined =
      languageId === 'css'
        ? css?.cssDefaults
        : languageId === 'scss'
          ? css?.scssDefaults
          : languageId === 'less'
            ? css?.lessDefaults
            : undefined;
    if (stylesheet !== undefined) {
      // Only validation goes: the other options (lint rules, custom data) are carried over.
      stylesheet.setOptions({ ...stylesheet.options, validate: false });
      return;
    }
    if (languageId === 'json') {
      const json: MonacoJsonDefaults | undefined = (
        monaco.languages as unknown as { json?: Partial<MonacoJsonContribution> }
      ).json?.jsonDefaults;
      // Its syntax checking stays, for a JSON file no server serves. Only its schema loading goes: it
      // cannot read a schema, and said so as an error on a file the server checks against it.
      json?.setDiagnosticsOptions({
        ...json.diagnosticsOptions,
        enableSchemaRequest: false,
        schemaRequest: 'ignore',
      });
      return;
    }
    const typescript: MonacoTypescriptContribution | undefined = (
      monaco.languages as unknown as { typescript?: MonacoTypescriptContribution }
    ).typescript;
    if (typescript === undefined) {
      return;
    }
    const defaults: MonacoDiagnosticsDefaults | null =
      languageId === 'typescript'
        ? typescript.typescriptDefaults
        : languageId === 'javascript'
          ? typescript.javascriptDefaults
          : null;
    defaults?.setDiagnosticsOptions({
      noSemanticValidation: true,
      noSyntaxValidation: true,
      noSuggestionDiagnostics: true,
    });
  }

  /**
   * Gets the supported languages with their display names, sorted by display name.
   * @returns Returns the supported languages.
   */
  public getSupportedLanguages(): readonly LanguageInfo[] {
    return supportedLanguages();
  }

  /**
   * Builds the Monaco theme name for the current resolved mode and the given line-highlight style.
   * @param highlightStyle The current-line highlight style.
   * @returns Returns the registered theme name (for example `onix-dark-filled`).
   */
  public getThemeName(highlightStyle: CurrentLineHighlightStyle): string {
    const mode: ResolvedThemeMode = this.theme.resolvedMode();
    const suffix: string = highlightStyle === 'filled' ? 'filled' : 'outline';
    return `onix-${mode}-${suffix}`;
  }

  /**
   * Re-registers the editor themes from the current accent-selection setting and accent colour (#314),
   * and the chosen syntax colour themes (#1003), so a change to any is reflected the next time a
   * surface applies its theme. A no-op before Monaco
   * has loaded.
   */
  public refreshThemes(): void {
    this.defineThemesIn(window.monaco);
    for (const instance of this.childInstances) {
      this.defineThemesIn(instance);
    }
  }

  /**
   * Registers Studio's editor themes with one Monaco instance, from the settings now.
   * @param monaco The instance, or undefined when it has not loaded.
   */
  private defineThemesIn(monaco: typeof MonacoApi | undefined): void {
    defineThemes(
      monaco,
      this.settings.textEditorAccentSelection(),
      this.syntaxThemes(),
      this.syntaxColourRules(),
    );
  }

  /**
   * Tells what is known of the grammar colouring a language: an installed plugin's, else core's own,
   * else Monaco's as read from its definition, else what Studio knows of Monaco's before it is read.
   * @param language The Monaco language identifier.
   * @param builtIn What has been read of Monaco's own grammars.
   * @returns Returns what is known of the grammar.
   */
  private languageGrammar(
    language: string,
    builtIn: ReadonlyMap<string, LanguageGrammar>,
  ): LanguageGrammar {
    const plugin: ContributedGrammar | undefined = this.acceptedGrammars.find(
      (grammar: ContributedGrammar): boolean => grammar.language === language,
    );
    if (plugin !== undefined) {
      return monarchLanguageGrammar(plugin.grammar, language);
    }
    const core: MonacoApi.languages.IMonarchLanguage | undefined = coreGrammar(language);
    if (core !== undefined) {
      return monarchLanguageGrammar(core, language);
    }
    return builtIn.get(language) ?? builtInLanguageGrammar(language);
  }

  /**
   * Gets the languages whose code can be given colours of its own (#1003), grouped by the postfix their
   * grammars share: languages that share one can only be coloured together, so each group is offered
   * once. Reactive to the load and to installed grammars.
   * @returns Returns the groups.
   */
  public syntaxColourGroups(): readonly SyntaxColourGroup[] {
    this.pluginGrammars.grammars();
    const builtIn: ReadonlyMap<string, LanguageGrammar> = this.builtInGrammars();
    return syntaxColourGroups(this.associableLanguages(), (language: string): LanguageGrammar =>
      this.languageGrammar(language, builtIn),
    );
  }

  /**
   * Tells the languages colours kept under an identifier reach: its group's members, or itself.
   * @param language The identifier the colours are kept under.
   * @param groups The groups, by identifier.
   * @returns Returns the languages.
   */
  private membersOf(
    language: string,
    groups: ReadonlyMap<string, SyntaxColourGroup>,
  ): readonly string[] {
    return (
      groups.get(language)?.members.map((member: ColourableLanguage): string => member.id) ?? [
        language,
      ]
    );
  }

  /**
   * Reads Monaco's own grammar for a language, once, for the token names it gives; a language core
   * colours needs none. What cannot be read leaves what Studio knows of the grammar standing, and only
   * the names every grammar shares are coloured.
   * @param language The Monaco language identifier.
   */
  private readBuiltInGrammar(language: string): void {
    const monaco: typeof MonacoApi | undefined = window.monaco;
    if (
      monaco === undefined ||
      this.builtInGrammarReads.has(language) ||
      coreGrammar(language) !== undefined
    ) {
      return;
    }
    this.builtInGrammarReads.add(language);
    void readMonacoGrammar(monaco.languages, language).then(
      (grammar: LanguageGrammar | null): void => {
        if (grammar === null) {
          this.log.debug('Monaco', `The ${language} grammar could not be read for its colours`);
          return;
        }
        const next: Map<string, LanguageGrammar> = new Map<string, LanguageGrammar>(
          this.builtInGrammars(),
        );
        next.set(language, grammar);
        this.builtInGrammars.set(next);
      },
    );
  }

  /**
   * Builds the Monaco construction options from the current settings, resolving per-language profile
   * overrides when a language is provided.
   * @param language The Monaco language identifier, used to resolve profile overrides.
   * @returns Returns the editor construction options.
   */
  public getEditorOptions(language: string): MonacoApi.editor.IStandaloneEditorConstructionOptions {
    const resolved: TextEditorSettings = this.settings.resolveSettingsForLanguage(language);
    return {
      theme: this.getThemeName(resolved.currentLineHighlight),
      automaticLayout: true,
      minimap: { enabled: resolved.showMinimap },
      fontSize: resolved.fontSize,
      // A value of 0 tells Monaco to derive the line height from the font size; a value in (0, 8) is a
      // multiplier of it.
      lineHeight: resolved.lineHeight,
      fontFamily: `"${resolved.fontFamily}", monospace`,
      lineNumbers: resolved.showLineNumbers ? 'on' : 'off',
      // Widen the line-decorations lane to ~1rem so the change-margin bars sit in a clear gap between
      // the line numbers and the code, rather than hard against the text.
      lineDecorationsWidth: 16,
      wordWrap: resolved.wordWrap ? 'on' : 'off',
      stickyScroll: { enabled: resolved.stickyScroll },
      formatOnType: resolved.formatOnType,
      formatOnPaste: resolved.formatOnPaste,
      renderLineHighlight: resolved.currentLineHighlight === 'filled' ? 'all' : 'line',
      ...editorAppearanceOptions(resolved),
      ...editorSuggestOptions(resolved),
      ...editorTypingOptions(resolved),
      tabSize: resolved.tabSize,
      insertSpaces: resolved.insertSpaces,
      // Honour the configured indent verbatim rather than inferring it from file contents, so the
      // tab-size and tabs/spaces settings are authoritative.
      detectIndentation: false,
      cursorBlinking: resolved.cursorBlinking,
      ...this.motionOptions(resolved),
      inlayHints: { enabled: resolved.inlayHints === 'on' ? 'on' : 'off' },
      padding: { top: 16 },
      // Colour language-server semantic tokens (types, members, parameters) for every theme, not only
      // the languages with a built-in Monaco worker.
      'semanticHighlighting.enabled': true,
      // Monaco's right-click menu offers its own Go to Symbol and Command Palette, past every chord
      // Studio removes; it stays off in every editor until Studio draws its own menu (#946, #1009).
      contextmenu: false,
      // None of Monaco's go-to navigations ever peeks (#1014).
      ...NAVIGATION_EDITOR_OPTIONS,
      // Monaco's lightbulb never shows: Studio draws its own fix icon (#1016).
      ...QUICK_FIX_EDITOR_OPTIONS,
      // Monaco's hover never shows: Studio draws its own hover card (#1020).
      ...HOVER_EDITOR_OPTIONS,
      // No swatch click, inline suggestion, paste or drop opens Monaco's UI (#1024).
      ...WIDGET_GUARD_EDITOR_OPTIONS,
    };
  }

  /**
   * Builds the editor options Reduce Motion governs: the smooth scrolling and smooth caret the code
   * settings choose, both off while motion is reduced. Reads the setting reactively, so an effect
   * that applies these follows it.
   * @param resolved The code settings in force.
   * @returns Returns the motion options.
   */
  public motionOptions(
    resolved: TextEditorSettings,
  ): Pick<MonacoApi.editor.IEditorOptions, 'smoothScrolling' | 'cursorSmoothCaretAnimation'> {
    const reduced: boolean = this.accessibility.reducedMotion();
    return {
      smoothScrolling: resolved.smoothScrolling && !reduced,
      cursorSmoothCaretAnimation: reduced ? 'off' : resolved.cursorSmoothCaretAnimation,
    };
  }

  /**
   * Builds the Monaco diff-editor construction options from the current global settings. Shared by
   * every diff surface so the read-only, side-by-side comparison view resolves the same theme and font
   * as the single-editor pages. The caller supplies the `renderSideBySide` flag, which is a per-view
   * (inline vs side-by-side) choice rather than a global setting, and may override whether whitespace
   * is ignored, which the diff's own switch can change for the session.
   * @returns Returns the diff-editor construction options.
   */
  public getDiffEditorOptions(): MonacoApi.editor.IStandaloneDiffEditorConstructionOptions {
    const resolved: TextEditorSettings = this.settings.globalTextEditor();
    return {
      theme: this.getThemeName(resolved.currentLineHighlight),
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderOverviewRuler: true,
      enableSplitViewResizing: true,
      scrollBeyondLastLine: false,
      fontSize: resolved.fontSize,
      fontFamily: `"${resolved.fontFamily}", monospace`,
      padding: { top: 12 },
      ...this.getDiffLiveOptions(this.settings.get('textEditor.diffIgnoreWhitespace')),
      // Off in every editor until Studio draws its own right-click menu (#946, #1009).
      contextmenu: false,
      // None of Monaco's go-to navigations ever peeks (#1014).
      ...NAVIGATION_EDITOR_OPTIONS,
      // Monaco's lightbulb never shows: Studio draws its own fix icon (#1016).
      ...QUICK_FIX_EDITOR_OPTIONS,
      // Monaco's hover never shows: Studio draws its own hover card (#1020).
      ...HOVER_EDITOR_OPTIONS,
      // No swatch click, inline suggestion, paste or drop opens Monaco's UI (#1024).
      ...WIDGET_GUARD_EDITOR_OPTIONS,
      // No toolbar or revert arrows in the gutter between the sides (#1024).
      ...DIFF_GUARD_EDITOR_OPTIONS,
    };
  }

  /**
   * Builds the diff options that follow the settings while a diff is open: how changes are found and
   * shown, and the Code settings a diff shares with the editor.
   * Applied when a diff is created and again whenever one of them changes.
   * @param ignoreWhitespace Whether leading and trailing whitespace changes are left out.
   * @returns Returns the options.
   */
  public getDiffLiveOptions(ignoreWhitespace: boolean): MonacoApi.editor.IDiffEditorOptions {
    const resolved: TextEditorSettings = this.settings.globalTextEditor();
    return {
      ignoreTrimWhitespace: ignoreWhitespace,
      // The advanced comparison follows code that moved rather than reading it as a deletion and an
      // unrelated addition, and marks where it went.
      diffAlgorithm: 'advanced',
      experimental: { showMoves: true },
      hideUnchangedRegions: {
        enabled: this.settings.get('textEditor.diffCollapseUnchanged'),
        contextLineCount: 3,
        minimumLineCount: 3,
        revealLineCount: 20,
      },
      wordWrap: resolved.wordWrap ? 'on' : 'off',
      minimap: { enabled: resolved.showMinimap },
      lineNumbers: resolved.showLineNumbers ? 'on' : 'off',
      renderWhitespace: resolved.renderWhitespace,
      fontLigatures: resolved.fontLigatures,
    };
  }

  /**
   * Loads the Monaco AMD loader, fetches the editor, configures the worker environment, and registers
   * the application's themes and heuristic semantic-token providers.
   * @returns Returns a promise that resolves once Monaco is ready.
   */
  private async load(): Promise<void> {
    window.MonacoEnvironment = { getWorkerUrl: this.resolveWorkerUrl };
    await this.loadScript();
    // First, before anything registers a provider: Go to Symbol asks the recorded providers for a
    // document no language server serves (#1009), and the right-click menu asks what each language
    // can do — go to a definition, comment a line (#1012).
    if (window.monaco !== undefined) {
      captureDocumentSymbolProviders(window.monaco);
      captureEditorCapabilities(window.monaco);
      captureBuiltInFormatters(window.monaco);
    }
    this.defineThemesIn(window.monaco);
    registerAsmLanguage(window.monaco);
    registerCssLanguage(window.monaco);
    registerScssLanguage(window.monaco);
    registerLessLanguage(window.monaco);
    registerCsharpLanguage(window.monaco);
    registerCypherLanguage(window.monaco);
    registerGoModuleLanguages(window.monaco);
    registerTomlLanguage(window.monaco);
    registerSvelteLanguage(window.monaco);
    if (window.monaco !== undefined) {
      this.noteEditorLanguages(window.monaco);
      this.applyGrammars(window.monaco, undefined);
    }
    registerDocCommentRules(window.monaco);
    this.foldingRefreshers.push(
      registerBraceFolding(
        window.monaco,
        this.braceFoldingSuppressed,
        this.largeFileLines,
        this.foldingProvider,
      ),
    );
    const bindings: EditorKeybinding[] = [
      ...this.installFindCommands(window.monaco),
      ...this.installGoToCommands(window.monaco),
      ...this.installNavigationCommands(window.monaco),
      ...this.installRenameCommands(window.monaco),
    ];
    if (window.monaco !== undefined) {
      installAutoInsert(window.monaco, this.typed);
      // A `file:` link opens in the workspace, as Go to Definition opens a file (#1211).
      installFileLinkOpener(window.monaco, (path: string, line: number): void => {
        void this.injector.get(EditorNavigation).goTo(null, {
          path,
          range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
        });
      });
    }
    bindings.push(
      ...this.installQuickFixCommands(window.monaco),
      ...this.installHoverCommands(window.monaco),
      ...this.installSuggestCommands(window.monaco),
      ...this.installWidgetGuard(window.monaco),
    );
    this.bindEditorKeybindings(window.monaco, bindings);
    this.registerHeuristicSemanticTokens();
    this.loadedSignal.set(true);
    this.log.info('Monaco', 'Monaco editor initialized');
  }

  /**
   * Removes Monaco's find-widget chords from an instance and binds Studio's find commands in their
   * place, so ⌘F / ⌘⌥F (Ctrl+F / Ctrl+H) in any of its editors reach the {@link FindRouter} and
   * Monaco's own find widget can never open (#1007).
   * @param monaco The Monaco instance to prepare.
   * @returns Returns the commands to bind from the keybinding registry.
   */
  private installFindCommands(monaco: typeof MonacoApi | undefined): readonly EditorKeybinding[] {
    if (monaco === undefined) {
      return [];
    }
    return installFindCommands(
      monaco,
      (editor: MonacoApi.editor.ICodeEditor, mode: FindMode): void => {
        this.log.info('Monaco', 'Studio find command', mode);
        this.findRouter.openFromEditor(editor, mode);
      },
    );
  }

  /**
   * Removes Monaco's go-to chords from an instance and binds Studio's Go to Symbol and Go to Line in
   * their place, so ⌘⇧O / ⌃G (Ctrl+Shift+O / Ctrl+G) in any of its editors reach the
   * {@link GoToRouter} and Monaco's quick-input box never opens (#1009).
   * @param monaco The Monaco instance to prepare.
   * @returns Returns the commands to bind from the keybinding registry.
   */
  private installGoToCommands(monaco: typeof MonacoApi | undefined): readonly EditorKeybinding[] {
    if (monaco === undefined) {
      return [];
    }
    return installGoToCommands(
      monaco,
      (editor: MonacoApi.editor.ICodeEditor, mode: GoToMode): void => {
        this.log.info('Monaco', 'Studio go-to command', mode);
        this.goToRouter.open(editor, mode);
      },
    );
  }

  /**
   * Removes Monaco's definition and references chords from an instance and binds Studio's Go to
   * Definition and Find All References in their place, and takes over ⌘-click (Ctrl-click) in its
   * editors, so F12, ⇧F12 and a ⌘-click reach the {@link EditorNavigation} and Monaco's peek never
   * opens (#1014).
   * @param monaco The Monaco instance to prepare.
   * @returns Returns the commands to bind from the keybinding registry.
   */
  private installNavigationCommands(
    monaco: typeof MonacoApi | undefined,
  ): readonly EditorKeybinding[] {
    if (monaco === undefined) {
      return [];
    }
    return installNavigationCommands(
      monaco,
      this.studio.platform === 'darwin',
      (editor: MonacoApi.editor.ICodeEditor, mode: NavigationMode): void => {
        this.log.info('Monaco', 'Studio navigation command', mode);
        const navigation: EditorNavigation = this.injector.get(EditorNavigation);
        switch (mode) {
          case 'definition':
            void navigation.goToDefinition(editor);
            return;
          case 'implementation':
            void navigation.goToImplementation(editor);
            return;
          case 'declaration':
            void navigation.goToDeclaration(editor);
            return;
          case 'typeDefinition':
            void navigation.goToTypeDefinition(editor);
            return;
          case 'references':
            void navigation.findReferences(editor);
            return;
          case 'callHierarchy':
            void navigation.showHierarchy(editor, 'calls');
            return;
          case 'typeHierarchy':
            void navigation.showHierarchy(editor, 'types');
            return;
          case 'sourceHeader':
            void navigation.switchSourceHeader(editor);
            return;
        }
      },
      (
        editor: MonacoApi.editor.ICodeEditor,
        kind: ReferenceListKind,
        places: readonly CodeLocation[],
      ): void => {
        this.log.info('Monaco', 'A lens lists its places', kind);
        void this.injector.get(EditorNavigation).listPlaces(editor, kind, places);
      },
    );
  }

  /**
   * Removes Monaco's Rename Symbol chord from an instance and binds Studio's Rename Symbol in its
   * place, and routes every other way into Monaco's rename to Studio's, so F2 reaches the
   * {@link RenameSymbol} and Monaco's rename box never opens (#1015).
   * @param monaco The Monaco instance to prepare.
   * @returns Returns the commands to bind from the keybinding registry.
   */
  private installRenameCommands(monaco: typeof MonacoApi | undefined): readonly EditorKeybinding[] {
    if (monaco === undefined) {
      return [];
    }
    return installRenameCommands(monaco, (editor: MonacoApi.editor.ICodeEditor): void => {
      this.log.info('Monaco', 'Studio rename command');
      void this.injector.get(RenameSymbol).rename(editor);
    });
  }

  /**
   * Removes the chords of Monaco's code-action commands from an instance and binds Studio's Quick Fix
   * in their place, turns Monaco's lightbulb off, and routes every other way into Monaco's code-action
   * widget to Studio's, so ⌘. (Ctrl+.) reaches the {@link QuickFixes} and Monaco's widget never opens
   * (#1016).
   * @param monaco The Monaco instance to prepare.
   * @returns Returns the commands to bind from the keybinding registry.
   */
  private installQuickFixCommands(
    monaco: typeof MonacoApi | undefined,
  ): readonly EditorKeybinding[] {
    if (monaco === undefined) {
      return [];
    }
    return installQuickFixCommands(monaco, (editor: MonacoApi.editor.ICodeEditor): void => {
      this.log.info('Monaco', 'Studio quick-fix command');
      void this.injector.get(QuickFixes).open(editor);
    });
  }

  /**
   * Removes Monaco's Show Hover and problem navigation chords from an instance and binds Studio's in
   * their place, and routes every other way into Monaco's hover, gutter hover and problem peek to
   * Studio's, so ⌘K ⌘I (Ctrl+K Ctrl+I) and F8 / ⇧F8 reach the {@link HoverCards} and none of Monaco's
   * hover widgets is ever built (#1020).
   * @param monaco The Monaco instance to prepare.
   * @returns Returns the commands to bind from the keybinding registry.
   */
  private installHoverCommands(monaco: typeof MonacoApi | undefined): readonly EditorKeybinding[] {
    if (monaco === undefined) {
      return [];
    }
    return installHoverCommands(monaco, {
      showHover: (editor: MonacoApi.editor.ICodeEditor, position?: MonacoApi.IPosition): void => {
        this.log.info('Monaco', 'Studio show-hover command');
        this.injector.get(HoverCards).showAt(editor, position);
      },
      goToProblem: (editor: MonacoApi.editor.ICodeEditor, direction: ProblemDirection): void => {
        this.log.info('Monaco', 'Studio problem navigation', direction);
        this.injector.get(HoverCards).goToProblem(editor, direction);
      },
      showProblem: (editor: MonacoApi.editor.ICodeEditor, problem: MonacoApi.IRange): void =>
        this.injector.get(HoverCards).showProblem(editor, problem),
    });
  }

  /**
   * Removes Monaco's Trigger Suggest and Trigger Parameter Hints chords from an instance and binds
   * Studio's in their place, binds the completion list's and signature card's keys, and puts Studio's
   * stand-ins in place of Monaco's suggest and parameter-hints widgets in every editor, so ⌃Space,
   * typing and the language's trigger characters show the `Autocomplete` service's list and card and
   * neither of Monaco's widgets is ever built (#1021).
   * @param monaco The Monaco instance to prepare.
   * @returns Returns the commands to bind from the keybinding registry.
   */
  private installSuggestCommands(
    monaco: typeof MonacoApi | undefined,
  ): readonly EditorKeybinding[] {
    if (monaco === undefined) {
      return [];
    }
    return installSuggestCommands(
      monaco,
      (): SuggestPresenter => this.assist ?? IDLE_SUGGEST_PRESENTER,
      (): ParameterHintsPresenter => this.assist ?? IDLE_PARAMETER_HINTS_PRESENTER,
      (model: MonacoApi.editor.ITextModel): boolean => this.isWordSuggestionSuppressed(model),
      (language: string): WordSuggestionsOption =>
        wordSuggestionsOption(this.settings.resolveSettingsForLanguage(language)),
    );
  }

  /**
   * Removes the chords of Monaco's remaining widget commands from an instance, binds Studio's
   * right-click menu to ⇧F10 (Shift+F10) in place of Monaco's, and closes the routes into Monaco's UI
   * that no chord takes, so no chord, click, paste or drop in any of its editors opens Monaco-drawn UI
   * (#1024). An attempt to edit a read-only editor raises Studio's notice, and a document with unusual
   * line terminators asks through Studio's dialog.
   * @param monaco The Monaco instance to prepare.
   * @returns Returns the commands to bind from the keybinding registry.
   */
  private installWidgetGuard(monaco: typeof MonacoApi | undefined): readonly EditorKeybinding[] {
    if (monaco === undefined) {
      return [];
    }
    return installWidgetGuard(monaco, {
      showContextMenu: (editor: MonacoApi.editor.ICodeEditor): void => {
        this.log.info('Monaco', 'Studio show-context-menu command');
        this.injector.get(EditorContextMenu).openAtCaretFromKeyboard(editor);
      },
      readOnlyEdit: (): void => this.injector.get(ReadOnlyNotice).show(),
      confirmUnusualLineTerminators: (
        _editor: MonacoApi.editor.ICodeEditor,
        document: string,
      ): Promise<boolean> => {
        this.log.info('Monaco', 'Unusual line terminators found', document);
        return this.injector.get(LineTerminatorsConfirmation).ask({ document });
      },
    });
  }

  /**
   * Resolves the worker script URL for a Monaco language label. Workers are served from the copied
   * `vs/` assets.
   * @param _moduleId The requesting module identifier (unused).
   * @param label The language label.
   * @returns Returns the worker URL.
   */
  private resolveWorkerUrl(this: void, _moduleId: string, label: string): string {
    // Absolute against the application's own base, not the requesting window's: a child window's
    // document is `about:blank`, against which a relative worker path resolves to nothing.
    if (label === 'json') {
      return assetUrl('./vs/language/json/json.worker.js');
    }
    if (label === 'css' || label === 'scss' || label === 'less') {
      return assetUrl('./vs/language/css/css.worker.js');
    }
    if (label === 'html' || label === 'handlebars' || label === 'razor') {
      return assetUrl('./vs/language/html/html.worker.js');
    }
    if (label === 'typescript' || label === 'javascript') {
      return assetUrl('./vs/language/typescript/ts.worker.js');
    }
    return assetUrl('./vs/editor/editor.worker.js');
  }

  /**
   * Reads what the editor knows before any plugin grammar, from the first instance to load, and takes
   * the installed grammars against it.
   * @param monaco The instance, with core's own languages registered and no plugin grammar yet.
   */
  private noteEditorLanguages(monaco: typeof MonacoApi): void {
    if (this.editorLanguages !== undefined) {
      return;
    }
    const endings: Map<string, string> = new Map<string, string>();
    const ids: Set<string> = new Set<string>();
    for (const language of monaco.languages.getLanguages()) {
      ids.add(language.id);
      for (const extension of language.extensions ?? []) {
        if (!endings.has(extension.toLowerCase())) {
          endings.set(extension.toLowerCase(), language.id);
        }
      }
    }
    this.editorLanguages = { endings, ids };
    this.takeGrammars();
  }

  /**
   * Takes the installed grammars into the language tables, keeping only what each may claim, once
   * the editor's own languages are known.
   */
  private takeGrammars(): void {
    if (this.editorLanguages === undefined) {
      return;
    }
    const languages: ContributedLanguages = setContributedLanguages(
      this.pluginGrammars.grammars(),
      this.editorLanguages,
    );
    languages.refusals.forEach((refusal: string): void => this.log.warn('Monaco', refusal));
    this.acceptedGrammars = languages.grammars;
  }

  /**
   * Brings an instance's plugin grammars in line with the ones installed now (#765).
   * @param monaco The instance.
   * @param realm The window it was loaded into, when it is not the main one.
   */
  private applyGrammars(monaco: typeof MonacoApi, realm: Window | undefined): void {
    let applied: Map<string, AppliedGrammar> | undefined = this.appliedGrammars.get(monaco);
    if (applied === undefined) {
      applied = new Map<string, AppliedGrammar>();
      this.appliedGrammars.set(monaco, applied);
    }
    applyPluginGrammars(
      monaco,
      this.acceptedGrammars,
      applied,
      realm,
      (grammar: ContributedGrammar, error: unknown): void =>
        this.log.warn(
          'Monaco',
          `Monaco refused the ${grammar.language} grammar of '${grammar.pluginId}'`,
          error instanceof Error ? error.message : String(error),
        ),
    );
  }

  /**
   * Injects the Monaco AMD loader script and resolves once the editor module has loaded.
   * @returns Returns a promise that resolves when Monaco is on `window.monaco`.
   */
  private async loadScript(): Promise<void> {
    if (window.monaco !== undefined) {
      return;
    }
    window.monaco = await this.loadInto(window);
  }

  /**
   * Loads a Monaco instance of its own into a child window and prepares it as the main window's is:
   * the worker environment, the themes, and the languages the application adds. The instance is
   * forgotten when the window goes, so a reopened modal loads afresh into its new window.
   * @param target The child window.
   * @returns Returns a promise that resolves to the instance loaded into the window.
   */
  private async loadIntoChild(target: Window): Promise<typeof MonacoApi> {
    const monaco: typeof MonacoApi = await this.loadInto(target);
    target.monaco = monaco;
    try {
      captureDocumentSymbolProviders(monaco);
      captureEditorCapabilities(monaco);
      captureBuiltInFormatters(monaco);
      this.defineThemesIn(monaco);
      registerAsmLanguage(monaco, target);
      registerCssLanguage(monaco, target);
      registerScssLanguage(monaco, target);
      registerLessLanguage(monaco, target);
      registerCsharpLanguage(monaco, target);
      registerCypherLanguage(monaco, target);
      registerGoModuleLanguages(monaco, target);
      registerTomlLanguage(monaco, target);
      registerSvelteLanguage(monaco, target);
      this.noteEditorLanguages(monaco);
      this.applyGrammars(monaco, target);
      registerDocCommentRules(monaco);
      this.foldingRefreshers.push(
        registerBraceFolding(
          monaco,
          this.braceFoldingSuppressed,
          this.largeFileLines,
          this.foldingProvider,
        ),
      );
      const bindings: EditorKeybinding[] = [
        ...this.installFindCommands(monaco),
        ...this.installGoToCommands(monaco),
        ...this.installNavigationCommands(monaco),
        ...this.installRenameCommands(monaco),
      ];
      installAutoInsert(monaco, this.typed);
      bindings.push(
        ...this.installQuickFixCommands(monaco),
        ...this.installHoverCommands(monaco),
        ...this.installSuggestCommands(monaco),
        ...this.installWidgetGuard(monaco),
      );
      this.bindEditorKeybindings(monaco, bindings);
    } catch (error: unknown) {
      // A fence would otherwise fall silently back to its placeholder, with nothing to say why.
      this.log.error(
        'Monaco',
        'Failed to prepare Monaco in a child window',
        error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error),
      );
      throw error;
    }
    this.childInstances.add(monaco);
    this.childRealms.set(monaco, target);
    target.addEventListener('pagehide', (): void => {
      this.childInstances.delete(monaco);
      this.childRealms.delete(monaco);
      this.childLoads.delete(target);
      this.editorKeybindings.delete(monaco);
    });
    this.log.info('Monaco', 'Monaco editor initialized in a child window');
    return monaco;
  }

  /**
   * Injects the Monaco AMD loader into a window's document and resolves with the editor module once
   * it has loaded there. Every URL is absolute against the application's base, since a child window's
   * document has none of its own to resolve a relative one against.
   * @param target The window to load into.
   * @returns Returns a promise that resolves to the Monaco namespace loaded into the window.
   */
  private loadInto(target: Window): Promise<typeof MonacoApi> {
    return new Promise<typeof MonacoApi>(
      (resolve: (monaco: typeof MonacoApi) => void, reject: (reason: Error) => void): void => {
        target.MonacoEnvironment = { getWorkerUrl: this.resolveWorkerUrl };
        const targetDocument: Document = target.document;
        const script: HTMLScriptElement = targetDocument.createElement('script');
        script.src = assetUrl('./vs/loader.js');
        script.async = true;
        script.onload = (): void => {
          const loader: {
            config: (config: { paths: { vs: string } }) => void;
            (
              modules: readonly string[],
              callback: (monaco: typeof MonacoApi) => void,
              errorCallback: (reason: Error) => void,
            ): void;
          } = (target as unknown as { require: typeof loader }).require;
          loader.config({ paths: { vs: assetUrl('./vs') } });
          // Without the error callback a module that will not load leaves this waiting for ever.
          loader(['vs/editor/editor.main'], resolve, reject);
        };
        script.onerror = (): void => {
          const error: Error = new Error('Failed to load the Monaco editor loader.');
          this.log.error('Monaco', 'Failed to load the Monaco editor loader', error);
          script.remove();
          reject(error);
        };
        targetDocument.head.appendChild(script);
      },
    );
  }

  /**
   * Registers a predicate that suppresses the heuristic semantic tokens for the models it owns, so a
   * language server that supplies accurate semantic tokens for a document is never second-guessed —
   * and the heuristic skips its work — for that document. Predicates accumulate, so several owners
   * (for example one per workspace) can register independently.
   * @param predicate Returns true for a model the caller serves semantic tokens for.
   * @returns Returns a function that removes the predicate.
   */
  public suppressHeuristicTokensWhen(
    predicate: (model: MonacoApi.editor.ITextModel) => boolean,
  ): () => void {
    this.heuristicTokenSuppressors.add(predicate);
    return (): void => {
      this.heuristicTokenSuppressors.delete(predicate);
    };
  }

  /**
   * Registers a predicate that leaves the folding of the documents it owns to their language server
   * (#1147): the Visual-Studio-style brace folding steps aside for them, so the compiler's folds —
   * members, regions, usings, comments — are not merged with its guesses. Predicates accumulate, as
   * {@link suppressHeuristicTokensWhen} does.
   * @param predicate Returns true for a model whose server folds it.
   * @returns Returns a function that removes the predicate.
   */
  public suppressBraceFoldingWhen(
    predicate: (model: MonacoApi.editor.ITextModel) => boolean,
  ): () => void {
    this.braceFoldingSuppressors.add(predicate);
    return (): void => {
      this.braceFoldingSuppressors.delete(predicate);
    };
  }

  /**
   * Takes what answers a character typed in any editor (#1148): the language-server features hand
   * theirs over, so a server's doc-comment skeleton follows `///`.
   * @param handler Receives the editor and the character typed.
   */
  public useAutoInsert(handler: AutoInsertHandler): void {
    this.autoInsert = handler;
  }

  /**
   * Hands a typed character on to the auto-insert, once one has been handed over.
   */
  private readonly typed: AutoInsertHandler = (
    editor: MonacoApi.editor.ICodeEditor,
    ch: string,
  ): void => this.autoInsert?.(editor, ch);

  /**
   * Takes what draws the completion list and the signature card in every editor (#1021): the
   * `Autocomplete` service hands itself over as it is made.
   * @param assist The presenter of both.
   */
  public useAssist(assist: SuggestPresenter & ParameterHintsPresenter): void {
    this.assist = assist;
  }

  /**
   * Registers a predicate that leaves Monaco's word-based suggestions out of the completion list for
   * the documents it owns (#1021): a language server registers one, so the words of the document never
   * stand in for the server's own silence. Predicates accumulate, as {@link suppressHeuristicTokensWhen}
   * does.
   * @param predicate Returns true for a model the caller serves completions for.
   * @returns Returns a function that removes the predicate.
   */
  public suppressWordSuggestionsWhen(
    predicate: (model: MonacoApi.editor.ITextModel) => boolean,
  ): () => void {
    this.wordSuggestionSuppressors.add(predicate);
    return (): void => {
      this.wordSuggestionSuppressors.delete(predicate);
    };
  }

  /**
   * Gets whether Monaco's word-based suggestions are left out for a model.
   * @param model The model.
   * @returns Returns true when any registered predicate claims the model.
   */
  private isWordSuggestionSuppressed(model: MonacoApi.editor.ITextModel): boolean {
    for (const predicate of this.wordSuggestionSuppressors) {
      if (predicate(model)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Registers the heuristic semantic-tokens provider for the languages whose Monaco-bundled Monarch
   * tokenizer leaves type and method identifiers uncoloured. The token scan is
   * {@link buildHeuristicSemanticTokens}; the registered themes paint the emitted `type` and
   * `function` tokens. A document a language server serves is skipped (see
   * {@link suppressHeuristicTokensWhen}), so the server's accurate tokens win without contention.
   */
  private registerHeuristicSemanticTokens(): void {
    const monaco: typeof MonacoApi | undefined = window.monaco;
    if (monaco === undefined) {
      return;
    }

    this.heuristicTokensChanged = new monaco.Emitter<void>();
    for (const languageId of HEURISTIC_SEMANTIC_TOKEN_LANGUAGES) {
      // The language's own modifier marks each token as its own, for its own syntax colours (#1003).
      const legend: MonacoApi.languages.SemanticTokensLegend = languageSemanticLegend(
        HEURISTIC_SEMANTIC_TOKEN_LEGEND,
        languageId,
      );
      monaco.languages.registerDocumentSemanticTokensProvider(languageId, {
        onDidChange: this.heuristicTokensChanged.event,
        getLegend: (): MonacoApi.languages.SemanticTokensLegend => legend,
        releaseDocumentSemanticTokens: (): void => undefined,
        provideDocumentSemanticTokens: (
          model: MonacoApi.editor.ITextModel,
        ): MonacoApi.languages.SemanticTokens | null => {
          if (!this.semanticHighlightingEnabled(model) || this.isHeuristicTokensSuppressed(model)) {
            return null;
          }
          const source: string = model.getValue();
          const monarchLines: MonacoApi.Token[][] = monaco.editor.tokenize(source, languageId);
          return {
            data: withLanguageModifiers(buildHeuristicSemanticTokens(source, monarchLines)),
            resultId: undefined,
          };
        },
      });
    }
  }

  /**
   * Gets whether Semantic Highlighting is on for a model's language. Token providers ask this rather
   * than the editors being told through `semanticHighlighting.enabled`: `updateOptions` writes that
   * key to the configuration one Monaco instance shares across its editors, so a per-language value
   * would be whichever editor updated last.
   * @param model The model a token request is for.
   * @returns Returns true when the model's code is coloured by semantic tokens.
   */
  public semanticHighlightingEnabled(model: MonacoApi.editor.ITextModel): boolean {
    return this.settings.resolveSettingsForLanguage(model.getLanguageId()).semanticHighlighting;
  }

  /**
   * Gets whether the heuristic semantic tokens are suppressed for a model because a registered owner
   * (typically a language server) serves it.
   * @param model The model a token request is for.
   * @returns Returns true when any registered predicate claims the model.
   */
  private isHeuristicTokensSuppressed(model: MonacoApi.editor.ITextModel): boolean {
    for (const predicate of this.heuristicTokenSuppressors) {
      if (predicate(model)) {
        return true;
      }
    }
    return false;
  }
}
