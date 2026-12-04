import { effect } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type * as MonacoApi from 'monaco-editor';
import type { FindMode } from '@shared/angular/components/find-panel/find-request';
import type { GoToMode } from '@shared/angular/services/go-to/go-to-model';
import { Settings, TextEditorSettings } from '@shared/angular/services/settings/settings';
import { Theme } from '@shared/angular/services/theme/theme';

import { buildHeuristicSemanticTokens, MonarchToken, Monaco } from './monaco';
import {
  FIND_PASSTHROUGH_CONTEXT_KEY,
  installFindCommands,
  MONACO_FIND_COMMANDS,
  STUDIO_FIND_COMMAND,
  STUDIO_FIND_REPLACE_COMMAND,
} from './monaco-find-commands';
import type { EditorKeybinding } from './monaco-keybindings';
import type { SyntaxColourOverrides } from './syntax-colour-overrides';
import {
  installGoToCommands,
  MONACO_GOTO_COMMANDS,
  STUDIO_GO_TO_LINE_COMMAND,
  STUDIO_GO_TO_SYMBOL_COMMAND,
} from './monaco-goto-commands';

/**
 * A decoded semantic token, for readable assertions.
 */
interface DecodedToken {
  readonly deltaLine: number;
  readonly deltaChar: number;
  readonly length: number;
  readonly type: number;
}

/**
 * Decodes Monaco's delta-packed semantic-token array into one record per token.
 * @param data The packed token data (groups of five integers).
 * @returns Returns the decoded tokens.
 */
function decodeTokens(data: Uint32Array): readonly DecodedToken[] {
  const tokens: DecodedToken[] = [];
  for (let i: number = 0; i + 4 < data.length; i += 5) {
    tokens.push({
      deltaLine: data[i],
      deltaChar: data[i + 1],
      length: data[i + 2],
      type: data[i + 3],
    });
  }
  return tokens;
}

/**
 * Builds a single Monarch token line that classifies the whole line as one scope, used to mark a
 * line as a string/comment/keyword the heuristic should skip.
 * @param type The Monarch scope name.
 * @returns Returns the one-token line.
 */
function wholeLineAs(type: string): MonarchToken[] {
  return [{ offset: 0, type }];
}

describe('Monaco', () => {
  afterEach(() => {
    localStorage.removeItem('settings');
  });

  let monaco: Monaco;

  beforeEach(() => {
    monaco = TestBed.inject(Monaco);
  });

  it('getLanguageForFileName_whenTheNameIsTheType_returnsLanguage', () => {
    // `Dockerfile` is the canonical spelling and carries no extension, so an extension-only lookup
    // calls it plaintext — which would mean the editor never asks for a Dockerfile language server.
    expect(monaco.getLanguageForFileName('Dockerfile')).toBe('dockerfile');
    expect(monaco.getLanguageForFileName('dockerfile')).toBe('dockerfile');
    expect(monaco.getLanguageForFileName('Containerfile')).toBe('dockerfile');
  });

  it('getLanguageForFileName_whenGivenAPath_readsTheFileNameFromIt', () => {
    expect(monaco.getLanguageForFileName('/src/docker/Dockerfile')).toBe('dockerfile');
    expect(monaco.getLanguageForFileName('C:\\build\\Dockerfile')).toBe('dockerfile');
  });

  it('getLanguageForFileName_whenNamedByExtension_stillResolves', () => {
    expect(monaco.getLanguageForFileName('main.ts')).toBe('typescript');
    expect(monaco.getLanguageForFileName('web.prod.dockerfile')).toBe('dockerfile');
  });

  it('getLanguageForFileName_whenADotfile_doesNotTreatTheNameAsAnExtension', () => {
    // A leading dot is the whole name, not an extension: `.gitignore` is not a `gitignore` file.
    expect(monaco.getLanguageForFileName('.gitignore')).toBe('plaintext');
  });

  it('getLanguageForFileName_whenUnknown_returnsPlaintext', () => {
    expect(monaco.getLanguageForFileName('LICENSE')).toBe('plaintext');
  });

  it('getSupportedLanguages_whenCalled_returnsSortedNonEmptyList', () => {
    const names: readonly string[] = monaco
      .getSupportedLanguages()
      .map((info): string => info.name);
    expect(names.length).toBeGreaterThan(0);
    expect([...names]).toEqual(
      [...names].sort((a: string, b: string): number => a.localeCompare(b)),
    );
  });

  it('semanticHighlightingEnabled_followsTheModelsLanguage', () => {
    TestBed.inject(Settings).setLanguageOverride('rust', 'semanticHighlighting', false);
    const model: (language: string) => MonacoApi.editor.ITextModel = (
      language: string,
    ): MonacoApi.editor.ITextModel =>
      ({ getLanguageId: (): string => language }) as MonacoApi.editor.ITextModel;

    expect(monaco.semanticHighlightingEnabled(model('rust'))).toBe(false);
    expect(monaco.semanticHighlightingEnabled(model('csharp'))).toBe(true);
  });

  it('motionOptions_keepSmoothScrollingOffWhenTheSettingIs', () => {
    const resolved: TextEditorSettings =
      TestBed.inject(Settings).resolveSettingsForLanguage('rust');

    expect(monaco.motionOptions({ ...resolved, smoothScrolling: false }).smoothScrolling).toBe(
      false,
    );
  });

  it('getEditorOptions_startsWithInlayHintsOffWhenTheyWaitForTheModifier', () => {
    TestBed.inject(Settings).set('textEditor.global.inlayHints', 'while-holding');

    expect(monaco.getEditorOptions('rust').inlayHints?.enabled).toBe('off');
  });

  it('getEditorOptions_turnsMonacosRightClickMenuOff', () => {
    // #1009: Monaco's menu offers its own Go to Symbol and Command Palette, so it is off everywhere
    // until Studio draws its own (#946 phase 3).
    expect(monaco.getEditorOptions('typescript').contextmenu).toBe(false);
  });

  it('getDiffEditorOptions_turnsMonacosRightClickMenuOff', () => {
    expect(monaco.getDiffEditorOptions().contextmenu).toBe(false);
  });

  it('getDiffEditorOptions_drawNoGutterToolbarOrRevertArrows_butKeepHiddenUnchangedLines', () => {
    // #1024: the gutter between the sides holds no Monaco controls; the folded unchanged runs stay.
    const options: ReturnType<Monaco['getDiffEditorOptions']> = monaco.getDiffEditorOptions();

    expect(options.renderGutterMenu).toBe(false);
    expect(options.renderMarginRevertIcon).toBe(false);
    // Folding the unchanged runs is Collapse Unchanged Regions' to say: on by default.
    expect(options.hideUnchangedRegions?.enabled).toBe(true);
  });

  it('getDiffEditorOptions_findMovedCode_andFollowTheDiffAndCodeSettings', () => {
    const settings: Settings = TestBed.inject(Settings);
    let options: ReturnType<Monaco['getDiffEditorOptions']> = monaco.getDiffEditorOptions();
    expect(options.diffAlgorithm).toBe('advanced');
    expect(options.experimental?.showMoves).toBe(true);
    expect(options.ignoreTrimWhitespace).toBe(false);

    try {
      settings.set('textEditor.diffIgnoreWhitespace', true);
      settings.set('textEditor.diffCollapseUnchanged', false);
      settings.set('textEditor.global.wordWrap', true);
      settings.set('textEditor.global.showMinimap', true);
      settings.set('textEditor.global.showLineNumbers', false);
      options = monaco.getDiffEditorOptions();

      expect(options.ignoreTrimWhitespace).toBe(true);
      expect(options.hideUnchangedRegions?.enabled).toBe(false);
      expect(options.wordWrap).toBe('on');
      expect(options.minimap?.enabled).toBe(true);
      expect(options.lineNumbers).toBe('off');
      // The diff's own whitespace switch overrides the setting for an open diff.
      expect(monaco.getDiffLiveOptions(false).ignoreTrimWhitespace).toBe(false);
    } finally {
      localStorage.removeItem('settings');
    }
  });

  it('editorAndDiffOptions_neverPeek_soSeveralAnswersGoToTheFirst', () => {
    // #1014: no chord, click or menu ever opens Monaco's peek widget.
    for (const options of [monaco.getEditorOptions('typescript'), monaco.getDiffEditorOptions()]) {
      expect(options.definitionLinkOpensInPeek).toBe(false);
      expect(options.gotoLocation).toMatchObject({
        multiple: 'goto',
        multipleDefinitions: 'goto',
        multipleReferences: 'goto',
        multipleImplementations: 'goto',
        multipleTypeDefinitions: 'goto',
        multipleDeclarations: 'goto',
      });
    }
  });

  it('getThemeName_whenOutline_returnsOutlineThemeForResolvedMode', () => {
    expect(monaco.getThemeName('outline')).toMatch(/^onix-(light|dark)-outline$/);
  });

  it('getThemeName_whenFilled_returnsFilledThemeForResolvedMode', () => {
    expect(monaco.getThemeName('filled')).toMatch(/^onix-(light|dark)-filled$/);
  });

  describe('syntax colour themes', () => {
    let loaded: Window['monaco'];
    let defined: Map<string, MonacoApi.editor.IStandaloneThemeData>;

    beforeEach(() => {
      loaded = window.monaco;
      defined = new Map<string, MonacoApi.editor.IStandaloneThemeData>();
      window.monaco = {
        editor: {
          defineTheme: (name: string, data: MonacoApi.editor.IStandaloneThemeData): void => {
            defined.set(name, data);
          },
        },
      } as unknown as Window['monaco'];
    });

    afterEach(() => {
      window.monaco = loaded;
    });

    it('syntaxThemes_byDefault_areDarkPlusAndLightPlus', () => {
      expect(monaco.syntaxThemes().dark.id).toBe('dark-plus');
      expect(monaco.syntaxThemes().light.id).toBe('light-plus');
    });

    it('syntaxThemes_followTheSettingForEachMode', () => {
      const settings: Settings = TestBed.inject(Settings);
      settings.set('textEditor.syntaxColours.dark', 'dracula');
      settings.set('textEditor.syntaxColours.light', 'solarized-light');

      expect(monaco.syntaxThemes().dark.id).toBe('dracula');
      expect(monaco.syntaxThemes().light.id).toBe('solarized-light');
    });

    it('syntaxThemes_whenTheSettingNamesNoThemeForTheMode_fallBackToTheDefault', () => {
      TestBed.inject(Settings).set('textEditor.syntaxColours.dark', 'github-light');

      expect(monaco.syntaxThemes().dark.id).toBe('dark-plus');
    });

    it('activeSyntaxThemeId_isTheThemeForTheModeShowing', () => {
      const settings: Settings = TestBed.inject(Settings);
      settings.set('textEditor.syntaxColours.dark', 'dracula');
      settings.set('textEditor.syntaxColours.light', 'github-light');
      const theme: Theme = TestBed.inject(Theme);

      theme.setMode('dark');
      expect(monaco.activeSyntaxThemeId()).toBe('dracula');
      theme.setMode('light');
      expect(monaco.activeSyntaxThemeId()).toBe('github-light');
    });

    it('activeSyntaxThemeId_whenTheOtherModesThemeIsChosen_doesNotChange', () => {
      TestBed.inject(Theme).setMode('light');
      const seen: string[] = [];
      TestBed.runInInjectionContext((): void => {
        effect((): void => {
          seen.push(monaco.activeSyntaxThemeId());
        });
      });
      TestBed.tick();

      TestBed.inject(Settings).set('textEditor.syntaxColours.dark', 'one-dark');
      TestBed.tick();

      expect(seen).toEqual(['light-plus']);
    });

    it('choosingASyntaxTheme_reRegistersTheEditorThemesAtOnce', () => {
      TestBed.tick();
      defined.clear();

      TestBed.inject(Settings).set('textEditor.syntaxColours.dark', 'one-dark');
      TestBed.tick();

      // Re-registering the theme in use is what repaints Monaco's open editors.
      expect(defined.get('onix-dark-outline')?.rules).toContainEqual({
        token: '',
        foreground: 'ABB2BF',
      });
      expect(defined.has('onix-light-filled')).toBe(true);
    });

    it('syntaxColourOverrides_readTheSettingAndLeaveOutWhatIsMalformed', () => {
      TestBed.inject(Settings).set('textEditor.syntaxColours.languages', {
        csharp: { keywords: '#FF0000', strings: 'red' },
      });

      expect(monaco.syntaxColourOverrides()).toEqual({ csharp: { keywords: '#ff0000' } });
    });

    it('syntaxColourOverrides_whenTheSettingIsNotAnObject_readAsNone', () => {
      TestBed.inject(Settings).set(
        'textEditor.syntaxColours.languages',
        'nonsense' as unknown as SyntaxColourOverrides,
      );

      expect(monaco.syntaxColourOverrides()).toEqual({});
      expect(monaco.syntaxColourRules()).toEqual([]);
    });

    it('aLanguagesColour_reRegistersTheEditorThemesWithItsRulesLast', () => {
      TestBed.tick();
      defined.clear();

      TestBed.inject(Settings).set('textEditor.syntaxColours.languages', {
        csharp: { keywords: '#ff0000' },
      });
      TestBed.tick();

      for (const name of ['onix-dark-outline', 'onix-light-filled']) {
        const rules: readonly MonacoApi.editor.ITokenThemeRule[] = defined.get(name)?.rules ?? [];
        // C#'s own grammar names its keywords after themselves.
        expect(rules).toContainEqual({ token: 'keyword.class.cs', foreground: 'FF0000' });
        expect(rules.at(-1)?.foreground).toBe('FF0000');
      }
    });

    it('activeSyntaxColours_changesWithALanguagesColour', () => {
      TestBed.inject(Theme).setMode('dark');
      const before: string = monaco.activeSyntaxColours();
      expect(before).toBe('dark-plus');

      TestBed.inject(Settings).set('textEditor.syntaxColours.languages', {
        csharp: { comments: '#00ff00' },
      });

      expect(monaco.activeSyntaxColours()).not.toBe(before);
      expect(monaco.activeSyntaxThemeId()).toBe('dark-plus');
    });
  });

  describe('suppressBuiltInDiagnostics', () => {
    /**
     * Stand-in stylesheet language defaults.
     */
    interface StylesheetDefaults {
      options: Record<string, unknown>;
      setOptions: (options: Record<string, unknown>) => void;
    }

    /**
     * Builds stand-in stylesheet defaults that record the options they are given.
     * @returns Returns the defaults.
     */
    function stylesheetDefaults(): StylesheetDefaults {
      const defaults: StylesheetDefaults = {
        options: { validate: true, lint: { zeroUnits: 'warning' } },
        setOptions: (options: Record<string, unknown>): void => {
          defaults.options = options;
        },
      };
      return defaults;
    }

    let css: Record<string, StylesheetDefaults>;
    let loaded: Window['monaco'];

    beforeEach(() => {
      loaded = window.monaco;
      css = {
        cssDefaults: stylesheetDefaults(),
        scssDefaults: stylesheetDefaults(),
        lessDefaults: stylesheetDefaults(),
      };
      window.monaco = { languages: { css } } as unknown as Window['monaco'];
    });

    afterEach(() => {
      window.monaco = loaded;
    });

    it('suppressBuiltInDiagnostics_whenAStylesheetLanguage_turnsOffOnlyItsValidation', () => {
      monaco.suppressBuiltInDiagnostics('scss');

      expect(css['scssDefaults'].options).toEqual({
        validate: false,
        lint: { zeroUnits: 'warning' },
      });
      expect(css['cssDefaults'].options['validate']).toBe(true);
      expect(css['lessDefaults'].options['validate']).toBe(true);
    });

    it('suppressBuiltInDiagnostics_whenLess_turnsOffLessValidation', () => {
      monaco.suppressBuiltInDiagnostics('less');

      expect(css['lessDefaults'].options['validate']).toBe(false);
    });

    it('suppressBuiltInDiagnostics_whenJson_keepsSyntaxChecking_andStopsLoadingSchemas (#1214)', () => {
      const json: { diagnosticsOptions: Record<string, unknown> } & {
        setDiagnosticsOptions: (options: Record<string, unknown>) => void;
      } = {
        diagnosticsOptions: { validate: true, allowComments: true, trailingCommas: 'error' },
        setDiagnosticsOptions: (options: Record<string, unknown>): void => {
          json.diagnosticsOptions = options;
        },
      };
      window.monaco = {
        languages: { css, json: { jsonDefaults: json } },
      } as unknown as Window['monaco'];

      monaco.suppressBuiltInDiagnostics('json');

      // Syntax checking stays, for a file no server serves; only loading schemas goes.
      expect(json.diagnosticsOptions).toEqual({
        validate: true,
        allowComments: true,
        trailingCommas: 'error',
        enableSchemaRequest: false,
        schemaRequest: 'ignore',
      });
      expect(css['cssDefaults'].options['validate']).toBe(true);
    });

    it('suppressBuiltInDiagnostics_whenNoBuiltInWorker_changesNothing', () => {
      expect(() => monaco.suppressBuiltInDiagnostics('python')).not.toThrow();
      expect(css['cssDefaults'].options['validate']).toBe(true);
    });
  });
});

describe('buildHeuristicSemanticTokens', () => {
  // The legend is [type, function], so 0 is a type token and 1 is a function token.
  const TYPE: number = 0;
  const FUNCTION: number = 1;

  it('whenPascalCaseIdentifier_emitsTypeToken', () => {
    const tokens: readonly DecodedToken[] = decodeTokens(
      buildHeuristicSemanticTokens('Customer value', [[]]),
    );
    expect(tokens).toEqual([{ deltaLine: 0, deltaChar: 0, length: 8, type: TYPE }]);
  });

  it('whenIdentifierFollowedByParen_emitsFunctionToken', () => {
    const tokens: readonly DecodedToken[] = decodeTokens(
      buildHeuristicSemanticTokens('compute()', [[]]),
    );
    expect(tokens).toEqual([{ deltaLine: 0, deltaChar: 0, length: 7, type: FUNCTION }]);
  });

  it('whenLowercaseNonCallIdentifier_emitsNothing', () => {
    expect(buildHeuristicSemanticTokens('total value', [[]]).length).toBe(0);
  });

  it('whenSingleUppercaseLetter_emitsNothing', () => {
    expect(buildHeuristicSemanticTokens('T value', [[]]).length).toBe(0);
  });

  it('whenIdentifierInsideCommentOrString_skipsIt', () => {
    expect(buildHeuristicSemanticTokens('Customer thing', [wholeLineAs('comment.cs')]).length).toBe(
      0,
    );
    expect(buildHeuristicSemanticTokens('Customer thing', [wholeLineAs('string.cs')]).length).toBe(
      0,
    );
  });

  it('whenTokensSpanLines_deltaEncodesPositions', () => {
    const tokens: readonly DecodedToken[] = decodeTokens(
      buildHeuristicSemanticTokens('Alpha\nBeta', [[], []]),
    );
    expect(tokens).toEqual([
      { deltaLine: 0, deltaChar: 0, length: 5, type: TYPE },
      { deltaLine: 1, deltaChar: 0, length: 4, type: TYPE },
    ]);
  });
});

describe('installFindCommands', () => {
  /**
   * What a fake Monaco instance was asked to do.
   */
  interface Installed {
    readonly rules: MonacoApi.editor.IKeybindingRule[];
    readonly commands: Map<string, () => void>;
    readonly found: { editor: MonacoApi.editor.ICodeEditor; mode: FindMode }[];
    bindings: readonly EditorKeybinding[];
  }

  /**
   * Installs the find commands into a fake Monaco instance holding the given editors.
   * @param _isMac Whether to install as macOS (the chords no longer depend on it: #1036).
   * @param editors The editors the instance holds.
   * @returns Returns what the instance was asked to do.
   */
  function install(_isMac: boolean, editors: readonly MonacoApi.editor.ICodeEditor[]): Installed {
    const installed: Installed = { rules: [], commands: new Map(), found: [], bindings: [] };
    const fake: typeof MonacoApi = {
      KeyMod: { CtrlCmd: 2048, Alt: 512 },
      KeyCode: { KeyF: 36, KeyH: 38 },
      editor: {
        getEditors: (): readonly MonacoApi.editor.ICodeEditor[] => editors,
        registerCommand: (id: string, handler: () => void): void =>
          void installed.commands.set(id, handler),
        addKeybindingRules: (rules: MonacoApi.editor.IKeybindingRule[]): void =>
          void installed.rules.push(...rules),
      },
    } as unknown as typeof MonacoApi;
    installed.bindings = installFindCommands(
      fake,
      (editor: MonacoApi.editor.ICodeEditor, mode: FindMode) =>
        installed.found.push({ editor, mode }),
    );
    return installed;
  }

  /**
   * Builds a fake editor with the given focus.
   * @param textFocus Whether its text holds the keyboard.
   * @returns Returns the editor.
   */
  function editorWith(textFocus: boolean): MonacoApi.editor.ICodeEditor {
    return {
      hasTextFocus: (): boolean => textFocus,
      hasWidgetFocus: (): boolean => textFocus,
    } as unknown as MonacoApi.editor.ICodeEditor;
  }

  it('removesEveryChordOfEveryFindWidgetCommand_onEveryPlatform', () => {
    // #1007: a removal with no chord drops all of a command's chords, so F3, ⌘G, ⌘E, ⌘H and the
    // rest go together with ⌘F and ⌘⌥F, whichever platform Monaco is running on.
    const installed: Installed = install(true, []);

    const removals: MonacoApi.editor.IKeybindingRule[] = installed.rules.filter(
      (rule: MonacoApi.editor.IKeybindingRule): boolean => rule.command?.startsWith('-') === true,
    );
    expect(removals.map((rule: MonacoApi.editor.IKeybindingRule) => rule.command)).toEqual(
      MONACO_FIND_COMMANDS.map((command: string): string => `-${command}`),
    );
    expect(removals.every((rule: MonacoApi.editor.IKeybindingRule) => rule.keybinding === 0)).toBe(
      true,
    );
    for (const opener of [
      'actions.find',
      'actions.findWithSelection',
      'editor.action.startFindReplaceAction',
      'editor.action.nextMatchFindAction',
      'editor.action.previousMatchFindAction',
      'editor.action.nextSelectionMatchFindAction',
      'editor.action.previousSelectionMatchFindAction',
    ]) {
      expect(MONACO_FIND_COMMANDS).toContain(opener);
    }
  });

  it('handsStudiosFindAndReplace_toTheRegistry_withTheFindPassthroughKept', () => {
    // #1036: the chords (⌘F; ⌘⌥F on macOS, Ctrl+H elsewhere) come from the keybinding registry —
    // see monaco-keybindings.spec.ts — and the installer binds no chord of Studio's itself. A markdown
    // code fence still passes ⌘F through to the document's own find.
    const installed: Installed = install(true, []);

    expect(installed.bindings).toEqual([
      {
        id: 'editor.find',
        command: STUDIO_FIND_COMMAND,
        when: `editorFocus && !${FIND_PASSTHROUGH_CONTEXT_KEY}`,
      },
      {
        id: 'editor.findReplace',
        command: STUDIO_FIND_REPLACE_COMMAND,
        when: `editorFocus && !${FIND_PASSTHROUGH_CONTEXT_KEY}`,
      },
    ]);
    expect(
      installed.rules.filter(
        (rule: MonacoApi.editor.IKeybindingRule): boolean => rule.command?.startsWith('-') !== true,
      ),
    ).toEqual([]);
  });

  it('theCommands_handTheFocusedEditorOn_withTheirMode', () => {
    const idle: MonacoApi.editor.ICodeEditor = editorWith(false);
    const focused: MonacoApi.editor.ICodeEditor = editorWith(true);
    const installed: Installed = install(true, [idle, focused]);

    installed.commands.get(STUDIO_FIND_COMMAND)?.();
    installed.commands.get(STUDIO_FIND_REPLACE_COMMAND)?.();

    expect(installed.found).toEqual([
      { editor: focused, mode: 'find' },
      { editor: focused, mode: 'replace' },
    ]);
  });

  it('theCommands_doNothing_whenNoEditorHasFocus', () => {
    const installed: Installed = install(true, [editorWith(false)]);

    installed.commands.get(STUDIO_FIND_COMMAND)?.();

    expect(installed.found).toEqual([]);
  });
});

describe('installGoToCommands', () => {
  /**
   * What a fake Monaco instance was asked to do.
   */
  interface Installed {
    readonly rules: MonacoApi.editor.IKeybindingRule[];
    readonly commands: Map<string, () => void>;
    readonly opened: { editor: MonacoApi.editor.ICodeEditor; mode: GoToMode }[];
    bindings: readonly EditorKeybinding[];
  }

  /**
   * The key codes the fake instance names, as Monaco numbers them.
   */
  const KEYS: { CtrlCmd: number; Shift: number; Alt: number; WinCtrl: number } = {
    CtrlCmd: 2048,
    Shift: 1024,
    Alt: 512,
    WinCtrl: 256,
  };

  /**
   * Installs the go-to commands into a fake Monaco instance holding the given editors.
   * @param _isMac Whether to install as macOS (the chords no longer depend on it: #1036).
   * @param editors The editors the instance holds.
   * @returns Returns what the instance was asked to do.
   */
  function install(_isMac: boolean, editors: readonly MonacoApi.editor.ICodeEditor[]): Installed {
    const installed: Installed = { rules: [], commands: new Map(), opened: [], bindings: [] };
    const fake: typeof MonacoApi = {
      KeyMod: KEYS,
      KeyCode: { KeyG: 37, KeyO: 45 },
      editor: {
        getEditors: (): readonly MonacoApi.editor.ICodeEditor[] => editors,
        registerCommand: (id: string, handler: () => void): void =>
          void installed.commands.set(id, handler),
        addKeybindingRules: (rules: MonacoApi.editor.IKeybindingRule[]): void =>
          void installed.rules.push(...rules),
      },
    } as unknown as typeof MonacoApi;
    installed.bindings = installGoToCommands(
      fake,
      (editor: MonacoApi.editor.ICodeEditor, mode: GoToMode) =>
        installed.opened.push({ editor, mode }),
    );
    return installed;
  }

  /**
   * Builds a fake editor with the given focus.
   * @param textFocus Whether its text holds the keyboard.
   * @returns Returns the editor.
   */
  function editorWith(textFocus: boolean): MonacoApi.editor.ICodeEditor {
    return {
      hasTextFocus: (): boolean => textFocus,
      hasWidgetFocus: (): boolean => textFocus,
    } as unknown as MonacoApi.editor.ICodeEditor;
  }

  const when: string = `editorFocus && !${FIND_PASSTHROUGH_CONTEXT_KEY}`;

  it('removesEveryChordOfMonacosQuickOutlineGoToLineAndGoToOffset_onEveryPlatform', () => {
    for (const isMac of [true, false]) {
      const installed: Installed = install(isMac, []);

      const removals: MonacoApi.editor.IKeybindingRule[] = installed.rules.filter(
        (rule: MonacoApi.editor.IKeybindingRule): boolean => rule.command?.startsWith('-') === true,
      );
      expect(removals).toEqual([
        { keybinding: 0, command: '-editor.action.quickOutline' },
        { keybinding: 0, command: '-editor.action.gotoLine' },
        { keybinding: 0, command: '-editor.action.gotoOffset' },
      ]);
      expect(MONACO_GOTO_COMMANDS).toHaveLength(3);
    }
  });

  it('handsGoToSymbolAndGoToLine_toTheRegistry', () => {
    // #1036: ⌘⇧O and ⌃G (Ctrl+G elsewhere) come from the registry — see monaco-keybindings.spec.ts.
    const installed: Installed = install(true, []);

    expect(installed.bindings).toEqual([
      { id: 'editor.goToSymbol', command: STUDIO_GO_TO_SYMBOL_COMMAND, when },
      { id: 'editor.goToLine', command: STUDIO_GO_TO_LINE_COMMAND, when },
    ]);
    expect(KEYS.WinCtrl).toBe(256);
  });

  it('theCommands_handTheFocusedEditorOn_withTheirMode', () => {
    const idle: MonacoApi.editor.ICodeEditor = editorWith(false);
    const focused: MonacoApi.editor.ICodeEditor = editorWith(true);
    const installed: Installed = install(true, [idle, focused]);

    installed.commands.get(STUDIO_GO_TO_SYMBOL_COMMAND)?.();
    installed.commands.get(STUDIO_GO_TO_LINE_COMMAND)?.();

    expect(installed.opened).toEqual([
      { editor: focused, mode: 'symbol' },
      { editor: focused, mode: 'line' },
    ]);
  });

  it('theCommands_doNothing_whenNoEditorHasFocus', () => {
    const installed: Installed = install(false, [editorWith(false)]);

    installed.commands.get(STUDIO_GO_TO_LINE_COMMAND)?.();

    expect(installed.opened).toEqual([]);
  });

  describe('loading', () => {
    let scripts: HTMLScriptElement[];
    let monaco: Monaco;

    /**
     * Lets a load reach its script and adds the element to what the test can see.
     */
    async function nextTurn(): Promise<void> {
      await Promise.resolve();
      await Promise.resolve();
    }

    /**
     * Spies on where a document's loader scripts go, without letting them load.
     * @param target The document.
     */
    function capture(target: Document): void {
      vi.spyOn(target.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
        if (node instanceof (target.defaultView?.HTMLScriptElement ?? HTMLScriptElement)) {
          scripts.push(node);
        }
        return node;
      });
    }

    /**
     * Gets the newest loader script.
     * @returns Returns it.
     */
    function latestScript(): HTMLScriptElement {
      const script: HTMLScriptElement | undefined = scripts[scripts.length - 1];
      if (script === undefined) {
        throw new Error('No loader script was added');
      }
      return script;
    }

    /**
     * Fails the newest loader script as a missing file would.
     */
    function failScript(): void {
      latestScript().onerror?.(new Event('error'));
    }

    beforeEach((): void => {
      scripts = [];
      capture(document);
      monaco = TestBed.inject(Monaco);
    });

    afterEach((): void => {
      vi.restoreAllMocks();
      Reflect.deleteProperty(window, 'MonacoEnvironment');
      Reflect.deleteProperty(window, 'require');
    });

    it('ensureLoaded_calledTwiceWhileLoading_addsOneScript', async () => {
      const first: Promise<void> = monaco.ensureLoaded();
      const second: Promise<void> = monaco.ensureLoaded();
      await nextTurn();

      expect(scripts).toHaveLength(1);
      failScript();
      await expect(first).rejects.toThrow('Failed to load');
      await expect(second).rejects.toThrow('Failed to load');
    });

    it('ensureLoaded_afterAFailedLoad_triesAgain', async () => {
      const first: Promise<void> = monaco.ensureLoaded();
      await nextTurn();
      failScript();
      await expect(first).rejects.toThrow('Failed to load');

      const second: Promise<void> = monaco.ensureLoaded();
      await nextTurn();

      expect(scripts).toHaveLength(2);
      failScript();
      await expect(second).rejects.toThrow('Failed to load');
    });

    it('ensureLoaded_editorModulesFailToLoad_rejectsRatherThanHanging', async () => {
      const failure: Error = new Error('editor.main.js missing');
      const loader: ((
        modules: readonly string[],
        loaded: () => void,
        failed: (error: Error) => void,
      ) => void) & { config?: () => void } = (
        _modules: readonly string[],
        _loaded: () => void,
        failed: (error: Error) => void,
      ): void => {
        failed(failure);
      };
      loader.config = (): void => undefined;
      Object.defineProperty(window, 'require', { value: loader, configurable: true });

      const loading: Promise<void> = monaco.ensureLoaded();
      await nextTurn();
      latestScript().onload?.(new Event('load'));

      await expect(loading).rejects.toBe(failure);
    });

    it.each([
      ['json', 'vs/language/json/json.worker.js'],
      ['css', 'vs/language/css/css.worker.js'],
      ['scss', 'vs/language/css/css.worker.js'],
      ['less', 'vs/language/css/css.worker.js'],
      ['html', 'vs/language/html/html.worker.js'],
      ['handlebars', 'vs/language/html/html.worker.js'],
      ['razor', 'vs/language/html/html.worker.js'],
      ['typescript', 'vs/language/typescript/ts.worker.js'],
      ['javascript', 'vs/language/typescript/ts.worker.js'],
      ['anything-else', 'vs/editor/editor.worker.js'],
    ])('workerUrl_%s_is_%s', async (label: string, worker: string) => {
      const loading: Promise<void> = monaco.ensureLoaded();
      await nextTurn();

      expect(window.MonacoEnvironment?.getWorkerUrl?.('module', label)).toContain(worker);
      failScript();
      await expect(loading).rejects.toThrow();
    });

    it('ensureLoadedIn_aDocumentWithNoWindow_refuses', async () => {
      const detached: Document = document.implementation.createHTMLDocument('detached');

      await expect(monaco.ensureLoadedIn(detached)).rejects.toThrow('no window');
    });

    describe('in a child window', () => {
      let frame: HTMLIFrameElement;
      let child: Document;

      beforeEach((): void => {
        frame = document.body.appendChild(document.createElement('iframe'));
        const contents: Document | null = frame.contentDocument;
        if (contents === null) {
          throw new Error('The frame has no document');
        }
        child = contents;
        capture(child);
      });

      afterEach((): void => {
        frame.remove();
      });

      it('ensureLoadedIn_calledTwiceWhileLoading_addsOneScript', async () => {
        const first: Promise<unknown> = monaco.ensureLoadedIn(child);
        const second: Promise<unknown> = monaco.ensureLoadedIn(child);
        await nextTurn();

        expect(scripts).toHaveLength(1);
        failScript();
        await expect(first).rejects.toThrow('Failed to load');
        await expect(second).rejects.toThrow('Failed to load');
      });

      it('ensureLoadedIn_afterAFailedLoad_triesAgain', async () => {
        const first: Promise<unknown> = monaco.ensureLoadedIn(child);
        await nextTurn();
        failScript();
        await expect(first).rejects.toThrow('Failed to load');

        const second: Promise<unknown> = monaco.ensureLoadedIn(child);
        await nextTurn();

        expect(scripts).toHaveLength(2);
        failScript();
        await expect(second).rejects.toThrow('Failed to load');
      });
    });
  });
});
