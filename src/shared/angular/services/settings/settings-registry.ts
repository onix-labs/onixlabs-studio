import type { OllamaStart, OllamaStopOnQuit } from '@shared/api/startup-settings';
import type { PersonaReviewMode, LearningSchedule } from '@shared/api/persona-learning-protocol';
import type { Severity } from '@shared/api/log-channels';
import type { VcsPullMode, VcsSignCommits } from '@shared/api/version-control-protocol';
import { encodingLabel, TEXT_ENCODINGS, type TextEncoding } from '@shared/api/text-encodings';
import type { RunPresentation } from '@shared/api/studio';
import { DEFAULT_POLLING_INTERVAL } from '@shared/api/polling-folders';
import { SYSTEM_BROWSER } from '@shared/api/browsers';
import { DEVELOPMENT_HOSTS } from '@shared/api/network-locations';
import type { ApiClientCertificate, ApiFileUse } from '@shared/api/api-client-types';
import type {
  AgentPosture,
  AiConnection,
  AiRemoteControlPosture,
  ClaudeExecutableMode,
  StoredPermissionLevels,
  CodexExecutableMode,
} from '@shared/api/ai-types';
import { DEFAULT_CONNECTION_ID, SEED_CONNECTIONS } from '@shared/api/ai-types';
import type { LogLevelSetting } from '@shared/api/log-channels';
import type {
  ConfirmExternalLinks,
  CornerStyle,
  InterfaceLanguage,
  QuitWhenLastWindowCloses,
  WindowSizeOnLaunch,
} from '@shared/api/startup-settings';
import type {
  ApplicationMenuAppearance,
  ApplicationMenuMode,
  AcceptSuggestionWith,
  AutoCloseBrackets,
  AutoIndent,
  AutoSurround,
  BraceStyle,
  CompletionInsertMode,
  QuickSuggestions,
  ShowHoverCards,
  SnippetSuggestions,
  SuggestionSelection,
  WordBasedSuggestions,
  BracketPairGuides,
  ChangeMarginMode,
  EditorCursorStyle,
  FormatOnSave,
  DefaultFormatter,
  FoldingControls,
  FoldingProvider,
  IndentGuides,
  InlayHintsMode,
  MinimumDiagnosticSeverity,
  MultiCursorModifier,
  RenderWhitespace,
  UnusualLineTerminators,
  CurrentLineHighlightStyle,
  CursorBlinkingStyle,
  CursorSmoothCaretAnimation,
  DiffLayout,
  DocumentDiffSwitch,
  DocumentWellPlacement,
  FileExplorerExpandAll,
  GoToStyle,
  ImageAlignment,
  ImageSizing,
  LanguageOverrides,
  MutedNotifications,
  NotificationColour,
  NotificationStacking,
  MarginSize,
  PrintMargin,
  PrintOrientation,
  PrintPaperSize,
  RibbonAlignment,
  SelectAllScope,
  WorkspaceTexture,
} from './settings';
import {
  DEFAULT_FILE_NESTING_RULES,
  type FileNestingRule,
} from '@shared/angular/services/workspace/file-nesting';
import type { FileAssociation } from '@shared/angular/services/monaco/file-associations';
import {
  DEFAULT_DARK_SYNTAX_THEME,
  DEFAULT_LIGHT_SYNTAX_THEME,
  syntaxThemeOptions,
} from '@shared/angular/services/monaco/syntax-themes';
import type { SyntaxColourOverrides } from '@shared/angular/services/monaco/syntax-colour-overrides';
import { isSettingsOwned } from './settings-schema';
import type { ChoiceOption, SectionDef, SettingDef, SettingsOwnedDef } from './settings-schema';
import {
  DEFAULT_INTERFACE_ZOOM,
  INTERFACE_ZOOM_LEVELS,
  type InterfaceZoom,
} from '@shared/api/interface-zoom';
import { isLanguageChoiceOffered } from '@shared/angular/services/locale/language-choice';

/**
 * Maps a connection id to the model the user last selected for it, so switching connections restores
 * the prior model. A missing entry means "use the connection's default model".
 */
export type AiConnectionModels = Readonly<Record<string, string>>;

/**
 * How the Mission Control agent rail scrolls a clicked agent's column into view: the minimal scroll
 * that brings it fully on screen (`into-view`), or aligning its left edge to the start of the row so it
 * sits immediately after the panel (`absolute-left`), which leaves trailing space when the last agents
 * are selected.
 */
export type TileScrollMode = 'into-view' | 'absolute-left';

/**
 * When quitting Studio asks first: always, only while work is running (agents, runs, builds or
 * debugging), or never. Unsaved documents ask to be saved whatever this says.
 */
export type ConfirmBeforeQuitting = 'always' | 'when-working' | 'never';

/**
 * What closing a Studio window of its own does with its tabs (#1587): close them, asking about unsaved
 * work first, or move them to the first window.
 */
export type WhenAWindowCloses = 'close-tabs' | 'move-tabs';

/**
 * Whether the setup wizard opens after an update that brings something new to it, or never does
 * (it stays reachable from Help).
 */
export type RunSetupAfterUpdates = 'when-new' | 'never';

/**
 * Whether motion is reduced: following the operating system's preference, or on or off whatever it
 * says.
 */
export type ReduceMotion = 'system' | 'on' | 'off';

/**
 * How keyboard focus is drawn: the standard thin accent outline, or a thicker outline in the theme's
 * strongest colour on every control, including those that otherwise only recolour their border.
 */
export type FocusRing = 'standard' | 'high-visibility';

/**
 * Names how dates read in the commit history.
 */
export type HistoryDateFormat = 'relative' | 'absolute' | 'both';

/**
 * Names when an edited document saves itself: never, a moment after typing stops, or when the
 * editor loses focus.
 */
export type AutoSaveMode = 'off' | 'delay' | 'focus';

/**
 * Names what happens to an unedited document whose file changes on disk: it reloads without a word,
 * the user is asked, or the change is ignored. An edited document always asks.
 */
export type ReloadOnDiskChange = 'silent' | 'ask' | 'ignore';

/**
 * Names the line ending a new document starts with: LF, CRLF, or the system's own (CRLF on Windows,
 * LF elsewhere).
 */
export type DefaultEndOfLine = 'lf' | 'crlf' | 'system';

/**
 * Names the shape of a terminal's cursor.
 */
export type TerminalCursorStyle = 'block' | 'bar' | 'underline';

/**
 * Names the view a generated-code panel starts on: the compiler's static output, or the JIT's.
 */
export type GeneratedCodeView = 'static' | 'jit';

/**
 * Names when a workspace's language server starts: as the workspace opens (for the project kinds that
 * have one), or only once the first file it serves is opened.
 */
export type LspStartMode = 'open' | 'first-file';

/**
 * Names how a terminal draws: on the GPU (WebGL), where Graphics Acceleration allows, or with the
 * standard renderer.
 */
export type TerminalRenderer = 'gpu' | 'standard';

/**
 * Names what a right-click in a terminal does: open its menu, paste, or select the word under it.
 */
export type TerminalRightClick = 'menu' | 'paste' | 'select-word';

/**
 * Names how a link in a terminal opens: with ⌘ (Ctrl elsewhere) held, with a plain click, or not at
 * all.
 */
export type TerminalLinkOpening = 'modifier' | 'click' | 'off';

/**
 * Names what a terminal does when a program rings its bell.
 */
export type TerminalBell = 'none' | 'sound' | 'visual';

/**
 * Names when closing a terminal asks first: every time, only while a program runs in it, or never.
 */
export type TerminalConfirmClose = 'always' | 'running' | 'never';

/**
 * Names what happens to a terminal when its shell exits: it stays open with its output, it closes, or
 * it closes only when the shell exited cleanly (code 0).
 */
export type TerminalOnShellExit = 'keep' | 'close' | 'close-if-clean';

/**
 * Holds the Font Family value that follows Code › Appearance's font.
 */
export const TERMINAL_FONT_SAME_AS_CODE: string = 'same-as-code';

/**
 * Identifies what separates the folder names on an explorer row that Collapse Empty Folders has merged.
 */
export type CollapsedFolderSeparator = '/' | '.';

/**
 * Identifies how an explorer orders the entries of a folder.
 */
export type ExplorerSortOrder = 'folders-first' | 'files-first' | 'mixed';

/**
 * Identifies how the explorers show the files version control ignores (#1252): greyed out, or not at
 * all.
 */
export type ExplorerIgnoredFiles = 'greyed' | 'hidden';

/**
 * Identifies how an explorer's row opens its file: one click, or two.
 */
export type ExplorerOpenFilesWith = 'single' | 'double';

/**
 * Identifies what happens to edited files when a run or build starts.
 */
export type SaveBeforeRun = 'never' | 'ask' | 'always';

/**
 * Identifies what Run does while its configuration is already running.
 */
export type WhenConfigurationRunning = 'ask' | 'restart' | 'run-another';

/**
 * Identifies what a build does while another is running.
 */
export type WhenBuildRunning = 'ask' | 'restart' | 'queue';

/**
 * Identifies which terminal a run uses: the configuration's own, cleared or carrying on from the last
 * run, or a new one each time.
 */
export type RunTerminalChoice = 'reuse-clear' | 'reuse-keep' | 'new';

/**
 * Identifies when a run brings its terminal forward.
 */
export type RevealTerminalOnRun = 'always' | 'failure' | 'never';

/**
 * The languages Monaco formats itself (the TypeScript, JSON, CSS and HTML workers), which are the ones
 * Default Formatter chooses for: every other language has its language server's formatter or none.
 */
export const BUILT_IN_FORMATTER_LANGUAGES: ReadonlySet<string> = new Set<string>([
  'typescript',
  'javascript',
  'json',
  'css',
  'scss',
  'less',
  'html',
]);

/**
 * Names whether Studio asks first or acts on its own when a housekeeping setting comes due.
 */
export type AskOrAutomatic = 'ask' | 'automatic';

/**
 * Names the reasoning effort a new conversation starts at: the provider's own default, or a level.
 */
export type DefaultReasoningEffort = 'provider' | 'low' | 'medium' | 'high';

/**
 * Names the key that sends an agent message; the other two insert a new line.
 */
export type SendMessageWith = 'enter' | 'mod-enter' | 'shift-enter';

/**
 * Names what picking a quick response does in an empty composer (#1420): send it at once, or put it in
 * the composer to be edited first. With a draft already written it is always added to the draft.
 */
export type QuickResponseMode = 'send' | 'insert';

/**
 * How scroll bars are shown: slim bars that appear while an area is hovered or scrolled, or bars that
 * are always there.
 */
export type ScrollBars = 'auto-hide' | 'always';

/**
 * What happens to one kind of background notification (#1486): it pops up as a toast (and on the
 * desktop when it would), goes to the notification centre's history only, or is not recorded at all.
 */
export type NotificationChoice = 'popup' | 'history' | 'off';

/**
 * Defines how large an agent conversation's text renders: its transcript and its prompt.
 */
export type ConversationTextSize = 'small' | 'medium' | 'large';

/**
 * What the Database Explorer does with a query a select action (Select Top 1000 Rows, Match 25
 * Nodes) opens: leave it for the user to run, or run it straight away.
 */
export type DatabaseSelectAction = 'open' | 'open-and-run';

/**
 * Which rules the Database Explorer's results grid draws between its cells.
 */
export type DatabaseGridlines = 'none' | 'horizontal' | 'full';

/**
 * How strongly the Database Explorer's results grid draws its gridlines.
 */
export type DatabaseGridlineTone = 'light' | 'dark';

/**
 * Names how much larger than body text Markdown's headings are set.
 */
export type MarkdownHeadingScale = 'compact' | 'standard' | 'large';

/**
 * Names when a link in a Markdown document is underlined.
 */
export type MarkdownUnderlineLinks = 'hover' | 'always';

/**
 * Names the theme a Mermaid diagram is drawn in; automatic follows Studio's light or dark theme.
 */
export type MarkdownMermaidTheme = 'automatic' | 'neutral' | 'forest' | 'base';

/**
 * Names where an image pasted or dropped into a Markdown document goes: into the document itself,
 * beside its file, or into a folder beside its file.
 */
export type MarkdownPastedImageStorage = 'embed' | 'beside' | 'folder';

/**
 * Names how a path to a local image is written into a Markdown document.
 */
export type MarkdownInsertedImagePaths = 'relative' | 'absolute';

/**
 * Names what opens a link in a Markdown document: a click with the command modifier, a plain click,
 * or only the link's own tooltip.
 */
export type MarkdownOpenLinks = 'modifier' | 'click' | 'tooltip';

/**
 * Names how a raw HTML block in a Markdown document shows: rendered through the sanitiser, or as
 * text.
 */
export type MarkdownRenderHtmlBlocks = 'safe' | 'text';

/**
 * Names what a Markdown math block shows while the caret is elsewhere.
 */
export type MarkdownMathBlocks = 'preview' | 'source';

/**
 * Names how text on the clipboard is pasted into a Markdown document.
 */
export type MarkdownDefaultPaste = 'markdown' | 'plain' | 'code';

/**
 * Names how much of a rich clipboard's formatting a paste into a Markdown document keeps.
 */
export type MarkdownRichPaste = 'keep' | 'basic' | 'none';

/**
 * Names the editor a Markdown file opens in: the visual editor, or the code editor on its source.
 */
export type MarkdownOpenFilesIn = 'visual' | 'source';

/**
 * Names whether review asks for the comma before the last item of a list, flags it, or says nothing.
 */
export type MarkdownSerialComma = 'require' | 'forbid' | 'off';

/**
 * Names the pitch Markdown is read aloud in.
 */
export type ReadAloudPitch = 'low' | 'normal' | 'high';

/**
 * Names what is highlighted in the document as it is read aloud.
 */
export type ReadAlongHighlight = 'word' | 'sentence' | 'none';

/**
 * Names how large an image first shows.
 */
export type ImageZoomOnOpen = 'fit' | 'actual';

/**
 * Names what an image is shown against: a checkerboard that makes transparency visible, a plain light
 * or dark ground, or the theme's own background.
 */
export type ImageDefaultBackground = 'checker' | 'light' | 'dark' | 'theme';

/**
 * Names the size of the checkerboard behind an image.
 */
export type ImageCheckerboardSize = 'small' | 'medium' | 'large';

/**
 * Names how a scaled image is drawn.
 */
export type ImageSmoothing = 'automatic' | 'smooth' | 'sharp';

/**
 * Names what the mouse wheel does over an image.
 */
export type ImageMouseWheel = 'scroll' | 'zoom';

/**
 * Names what saving an edited image in a format that can't be written back does.
 */
export type ImageFallbackSaveFormat = 'png' | 'webp' | 'ask';

/**
 * Names where an image from a workspace opens.
 */
export type ImageOpenIn = 'workspace' | 'tab';

/**
 * Names how an SVG file opens.
 */
export type ImageOpenSvgAs = 'image' | 'code';

/**
 * Names the case hex is written in.
 */
export type BinaryHexCase = 'upper' | 'lower';

/**
 * Names how the binary editor's text column reads bytes.
 */
export type BinaryTextEncoding = 'ascii' | 'latin1' | 'utf8';

/**
 * Names how the binary editor writes a row's offset.
 */
export type BinaryAddressFormat = 'hex-split' | 'hex' | 'decimal';

/**
 * Names whether typing in the binary editor replaces bytes or adds them.
 */
export type BinaryTypingMode = 'overwrite' | 'insert';

/**
 * Names where an executable opens.
 */
export type BinaryJumpOnOpen = 'entry' | 'start';

/**
 * Names how the binary editor's Copy writes bytes.
 */
export type BinaryCopyFormat = 'hex' | '0x' | 'c-array' | 'base64' | 'text';

/**
 * Names the byte order the Inspector starts with.
 */
export type BinaryInspectorEndian = 'little' | 'big';

/**
 * Names whether the Inspector starts with signed or unsigned integers.
 */
export type BinaryInspectorSign = 'signed' | 'unsigned';

/**
 * Names what a double-click in the binary editor selects.
 */
export type BinaryDoubleClick = 'instruction' | 'byte';

/**
 * Names whose certificates the API Explorer accepts without verifying them.
 */
export type ApiAcceptSelfSigned = 'never' | 'localhost' | 'always';

/**
 * Names how the API Explorer's requests reach their servers.
 */
export type ApiProxyMode = 'none' | 'system' | 'custom';

/**
 * What the Database Explorer does when a statement in a script fails.
 */
export type DatabaseOnError = 'stop' | 'continue';

/**
 * How the Database Explorer's queries are committed.
 */
export type DatabaseTransactions = 'autocommit' | 'manual';

/**
 * How the Database Explorer's results grid shows numbers, dates and times.
 */
export type DatabaseValueFormat = 'as-sent' | 'local';

/**
 * How the Database Explorer's results grid sizes its columns to begin with.
 */
export type DatabaseColumnSizing = 'view' | 'data';

/**
 * Where the Database Explorer keeps a remembered password.
 */
export type DatabaseSecretStorage = 'keychain' | 'passphrase';

/**
 * What separates the fields of a Database Explorer CSV export.
 */
export type DatabaseCsvDelimiter = 'comma' | 'semicolon' | 'tab';

/**
 * What a NULL is written as in a Database Explorer CSV export.
 */
export type DatabaseCsvNull = 'empty' | 'text';

/**
 * How the Database Explorer shows a result.
 */
export type DatabaseResultView = 'table' | 'graph' | 'raw';

/**
 * Where Studio finds the container engine: by discovery, or at an address the user gives.
 */
export type ContainerEngineAddressMode = 'automatic' | 'custom';

/**
 * The shell Open Shell starts in a container.
 */
export type ContainerShell = 'automatic' | 'bash' | 'sh' | 'zsh' | 'ash' | 'custom';

/**
 * What running a container does about an image that is not on the machine.
 */
export type PullMissingImages = 'ask' | 'automatic' | 'never';

/**
 * Maps every setting key to the type of value it holds. This is the type-safe contract consumers read
 * through {@link import('./settings').Settings.get}; the runtime {@link SETTINGS_REGISTRY} is checked
 * against these keys, so a registry entry whose key is not declared here is a compile error.
 *
 * Adding a setting is two co-located edits: one entry in the registry and one line here.
 */
export interface SettingsValues {
  readonly 'appearance.ribbonAlignment': RibbonAlignment;
  readonly 'appearance.workspaceTexture': WorkspaceTexture;

  readonly 'application.menuMode': ApplicationMenuMode;
  readonly 'application.menuAppearance': ApplicationMenuAppearance;
  readonly 'application.showWindowLock': boolean;
  readonly 'application.cornerStyle': CornerStyle;
  readonly 'application.language': InterfaceLanguage;
  readonly 'application.windowSizeOnLaunch': WindowSizeOnLaunch;
  readonly 'application.restoreFullScreen': boolean;
  readonly 'application.tabWindows': boolean;
  readonly 'application.whenAWindowCloses': WhenAWindowCloses;
  readonly 'application.quitWhenLastWindowCloses': QuitWhenLastWindowCloses;
  readonly 'application.confirmBeforeQuitting': ConfirmBeforeQuitting;
  readonly 'application.runSetupAfterUpdates': RunSetupAfterUpdates;
  readonly 'application.spellChecking': boolean;
  readonly 'application.spellCheckingLanguages': readonly string[];
  readonly 'spelling.personalDictionary': readonly string[];

  readonly 'accessibility.interfaceZoom': InterfaceZoom;
  readonly 'accessibility.focusRing': FocusRing;
  readonly 'accessibility.showTooltips': boolean;
  readonly 'accessibility.tooltipDelay': number;
  readonly 'accessibility.reduceMotion': ReduceMotion;
  readonly 'accessibility.scrollBars': ScrollBars;
  readonly 'accessibility.colourBlindSafe': boolean;

  readonly 'notifications.toastDuration': number;
  readonly 'notifications.agentRequestToasts': boolean;
  readonly 'notifications.desktop': boolean;
  readonly 'notifications.stacking': NotificationStacking;
  readonly 'notifications.colour': NotificationColour;
  readonly 'notifications.whenMuted': MutedNotifications;
  readonly 'privacy.confirmExternalLinks': ConfirmExternalLinks;
  readonly 'browser.browser': string;
  readonly 'browser.customPath': string;
  readonly 'notifications.maxToasts': number;
  readonly 'notifications.rememberMute': boolean;
  readonly 'notifications.errorsStay': boolean;
  readonly 'notifications.desktopErrors': boolean;
  readonly 'notifications.types': Readonly<Record<string, NotificationChoice>>;

  readonly 'printing.paperSize': PrintPaperSize;
  readonly 'printing.orientation': PrintOrientation;
  readonly 'printing.backgroundColours': boolean;
  readonly 'printing.syntaxColours': boolean;
  readonly 'printing.lineNumbers': boolean;
  readonly 'printing.fontSize': number;
  readonly 'printing.headerAndFooter': boolean;
  readonly 'printing.openPdfAfterExport': boolean;

  readonly 'workspaces.fileExplorerExpandAll': FileExplorerExpandAll;
  readonly 'workspaces.documentDiffSwitch': DocumentDiffSwitch;
  readonly 'workspaces.documentWellPlacement': DocumentWellPlacement;
  readonly 'workspaces.addStudioUserFileToGitignore': boolean;
  readonly 'workspaces.showErrorSquiggles': boolean;
  readonly 'workspaces.ignoredFiles': ExplorerIgnoredFiles;
  readonly 'workspaces.sortOrder': ExplorerSortOrder;
  readonly 'workspaces.collapsedFolderSeparator': CollapsedFolderSeparator;
  readonly 'workspaces.showFilePreview': boolean;
  readonly 'workspaces.openFilesWith': ExplorerOpenFilesWith;
  readonly 'workspaces.fileNesting': readonly FileNestingRule[];
  readonly 'workspaces.confirmBeforeDeleting': boolean;
  readonly 'workspaces.moveToTrash': boolean;
  readonly 'workspaces.projectScanDepth': number;
  readonly 'workspaces.pollingFolders': readonly string[];
  readonly 'workspaces.pollingInterval': number;
  readonly 'workspaces.searchMaximumResults': number;
  readonly 'workspaces.searchTimeout': number;
  readonly 'workspaces.searchMaximumFileSize': number;
  readonly 'workspaces.followSymbolicLinks': boolean;
  readonly 'workspaces.problemsShown': number;
  readonly 'workspaces.showDebugPanelsOnStart': boolean;
  readonly 'workspaces.askWhereToCreate': boolean;
  readonly 'workspaces.sendFirstMessageAutomatically': boolean;
  readonly 'workspaces.planBeforeBuilding': boolean;
  readonly 'workspaces.saveBeforeRun': SaveBeforeRun;
  readonly 'workspaces.whenConfigurationRunning': WhenConfigurationRunning;
  readonly 'workspaces.whenBuildRunning': WhenBuildRunning;
  readonly 'workspaces.runTerminal': RunTerminalChoice;
  readonly 'workspaces.revealTerminalOnRun': RevealTerminalOnRun;
  readonly 'workspaces.newConfigurationsShowOutputIn': RunPresentation;
  readonly 'workspaces.stopGracePeriod': number;
  readonly 'workspaces.revealDebugOutputOnStart': boolean;
  readonly 'workspaces.outputScrollbackLines': number;

  readonly 'textEditor.global.showLineNumbers': boolean;
  readonly 'textEditor.global.showMinimap': boolean;
  readonly 'textEditor.global.currentLineHighlight': CurrentLineHighlightStyle;
  readonly 'textEditor.global.colorBrackets': boolean;
  readonly 'textEditor.global.accentSelection': boolean;
  readonly 'textEditor.syntaxColours.light': string;
  readonly 'textEditor.syntaxColours.dark': string;
  readonly 'textEditor.syntaxColours.languages': SyntaxColourOverrides;
  readonly 'textEditor.global.wordWrap': boolean;
  readonly 'textEditor.global.stickyScroll': boolean;
  readonly 'textEditor.global.formatOnType': boolean;
  readonly 'textEditor.global.cursorBlinking': CursorBlinkingStyle;
  readonly 'textEditor.global.cursorSmoothCaretAnimation': CursorSmoothCaretAnimation;
  readonly 'textEditor.global.insertSpaces': boolean;
  readonly 'textEditor.global.tabSize': number;
  readonly 'textEditor.global.fontFamily': string;
  readonly 'textEditor.global.fontSize': number;
  readonly 'textEditor.global.lineHeight': number;
  readonly 'textEditor.global.braceStyle': BraceStyle;
  readonly 'textEditor.global.detectIndentation': boolean;
  readonly 'textEditor.global.formatOnSave': FormatOnSave;
  readonly 'textEditor.global.organiseImportsOnSave': boolean;
  readonly 'textEditor.global.trimTrailingWhitespace': boolean;
  readonly 'textEditor.global.insertFinalNewline': boolean;
  readonly 'textEditor.global.trimFinalNewlines': boolean;
  readonly 'textEditor.global.addByteOrderMark': boolean;
  readonly 'textEditor.global.formatOnPaste': boolean;
  readonly 'textEditor.honourEditorConfig': boolean;
  readonly 'textEditor.global.renderWhitespace': RenderWhitespace;
  readonly 'textEditor.global.rulers': string;
  readonly 'textEditor.global.indentGuides': IndentGuides;
  readonly 'textEditor.global.bracketPairGuides': BracketPairGuides;
  readonly 'textEditor.global.matchBrackets': boolean;
  readonly 'textEditor.global.fontLigatures': boolean;
  readonly 'textEditor.global.cursorStyle': EditorCursorStyle;
  readonly 'textEditor.global.cursorWidth': number;
  readonly 'textEditor.global.smoothScrolling': boolean;
  readonly 'textEditor.global.scrollBeyondLastLine': boolean;
  readonly 'textEditor.global.foldingControls': FoldingControls;
  readonly 'textEditor.global.foldingProvider': FoldingProvider;
  readonly 'textEditor.global.defaultFormatter': DefaultFormatter;
  readonly 'textEditor.global.changeMargin': ChangeMarginMode;
  readonly 'textEditor.global.inlayHints': InlayHintsMode;
  readonly 'textEditor.global.codeLens': boolean;
  readonly 'textEditor.global.codeLensReferences': boolean;
  readonly 'textEditor.global.codeLensImplementations': boolean;
  readonly 'textEditor.global.codeLensTests': boolean;
  readonly 'textEditor.global.codeLensOther': boolean;
  readonly 'textEditor.global.semanticHighlighting': boolean;
  readonly 'textEditor.global.highlightOccurrences': boolean;
  readonly 'textEditor.global.selectionHighlight': boolean;
  readonly 'textEditor.global.colourSwatches': boolean;
  readonly 'textEditor.global.minimumDiagnosticSeverity': MinimumDiagnosticSeverity;
  readonly 'textEditor.global.mouseWheelZoom': boolean;
  readonly 'textEditor.zoom': number;
  readonly 'textEditor.global.hoverDelay': number;
  readonly 'textEditor.global.showHoverCards': ShowHoverCards;
  readonly 'textEditor.global.quickSuggestions': QuickSuggestions;
  readonly 'textEditor.global.quickSuggestionsDelay': number;
  readonly 'textEditor.global.suggestOnTriggerCharacters': boolean;
  readonly 'textEditor.global.acceptSuggestionWith': AcceptSuggestionWith;
  readonly 'textEditor.global.acceptOnCommitCharacter': boolean;
  readonly 'textEditor.global.wordBasedSuggestions': WordBasedSuggestions;
  readonly 'textEditor.global.snippetSuggestions': SnippetSuggestions;
  readonly 'textEditor.global.suggestionSelection': SuggestionSelection;
  readonly 'textEditor.global.completionInsertMode': CompletionInsertMode;
  readonly 'textEditor.global.suggestionListSize': number;
  readonly 'textEditor.global.autoCloseBrackets': AutoCloseBrackets;
  readonly 'textEditor.global.autoSurround': AutoSurround;
  readonly 'textEditor.global.autoIndent': AutoIndent;
  readonly 'textEditor.global.linkedEditing': boolean;
  readonly 'textEditor.global.docCommentAutoInsert': boolean;
  readonly 'textEditor.global.multiCursorModifier': MultiCursorModifier;
  readonly 'textEditor.global.quickFixIndicator': boolean;
  readonly 'textEditor.global.quickFixIndicatorDelay': number;
  readonly 'textEditor.global.unusualLineTerminators': UnusualLineTerminators;
  readonly 'textEditor.global.parameterHints': boolean;
  readonly 'textEditor.goToStyle': GoToStyle;
  readonly 'textEditor.goToSymbolMatching': 'contains' | 'fuzzy';
  readonly 'textEditor.seedFindFrom': 'selection' | 'selection-or-word';
  readonly 'textEditor.confirmMultiFileRename': boolean;
  readonly 'textEditor.saveAfterRename': boolean;
  readonly 'textEditor.diffLayout': DiffLayout;
  readonly 'textEditor.diffIgnoreWhitespace': boolean;
  readonly 'textEditor.diffCollapseUnchanged': boolean;
  readonly 'textEditor.autoSave': AutoSaveMode;
  readonly 'textEditor.reloadOnDiskChange': ReloadOnDiskChange;
  readonly 'textEditor.largeFileSizeMb': number;
  readonly 'textEditor.largeFileLineThreshold': number;
  readonly 'textEditor.defaultLanguage': string;
  readonly 'textEditor.fileAssociations': readonly FileAssociation[];
  readonly 'textEditor.defaultEol': DefaultEndOfLine;
  readonly 'textEditor.defaultEncoding': TextEncoding;
  readonly 'textEditor.autoDetectEncoding': boolean;
  readonly 'textEditor.generatedCodeView': GeneratedCodeView;
  readonly 'lsp.restartTries': number;
  readonly 'lsp.idleStopMinutes': number;
  readonly 'lsp.startMode': LspStartMode;
  readonly 'textEditor.languageOverrides': LanguageOverrides;
  readonly 'textEditor.printMargin': PrintMargin;

  readonly 'markdownEditor.fontFamily': string;
  readonly 'markdownEditor.monospaceFontFamily': string;
  readonly 'markdownEditor.fontSize': number;
  readonly 'markdownEditor.marginSize': MarginSize;
  readonly 'markdownEditor.imageSizing': ImageSizing;
  readonly 'markdownEditor.imageAlignment': ImageAlignment;
  readonly 'markdownEditor.selectAllScope': SelectAllScope;
  readonly 'markdownEditor.printMargin': PrintMargin;
  readonly 'markdownEditor.paragraphLineHeight': number;
  readonly 'markdownEditor.headingScale': MarkdownHeadingScale;
  readonly 'markdownEditor.underlineLinks': MarkdownUnderlineLinks;
  readonly 'markdownEditor.maxImageWidth': number;
  readonly 'markdownEditor.cursorBlinking': CursorBlinkingStyle;
  readonly 'markdownEditor.codeBlockLineNumbers': boolean;
  readonly 'markdownEditor.mermaidTheme': MarkdownMermaidTheme;
  readonly 'markdownEditor.mermaidBodyFont': boolean;
  readonly 'markdownEditor.pastedImageStorage': MarkdownPastedImageStorage;
  readonly 'markdownEditor.pastedImageFolder': string;
  readonly 'markdownEditor.insertedImagePaths': MarkdownInsertedImagePaths;
  readonly 'markdownEditor.openLinks': MarkdownOpenLinks;
  readonly 'markdownEditor.renderHtmlBlocks': MarkdownRenderHtmlBlocks;
  readonly 'markdownEditor.convertEmoji': boolean;
  readonly 'markdownEditor.convertAlerts': boolean;
  readonly 'markdownEditor.subSuperscriptShortcuts': boolean;
  readonly 'markdownEditor.colourSwatches': boolean;
  readonly 'markdownEditor.floatingToolbar': boolean;
  readonly 'markdownEditor.blockHandles': boolean;
  readonly 'markdownEditor.slashMenu': boolean;
  readonly 'markdownEditor.mathBlocks': MarkdownMathBlocks;
  readonly 'markdownEditor.smartPunctuation': boolean;
  readonly 'markdownEditor.undoHistory': number;
  readonly 'markdownEditor.defaultPaste': MarkdownDefaultPaste;
  readonly 'markdownEditor.richPaste': MarkdownRichPaste;
  readonly 'markdownEditor.openFilesIn': MarkdownOpenFilesIn;
  readonly 'markdownEditor.outlineDepth': number;
  readonly 'markdownEditor.checkSpelling': boolean;
  readonly 'markdownEditor.reviewRepeatedWord': boolean;
  readonly 'markdownEditor.reviewPassiveVoice': boolean;
  readonly 'markdownEditor.reviewArticleAgreement': boolean;
  readonly 'markdownEditor.reviewWeakIntensifier': boolean;
  readonly 'markdownEditor.reviewSerialComma': MarkdownSerialComma;
  readonly 'markdownEditor.readAloudVoice': string;
  readonly 'markdownEditor.enhancedVoicesOnly': boolean;
  readonly 'markdownEditor.readAloudSpeed': number;
  readonly 'markdownEditor.readAloudPitch': ReadAloudPitch;
  readonly 'markdownEditor.readAloudVolume': number;
  readonly 'markdownEditor.readAlongHighlight': ReadAlongHighlight;
  readonly 'markdownEditor.followSpokenWord': boolean;
  readonly 'markdownEditor.readingSpeed': number;

  readonly 'imageViewer.zoomOnOpen': ImageZoomOnOpen;
  readonly 'imageViewer.enlargeSmallImages': boolean;
  readonly 'imageViewer.defaultBackground': ImageDefaultBackground;
  readonly 'imageViewer.checkerboardSize': ImageCheckerboardSize;
  readonly 'imageViewer.smoothing': ImageSmoothing;
  readonly 'imageViewer.mouseWheel': ImageMouseWheel;
  readonly 'imageViewer.undoHistory': number;
  readonly 'imageViewer.saveQuality': number;
  readonly 'imageViewer.fallbackSaveFormat': ImageFallbackSaveFormat;
  readonly 'imageViewer.openIn': ImageOpenIn;
  readonly 'imageViewer.openSvgAs': ImageOpenSvgAs;

  readonly 'binaryEditor.bytesPerRow': number;
  readonly 'binaryEditor.byteGrouping': number;
  readonly 'binaryEditor.hexCase': BinaryHexCase;
  readonly 'binaryEditor.showTextColumn': boolean;
  readonly 'binaryEditor.textEncoding': BinaryTextEncoding;
  readonly 'binaryEditor.addressFormat': BinaryAddressFormat;
  readonly 'binaryEditor.typingMode': BinaryTypingMode;
  readonly 'binaryEditor.openReadOnly': boolean;
  readonly 'binaryEditor.jumpOnOpen': BinaryJumpOnOpen;
  readonly 'binaryEditor.copyFormat': BinaryCopyFormat;
  readonly 'binaryEditor.inspectorEndian': BinaryInspectorEndian;
  readonly 'binaryEditor.inspectorSign': BinaryInspectorSign;
  readonly 'binaryEditor.doubleClickSelects': BinaryDoubleClick;
  readonly 'binaryEditor.loadSymbolFiles': boolean;
  readonly 'binaryEditor.decodeLimit': number;

  readonly 'apiExplorer.requestTimeoutSeconds': number;
  readonly 'apiExplorer.followRedirects': boolean;
  readonly 'apiExplorer.maxRedirects': number;
  readonly 'apiExplorer.allowHttp2': boolean;
  readonly 'apiExplorer.maxResponseMib': number;
  readonly 'apiExplorer.acceptSelfSigned': ApiAcceptSelfSigned;
  readonly 'apiExplorer.proxyMode': ApiProxyMode;
  readonly 'apiExplorer.proxyAddress': string;
  readonly 'apiExplorer.proxyBypass': string;
  readonly 'apiExplorer.proxyUsername': string;
  readonly 'apiExplorer.historySize': number;
  readonly 'apiExplorer.keepHistory': boolean;
  readonly 'apiExplorer.prettyPrintJson': boolean;
  readonly 'apiExplorer.wrapResponseBody': boolean;
  readonly 'apiExplorer.confirmDelete': boolean;
  readonly 'apiExplorer.sampleContent': boolean;
  readonly 'apiExplorer.clientCertificates': readonly ApiClientCertificate[];
  readonly 'apiExplorer.caCertificates': readonly string[];
  readonly 'apiExplorer.approvedCertificateFiles': readonly ApiFileUse[];

  readonly 'plugins.notifyUpdates': boolean;
  readonly 'plugins.showUnsupported': boolean;
  readonly 'plugins.suggestPlugins': boolean;
  readonly 'plugins.dismissedSuggestions': readonly string[];
  readonly 'terminal.defaultShell': string;
  readonly 'terminal.fontFamily': string;
  readonly 'terminal.fontSize': number;
  readonly 'terminal.scrollback': number;
  readonly 'terminal.cursorStyle': TerminalCursorStyle;
  readonly 'terminal.cursorBlink': boolean;
  readonly 'terminal.renderer': TerminalRenderer;
  readonly 'terminal.optionAsMeta': boolean;
  readonly 'terminal.copyOnSelect': boolean;
  readonly 'terminal.rightClick': TerminalRightClick;
  readonly 'terminal.warnMultiLinePaste': boolean;
  readonly 'terminal.linkOpening': TerminalLinkOpening;
  readonly 'terminal.bell': TerminalBell;
  readonly 'terminal.shellArguments': string;
  readonly 'terminal.loginShell': boolean;
  readonly 'terminal.confirmClose': TerminalConfirmClose;
  readonly 'terminal.onShellExit': TerminalOnShellExit;

  readonly 'keyboard.overrides': Readonly<Record<string, string>>;

  readonly 'ai.connections': readonly AiConnection[];
  readonly 'ai.activeConnectionId': string;
  readonly 'ai.connectionModels': AiConnectionModels;
  readonly 'ai.connectionsFormat': number;
  readonly 'ai.autoScroll': boolean;
  readonly 'ai.conversationTextSize': ConversationTextSize;
  readonly 'ai.reportBackgroundTasks': boolean;
  readonly 'ai.permissionPosture': AgentPosture;
  readonly 'ai.remoteControlPosture': AiRemoteControlPosture;
  readonly 'ai.permissionLevels': StoredPermissionLevels;
  readonly 'ai.deniedTools': readonly string[];
  readonly 'ai.blockHostCommandLine': boolean;
  readonly 'ai.requireOsSandbox': boolean;
  readonly 'ai.autoAllowSandboxedShell': boolean;
  readonly 'ai.allowedWritePaths': readonly string[];
  readonly 'ai.deniedWritePaths': readonly string[];
  readonly 'ai.allowedNetworkLocations': readonly string[];
  readonly 'ai.developmentHosts': readonly string[];
  readonly 'ai.deniedNetworkLocations': readonly string[];
  readonly 'ai.excludedCommands': readonly string[];
  readonly 'ai.tokenCap': number;
  readonly 'ai.runTimeoutMinutes': number;
  readonly 'ai.agentSessionLifetime': number;
  readonly 'ai.agentShell': string;
  readonly 'ai.maxLiveSessions': number;
  readonly 'ai.defaultReasoningEffort': DefaultReasoningEffort;
  readonly 'ai.maxStepsPerTurn': number;
  readonly 'versionControl.autoFetchMinutes': number;
  readonly 'versionControl.fetchOnLoad': boolean;
  readonly 'versionControl.defaultRemote': string;
  readonly 'versionControl.pruneOnFetch': boolean;
  readonly 'versionControl.pullMode': VcsPullMode;
  readonly 'versionControl.setUpstreamOnPush': AskOrAutomatic;
  readonly 'versionControl.networkTimeoutMinutes': number;
  readonly 'versionControl.signCommits': VcsSignCommits;
  readonly 'versionControl.signOff': boolean;
  readonly 'versionControl.runCommitHooks': boolean;
  readonly 'versionControl.stashIncludesUntracked': boolean;
  readonly 'versionControl.defaultBranchName': string;
  readonly 'versionControl.includeUntrackedInCommit': boolean;
  readonly 'versionControl.checkOutNewBranch': boolean;
  readonly 'versionControl.historyDateFormat': HistoryDateFormat;
  readonly 'versionControl.historyPageSize': number;
  readonly 'versionControl.hostingRefreshSeconds': number;
  readonly 'versionControl.hostingListSize': number;
  readonly 'versionControl.ciRunsScope': 'branch' | 'all';
  readonly 'versionControl.pullRequestAndIssueStates': 'open' | 'all';
  readonly 'versionControl.askWhereToClone': boolean;
  readonly 'versionControl.cloneProtocol': 'https' | 'ssh';
  readonly 'versionControl.cloneSubmodules': boolean;
  readonly 'versionControl.shallowClone': 'full' | 'latest';
  readonly 'ai.autoCompactThreshold': number;
  readonly 'ai.autoCompactMode': AskOrAutomatic;
  readonly 'ai.deleteConversationsAfterDays': number;
  readonly 'ai.deleteConversationsMode': AskOrAutomatic;
  readonly 'ai.sendMessageWith': SendMessageWith;
  readonly 'ai.quickResponseMode': QuickResponseMode;
  readonly 'ai.maxImagesPerMessage': number;
  readonly 'ai.maxImageSizeMb': number;
  readonly 'ai.expandToolCalls': boolean;
  readonly 'ai.expandThinking': boolean;
  readonly 'ai.confirmDeleteConversations': boolean;
  readonly 'ai.claudeExecutable': ClaudeExecutableMode;
  readonly 'ai.claudeExecutablePath': string;
  readonly 'ai.codexExecutable': CodexExecutableMode;
  readonly 'ai.codexExecutablePath': string;

  readonly 'missionControl.tileScrollMode': TileScrollMode;

  readonly 'systemMonitor.refreshRate': number;
  readonly 'systemMonitor.logLevel': LogLevelSetting;
  readonly 'systemMonitor.graphHistoryMinutes': number;
  readonly 'systemMonitor.gpuMonitoring': boolean;
  readonly 'systemMonitor.statusChips': boolean;
  readonly 'systemMonitor.defaultSeverities': readonly Severity[];
  readonly 'systemMonitor.liveLogRecords': number;
  readonly 'systemMonitor.logFileSizeMb': number;
  readonly 'systemMonitor.logRotatedCopies': number;
  readonly 'systemMonitor.keepSessionLogsDays': number;

  readonly 'databaseExplorer.selectAction': DatabaseSelectAction;
  readonly 'databaseExplorer.gridlines': DatabaseGridlines;
  readonly 'databaseExplorer.gridlineTone': DatabaseGridlineTone;
  readonly 'aiManager.ollamaAddress': string;
  readonly 'aiManager.modelsFolder': string;
  readonly 'aiManager.runtimeFolder': string;
  readonly 'aiManager.stopRuntimeOnQuit': OllamaStopOnQuit;
  readonly 'aiManager.startRuntime': OllamaStart;
  readonly 'aiManager.keepModelsLoadedMinutes': number;
  readonly 'aiManager.searchHuggingFace': boolean;
  readonly 'aiManager.resultsPerSource': number;
  readonly 'aiManager.skillLibraryFolder': string;
  readonly 'aiManager.lastSection': string;
  readonly 'persona.learningConnectionId': string;
  readonly 'persona.learningModel': string;
  readonly 'persona.learningPaused': boolean;
  readonly 'persona.learningSchedule': LearningSchedule;
  readonly 'persona.learningIdleMinutes': number;
  readonly 'persona.review': PersonaReviewMode;
  readonly 'containers.engine': string;
  readonly 'containers.engineAddressMode': ContainerEngineAddressMode;
  readonly 'containers.engineAddress': string;
  readonly 'containers.shell': ContainerShell;
  readonly 'containers.shellCustom': string;
  readonly 'containers.logLines': number;
  readonly 'containers.logRefreshSeconds': number;
  readonly 'containers.logTimestamps': boolean;
  readonly 'containers.confirmRemoval': boolean;
  readonly 'containers.removeAnonymousVolumes': boolean;
  readonly 'containers.pullMissing': PullMissingImages;
  readonly 'containers.runningOnly': boolean;
  readonly 'databaseExplorer.matchCount': number;
  readonly 'databaseExplorer.queryTimeoutSeconds': number;
  readonly 'databaseExplorer.confirmDestructive': boolean;
  readonly 'databaseExplorer.onError': DatabaseOnError;
  readonly 'databaseExplorer.transactions': DatabaseTransactions;
  readonly 'databaseExplorer.schemaCompletions': boolean;
  readonly 'databaseExplorer.maxRows': number;
  readonly 'databaseExplorer.pageSize': number;
  readonly 'databaseExplorer.nullText': string;
  readonly 'databaseExplorer.valueFormat': DatabaseValueFormat;
  readonly 'databaseExplorer.columnSizing': DatabaseColumnSizing;
  readonly 'databaseExplorer.graphMaxNodes': number;
  readonly 'databaseExplorer.rememberPasswords': boolean;
  readonly 'databaseExplorer.secretStorage': DatabaseSecretStorage;
  readonly 'databaseExplorer.connectionTimeoutSeconds': number;
  readonly 'databaseExplorer.showSystemObjects': boolean;
  readonly 'databaseExplorer.disconnectIdleMinutes': number;
  readonly 'databaseExplorer.openFirstQuery': boolean;
  readonly 'databaseExplorer.csvDelimiter': DatabaseCsvDelimiter;
  readonly 'databaseExplorer.csvHeaderRow': boolean;
  readonly 'databaseExplorer.csvByteOrderMark': boolean;
  readonly 'databaseExplorer.csvFormulaGuard': boolean;
  readonly 'databaseExplorer.csvNull': DatabaseCsvNull;
  readonly 'databaseExplorer.lastEngine': string;
  readonly 'databaseExplorer.resultViews': Readonly<Record<string, DatabaseResultView>>;
  readonly 'databaseExplorer.graphCaptions': Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
}

/**
 * Identifies any setting by its stable key.
 */
export type SettingsKey = keyof SettingsValues;

/**
 * Holds the settings registry: the single source of truth for every Settings-service-owned setting,
 * its defaults, and how it is rendered. Adding a scalar setting is one entry here plus its line in
 * {@link SettingsValues}.
 */
/**
 * Holds how the platform's command modifier is written in an option label: ⌘ on macOS, Ctrl elsewhere.
 */
const MOD_LABEL: string =
  typeof window !== 'undefined' && window.host?.platform === 'darwin' ? '⌘' : 'Ctrl+';

/**
 * Holds how a click with the command modifier is written in an option label: ⌘-click on macOS,
 * Ctrl-click elsewhere.
 */
const MODIFIER_CLICK: string =
  typeof window !== 'undefined' && window.host?.platform === 'darwin' ? '⌘-click' : 'Ctrl-click';

/**
 * Holds the Language setting's choices. Each language is named in itself, as language pickers do, so
 * someone who cannot read the current language can still find their own. The test language is only
 * offered in a development build.
 */
const LANGUAGE_OPTIONS: readonly ChoiceOption[] = [
  {
    value: 'system',
    label: $localize`:Language setting choice that follows the operating system:Match the System`,
  },
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'Français' },
  { value: 'es', label: 'Español' },
  { value: 'de', label: 'Deutsch' },
  { value: 'zh-Hans', label: '简体中文' },
  { value: 'zh-Hant', label: '繁體中文' },
  { value: 'ar', label: 'العربية' },
  { value: 'ja', label: '日本語' },
  { value: 'he', label: 'עברית' },
  { value: 'pt-BR', label: 'Português do Brasil' },
  { value: 'ko', label: '한국어' },
  ...(typeof window !== 'undefined' && window.host?.packaged === true
    ? []
    : [{ value: 'pseudo', label: 'Pseudo (testing)' }]),
];

/**
 * Holds whether the Language setting is offered in this build. A packaged build holds the interface
 * in English until the whole of it is translated (see `language-choice.ts`).
 */
const LANGUAGE_CHOICE_OFFERED: boolean = isLanguageChoiceOffered(
  typeof window !== 'undefined' && window.host?.packaged === true,
);

export const SETTINGS_REGISTRY: readonly SectionDef[] = [
  {
    id: 'application',
    label: $localize`:Settings section title:Application`,
    settings: [
      {
        key: 'application.language',
        since: '2026.1.0-beta.12',
        title: $localize`:Setting title:Language`,
        description: $localize`:Setting description:The language Studio's interface is shown in. Match the System uses the first of your system's preferred languages that Studio speaks, and English when it speaks none of them. Changing it restarts Studio.`,
        control: { kind: 'select', options: LANGUAGE_OPTIONS },
        default: 'system',
        requiresRestart: true,
        // Where the choice isn't offered, the setting applies on no platform, so neither Settings nor
        // its search shows it, while its key and default stay registered for the startup mirror.
        ...(LANGUAGE_CHOICE_OFFERED ? {} : { platforms: [] }),
      },
      {
        key: 'display.graphicsAcceleration',
        owner: 'display',
        // Collapsed out of three separate switches in this release, so an upgrading user has never
        // seen it and the wizard puts the appearance step in front of them once.
        since: '2026.1.0-beta.4',
        title: $localize`:Setting title:Graphics Acceleration`,
        description: $localize`:Setting description:How much of the GPU the interface uses. Full shows every effect; Limited drops the heavier ones for hardware that struggles; Off can fix rendering glitches but makes the interface lag. Turning acceleration on or off restarts Studio.`,
        shortDescription: $localize`:Setting description, shortened for the setup wizard:How much of the GPU the interface uses. Leave this automatic unless the interface renders oddly or lags; changing it restarts Studio.`,
        control: {
          kind: 'select',
          options: [
            { value: 'auto', label: $localize`:Setting choice:Automatic` },
            {
              value: 'off',
              label: $localize`:Setting choice, graphics acceleration turned off:Off`,
            },
            { value: 'limited', label: $localize`:Setting choice, graphics acceleration:Limited` },
            { value: 'full', label: $localize`:Setting choice, graphics acceleration:Full` },
          ],
        },
        requiresRestart: true,
      },
      {
        key: 'appearance.themeMode',
        owner: 'theme',
        title: $localize`:Setting title, the colour scheme:Theme`,
        description: $localize`:Setting description:Light, dark, or follow the operating system.`,
        control: {
          kind: 'select',
          options: [
            { value: 'light', label: $localize`:Setting choice, light theme:Light` },
            { value: 'dark', label: $localize`:Setting choice, dark theme:Dark` },
            {
              value: 'system',
              label: $localize`:Setting choice, theme follows the operating system:System`,
            },
          ],
        },
      },
      {
        key: 'appearance.accent',
        owner: 'theme',
        title: $localize`:Setting title, the highlight colour:Accent`,
        description: $localize`:Setting description:The colour used for highlights and focus. Pick a preset, or choose Custom for any hue.`,
        control: { kind: 'accent' },
      },
      {
        key: 'application.cornerStyle',
        title: $localize`:Setting title:Corner Style`,
        description: $localize`:Setting description:The shape of corners across the interface. Automatic draws squircles when Graphics Acceleration is at Full, and rounded corners below it; Squircle is only offered at Full.`,
        control: {
          kind: 'select',
          options: [
            { value: 'automatic', label: $localize`:Setting choice:Automatic` },
            {
              value: 'squircle',
              label: $localize`:Setting choice, a corner shape between a square and a circle:Squircle`,
            },
            { value: 'rounded', label: $localize`:Setting choice, corner shape:Rounded` },
            { value: 'square', label: $localize`:Setting choice, corner shape:Square` },
          ],
        },
        default: 'automatic',
      },
      {
        key: 'application.menuMode',
        title: 'Application Menu',
        description:
          'How much of the File, Edit and View menu the title strip carries. Hide it when the ' +
          'system already draws the menu itself; the button takes the least room; the full menu ' +
          'puts every section a single click away.',
        control: {
          kind: 'select',
          options: [
            { value: 'hidden', label: 'Hide' },
            { value: 'icon', label: 'Show Menu Icon' },
            { value: 'full', label: 'Show Full Menu' },
          ],
        },
        default: 'icon',
      },
      {
        key: 'application.menuAppearance',
        title: 'Application Menu Appearance',
        description:
          'How the menu button lays its sections out when opened: stacked as a list, or across a ' +
          'strip with each section opening beneath it.',
        control: {
          kind: 'select',
          options: [
            { value: 'vertical', label: 'Vertical' },
            { value: 'horizontal', label: 'Horizontal' },
          ],
        },
        // Only the button lays its sections out; hidden has none to lay out and the full menu is a
        // bar already, so the choice would be inert in both.
        visibleWhen: { key: 'application.menuMode', equals: ['icon'] },
        default: 'vertical',
      },
      {
        key: 'appearance.ribbonAlignment',
        title: 'Ribbon Alignment',
        description: "How the ribbon's controls are aligned within the ribbon strip.",
        control: {
          kind: 'select',
          options: [
            { value: 'left', label: 'Left' },
            { value: 'center', label: 'Center' },
          ],
        },
        default: 'left',
      },
      {
        key: 'application.windowSizeOnLaunch',
        title: 'Window Size on Launch',
        description:
          'How large the window opens: as you last left it, at the default size in the middle ' +
          'of the screen, or maximised.',
        control: {
          kind: 'select',
          options: [
            { value: 'remember', label: 'Remember Last' },
            { value: 'default', label: 'Default Size' },
            { value: 'maximised', label: 'Always Maximised' },
          ],
        },
        default: 'remember',
      },
      {
        key: 'application.restoreFullScreen',
        title: 'Restore Full Screen',
        description: 'Open in full screen when Studio was last closed in full screen.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'application.tabWindows',
        title: 'Open Tabs in New Windows (Experimental)',
        description:
          'Offer Open Tab in New Window and Move Tab to Window on a tab\u2019s menu: whole Studio ' +
          'windows of their own, each with its own tabs. Closing the first window while others are ' +
          'open closes its tabs, and Studio carries on in the others. Still being finished (#1587).',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'application.whenAWindowCloses',
        title: 'When a Window Closes',
        description:
          'What closing a Studio window of its own does with its tabs: close them, asking about ' +
          'unsaved work first, or move them to the first window. Closing the first window always ' +
          'closes its tabs.',
        control: {
          kind: 'select',
          options: [
            { value: 'close-tabs', label: 'Close Its Tabs' },
            { value: 'move-tabs', label: 'Move Its Tabs to the First Window' },
          ],
        },
        default: 'close-tabs',
      },
      {
        key: 'application.quitWhenLastWindowCloses',
        title: 'Quit When the Last Window Closes',
        description:
          'Closing the window closes its tabs and keeps Studio running in the Dock, which opens ' +
          'the welcome screen again; or it quits Studio.',
        control: {
          kind: 'select',
          options: [
            { value: 'keep-running', label: 'Keep Running' },
            { value: 'quit', label: 'Quit' },
          ],
        },
        platforms: ['darwin'],
        default: 'keep-running',
      },
      {
        key: 'application.confirmBeforeQuitting',
        title: 'Confirm Before Quitting',
        description:
          'Ask before Studio quits, or before its window closes while it keeps running: always, ' +
          'only while agents, runs, builds or debugging are running, or never. Unsaved documents ' +
          'always ask to be saved.',
        control: {
          kind: 'select',
          options: [
            { value: 'always', label: 'Always' },
            { value: 'when-working', label: 'When Work Is Running' },
            { value: 'never', label: 'Never' },
          ],
        },
        default: 'when-working',
      },
      {
        key: 'application.runSetupAfterUpdates',
        title: 'Run Setup After Updates',
        description:
          'Open the setup wizard after an update that brings something new to it. It is always ' +
          'there from the Help menu.',
        control: {
          kind: 'select',
          options: [
            { value: 'when-new', label: "When Something's New" },
            { value: 'never', label: 'Never' },
          ],
        },
        default: 'when-new',
      },
      {
        key: 'application.showWindowLock',
        title: 'Window Lock Switch',
        description:
          'Show the switch at the start of the title strip that pins the window in place. It ' +
          'steps away in full screen, where the window cannot be moved. Turning this off also ' +
          'releases the lock.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'application.spellChecking',
        title: 'Spell Checking',
        description:
          'Underline misspelled words in text boxes, and check spelling in Markdown review, in the ' +
          'languages below.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'application.spellCheckingLanguages',
        title: 'Spell Checking Languages',
        description:
          'The languages checked together, such as English (UK) and English (US). None chosen ' +
          'checks the system language.',
        control: { kind: 'custom', component: 'spell-checking-languages' },
        default: [],
      },
    ],
  },
  {
    id: 'accessibility',
    label: 'Accessibility',
    settings: [
      {
        key: 'accessibility.interfaceZoom',
        since: '2026.1.0-beta.12',
        title: $localize`:Setting title, how large the whole interface is drawn:Interface Zoom`,
        description: $localize`:Setting description:Draw the whole interface larger or smaller, in every window. Code editors and terminals keep their own zoom on top of this.`,
        control: {
          kind: 'select',
          valueType: 'number',
          options: INTERFACE_ZOOM_LEVELS.map((level: InterfaceZoom): ChoiceOption => ({
            value: String(level),
            label: $localize`:Setting choice, an interface zoom level as a percentage:${level}:level:%`,
          })),
        },
        default: DEFAULT_INTERFACE_ZOOM,
      },
      {
        key: 'accessibility.focusRing',
        since: '2026.1.0-beta.12',
        title: $localize`:Setting title, how keyboard focus is outlined:Focus Ring`,
        description: $localize`:Setting description:How the control that keyboard focus is on is outlined. High Visibility draws a thicker outline in a stronger colour, on every control.`,
        control: {
          kind: 'select',
          options: [
            {
              value: 'standard',
              label: $localize`:Setting choice, the usual focus outline:Standard`,
            },
            {
              value: 'high-visibility',
              label: $localize`:Setting choice, a thicker and stronger focus outline:High Visibility`,
            },
          ],
        },
        default: 'standard',
      },
      {
        key: 'accessibility.showTooltips',
        title: 'Tooltips on Icon-Only Controls',
        description:
          'Name a control that shows only an icon, in a tooltip below it, on hover or keyboard ' +
          'focus. These controls always carry their name for a screen reader; this shows the same ' +
          'name to everyone else. Controls with visible text are unaffected.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'accessibility.tooltipDelay',
        title: 'Tooltip Delay',
        description: 'How long the pointer rests on a control before its tooltip appears.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Instant' },
            { value: '500', label: 'Short (½ second)' },
            { value: '1000', label: 'Long (1 second)' },
          ],
        },
        visibleWhen: { key: 'accessibility.showTooltips', equals: [true] },
        default: 0,
      },
      {
        key: 'accessibility.reduceMotion',
        title: 'Reduce Motion',
        description:
          'Turn off animations, smooth scrolling and the smooth caret. Follow System does this ' +
          'when the operating system is set to reduce motion.',
        control: {
          kind: 'select',
          options: [
            { value: 'system', label: 'Follow System' },
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ],
        },
        default: 'system',
      },
      {
        key: 'accessibility.scrollBars',
        title: 'Scroll Bars',
        description:
          'Show scroll bars only while an area is hovered or scrolling, or always. Editors and ' +
          'terminals draw their own.',
        control: {
          kind: 'select',
          options: [
            { value: 'auto-hide', label: 'Auto-Hide' },
            { value: 'always', label: 'Always Show' },
          ],
        },
        default: 'auto-hide',
      },
      {
        key: 'accessibility.colourBlindSafe',
        title: 'Colour-Blind Safe Colours',
        description:
          'Show saved, unsaved and deleted changes in blue, orange and vermilion rather than ' +
          'green, yellow and red, in the change margin, diffs, commit details, the status strip ' +
          'and agent edit cards.',
        control: { kind: 'toggle' },
        default: false,
      },
    ],
  },
  {
    id: 'notifications',
    label: 'Notifications',
    settings: [
      {
        key: 'notifications.toastDuration',
        title: 'Toast Duration',
        description:
          'How long a transient notification toast stays on screen. Hovering a toast pauses its ' +
          'timer; errors stay until dismissed while Errors Stay Until Dismissed is on.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '5', label: '5 seconds' },
            { value: '10', label: '10 seconds' },
            { value: '15', label: '15 seconds' },
            { value: '30', label: '30 seconds' },
            { value: '60', label: '1 minute' },
          ],
        },
        default: 5,
      },
      {
        key: 'notifications.agentRequestToasts',
        title: 'Agent Requests as Toasts',
        description:
          'Raise a toast when an agent in a background tab asks a question or requests permission. ' +
          'Answering stays in the conversation; the toast jumps to the asking tab.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'notifications.desktop',
        title: 'System Notifications',
        description:
          'While Studio is in the background, show errors, finished agents, runs and builds, and ' +
          "agents waiting on you in the system's notification centre. Clicking one brings Studio " +
          'back to what it is about.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'notifications.stacking',
        title: 'Stacking',
        description:
          'How notifications stack: in a column growing up the screen, or receding behind the ' +
          'newest, which alone can be read and pressed until it is dismissed.',
        control: {
          kind: 'select',
          options: [
            { value: 'upwards', label: 'Upwards' },
            { value: 'backwards', label: 'Backwards' },
          ],
        },
        default: 'upwards',
      },
      {
        key: 'notifications.colour',
        title: 'Colour',
        description:
          "Which notifications show their severity's colour: all of them, or only the newest, with " +
          'the rest in grey until they become the newest.',
        control: {
          kind: 'select',
          options: [
            { value: 'all', label: 'All notifications' },
            { value: 'newest', label: 'Newest only' },
          ],
        },
        default: 'all',
      },
      {
        key: 'notifications.whenMuted',
        title: 'When Muted',
        description:
          'What still appears while notifications are muted from the tray. Muted notifications are ' +
          'still recorded in the tray.',
        control: {
          kind: 'select',
          options: [
            { value: 'nothing', label: 'Show nothing' },
            { value: 'errors', label: 'Show errors only' },
          ],
        },
        default: 'nothing',
      },
      {
        key: 'notifications.rememberMute',
        title: 'Remember Mute Across Launches',
        description: 'Start Studio muted when it was muted as it quit.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'notifications.maxToasts',
        title: 'Maximum Toasts Shown',
        description:
          'How many notifications can be on screen at once. Beyond it, the oldest one that is ' +
          'not an error makes way.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1' },
            { value: '3', label: '3' },
            { value: '5', label: '5' },
            { value: '10', label: '10' },
          ],
        },
        default: 5,
      },
      {
        key: 'notifications.errorsStay',
        title: 'Errors Stay Until Dismissed',
        description:
          'Keep an error on screen until you dismiss it, rather than letting it time out.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'notifications.desktopErrors',
        title: 'System Notifications for Errors',
        description:
          "Show every error in the system's notification centre while Studio is in the background.",
        control: { kind: 'toggle' },
        visibleWhen: { key: 'notifications.desktop', equals: [true] },
        default: true,
      },
      {
        key: 'notifications.types',
        title: 'Notification Types',
        description:
          'For each kind of background notification: pop up, go to the history only, or be ' +
          'switched off. Notifications about something you just did always show.',
        control: { kind: 'custom', component: 'notification-types' },
        default: {},
      },
    ],
  },
  {
    // The browser every web address Studio opens goes to (#1060): links in terminals, agent output and
    // Markdown, the Live Server, pull requests and issues, help. Both rows are drawn by one component,
    // since the browsers offered are the ones found on the machine.
    id: 'browser',
    label: $localize`:Settings page title, under Application:Browser`,
    settings: [
      {
        key: 'browser.browser',
        title: $localize`:Setting title, the browser web addresses open in:Browser`,
        description: $localize`:Setting description:The browser web addresses open in: links in terminals, agent replies and Markdown, the Live Server, pull requests and issues. Browse With, on a link's menu, opens one in another browser just that once.`,
        control: { kind: 'custom', component: 'browser-choice' },
        default: SYSTEM_BROWSER,
      },
      {
        key: 'browser.customPath',
        title: $localize`:Setting title, the program used when the browser is set to Other:Browser Program`,
        description: $localize`:Setting description:The browser program used when Browser is Other: an application, or an executable that takes a web address as its argument.`,
        control: { kind: 'custom', component: 'browser-choice' },
        default: '',
      },
    ],
  },
  {
    // How code and Markdown documents print and export to PDF; each keeps its own Print Margins.
    id: 'printing',
    label: 'Printing',
    settings: [
      {
        key: 'printing.paperSize',
        title: 'Paper Size',
        description:
          'The paper documents print and export on. System uses Letter in regions that use it, ' +
          'such as the US and Canada, and A4 everywhere else.',
        control: {
          kind: 'select',
          options: [
            { value: 'system', label: 'System' },
            { value: 'a4', label: 'A4' },
            { value: 'letter', label: 'Letter' },
            { value: 'legal', label: 'Legal' },
            { value: 'a3', label: 'A3' },
          ],
        },
        default: 'system',
      },
      {
        key: 'printing.orientation',
        title: 'Orientation',
        description: 'Which way up the page is laid out.',
        control: {
          kind: 'select',
          options: [
            { value: 'portrait', label: 'Portrait' },
            { value: 'landscape', label: 'Landscape' },
          ],
        },
        default: 'portrait',
      },
      {
        key: 'printing.backgroundColours',
        title: 'Print Background Colours',
        description:
          'Print the shading behind code blocks, tables and highlights. Off saves ink and prints ' +
          'text on plain white.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'printing.syntaxColours',
        title: 'Print Syntax Colours',
        description:
          'Colour printed code by its syntax, in Markdown code blocks too. Off prints code in black.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'printing.lineNumbers',
        title: 'Print Line Numbers',
        description: 'Number each line down the left of a printed code document.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'printing.fontSize',
        title: 'Print Font Size',
        description: 'The size printed code is set in. The font is the one Code uses.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '8', label: '8 pt' },
            { value: '9', label: '9 pt' },
            { value: '10', label: '10 pt' },
            { value: '11', label: '11 pt' },
            { value: '12', label: '12 pt' },
          ],
        },
        default: 10,
      },
      {
        key: 'printing.headerAndFooter',
        title: 'Header and Footer',
        description:
          'Print the file name and date at the top of each page, and the page number at the bottom.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'printing.openPdfAfterExport',
        title: 'Open PDF After Export',
        description: 'Open an exported PDF in the default PDF viewer once it is written.',
        control: { kind: 'toggle' },
        default: true,
      },
    ],
  },
  {
    // The File Explorer and the Solution Explorer alike.
    id: 'workspaces-explorers',
    label: 'Explorers',
    settings: [
      {
        key: 'workspaces.showErrorSquiggles',
        title: 'Show Error Squiggles',
        description: 'Underline the name of a file with an error, and the folders above it.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'workspaces.ignoredFiles',
        title: 'Ignored Files',
        description:
          'How the files and folders version control ignores appear: greyed out, or left out of ' +
          'the tree.',
        control: {
          kind: 'select',
          options: [
            { value: 'greyed', label: 'Show Greyed' },
            { value: 'hidden', label: 'Hide' },
          ],
        },
        default: 'greyed',
      },
      {
        key: 'workspaces.sortOrder',
        title: 'Sort Order',
        description: 'How the entries of a folder are ordered.',
        control: {
          kind: 'select',
          options: [
            { value: 'folders-first', label: 'Folders First' },
            { value: 'files-first', label: 'Files First' },
            { value: 'mixed', label: 'Mixed' },
          ],
        },
        default: 'folders-first',
      },
      {
        key: 'workspaces.collapsedFolderSeparator',
        title: 'Collapsed Folder Separator',
        description: 'What separates the folder names when Collapse Empty Folders is on.',
        control: {
          kind: 'select',
          options: [
            { value: '/', label: 'Slash (com/org/foo)' },
            { value: '.', label: 'Dot (com.org.foo)' },
          ],
        },
        default: '/',
      },
      {
        key: 'workspaces.showFilePreview',
        title: 'Show File Preview',
        description:
          'Show a file in a preview tab when it is clicked in an explorer. The next file clicked ' +
          'takes the same tab. Double-click a file, or edit it, to keep it open.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'workspaces.openFilesWith',
        title: 'Open Files With',
        description: 'How a file opens from an explorer.',
        // With the preview on, a single click previews and a double click opens.
        visibleWhen: { key: 'workspaces.showFilePreview', equals: [false] },
        control: {
          kind: 'select',
          options: [
            { value: 'single', label: 'Single Click' },
            { value: 'double', label: 'Double Click' },
          ],
        },
        default: 'double',
      },
      {
        key: 'workspaces.fileNesting',
        title: 'File Nesting',
        description:
          'Which files gather others beneath them, when an explorer nests files: the parts of a ' +
          'partial class under the class, a code-behind under its page. Turned on in each ' +
          "explorer's Options.",
        control: { kind: 'custom', component: 'file-nesting' },
        default: DEFAULT_FILE_NESTING_RULES,
      },
      {
        key: 'workspaces.confirmBeforeDeleting',
        title: 'Confirm Before Deleting',
        description:
          'Ask before moving files and folders to the Trash. Deleting permanently always asks.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'workspaces.moveToTrash',
        title: 'Move to Trash',
        description:
          'Move deleted files and folders to the Trash. Off deletes them permanently, after a stronger confirmation.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'workspaces.projectScanDepth',
        title: 'Project Scan Depth',
        description:
          'How many folder levels are searched for .NET projects in a folder with no solution. Takes effect the next time a folder is opened.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1 level' },
            { value: '2', label: '2 levels' },
            { value: '3', label: '3 levels' },
            { value: '5', label: '5 levels' },
          ],
        },
        default: 2,
      },
    ],
  },
  {
    // How Studio learns that files changed on disk (#1254): every watcher, wherever it runs, which is
    // why it is its own page rather than an Explorers setting. Native watching is the default and has
    // no setting; only the folders where it misses changes are listed.
    id: 'workspaces-file-watching',
    label: $localize`:Settings page title, under Workspaces:File Watching`,
    settings: [
      {
        key: 'workspaces.pollingFolders',
        title: $localize`:Setting title, folders checked on a timer for changes:Polled Folders`,
        description: $localize`:Setting description:Folders whose files Studio checks on a timer instead of waiting for the system to report changes. Add network shares, container mounts and other drives where changes made elsewhere do not show up in the explorers by themselves. Everything else is watched as usual.`,
        since: '2026.1.0-beta.12',
        control: { kind: 'custom', component: 'polling-folders' },
        default: [],
      },
      {
        key: 'workspaces.pollingInterval',
        title: $localize`:Setting title:Polling Interval`,
        description: $localize`:Setting description:How often a polled folder is checked for changes. Checking less often costs less on a slow share or a large folder.`,
        since: '2026.1.0-beta.12',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: $localize`:Polling interval choice:Every second` },
            { value: '2', label: $localize`:Polling interval choice:Every 2 seconds` },
            { value: '5', label: $localize`:Polling interval choice:Every 5 seconds` },
            { value: '10', label: $localize`:Polling interval choice:Every 10 seconds` },
            { value: '30', label: $localize`:Polling interval choice:Every 30 seconds` },
          ],
        },
        default: DEFAULT_POLLING_INTERVAL,
      },
    ],
  },
  {
    id: 'workspaces-search',
    label: 'Search and Problems',
    settings: [
      {
        key: 'workspaces.searchMaximumResults',
        title: 'Search Maximum Results',
        description: 'The most matches a search returns across all files.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1000', label: '1,000' },
            { value: '5000', label: '5,000' },
            { value: '10000', label: '10,000' },
            { value: '20000', label: '20,000' },
          ],
        },
        default: 5000,
      },
      {
        key: 'workspaces.searchTimeout',
        title: 'Search Timeout',
        description: 'How long a search may run before it stops with what it has found.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '30', label: '30 seconds' },
            { value: '60', label: '1 minute' },
            { value: '300', label: '5 minutes' },
            { value: '0', label: 'No limit' },
          ],
        },
        default: 60,
      },
      {
        key: 'workspaces.searchMaximumFileSize',
        title: 'Search Maximum File Size',
        description: 'Files larger than this are left out of a search.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1 MB' },
            { value: '10', label: '10 MB' },
            { value: '50', label: '50 MB' },
            { value: '0', label: 'No limit' },
          ],
        },
        default: 10,
      },
      {
        key: 'workspaces.followSymbolicLinks',
        title: 'Follow Symbolic Links',
        description: 'Search through symbolic links, including into folders outside the workspace.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'workspaces.problemsShown',
        title: 'Problems Shown',
        description:
          'The most problems the Error List shows at once. Its counts always cover them all.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '500', label: '500' },
            { value: '1000', label: '1,000' },
            { value: '5000', label: '5,000' },
            { value: '0', label: 'No limit' },
          ],
        },
        default: 1000,
      },
    ],
  },
  {
    id: 'workspaces-run',
    label: 'Run and Debug',
    settings: [
      {
        key: 'workspaces.saveBeforeRun',
        title: 'Save Documents Before Run or Build',
        description:
          'What happens to edited files when a run or build starts. Files never saved yet are left alone.',
        control: {
          kind: 'select',
          options: [
            { value: 'never', label: 'Never' },
            { value: 'ask', label: 'Ask' },
            { value: 'always', label: 'Always' },
          ],
        },
        default: 'always',
      },
      {
        key: 'workspaces.whenConfigurationRunning',
        title: 'When a Configuration Is Already Running',
        description:
          'What Run does while its configuration is running. Only one debug session runs at a time, so Run Another asks instead for one.',
        control: {
          kind: 'select',
          options: [
            { value: 'ask', label: 'Ask' },
            { value: 'restart', label: 'Restart' },
            { value: 'run-another', label: 'Run Another' },
          ],
        },
        default: 'ask',
      },
      {
        key: 'workspaces.whenBuildRunning',
        title: 'When a Build Is Already Running',
        description: 'What a new build does while another is running.',
        control: {
          kind: 'select',
          options: [
            { value: 'ask', label: 'Ask' },
            { value: 'restart', label: 'Restart' },
            { value: 'queue', label: 'Queue' },
          ],
        },
        default: 'ask',
      },
      {
        key: 'workspaces.runTerminal',
        title: 'Run Terminal',
        description: 'Which terminal a run uses.',
        control: {
          kind: 'select',
          options: [
            { value: 'reuse-clear', label: 'Reuse and Clear' },
            { value: 'reuse-keep', label: 'Reuse and Keep' },
            { value: 'new', label: 'New Each Run' },
          ],
        },
        default: 'reuse-clear',
      },
      {
        key: 'workspaces.revealTerminalOnRun',
        title: 'Reveal Terminal on Run',
        description: 'When a run brings its terminal forward.',
        control: {
          kind: 'select',
          options: [
            { value: 'always', label: 'Always' },
            { value: 'failure', label: 'On Failure' },
            { value: 'never', label: 'Never' },
          ],
        },
        default: 'always',
      },
      {
        key: 'workspaces.newConfigurationsShowOutputIn',
        title: 'New Configurations Show Output In',
        description: 'Where a new run configuration shows its terminal. Each can change its own.',
        control: {
          kind: 'select',
          options: [
            { value: 'panel', label: 'Panel' },
            { value: 'window', label: 'Window' },
          ],
        },
        default: 'panel',
      },
      {
        key: 'workspaces.stopGracePeriod',
        title: 'Stop Grace Period',
        description: 'How long a stopped program has to finish before it is ended by force.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1 second' },
            { value: '5', label: '5 seconds' },
            { value: '10', label: '10 seconds' },
            { value: '30', label: '30 seconds' },
          ],
        },
        default: 5,
      },
      {
        key: 'workspaces.revealDebugOutputOnStart',
        title: 'Reveal Debug Output on Start',
        description: 'Bring the Logs panel forward when a debug session starts.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'workspaces.outputScrollbackLines',
        title: 'Output Scrollback Lines',
        description: 'How many lines the Logs panel keeps to scroll back through.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1000', label: '1,000' },
            { value: '5000', label: '5,000' },
            { value: '10000', label: '10,000' },
            { value: '50000', label: '50,000' },
          ],
        },
        default: 5000,
      },
      {
        key: 'workspaces.showDebugPanelsOnStart',
        title: 'Show Debug and Logs Panels on Debug Start',
        description: 'Add the Debug and Logs panels to the layout when a debug session starts.',
        control: { kind: 'toggle' },
        default: true,
      },
    ],
  },
  {
    // The Default Projects Folder row beside these is its own component: main's dialog chooses it.
    id: 'workspaces-new-projects',
    label: 'New Projects',
    settings: [
      {
        key: 'workspaces.askWhereToCreate',
        title: 'Ask Where to Create Each Time',
        description:
          'Choose the folder for every new project. When off, projects go straight into the Default Projects Folder.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'workspaces.sendFirstMessageAutomatically',
        title: 'Send First Message Automatically',
        description:
          'Send what you told the New Project wizard to the agent at once. When off, it waits in the message box for you to edit and send.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'workspaces.planBeforeBuilding',
        title: 'Plan Before Building',
        description:
          'Have the agent settle a plan with you before it creates files. When off, it starts building from what you told it.',
        control: { kind: 'toggle' },
        default: true,
      },
    ],
  },
  {
    id: 'workspaces',
    label: 'Workspaces',
    settings: [
      {
        key: 'workspaces.fileExplorerExpandAll',
        title: 'Expand All Scope',
        description:
          "How the File Explorer's Expand All button behaves. Loaded folders only expands directories already read from disk; Entire tree reads and expands the whole workspace (slower on large folders).",
        control: {
          kind: 'select',
          options: [
            { value: 'loaded-only', label: 'Loaded folders only' },
            { value: 'entire-tree', label: 'Entire tree' },
          ],
        },
        default: 'loaded-only',
      },
      {
        key: 'workspaces.documentDiffSwitch',
        title: 'Switching Between a File and Its Diff',
        description:
          "What the Show Differences and Show File buttons on a file's and a diff's tool strips do with the tab you are leaving. Open as a separate tab keeps both, opening the other view beside it (or going to it when it is already open); Replace the current tab turns the tab into the other view, asking to save a file with unsaved changes first.",
        control: {
          kind: 'select',
          options: [
            { value: 'tab', label: 'Open as a separate tab' },
            { value: 'swap', label: 'Replace the current tab' },
          ],
        },
        default: 'tab',
      },
      {
        key: 'workspaces.documentWellPlacement',
        title: 'Opening a Document Beside a Filling Panel',
        description:
          'What happens when you open a document while a panel, such as an agent, fills the space documents open in. Split Horizontally puts the documents beside the panel; Split Vertically puts them above it; Collapse folds the panel into its tab strip, where it can still be opened over the documents, and gives the documents the whole space. Closing the last document gives the panel its space back.',
        control: {
          kind: 'select',
          options: [
            { value: 'split-horizontal', label: 'Split Horizontally' },
            { value: 'split-vertical', label: 'Split Vertically' },
            { value: 'collapse', label: 'Collapse' },
          ],
        },
        default: 'split-horizontal',
      },
      {
        key: 'workspaces.addStudioUserFileToGitignore',
        title: 'Add Studio User File to .gitignore',
        description:
          "Add your personal workspace file, .studio/workspace.user.json, to the folder's .gitignore the first time Studio writes it, so it is never committed.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'appearance.workspaceTexture',
        // Shown only at the full level, which is where the texture is actually painted. Below it the
        // texture resolves to nothing regardless of the choice — a full-workspace masked layer is
        // among the costliest things to draw — so the control would do nothing, which reads as broken
        // rather than as inapplicable. The condition tests the *resolved* level, so the automatic mode
        // shows or hides the row according to what it actually resolved to on this machine.
        visibleWhen: { key: 'display.graphicsAcceleration', equals: ['full'] },
        title: 'Workspace Texture',
        description:
          'A pattern tiled behind the workspace panes, painted in the accent colour. Patterns from Hero Patterns by Steve Schoger (CC BY 4.0).',
        control: {
          kind: 'select',
          options: [
            { value: 'none', label: 'None' },
            { value: 'texture', label: 'Texture' },
            { value: 'hideout', label: 'Hideout' },
            { value: 'tiny-checkers', label: 'Tiny Checkers' },
            { value: 'bubbles', label: 'Bubbles' },
            { value: 'diagonal-stripes', label: 'Diagonal Stripes' },
            { value: 'houndstooth', label: 'Houndstooth' },
            { value: 'rain', label: 'Rain' },
            { value: 'circuit-board', label: 'Circuit Board' },
            { value: 'diagonal-lines', label: 'Diagonal Lines' },
            { value: 'polka-dots', label: 'Polka Dots' },
            { value: 'signal', label: 'Signal' },
          ],
        },
        default: 'none',
      },
    ],
  },
  {
    // Code-wide behaviour that is neither how code looks nor how a language is edited: files on disk.
    id: 'code-general',
    label: 'Code',
    settings: [
      {
        key: 'textEditor.autoSave',
        title: 'Auto Save',
        description:
          'Save edited code and Markdown files on their own: a moment after you stop typing, or ' +
          'when you move away from the editor. A document never saved yet still asks where to go.',
        control: {
          kind: 'select',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'delay', label: 'After a Delay' },
            { value: 'focus', label: 'When Focus Changes' },
          ],
        },
        default: 'off',
      },
      {
        key: 'textEditor.reloadOnDiskChange',
        title: 'Reload Files Changed on Disk',
        description:
          'What happens when a file you have not edited changes outside Studio: reload it ' +
          'silently, ask first, or leave the open copy as it is. A file you have edited always ' +
          'asks. Images and binary files follow this too.',
        control: {
          kind: 'select',
          options: [
            { value: 'silent', label: 'Reload Silently' },
            { value: 'ask', label: 'Ask' },
            { value: 'ignore', label: 'Ignore' },
          ],
        },
        // Silent, so a file an agent is changing can be watched as it changes (#1588). Ask was the
        // default from #1286 until then; a choice made explicitly is kept.
        default: 'silent',
      },
      {
        key: 'textEditor.largeFileSizeMb',
        title: 'Large File Size Limit',
        description:
          'The largest file that opens as text. A larger one opens in the binary editor instead.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '10', label: '10 MB' },
            { value: '50', label: '50 MB' },
            { value: '100', label: '100 MB' },
            { value: '250', label: '250 MB' },
          ],
        },
        default: 50,
      },
      {
        key: 'textEditor.largeFileLineThreshold',
        title: 'Large File Feature Threshold',
        description:
          'Above this many lines a file opens without the heavier editor features — folding, the ' +
          'minimap, highlighting of matching words and bracket colours — so it stays responsive.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '10000', label: '10,000 lines' },
            { value: '20000', label: '20,000 lines' },
            { value: '50000', label: '50,000 lines' },
            { value: '100000', label: '100,000 lines' },
          ],
        },
        default: 20000,
      },
      {
        key: 'textEditor.defaultLanguage',
        title: 'Default Language for New Documents',
        description: 'The language a new, untitled code document starts in.',
        control: { kind: 'select', options: [{ value: 'plaintext', label: 'Plain Text' }] },
        default: 'plaintext',
      },
      {
        // Drawn by its own list editor beside the section (#1068); the user's entries win over every
        // built-in rule in the one resolver, `languageForFileName`.
        key: 'textEditor.fileAssociations',
        title: $localize`:Settings row title, the user's own file name to language mappings:File Associations`,
        description: $localize`:Settings row description for File Associations:The language files open in, by name or pattern, ahead of Studio's own rules. Changing the language of a file by hand offers to add one.`,
        control: { kind: 'custom', component: 'file-associations' },
        default: [],
      },
      {
        key: 'textEditor.defaultEncoding',
        title: 'Default Encoding',
        description:
          'The encoding a new file is saved in, and the one a file is read in when its encoding ' +
          "can't be told from its bytes. The status strip reopens or saves any file in another.",
        control: {
          kind: 'select',
          options: TEXT_ENCODINGS.map(
            (encoding: TextEncoding): { value: string; label: string } => ({
              value: encoding,
              label: encodingLabel(encoding),
            }),
          ),
        },
        default: 'utf8',
      },
      {
        key: 'textEditor.autoDetectEncoding',
        title: 'Auto-Detect Encoding',
        description:
          "Tell a file's encoding from its bytes: UTF-8 when they are valid UTF-8, Default Encoding " +
          'otherwise. Off reads every file without a byte-order mark in Default Encoding.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'textEditor.defaultEol',
        title: 'Default End of Line',
        description:
          'The line ending a new document starts with. A file that already exists keeps its own.',
        control: {
          kind: 'select',
          options: [
            { value: 'lf', label: 'LF' },
            { value: 'crlf', label: 'CRLF' },
            { value: 'system', label: 'System (CRLF on Windows, LF Elsewhere)' },
          ],
        },
        default: 'lf',
      },
      {
        key: 'textEditor.generatedCodeView',
        title: 'Generated Code Default View',
        description:
          "The view a generated-code panel opens on: the compiler's static output, or what the JIT " +
          'produces at run time. Starting on JIT runs the capture as the panel first shows.',
        control: {
          kind: 'select',
          options: [
            { value: 'static', label: 'Static' },
            { value: 'jit', label: 'JIT' },
          ],
        },
        default: 'static',
      },
    ],
  },
  {
    // Finding, going to and renaming, across the code.
    id: 'code-find',
    label: 'Code Find and Navigation',
    settings: [
      {
        key: 'textEditor.goToStyle',
        title: 'Go to Style',
        description:
          'How Go to Symbol and Go to Line ask where to go: a quick-open box at the top of the window, or a dialog.',
        control: {
          kind: 'select',
          options: [
            { value: 'quick-open', label: 'Quick-open box' },
            { value: 'dialogs', label: 'Dialogs' },
          ],
        },
        default: 'quick-open',
      },
      {
        key: 'textEditor.goToSymbolMatching',
        title: 'Go to Symbol Matching',
        description:
          'How Go to Symbol matches what you type: names that contain it, or also names that hold ' +
          'its letters in order, so gcn finds getCustomerName.',
        control: {
          kind: 'select',
          options: [
            { value: 'contains', label: 'Contains' },
            { value: 'fuzzy', label: 'Fuzzy' },
          ],
        },
        default: 'contains',
      },
      {
        key: 'textEditor.seedFindFrom',
        title: 'Seed Find From',
        description:
          'What Find starts with when it opens: the selected text only, or the selection, else the ' +
          'word at the caret.',
        control: {
          kind: 'select',
          options: [
            { value: 'selection', label: 'Selection Only' },
            { value: 'selection-or-word', label: 'Selection or Word at Caret' },
          ],
        },
        default: 'selection-or-word',
      },
      {
        key: 'textEditor.confirmMultiFileRename',
        title: 'Confirm Multi-File Rename',
        description:
          'Ask before a rename changes more than one file, listing the files it changes.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'textEditor.saveAfterRename',
        title: 'Save Files After Rename',
        description:
          'Save the open files a rename changed. Files that were not open are written as the ' +
          'rename is made either way.',
        control: { kind: 'toggle' },
        default: false,
      },
    ],
  },
  {
    // How diffs compare and show two versions of a file.
    id: 'code-diffs',
    label: 'Code Diffs',
    settings: [
      {
        key: 'textEditor.diffLayout',
        title: 'Default Diff Layout',
        description:
          "How a diff lays out the two versions it compares when it opens: side by side, or inline in one column. The diff's own Split and Inline switch changes it from there.",
        control: {
          kind: 'select',
          options: [
            { value: 'side-by-side', label: 'Side by Side' },
            { value: 'inline', label: 'Inline' },
          ],
        },
        default: 'side-by-side',
      },
      {
        key: 'textEditor.diffIgnoreWhitespace',
        title: 'Ignore Whitespace in Diffs',
        description:
          "Leave changes to leading and trailing whitespace out of a diff. The diff's own " +
          'whitespace switch changes it for the session.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'textEditor.diffCollapseUnchanged',
        title: 'Collapse Unchanged Regions',
        description:
          'Fold the long unchanged stretches between changes, leaving a few lines of context ' +
          'around each change. A folded stretch opens with a click.',
        control: { kind: 'toggle' },
        default: true,
      },
    ],
  },
  {
    // When language servers start, stop and come back.
    id: 'code-language-servers',
    label: 'Code Language Servers',
    settings: [
      {
        key: 'lsp.restartTries',
        title: 'Restart Crashed Language Servers',
        description:
          'How many times a language server that crashes is started again, waiting longer each ' +
          'time, before Studio gives up until you restart it. A server that crashes the same way ' +
          'twice is not restarted again.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Off' },
            { value: '3', label: '3 Tries' },
            { value: '5', label: '5 Tries' },
            { value: '10', label: '10 Tries' },
          ],
        },
        default: 5,
      },
      {
        key: 'lsp.idleStopMinutes',
        title: 'Stop Idle Language Servers After',
        description:
          'Stop the language servers of a workspace tab left in the background, and of a file ' +
          'opened outside a workspace once it closes, after this long. They start again when ' +
          'you come back.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '5', label: '5 Minutes' },
            { value: '10', label: '10 Minutes' },
            { value: '30', label: '30 Minutes' },
            { value: '0', label: 'Never' },
          ],
        },
        default: 10,
      },
      {
        key: 'lsp.startMode',
        title: 'Start Language Server',
        description:
          'Start the language server for a .NET, Node, JVM, Python, C++, Rust or Go workspace as ' +
          'the workspace opens, so it is ready by the first file, or only once the first file it ' +
          'serves is opened.',
        control: {
          kind: 'select',
          options: [
            { value: 'open', label: 'When the Workspace Opens' },
            { value: 'first-file', label: 'When the First File Opens' },
          ],
        },
        default: 'open',
      },
    ],
  },
  {
    // How code looks wherever it appears: editor tabs, diffs, queries, request bodies, Markdown code blocks.
    id: 'code-appearance',
    label: 'Code Appearance',
    settings: [
      {
        key: 'textEditor.global.fontFamily',
        title: 'Font Family',
        description: 'The editor font family.',
        control: {
          kind: 'select',
          options: [{ value: 'JetBrains Mono', label: 'JetBrains Mono' }],
        },
        default: 'JetBrains Mono',
      },
      {
        key: 'textEditor.global.fontLigatures',
        title: 'Font Ligatures',
        description: "Draw the font's ligatures, joining sequences such as => into one glyph.",
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'textEditor.global.fontSize',
        title: 'Font Size',
        description: 'The editor font size in pixels.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '12', label: '12' },
            { value: '14', label: '14' },
            { value: '16', label: '16' },
            { value: '18', label: '18' },
            { value: '20', label: '20' },
            { value: '22', label: '22' },
            { value: '24', label: '24' },
            { value: '26', label: '26' },
            { value: '28', label: '28' },
            { value: '30', label: '30' },
            { value: '32', label: '32' },
          ],
        },
        default: 14,
      },
      {
        key: 'textEditor.global.lineHeight',
        title: 'Line Height',
        description:
          'The line height as a multiple of the font size; Auto derives it automatically.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Auto' },
            { value: '1', label: '1.0' },
            { value: '1.1', label: '1.1' },
            { value: '1.2', label: '1.2' },
            { value: '1.3', label: '1.3' },
            { value: '1.4', label: '1.4' },
            { value: '1.5', label: '1.5' },
            { value: '1.6', label: '1.6' },
            { value: '1.7', label: '1.7' },
            { value: '1.8', label: '1.8' },
            { value: '1.9', label: '1.9' },
            { value: '2', label: '2.0' },
          ],
        },
        default: 0,
      },
      {
        // The syntax colour themes (#1003). Each mode has its own, as a theme is designed for one
        // background. Theme names are shown as they are in every language.
        key: 'textEditor.syntaxColours.light',
        title: $localize`:Setting title, the colours code is drawn in while Studio is light:Syntax Colours (Light Mode)`,
        description: $localize`:Setting description:The colours code is drawn in while Studio is in light mode. The editor's background, selection and current line keep Studio's own colours.`,
        control: { kind: 'select', options: syntaxThemeOptions('light') },
        default: DEFAULT_LIGHT_SYNTAX_THEME,
      },
      {
        key: 'textEditor.syntaxColours.dark',
        title: $localize`:Setting title, the colours code is drawn in while Studio is dark:Syntax Colours (Dark Mode)`,
        description: $localize`:Setting description:The colours code is drawn in while Studio is in dark mode. The editor's background, selection and current line keep Studio's own colours.`,
        control: { kind: 'select', options: syntaxThemeOptions('dark') },
        default: DEFAULT_DARK_SYNTAX_THEME,
      },
      {
        // Drawn by its own list editor below the section (#1003): a language's own colours, for each
        // kind of code, over the theme in force in either mode.
        key: 'textEditor.syntaxColours.languages',
        title: $localize`:Setting title, colours the user chose for one programming language's code:Syntax Colours by Language`,
        description: $localize`:Setting description for Syntax Colours by Language:Your own colours for one language's code, in light and dark mode. Anything you leave alone uses the colours above.`,
        control: { kind: 'custom', component: 'syntax-colour-overrides' },
        default: {},
      },
      {
        key: 'textEditor.global.currentLineHighlight',
        title: 'Current Line Highlight',
        description: 'The highlight style applied to the current line.',
        control: {
          kind: 'select',
          options: [
            { value: 'outline', label: 'Outline' },
            { value: 'filled', label: 'Filled' },
          ],
        },
        default: 'outline',
      },
      {
        key: 'textEditor.global.cursorBlinking',
        title: 'Cursor Blinking',
        description: 'The cursor blinking animation style.',
        control: {
          kind: 'select',
          options: [
            { value: 'blink', label: 'Blink' },
            { value: 'smooth', label: 'Smooth' },
            { value: 'phase', label: 'Phase' },
            { value: 'expand', label: 'Expand' },
            { value: 'solid', label: 'Solid' },
          ],
        },
        default: 'blink',
      },
      {
        key: 'textEditor.global.cursorSmoothCaretAnimation',
        title: 'Smooth Caret Animation',
        description: 'How the cursor animates as it moves between positions.',
        control: {
          kind: 'select',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On' },
            { value: 'explicit', label: 'Explicit' },
          ],
        },
        default: 'off',
      },
      {
        key: 'textEditor.global.cursorStyle',
        title: 'Cursor Style',
        description: 'The shape of the cursor.',
        control: {
          kind: 'select',
          options: [
            { value: 'line', label: 'Line' },
            { value: 'block', label: 'Block' },
            { value: 'underline', label: 'Underline' },
          ],
        },
        default: 'line',
      },
      {
        key: 'textEditor.global.cursorWidth',
        title: 'Cursor Width',
        description: 'The width of the line cursor.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1 px' },
            { value: '2', label: '2 px' },
            { value: '3', label: '3 px' },
          ],
        },
        visibleWhen: { key: 'textEditor.global.cursorStyle', equals: ['line'] },
        default: 2,
      },
      {
        key: 'textEditor.global.smoothScrolling',
        title: 'Smooth Scrolling',
        description: 'Animate scrolling. Reduce Motion also turns this off.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'textEditor.global.scrollBeyondLastLine',
        title: 'Scroll Beyond Last Line',
        description: 'Let the editor scroll until the last line is at the top.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'textEditor.global.showLineNumbers',
        title: 'Line Numbers',
        description: 'Show line numbers in the gutter.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.showMinimap',
        title: 'Minimap',
        description: 'Show the minimap.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.foldingControls',
        title: 'Folding Controls',
        description: 'When the fold controls show in the gutter.',
        control: {
          kind: 'select',
          options: [
            { value: 'always', label: 'Always' },
            { value: 'hover', label: 'On Hover' },
          ],
        },
        default: 'always',
      },
      {
        key: 'textEditor.global.foldingProvider',
        title: 'Folding Provider',
        description:
          'What folds the code. Automatic uses the language server where it folds, then brace folding where the language has it, then indentation. A choice that cannot fold a file falls back to indentation.',
        control: {
          kind: 'select',
          options: [
            { value: 'automatic', label: 'Automatic' },
            { value: 'language-server', label: 'Language Server' },
            { value: 'braces', label: 'Braces' },
            { value: 'indentation', label: 'Indentation' },
          ],
        },
        profileOverridable: true,
        default: 'automatic',
      },
      {
        key: 'textEditor.global.changeMargin',
        title: 'Change Margin',
        description: 'Which lines the bars beside the line numbers mark.',
        control: {
          kind: 'select',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'unsaved', label: 'Unsaved Only' },
            { value: 'all', label: 'Saved and Unsaved' },
          ],
        },
        default: 'all',
      },
      {
        key: 'textEditor.global.mouseWheelZoom',
        title: 'Mouse Wheel Zoom',
        description: 'Zoom the editors with the mouse wheel while holding ⌘ or Ctrl.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        // Set from the zoom menu on the status strip, and remembered; it has no row of its own.
        key: 'textEditor.zoom',
        title: 'Editor Zoom',
        description: 'The zoom level of the code editors, as a percentage.',
        control: { kind: 'custom', component: 'editor-zoom' },
        default: 100,
      },
      {
        key: 'textEditor.global.accentSelection',
        title: 'Accent Selection',
        description:
          'Use the accent colour for selected text in the editor (off uses the default).',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'textEditor.global.stickyScroll',
        title: 'Sticky Scroll',
        description: 'Pin scope context to the top while scrolling.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.printMargin',
        title: 'Print Margins',
        description:
          'The page margin applied when printing or exporting a code document to PDF. Regular is double ' +
          'Narrow, and Wide is double Regular. Paper, orientation and the rest are under Application › ' +
          'Printing.',
        control: {
          kind: 'select',
          options: [
            { value: 'narrow', label: 'Narrow' },
            { value: 'regular', label: 'Regular' },
            { value: 'wide', label: 'Wide' },
          ],
        },
        default: 'regular',
      },
    ],
  },
  {
    // What the editor draws over the code: guides, rulers, hints and highlights. Split from Code Appearance
    // because a settings page is a flat list, and that one had outgrown it.
    id: 'code-highlighting',
    label: 'Code Guides and Highlights',
    settings: [
      {
        key: 'textEditor.global.colorBrackets',
        title: 'Coloured Brackets',
        description: 'Colour matching bracket pairs by their nesting depth.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.matchBrackets',
        title: 'Matching Bracket Highlight',
        description: 'Highlight the bracket that matches the one at the cursor.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'textEditor.global.bracketPairGuides',
        title: 'Bracket Pair Guides',
        description: 'Draw a guide between matching brackets.',
        control: {
          kind: 'select',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'active', label: 'Active Pair' },
            { value: 'all', label: 'All' },
          ],
        },
        default: 'off',
      },
      {
        key: 'textEditor.global.indentGuides',
        title: 'Indent Guides',
        description: 'Draw a guide at each indentation level.',
        control: {
          kind: 'select',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On' },
            { value: 'highlight-active', label: 'On and Highlight Active' },
          ],
        },
        default: 'highlight-active',
      },
      {
        key: 'textEditor.global.renderWhitespace',
        title: 'Render Whitespace',
        description: 'Which whitespace the editor draws.',
        control: {
          kind: 'select',
          options: [
            { value: 'none', label: 'None' },
            { value: 'boundary', label: 'Boundary' },
            { value: 'selection', label: 'Selection' },
            { value: 'trailing', label: 'Trailing' },
            { value: 'all', label: 'All' },
          ],
        },
        profileOverridable: true,
        default: 'selection',
      },
      {
        key: 'textEditor.global.rulers',
        title: 'Rulers',
        description: 'The columns to draw a ruler at, separated by commas.',
        control: { kind: 'text', placeholder: '80, 120' },
        profileOverridable: true,
        default: '',
      },
      {
        key: 'textEditor.global.inlayHints',
        title: 'Inlay Hints',
        description:
          'Show the hints a language server sets into the code, such as parameter names and inferred ' +
          'types. While Holding means ⌥ on macOS, and Ctrl+Alt elsewhere.',
        control: {
          kind: 'select',
          options: [
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
            { value: 'while-holding', label: 'While Holding' },
          ],
        },
        profileOverridable: true,
        default: 'on',
      },
      {
        key: 'textEditor.global.semanticHighlighting',
        title: 'Semantic Highlighting',
        description:
          'Colour types, members and parameters by what they are, not only how they read.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.highlightOccurrences',
        title: 'Highlight Occurrences',
        description: 'Highlight the other occurrences of the symbol at the cursor.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'textEditor.global.selectionHighlight',
        title: 'Selection Highlight',
        description: 'Highlight the other matches of the selected text.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'textEditor.global.colourSwatches',
        title: 'Colour Swatches',
        description: 'Show a swatch beside colour values.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.minimumDiagnosticSeverity',
        title: 'Minimum Diagnostic Severity',
        description:
          'The least severe problem the editor underlines. The Problems panel still lists them all.',
        control: {
          kind: 'select',
          options: [
            { value: 'hint', label: 'Hint' },
            { value: 'info', label: 'Info' },
            { value: 'warning', label: 'Warning' },
            { value: 'error', label: 'Error' },
          ],
        },
        profileOverridable: true,
        default: 'hint',
      },
    ],
  },
  {
    // Code lenses (#1215): the facts a language server shows above types and members. One switch for
    // all of them and one per kind, each overridable per language, and recognised the same way for
    // every server, so a switch means the same whichever server serves the file. A server that has
    // switches of its own is answered from these, so it does not compute lenses nobody sees.
    id: 'code-lens',
    label: 'Code Lenses',
    settings: [
      {
        key: 'textEditor.global.codeLens',
        title: 'Show Code Lenses',
        description:
          'Show the facts a language server puts above types and members, such as reference counts and Run Test. Off, no server is asked for them.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.codeLensReferences',
        title: 'References',
        description:
          'Show how many references a type or member has; clicking the count lists them in the References panel.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.codeLensImplementations',
        title: 'Implementations',
        description:
          'Show how many implementations an interface or abstract member has; clicking the count lists them.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.codeLensTests',
        title: 'Run and Debug Tests',
        description:
          'Show Run Test and Debug Test above each test, and each class or file of them.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.codeLensOther',
        title: 'Other Lenses',
        description:
          'Show the rest: Run above a program, go generate, a go.mod tidy, a schema link, and the like.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
    ],
  },
  {
    // How code is edited; the per-language overrides are edited on each language's page under Code › Languages.
    id: 'code-editing',
    label: 'Code Editing',
    settings: [
      {
        key: 'textEditor.honourEditorConfig',
        title: 'Honour EditorConfig',
        description:
          "Let a project's .editorconfig decide indentation, line endings, encoding, trailing " +
          'whitespace, the final newline and the ruler for the files it covers, over these settings ' +
          'and each language page.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'textEditor.global.detectIndentation',
        title: 'Detect Indentation',
        description:
          "Read a file's indentation from its content. Tab Size and Insert Spaces apply to new and " +
          'empty files.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.tabSize',
        title: 'Tab Size',
        description: 'The number of spaces a single indentation level occupies.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '2', label: '2' },
            { value: '4', label: '4' },
            { value: '6', label: '6' },
            { value: '8', label: '8' },
          ],
        },
        profileOverridable: true,
        default: 2,
      },
      {
        key: 'textEditor.global.insertSpaces',
        title: 'Insert Spaces',
        description: 'Insert spaces instead of tabs when indenting.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.wordWrap',
        title: 'Word Wrap',
        description: 'Wrap long lines.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: false,
      },
      {
        // On everywhere by default, overridable per language (Matthew's ruling on #1141) — switch it off
        // for, say, TypeScript in a project that a different formatter lays out.
        key: 'textEditor.global.formatOnType',
        title: 'Format on Type',
        description:
          "Lay out the line as you type a closing brace, a semicolon or a new line, using the language's own formatter.",
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.braceStyle',
        title: 'Brace Style',
        description: 'The brace placement style the editor formats to.',
        control: {
          kind: 'select',
          options: [
            { value: 'kr', label: 'K&R (same line)' },
            { value: 'allman', label: 'Allman (own line)' },
            { value: 'gnu', label: 'GNU (own line, indented)' },
          ],
        },
        profileOverridable: true,
        default: 'kr',
      },
      {
        key: 'textEditor.global.defaultFormatter',
        title: 'Default Formatter',
        description:
          'Which formatter runs for TypeScript, JavaScript, JSON, CSS, SCSS, Less and HTML, the languages with a built-in one. With no language server formatting the language, the built-in one runs.',
        control: {
          kind: 'select',
          options: [
            { value: 'built-in', label: 'Built-in' },
            { value: 'language-server', label: 'Language Server' },
          ],
        },
        profileOverridable: true,
        default: 'language-server',
      },
      {
        key: 'textEditor.global.autoCloseBrackets',
        title: 'Auto Close Brackets and Quotes',
        description: 'When typing an opening bracket or quote also types its closing one.',
        control: {
          kind: 'select',
          options: [
            { value: 'always', label: 'Always' },
            { value: 'before-whitespace', label: 'Before Whitespace' },
            { value: 'never', label: 'Never' },
          ],
        },
        profileOverridable: true,
        default: 'before-whitespace',
      },
      {
        key: 'textEditor.global.autoSurround',
        title: 'Auto Surround',
        description: 'What typing a bracket or quote over a selection wraps it in.',
        control: {
          kind: 'select',
          options: [
            { value: 'brackets-and-quotes', label: 'Brackets and Quotes' },
            { value: 'brackets', label: 'Brackets' },
            { value: 'quotes', label: 'Quotes' },
            { value: 'never', label: 'Never' },
          ],
        },
        profileOverridable: true,
        default: 'brackets-and-quotes',
      },
      {
        key: 'textEditor.global.autoIndent',
        title: 'Auto Indent',
        description:
          "How a new line is indented: not at all, like the line above, by the language's brackets, " +
          'or by all of its indentation rules.',
        control: {
          kind: 'select',
          options: [
            { value: 'none', label: 'None' },
            { value: 'keep', label: 'Keep' },
            { value: 'brackets', label: 'Brackets' },
            { value: 'full', label: 'Full' },
          ],
        },
        profileOverridable: true,
        default: 'full',
      },
      {
        key: 'textEditor.global.linkedEditing',
        title: 'Linked Editing',
        description:
          "Edit a linked pair together, such as an HTML tag's opening and closing names, where the " +
          "language's server offers it.",
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.docCommentAutoInsert',
        title: 'Doc Comment Auto Insert',
        description:
          "Let the language's server fill in a doc comment as you begin one, where it offers that.",
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.multiCursorModifier',
        title: 'Multi-Cursor Modifier',
        description:
          'The key held to add a cursor by clicking. Go to Definition moves to the other one.',
        control: {
          kind: 'select',
          options: [
            { value: 'alt', label: '⌥-Click (Alt-Click)' },
            { value: 'ctrl-cmd', label: '⌘-Click (Ctrl-Click)' },
          ],
        },
        default: 'alt',
      },
      {
        key: 'textEditor.global.quickFixIndicator',
        title: 'Quick Fix Indicator',
        description: 'Show a lightbulb beside the line when fixes exist at the cursor.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'textEditor.global.quickFixIndicatorDelay',
        title: 'Quick Fix Indicator Delay',
        description: 'How long the cursor rests before the lightbulb looks for fixes.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Instant' },
            { value: '250', label: '250 ms' },
            { value: '500', label: '500 ms' },
          ],
        },
        visibleWhen: { key: 'textEditor.global.quickFixIndicator', equals: [true] },
        default: 250,
      },
      {
        key: 'textEditor.global.unusualLineTerminators',
        title: 'Unusual Line Terminators',
        description:
          'What to do with Line Separator and Paragraph Separator characters found in a document.',
        control: {
          kind: 'select',
          options: [
            { value: 'ask', label: 'Ask' },
            { value: 'remove', label: 'Remove' },
            { value: 'ignore', label: 'Ignore' },
          ],
        },
        default: 'ask',
      },
      {
        key: 'textEditor.languageOverrides',
        title: 'Language Overrides',
        description:
          'Per-language overrides of the code settings, edited on each language page under Code › Languages.',
        control: { kind: 'custom', component: 'language-editor-overrides' },
        // C# ships with Allman braces, its own convention and Roslyn's default, over the global K&R —
        // an ordinary override, so the user can change or clear it like any other (#1177). Markdown
        // keeps trailing whitespace, where two spaces are a hard line break.
        default: {
          csharp: { braceStyle: 'allman' },
          markdown: { trimTrailingWhitespace: false },
        },
      },
    ],
  },
  {
    // What a save does to a file; the per-language overrides are edited on each language's page under
    // Code › Languages. An Auto Save after a delay leaves the text alone, as the user may be typing.
    id: 'code-saving',
    label: 'Code Saving',
    settings: [
      {
        key: 'textEditor.global.formatOnSave',
        title: 'Format on Save',
        description:
          "What a save lays out with the language's formatter. Changed Lines Only needs a formatter " +
          'that can format part of a file. An Auto Save after a delay never formats.',
        control: {
          kind: 'select',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'whole', label: 'Whole File' },
            { value: 'changed', label: 'Changed Lines Only' },
          ],
        },
        profileOverridable: true,
        default: 'off',
      },
      {
        key: 'textEditor.global.organiseImportsOnSave',
        title: 'Organise Imports on Save',
        description: "Sort and tidy the imports on save, using the language's own tools.",
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: false,
      },
      {
        key: 'textEditor.global.trimTrailingWhitespace',
        title: 'Trim Trailing Whitespace on Save',
        description: 'Remove whitespace at the end of each line on save.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: false,
      },
      {
        key: 'textEditor.global.insertFinalNewline',
        title: 'Insert Final Newline',
        description: 'End the file with a newline on save.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: false,
      },
      {
        key: 'textEditor.global.trimFinalNewlines',
        title: 'Trim Final Newlines',
        description: 'Remove blank lines after the last line of text on save.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: false,
      },
      {
        key: 'textEditor.global.addByteOrderMark',
        title: 'Add Byte-Order Mark to New Files',
        description: 'Start a new UTF-8 file with a byte-order mark the first time it is saved.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: false,
      },
      {
        key: 'textEditor.global.formatOnPaste',
        title: 'Format on Paste',
        description: "Lay out pasted text using the language's formatter.",
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: false,
      },
    ],
  },
  {
    // How the editor offers help: its hover cards and its completion list.
    id: 'code-suggestions',
    label: 'Code Suggestions and Hover',
    settings: [
      {
        key: 'textEditor.global.showHoverCards',
        title: 'Show Hover Cards',
        description:
          'When resting the pointer shows a card. While Holding means ⌥ on macOS, and Ctrl+Alt elsewhere. ⌘K ⌘I always shows one at the cursor.',
        control: {
          kind: 'select',
          options: [
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
            { value: 'while-holding', label: 'While Holding' },
          ],
        },
        default: 'on',
      },
      {
        key: 'textEditor.global.hoverDelay',
        title: 'Hover Delay',
        description: 'How long the pointer rests before a card shows.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '250', label: '250 ms' },
            { value: '500', label: '500 ms' },
            { value: '1000', label: '1000 ms' },
          ],
        },
        default: 500,
      },
      {
        key: 'textEditor.global.quickSuggestions',
        title: 'Quick Suggestions',
        description:
          'Where the completion list opens by itself as you type. ⌃Space always opens it.',
        control: {
          kind: 'select',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'code', label: 'Code Only' },
            { value: 'code-and-strings', label: 'Code and Strings' },
            { value: 'everywhere', label: 'Everywhere' },
          ],
        },
        profileOverridable: true,
        default: 'code',
      },
      {
        key: 'textEditor.global.quickSuggestionsDelay',
        title: 'Quick Suggestions Delay',
        description: 'How long after you stop typing the completion list opens by itself.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Instant' },
            { value: '100', label: '100 ms' },
            { value: '250', label: '250 ms' },
            { value: '500', label: '500 ms' },
          ],
        },
        default: 0,
      },
      {
        key: 'textEditor.global.suggestOnTriggerCharacters',
        title: 'Suggest on Trigger Characters',
        description:
          "Open the completion list on the language's own trigger characters, such as a dot.",
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.acceptSuggestionWith',
        title: 'Accept Suggestion With',
        description:
          'Which keys accept the focused completion. The other key does what it always does.',
        control: {
          kind: 'select',
          options: [
            { value: 'enter-and-tab', label: 'Enter and Tab' },
            { value: 'tab', label: 'Tab Only' },
            { value: 'enter', label: 'Enter Only' },
          ],
        },
        default: 'tab',
      },
      {
        key: 'textEditor.global.acceptOnCommitCharacter',
        title: 'Accept on Commit Character',
        description:
          'Accept the focused completion when you type a character it commits on, such as a dot after a member.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
      {
        key: 'textEditor.global.wordBasedSuggestions',
        title: 'Word-Based Suggestions',
        description: 'Where the completion list finds words, for a file no language server serves.',
        control: {
          kind: 'select',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'this-file', label: 'This File' },
            { value: 'all-open-files', label: 'All Open Files' },
          ],
        },
        profileOverridable: true,
        default: 'this-file',
      },
      {
        key: 'textEditor.global.snippetSuggestions',
        title: 'Snippet Suggestions',
        description: 'Where snippets sit in the completion list.',
        control: {
          kind: 'select',
          options: [
            { value: 'top', label: 'Top' },
            { value: 'inline', label: 'Inline' },
            { value: 'bottom', label: 'Bottom' },
            { value: 'none', label: 'None' },
          ],
        },
        profileOverridable: true,
        default: 'inline',
      },
      {
        key: 'textEditor.global.suggestionSelection',
        title: 'Suggestion Selection',
        description: 'Which completion is focused when the list opens.',
        control: {
          kind: 'select',
          options: [
            { value: 'first', label: 'First' },
            { value: 'recently-used', label: 'Recently Used' },
          ],
        },
        default: 'recently-used',
      },
      {
        key: 'textEditor.global.completionInsertMode',
        title: 'Completion Insert Mode',
        description:
          'Whether accepting a completion keeps the text after the cursor, or replaces it.',
        control: {
          kind: 'select',
          options: [
            { value: 'insert', label: 'Insert' },
            { value: 'replace', label: 'Replace' },
          ],
        },
        default: 'insert',
      },
      {
        key: 'textEditor.global.suggestionListSize',
        title: 'Suggestion List Size',
        description: 'How many rows the completion list shows before it scrolls.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '8', label: '8' },
            { value: '12', label: '12' },
            { value: '16', label: '16' },
            { value: '20', label: '20' },
          ],
        },
        default: 12,
      },
      {
        key: 'textEditor.global.parameterHints',
        title: 'Parameter Hints',
        description: 'Show the signature card as you type a call. ⌘⇧Space always shows it.',
        control: { kind: 'toggle' },
        profileOverridable: true,
        default: true,
      },
    ],
  },
  {
    id: 'markdown',
    label: 'Markdown',
    settings: [
      {
        key: 'markdownEditor.fontFamily',
        title: 'Body Font',
        description: 'Font family used for body text.',
        control: {
          kind: 'select',
          options: [{ value: 'System Default', label: 'System Default' }],
        },
        default: 'System Default',
      },
      {
        key: 'markdownEditor.monospaceFontFamily',
        title: 'Inline Code Font',
        description: 'Font family used for inline code. Code blocks follow the Code font.',
        control: {
          kind: 'select',
          options: [{ value: 'JetBrains Mono', label: 'JetBrains Mono' }],
        },
        default: 'JetBrains Mono',
      },
      {
        key: 'markdownEditor.fontSize',
        title: 'Font Size',
        description: 'Base font size in pixels.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '12', label: '12' },
            { value: '14', label: '14' },
            { value: '16', label: '16' },
            { value: '18', label: '18' },
            { value: '20', label: '20' },
            { value: '22', label: '22' },
            { value: '24', label: '24' },
            { value: '26', label: '26' },
            { value: '28', label: '28' },
            { value: '30', label: '30' },
            { value: '32', label: '32' },
          ],
        },
        default: 16,
      },
      {
        key: 'markdownEditor.marginSize',
        title: 'Container Width',
        description:
          'Maximum content width. Content is centred and capped at this width, and becomes fluid when the editor is narrower.',
        control: {
          kind: 'select',
          options: [
            { value: 'narrow', label: 'Narrow (1024px)' },
            { value: 'medium', label: 'Medium (1440px)' },
            { value: 'wide', label: 'Wide (1600px)' },
            { value: 'full-width', label: 'Full width' },
          ],
        },
        default: 'medium',
      },
      {
        key: 'markdownEditor.imageSizing',
        title: 'Image Sizing',
        description: 'How images are sized in the document.',
        control: {
          kind: 'select',
          options: [
            { value: 'fixed', label: 'Fixed' },
            { value: 'sizable', label: 'Sizable' },
          ],
        },
        default: 'fixed',
      },
      {
        key: 'markdownEditor.imageAlignment',
        title: 'Image Alignment',
        description: 'How images are horizontally aligned in the document.',
        control: {
          kind: 'select',
          options: [
            { value: 'left', label: 'Left' },
            { value: 'center', label: 'Center' },
            { value: 'right', label: 'Right' },
          ],
        },
        default: 'left',
      },
      {
        key: 'markdownEditor.maxImageWidth',
        title: 'Maximum Image Width',
        description: 'The widest an image is drawn, as a share of the text column.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '50', label: '50%' },
            { value: '75', label: '75%' },
            { value: '100', label: '100%' },
          ],
        },
        default: 100,
      },
      {
        key: 'markdownEditor.paragraphLineHeight',
        title: 'Paragraph Line Height',
        description: 'The line height of body text, as a multiple of the font size.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1.4', label: '1.4' },
            { value: '1.6', label: '1.6' },
            { value: '1.8', label: '1.8' },
            { value: '2', label: '2.0' },
          ],
        },
        default: 1.6,
      },
      {
        key: 'markdownEditor.headingScale',
        title: 'Heading Size Scale',
        description: 'How much larger than body text headings are set.',
        control: {
          kind: 'select',
          options: [
            { value: 'compact', label: 'Compact' },
            { value: 'standard', label: 'Standard' },
            { value: 'large', label: 'Large' },
          ],
        },
        default: 'standard',
      },
      {
        key: 'markdownEditor.underlineLinks',
        title: 'Underline Links',
        description: 'Underline a link only while the pointer is over it, or always.',
        control: {
          kind: 'select',
          options: [
            { value: 'hover', label: 'On Hover' },
            { value: 'always', label: 'Always' },
          ],
        },
        default: 'hover',
      },
      {
        key: 'markdownEditor.cursorBlinking',
        title: 'Cursor Blinking',
        description:
          "How the caret blinks in a Markdown document. Code's cursor is set separately.",
        control: {
          kind: 'select',
          options: [
            { value: 'blink', label: 'Blink' },
            { value: 'smooth', label: 'Smooth' },
            { value: 'phase', label: 'Phase' },
            { value: 'expand', label: 'Expand' },
            { value: 'solid', label: 'Solid' },
          ],
        },
        default: 'blink',
      },
      {
        key: 'markdownEditor.codeBlockLineNumbers',
        title: 'Code Block Line Numbers',
        description: 'Number the lines of code blocks. Off keeps them compact.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'markdownEditor.mermaidTheme',
        title: 'Mermaid Theme',
        description:
          "The theme diagrams are drawn in. Automatic follows Studio's light or dark theme.",
        control: {
          kind: 'select',
          options: [
            { value: 'automatic', label: 'Automatic' },
            { value: 'neutral', label: 'Neutral' },
            { value: 'forest', label: 'Forest' },
            { value: 'base', label: 'Base' },
          ],
        },
        default: 'automatic',
      },
      {
        key: 'markdownEditor.mermaidBodyFont',
        title: 'Use Body Font in Diagrams',
        description: "Set a diagram's labels in the Body Font, rather than the system's font.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.selectAllScope',
        title: 'Select All (Cmd/Ctrl+A)',
        description:
          'What Select All selects first. The Shift chord (Cmd/Ctrl+Shift+A) selects the other one.',
        control: {
          kind: 'select',
          options: [
            { value: 'block', label: 'Current block' },
            { value: 'document', label: 'Whole document' },
          ],
        },
        default: 'block',
      },
      {
        key: 'markdownEditor.printMargin',
        title: 'Print Margins',
        description:
          'The page margin applied when printing or exporting a Markdown document to PDF. Regular is double ' +
          'Narrow, and Wide is double Regular. Paper, orientation and the rest are under Application › ' +
          'Printing.',
        control: {
          kind: 'select',
          options: [
            { value: 'narrow', label: 'Narrow' },
            { value: 'regular', label: 'Regular' },
            { value: 'wide', label: 'Wide' },
          ],
        },
        default: 'regular',
      },
    ],
  },
  {
    // How Markdown documents are edited: images, links, conversions, the editor's helpers and pasting.
    id: 'markdown-editing',
    label: 'Markdown Editing',
    settings: [
      {
        key: 'markdownEditor.pastedImageStorage',
        title: 'Pasted Image Storage',
        description:
          'Where an image pasted or dropped into a document goes. A document never saved yet embeds it.',
        control: {
          kind: 'select',
          options: [
            { value: 'embed', label: 'Embed in the Document' },
            { value: 'beside', label: 'Save Beside the Document' },
            { value: 'folder', label: 'Save in a Folder' },
          ],
        },
        default: 'folder',
      },
      {
        key: 'markdownEditor.pastedImageFolder',
        title: 'Pasted Image Folder',
        description: 'The folder beside the document that pasted images are saved in.',
        control: { kind: 'text', placeholder: 'assets' },
        visibleWhen: { key: 'markdownEditor.pastedImageStorage', equals: ['folder'] },
        default: 'assets',
      },
      {
        key: 'markdownEditor.insertedImagePaths',
        title: 'Inserted Image Paths',
        description:
          'How the path to a local image is written. Relative needs a document that has been saved.',
        control: {
          kind: 'select',
          options: [
            { value: 'relative', label: 'Relative' },
            { value: 'absolute', label: 'Absolute' },
          ],
        },
        default: 'relative',
      },
      {
        key: 'markdownEditor.openLinks',
        title: 'Open Links',
        description:
          'What opens a link in a document. Its tooltip offers to open it whichever you choose.',
        control: {
          kind: 'select',
          options: [
            { value: 'modifier', label: MODIFIER_CLICK },
            { value: 'click', label: 'Click' },
            { value: 'tooltip', label: 'Tooltip Only' },
          ],
        },
        default: 'modifier',
      },
      {
        key: 'markdownEditor.renderHtmlBlocks',
        title: 'Render HTML Blocks',
        description:
          'Render raw HTML through the sanitiser, which never lets a script through, or show it as text.',
        control: {
          kind: 'select',
          options: [
            { value: 'safe', label: 'Safe Subset' },
            { value: 'text', label: 'Show as Text' },
          ],
        },
        default: 'safe',
      },
      {
        key: 'markdownEditor.convertEmoji',
        title: 'Convert Emoji Shortcodes',
        description: 'Show a shortcode such as :smile: as its emoji.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.convertAlerts',
        title: 'Auto-Convert GitHub Alerts',
        description: 'Turn a quote into an alert as you type its [!NOTE] marker.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.subSuperscriptShortcuts',
        title: 'Sub/Superscript Shortcuts',
        description: 'Turn ~text~ into subscript and ^text^ into superscript as you type.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.colourSwatches',
        title: 'Colour Swatches in Inline Code',
        description: 'Show a swatch beside a colour written in inline code.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.floatingToolbar',
        title: 'Floating Formatting Toolbar',
        description: 'Show formatting buttons above selected text.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'markdownEditor.blockHandles',
        title: 'Block Handles',
        description: 'Show the handle beside a block that drags it and adds a block under it.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.slashMenu',
        title: 'Slash Menu',
        description: 'Open the block menu when you type a slash on an empty line.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.mathBlocks',
        title: 'Math Blocks Show',
        description:
          'What a math block shows while the caret is elsewhere: the equation, or its LaTeX.',
        control: {
          kind: 'select',
          options: [
            { value: 'preview', label: 'Preview' },
            { value: 'source', label: 'Source' },
          ],
        },
        default: 'preview',
      },
      {
        key: 'markdownEditor.smartPunctuation',
        title: 'Smart Punctuation',
        description:
          'Turn straight quotes into curly ones, three dots into an ellipsis and two hyphens into a dash as you type.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'markdownEditor.undoHistory',
        title: 'Undo History',
        description: 'How many steps Undo can go back in a document.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '100', label: '100 Steps' },
            { value: '250', label: '250 Steps' },
            { value: '500', label: '500 Steps' },
            { value: '1000', label: '1000 Steps' },
          ],
        },
        default: 100,
      },
      {
        key: 'markdownEditor.defaultPaste',
        title: 'Default Paste',
        description:
          'How text on the clipboard pastes: read as Markdown, as plain text, or as a code block. The ribbon offers the others.',
        control: {
          kind: 'select',
          options: [
            { value: 'markdown', label: 'Markdown' },
            { value: 'plain', label: 'Plain Text' },
            { value: 'code', label: 'Code Block' },
          ],
        },
        default: 'markdown',
      },
      {
        key: 'markdownEditor.richPaste',
        title: 'Rich Paste Formatting',
        description:
          'How much formatting survives a paste from a web page or a word processor. Basic Only keeps emphasis, links, lists and headings.',
        control: {
          kind: 'select',
          options: [
            { value: 'keep', label: 'Keep' },
            { value: 'basic', label: 'Basic Only' },
            { value: 'none', label: 'None' },
          ],
        },
        default: 'keep',
      },
      {
        key: 'markdownEditor.openFilesIn',
        title: 'Open Markdown Files In',
        description:
          'Which editor a Markdown file opens in: the visual editor, or the code editor on its source.',
        control: {
          kind: 'select',
          options: [
            { value: 'visual', label: 'Visual' },
            { value: 'source', label: 'Source' },
          ],
        },
        default: 'visual',
      },
      {
        key: 'markdownEditor.outlineDepth',
        title: 'Outline Depth',
        description:
          'The deepest heading level the Outline panel lists. It shows that level and above.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: 'Heading Level 1' },
            { value: '2', label: 'Heading Level 2' },
            { value: '3', label: 'Heading Level 3' },
            { value: '4', label: 'Heading Level 4' },
            { value: '5', label: 'Heading Level 5' },
            { value: '6', label: 'Heading Level 6' },
          ],
        },
        default: 6,
      },
    ],
  },
  {
    // Checking and reading a Markdown document: spelling, review rules, Read Aloud and reading time.
    id: 'markdown-review',
    label: 'Markdown Review and Reading',
    settings: [
      {
        key: 'markdownEditor.checkSpelling',
        title: 'Check Spelling as You Type',
        description:
          'Underline misspelled words in the document, whether or not the Review panel is open. Spell Checking under Application › General has to be on too.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'spelling.personalDictionary',
        title: 'Personal Dictionary',
        description:
          'Words never marked as misspelled, in Markdown review or in any text box. Shared with ' +
          "the system's own dictionary on macOS and Windows.",
        control: { kind: 'custom', component: 'personal-dictionary' },
        default: [],
      },
      {
        key: 'markdownEditor.reviewRepeatedWord',
        title: 'Review Repeated Words',
        description: 'Flag a word written twice in a row.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.reviewPassiveVoice',
        title: 'Review Passive Voice',
        description: 'Flag sentences written in the passive voice.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.reviewArticleAgreement',
        title: 'Review Article Agreement',
        description: 'Flag "a" written before a vowel.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.reviewWeakIntensifier',
        title: 'Review Weak Intensifiers',
        description: 'Flag "very" and "really".',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.reviewSerialComma',
        title: 'Serial Comma',
        description: 'Ask for a comma before the last item of a list, flag one, or say nothing.',
        control: {
          kind: 'select',
          options: [
            { value: 'require', label: 'Require' },
            { value: 'forbid', label: 'Forbid' },
            { value: 'off', label: 'Off' },
          ],
        },
        default: 'require',
      },
      {
        key: 'markdownEditor.readAloudVoice',
        title: 'Read Aloud Voice',
        description:
          'The voice documents are read in. The Reader panel can change it for a session.',
        control: { kind: 'custom', component: 'read-aloud-voice' },
        default: '',
      },
      {
        key: 'markdownEditor.enhancedVoicesOnly',
        title: 'Show Only Enhanced Voices',
        description:
          'List only the higher-quality voices. All voices are listed when none are installed.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.readAloudSpeed',
        title: 'Read Aloud Speed',
        description: 'How fast documents are read.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0.5', label: '0.5×' },
            { value: '0.75', label: '0.75×' },
            { value: '1', label: '1×' },
            { value: '1.25', label: '1.25×' },
            { value: '1.5', label: '1.5×' },
            { value: '2', label: '2×' },
          ],
        },
        default: 1,
      },
      {
        key: 'markdownEditor.readAloudPitch',
        title: 'Read Aloud Pitch',
        description: 'The pitch of the reading voice.',
        control: {
          kind: 'select',
          options: [
            { value: 'low', label: 'Low' },
            { value: 'normal', label: 'Normal' },
            { value: 'high', label: 'High' },
          ],
        },
        default: 'normal',
      },
      {
        key: 'markdownEditor.readAloudVolume',
        title: 'Read Aloud Volume',
        description: 'How loud documents are read.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '25', label: '25%' },
            { value: '50', label: '50%' },
            { value: '75', label: '75%' },
            { value: '100', label: '100%' },
          ],
        },
        default: 100,
      },
      {
        key: 'markdownEditor.readAlongHighlight',
        title: 'Read-Along Highlight',
        description: 'What is highlighted as a document is read.',
        control: {
          kind: 'select',
          options: [
            { value: 'word', label: 'Word' },
            { value: 'sentence', label: 'Sentence' },
            { value: 'none', label: 'None' },
          ],
        },
        default: 'word',
      },
      {
        key: 'markdownEditor.followSpokenWord',
        title: 'Follow Spoken Word',
        description: 'Scroll the document to keep the word being read in view.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'markdownEditor.readingSpeed',
        title: 'Reading Speed',
        description: "The words per minute behind the status strip's reading time.",
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '150', label: '150 Words per Minute' },
            { value: '200', label: '200 Words per Minute' },
            { value: '250', label: '250 Words per Minute' },
            { value: '300', label: '300 Words per Minute' },
          ],
        },
        default: 200,
      },
    ],
  },
  {
    id: 'images',
    label: 'Images',
    settings: [
      {
        key: 'imageViewer.zoomOnOpen',
        title: 'Zoom on Open',
        description: 'How large an image first shows.',
        control: {
          kind: 'select',
          options: [
            { value: 'fit', label: 'Fit' },
            { value: 'actual', label: 'Actual Size' },
          ],
        },
        default: 'fit',
      },
      {
        key: 'imageViewer.enlargeSmallImages',
        title: 'Enlarge Small Images to Fit',
        description: 'Scale an image smaller than the window up to fill it when fitting.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'imageViewer.defaultBackground',
        title: 'Default Background',
        description: 'What an image is shown against. The ribbon changes it for that image only.',
        control: {
          kind: 'select',
          options: [
            { value: 'checker', label: 'Checkerboard' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
            { value: 'theme', label: 'Theme' },
          ],
        },
        default: 'checker',
      },
      {
        key: 'imageViewer.checkerboardSize',
        title: 'Checkerboard Size',
        description: 'The size of the checkerboard squares.',
        control: {
          kind: 'select',
          options: [
            { value: 'small', label: 'Small' },
            { value: 'medium', label: 'Medium' },
            { value: 'large', label: 'Large' },
          ],
        },
        default: 'medium',
      },
      {
        key: 'imageViewer.smoothing',
        title: 'Image Smoothing',
        description: 'How a scaled image is drawn. Automatic shows the pixels from 400% up.',
        control: {
          kind: 'select',
          options: [
            { value: 'automatic', label: 'Automatic' },
            { value: 'smooth', label: 'Always Smooth' },
            { value: 'sharp', label: 'Always Sharp' },
          ],
        },
        default: 'automatic',
      },
      {
        key: 'imageViewer.mouseWheel',
        title: 'Mouse Wheel',
        description: 'What the wheel does over an image. Holding ⌘ (Ctrl elsewhere) always zooms.',
        control: {
          kind: 'select',
          options: [
            { value: 'scroll', label: 'Scroll' },
            { value: 'zoom', label: 'Zoom' },
          ],
        },
        default: 'scroll',
      },
      {
        key: 'imageViewer.undoHistory',
        title: 'Undo History',
        description: 'How many edits Undo can go back. Each one holds a whole image in memory.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '10', label: '10 Edits' },
            { value: '20', label: '20 Edits' },
            { value: '50', label: '50 Edits' },
          ],
        },
        default: 20,
      },
      {
        key: 'imageViewer.saveQuality',
        title: 'Save Quality',
        description: 'The quality an edited JPEG or WebP is saved back at.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '75', label: '75%' },
            { value: '85', label: '85%' },
            { value: '92', label: '92%' },
            { value: '100', label: '100%' },
          ],
        },
        default: 92,
      },
      {
        key: 'imageViewer.fallbackSaveFormat',
        title: 'Fallback Save Format',
        description:
          "What saving an edited GIF, BMP, ICO or AVIF does, since those can't be written back: offer to save it as a PNG or a WebP, or open the export tool to ask.",
        control: {
          kind: 'select',
          options: [
            { value: 'png', label: 'PNG' },
            { value: 'webp', label: 'WebP' },
            { value: 'ask', label: 'Ask' },
          ],
        },
        default: 'png',
      },
      {
        key: 'imageViewer.openIn',
        title: 'Open Images In',
        description:
          'Where an image from a workspace opens: beside its documents, or in a tab of its own.',
        control: {
          kind: 'select',
          options: [
            { value: 'workspace', label: 'Workspace' },
            { value: 'tab', label: 'New Tab' },
          ],
        },
        default: 'workspace',
      },
      {
        key: 'imageViewer.openSvgAs',
        title: 'Open SVG Files As',
        description:
          "Whether an SVG opens as a picture or as its source. Either way, the Explorer's menu offers Open as Code.",
        control: {
          kind: 'select',
          options: [
            { value: 'image', label: 'Image' },
            { value: 'code', label: 'Code' },
          ],
        },
        default: 'image',
      },
    ],
  },
  {
    id: 'binary',
    label: 'Binary',
    settings: [
      {
        key: 'binaryEditor.bytesPerRow',
        title: 'Bytes per Row',
        description: 'How many bytes a row starts with. The ribbon changes it per file.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '8', label: '8' },
            { value: '16', label: '16' },
            { value: '32', label: '32' },
            { value: '64', label: '64' },
          ],
        },
        default: 16,
      },
      {
        key: 'binaryEditor.byteGrouping',
        title: 'Byte Grouping',
        description: 'Set a gap after every few bytes in a row.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'None' },
            { value: '2', label: '2 Bytes' },
            { value: '4', label: '4 Bytes' },
            { value: '8', label: '8 Bytes' },
          ],
        },
        default: 0,
      },
      {
        key: 'binaryEditor.hexCase',
        title: 'Hex Letter Case',
        description: 'Whether hex is shown in upper or lower case. Copy follows it.',
        control: {
          kind: 'select',
          options: [
            { value: 'upper', label: 'Upper' },
            { value: 'lower', label: 'Lower' },
          ],
        },
        default: 'upper',
      },
      {
        key: 'binaryEditor.showTextColumn',
        title: 'Show Text Column',
        description: 'Show the bytes as text beside their hex.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'binaryEditor.textEncoding',
        title: 'Text Column Encoding',
        description: 'How the text column reads the bytes.',
        control: {
          kind: 'select',
          options: [
            { value: 'ascii', label: 'ASCII' },
            { value: 'latin1', label: 'Latin-1' },
            { value: 'utf8', label: 'UTF-8' },
          ],
        },
        visibleWhen: { key: 'binaryEditor.showTextColumn', equals: [true] },
        default: 'ascii',
      },
      {
        key: 'binaryEditor.addressFormat',
        title: 'Address Format',
        description: "How a row's offset is written: hex split into two halves, hex, or decimal.",
        control: {
          kind: 'select',
          options: [
            { value: 'hex-split', label: 'Hex Split' },
            { value: 'hex', label: 'Hex' },
            { value: 'decimal', label: 'Decimal' },
          ],
        },
        default: 'hex-split',
      },
      {
        key: 'binaryEditor.typingMode',
        title: 'Typing Mode',
        description: 'Whether typing replaces bytes or adds them. The ribbon changes it per file.',
        control: {
          kind: 'select',
          options: [
            { value: 'overwrite', label: 'Overwrite' },
            { value: 'insert', label: 'Insert' },
          ],
        },
        default: 'overwrite',
      },
      {
        key: 'binaryEditor.openReadOnly',
        title: 'Open Read-Only',
        description: "Open files locked against typing. The ribbon's Edit button unlocks one.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'binaryEditor.jumpOnOpen',
        title: 'Jump on Open',
        description: 'Where an executable opens: at its entry point, or at the start of the file.',
        control: {
          kind: 'select',
          options: [
            { value: 'entry', label: 'Entry Point' },
            { value: 'start', label: 'Start of File' },
          ],
        },
        default: 'entry',
      },
      {
        key: 'binaryEditor.copyFormat',
        title: 'Copy Format',
        description: "How the ribbon's Copy writes the selected bytes.",
        control: {
          kind: 'select',
          options: [
            { value: 'hex', label: 'Hex' },
            { value: '0x', label: '0x List' },
            { value: 'c-array', label: 'C Array' },
            { value: 'base64', label: 'Base64' },
            { value: 'text', label: 'Text' },
          ],
        },
        default: 'hex',
      },
      {
        key: 'binaryEditor.inspectorEndian',
        title: 'Inspector Byte Order',
        description:
          'The byte order the Inspector starts with. Its own switch changes it for the session.',
        control: {
          kind: 'select',
          options: [
            { value: 'little', label: 'Little Endian' },
            { value: 'big', label: 'Big Endian' },
          ],
        },
        default: 'little',
      },
      {
        key: 'binaryEditor.inspectorSign',
        title: 'Inspector Integers',
        description: 'Whether the Inspector starts with signed or unsigned integers.',
        control: {
          kind: 'select',
          options: [
            { value: 'signed', label: 'Signed' },
            { value: 'unsigned', label: 'Unsigned' },
          ],
        },
        default: 'signed',
      },
      {
        key: 'binaryEditor.doubleClickSelects',
        title: 'Double-Click Selects',
        description:
          'What a double-click on a byte selects: the instruction around it, or the byte itself.',
        control: {
          kind: 'select',
          options: [
            { value: 'instruction', label: 'Instruction' },
            { value: 'byte', label: 'Byte' },
          ],
        },
        default: 'instruction',
      },
      {
        key: 'binaryEditor.loadSymbolFiles',
        title: 'Load Symbol Files (PDB)',
        description: 'Give a decoder the .pdb beside a file, so its listing can name things.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'binaryEditor.decodeLimit',
        title: 'Decode Limit',
        description:
          'The largest file a whole-file decoder reads. A file over it says so in the Assembly panel.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '64', label: '64 MB' },
            { value: '256', label: '256 MB' },
            { value: '0', label: 'No Limit' },
          ],
        },
        default: 64,
      },
    ],
  },
  {
    id: 'vc-fetch',
    label: 'Fetch, Pull and Push',
    settings: [
      {
        key: 'versionControl.autoFetchMinutes',
        title: 'Auto-Fetch Interval',
        description:
          'How often an open repository fetches its remotes in the background, so ahead and behind ' +
          'counts stay current.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Off' },
            { value: '5', label: 'Every 5 minutes' },
            { value: '15', label: 'Every 15 minutes' },
            { value: '30', label: 'Every 30 minutes' },
          ],
        },
        default: 15,
      },
      {
        key: 'versionControl.fetchOnLoad',
        title: 'Fetch on Load',
        description: 'Fetch as soon as a repository opens, whatever the interval.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'versionControl.defaultRemote',
        title: 'Default Remote',
        description:
          'The remote a branch with no upstream is pushed to, and the one whose code host is used ' +
          'when a repository has several. Falls back to the first remote when it has none by this name.',
        control: { kind: 'text', placeholder: 'origin' },
        default: 'origin',
      },
      {
        key: 'versionControl.pruneOnFetch',
        title: 'Prune on Fetch',
        description:
          'Remove remote-tracking branches that were deleted on the remote whenever you fetch. Off ' +
          'by default because it deletes; Prune on a remote still does it on request.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'versionControl.pullMode',
        title: 'Pull Mode',
        description: "How a pull brings in the upstream's commits.",
        control: {
          kind: 'select',
          options: [
            { value: 'config', label: "Follow git's configuration" },
            { value: 'merge', label: 'Merge' },
            { value: 'rebase', label: 'Rebase' },
            { value: 'ff-only', label: 'Fast-forward only' },
          ],
        },
        default: 'config',
      },
      {
        key: 'versionControl.setUpstreamOnPush',
        title: 'Set Upstream Automatically on Push',
        description:
          'When a branch with no upstream is first pushed, set the remote branch as its upstream, or ' +
          'ask first.',
        control: {
          kind: 'select',
          options: [
            { value: 'automatic', label: 'Automatic' },
            { value: 'ask', label: 'Ask' },
          ],
        },
        default: 'automatic',
      },
      {
        key: 'versionControl.networkTimeoutMinutes',
        title: 'Git Network Timeout',
        description:
          'How long a fetch, pull or push may take before it is stopped. Cloning keeps its own, longer limit.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1 minute' },
            { value: '2', label: '2 minutes' },
            { value: '5', label: '5 minutes' },
            { value: '10', label: '10 minutes' },
            { value: '0', label: 'No limit' },
          ],
        },
        default: 2,
      },
    ],
  },
  {
    id: 'vc-commits',
    label: 'Commits and Branches',
    settings: [
      {
        key: 'versionControl.includeUntrackedInCommit',
        title: 'Include Untracked Files in Commit by Default',
        description:
          'Tick new files git is not yet tracking when the commit panel opens. You can always tick ' +
          'or untick each file.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'versionControl.checkOutNewBranch',
        title: 'Check Out New Branch by Default',
        description: 'Start the New Branch dialog with Check Out ticked.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'versionControl.signCommits',
        title: 'Sign Commits',
        description:
          "Sign each commit with your GPG or SSH signing key, or leave it to git's configuration.",
        control: {
          kind: 'select',
          options: [
            { value: 'config', label: "Follow git's configuration" },
            { value: 'always', label: 'Always' },
            { value: 'never', label: 'Never' },
          ],
        },
        default: 'config',
      },
      {
        key: 'versionControl.signOff',
        title: 'Add Signed-off-by',
        description: 'Add a Signed-off-by line with your name and email to each commit message.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'versionControl.runCommitHooks',
        title: 'Run Commit Hooks',
        description: "Run the repository's pre-commit and commit-msg hooks when committing.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'versionControl.stashIncludesUntracked',
        title: 'Stash Includes Untracked Files',
        description: 'Stash new files git is not tracking along with your other changes.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'versionControl.defaultBranchName',
        title: 'Default Branch Name for New Repositories',
        description:
          "The first branch of a repository Studio creates. Leave empty to use git's own default.",
        control: { kind: 'text', placeholder: 'main' },
        default: 'main',
      },
    ],
  },
  {
    id: 'vc-history',
    label: 'History',
    settings: [
      {
        key: 'versionControl.historyDateFormat',
        title: 'History Date Format',
        description: 'How commit dates read in the history.',
        control: {
          kind: 'select',
          options: [
            { value: 'relative', label: 'Relative (3 days ago)' },
            { value: 'absolute', label: 'Absolute (date and time)' },
            { value: 'both', label: 'Both' },
          ],
        },
        default: 'relative',
      },
      {
        key: 'versionControl.historyPageSize',
        title: 'History Page Size',
        description:
          'How many commits the history loads at a time; Load More brings the next page.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '100', label: '100 commits' },
            { value: '250', label: '250 commits' },
            { value: '500', label: '500 commits' },
            { value: '1000', label: '1,000 commits' },
          ],
        },
        default: 500,
      },
    ],
  },
  {
    id: 'vc-hosting',
    label: 'Hosting',
    // Where a user looks when an agent used gh behind the hosting plugin's back (#1634); the switch
    // itself lives with the agents' other permissions.
    footer: $localize`:Hint beneath the Hosting settings, pointing to the AI setting that blocks the host's CLI:To stop agents running a code host's own command-line tool, such as gh for GitHub, turn on Keep Agents off the Code Host's Command-Line Tool in Artificial Intelligence › Security & Permissions.`,
    settings: [
      {
        key: 'versionControl.hostingRefreshSeconds',
        title: 'Hosting Refresh Interval',
        description:
          'How often the pull requests, issues and CI runs you have open are re-read from the code ' +
          'host. Unchanged lists cost nothing against its rate limit.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Off' },
            { value: '30', label: 'Every 30 seconds' },
            { value: '60', label: 'Every minute' },
            { value: '300', label: 'Every 5 minutes' },
          ],
        },
        default: 60,
      },
      {
        key: 'versionControl.hostingListSize',
        title: 'Hosting List Size',
        description:
          'How many pull requests, issues or CI runs a list shows; Load More brings more.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '25', label: '25' },
            { value: '50', label: '50' },
            { value: '100', label: '100' },
          ],
        },
        default: 50,
      },
      {
        key: 'versionControl.ciRunsScope',
        title: 'CI Runs Scope',
        description: "Show CI runs for every branch, or only the checked-out branch's.",
        control: {
          kind: 'select',
          options: [
            { value: 'all', label: 'All branches' },
            { value: 'branch', label: 'Current branch' },
          ],
        },
        default: 'all',
      },
      {
        key: 'versionControl.pullRequestAndIssueStates',
        title: 'PR and Issue States',
        description:
          'Show only open pull requests and issues, or every state. The panel can switch for the ' +
          'session without changing this.',
        control: {
          kind: 'select',
          options: [
            { value: 'open', label: 'Open' },
            { value: 'all', label: 'All' },
          ],
        },
        default: 'open',
      },
    ],
  },
  {
    id: 'vc-cloning',
    label: 'Cloning',
    settings: [
      {
        key: 'versionControl.askWhereToClone',
        title: 'Ask Where to Clone Each Time',
        description:
          'Choose the folder for every clone. When off, clones go straight into the Default Clone ' +
          'Folder.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'versionControl.cloneProtocol',
        title: 'Clone Protocol',
        description:
          'Which address a repository from a signed-in host clones from. SSH needs a key the host ' +
          'knows; a typed URL is cloned as typed.',
        control: {
          kind: 'select',
          options: [
            { value: 'https', label: 'HTTPS' },
            { value: 'ssh', label: 'SSH' },
          ],
        },
        default: 'https',
      },
      {
        key: 'versionControl.cloneSubmodules',
        title: 'Include Submodules',
        description: "Clone a repository's submodules along with it.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'versionControl.shallowClone',
        title: 'Shallow Clone',
        description:
          'Fetch the full history, or only the latest commit of each branch: faster for large ' +
          'repositories, with older history left out.',
        control: {
          kind: 'select',
          options: [
            { value: 'full', label: 'Full History' },
            { value: 'latest', label: 'Latest Commit Only' },
          ],
        },
        default: 'full',
      },
    ],
  },
  {
    id: 'terminal',
    label: 'Terminal',
    settings: [
      {
        key: 'terminal.defaultShell',
        title: 'Default Shell',
        description:
          'The shell a new terminal starts with. Choose from the shells installed on your system, or use the system default.',
        control: { kind: 'custom', component: 'terminal-default-shell' },
        default: '',
      },
      {
        // Keyed under ai., where it began, so a choice made before it moved to Terminal is kept.
        key: 'ai.agentShell',
        title: 'Agent Shell',
        description:
          'The shell whose profile the agent sources its environment (PATH, tokens) from. Choose an ' +
          'installed shell, or use the default login shell.',
        control: { kind: 'custom', component: 'ai-agent-shell' },
        default: '',
      },
      {
        key: 'terminal.shellArguments',
        title: 'Shell Arguments',
        description:
          'Arguments a new terminal starts its shell with, written as on a command line, such as ' +
          '--norc. Quote an argument that holds spaces.',
        control: { kind: 'text', placeholder: 'None' },
        default: '',
      },
      {
        key: 'terminal.loginShell',
        title: 'Start as Login Shell',
        description:
          'Start the shell as a login shell, so it reads your login profile (.zprofile, ' +
          '.bash_profile) as well.',
        platforms: ['darwin', 'linux'],
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'terminal.confirmClose',
        title: 'Confirm Before Closing a Running Terminal',
        description:
          'Ask before closing a terminal: every time, only while a program other than the shell is ' +
          'running in it, or never.',
        control: {
          kind: 'select',
          options: [
            { value: 'always', label: 'Always' },
            { value: 'running', label: 'When Running' },
            { value: 'never', label: 'Never' },
          ],
        },
        default: 'running',
      },
      {
        key: 'terminal.onShellExit',
        title: 'When the Shell Exits',
        description:
          'Keep a terminal open with its output when its shell exits, close it, or close it only ' +
          'when the shell exited without an error. A run or task always stays, to show how it ended.',
        control: {
          kind: 'select',
          options: [
            { value: 'keep', label: 'Keep Open' },
            { value: 'close', label: 'Close' },
            { value: 'close-if-clean', label: 'Close If Clean' },
          ],
        },
        default: 'keep',
      },
    ],
  },
  {
    id: 'terminal-appearance',
    label: 'Terminal Appearance',
    settings: [
      {
        key: 'terminal.fontFamily',
        title: 'Font Family',
        description:
          "The terminal's font: the one Code › Appearance uses, or a monospace font of its own. " +
          'Only installed fonts are offered.',
        control: {
          kind: 'select',
          options: [{ value: TERMINAL_FONT_SAME_AS_CODE, label: 'Same as Code' }],
        },
        default: TERMINAL_FONT_SAME_AS_CODE,
      },
      {
        key: 'terminal.fontSize',
        title: 'Font Size',
        description:
          "The terminal's font size: Code's, or a size of its own. Either way it follows the " +
          'editor zoom.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Same as Code' },
            { value: '10', label: '10' },
            { value: '11', label: '11' },
            { value: '12', label: '12' },
            { value: '13', label: '13' },
            { value: '14', label: '14' },
            { value: '16', label: '16' },
            { value: '18', label: '18' },
            { value: '20', label: '20' },
            { value: '24', label: '24' },
          ],
        },
        default: 0,
      },
      {
        key: 'terminal.scrollback',
        title: 'Scrollback Lines',
        description:
          'How many lines of output a terminal keeps above the screen. More lines use more memory.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1000', label: '1,000' },
            { value: '5000', label: '5,000' },
            { value: '10000', label: '10,000' },
            { value: '50000', label: '50,000' },
          ],
        },
        default: 5000,
      },
      {
        key: 'terminal.cursorStyle',
        title: 'Cursor Style',
        description: "The shape of the terminal's cursor.",
        control: {
          kind: 'select',
          options: [
            { value: 'block', label: 'Block' },
            { value: 'bar', label: 'Bar' },
            { value: 'underline', label: 'Underline' },
          ],
        },
        default: 'block',
      },
      {
        key: 'terminal.cursorBlink',
        title: 'Cursor Blink',
        description: "Blink the terminal's cursor. A read-only task's console never blinks.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'terminal.renderer',
        title: 'Renderer',
        description:
          'Draw terminals on the GPU, which keeps heavy output smooth, or with the standard ' +
          'renderer, which can fix drawing glitches. The GPU is used only while Graphics ' +
          'Acceleration is on.',
        control: {
          kind: 'select',
          options: [
            { value: 'gpu', label: 'GPU' },
            { value: 'standard', label: 'Standard' },
          ],
        },
        default: 'gpu',
      },
    ],
  },
  {
    id: 'terminal-input',
    label: 'Terminal Input',
    settings: [
      {
        key: 'terminal.optionAsMeta',
        title: 'Use Option as Meta',
        description:
          'Send Option-key chords to the shell as Meta (Alt), for word movement and shortcuts in ' +
          'programs like Emacs. Off types the characters Option makes, such as # and €.',
        platforms: ['darwin'],
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'terminal.copyOnSelect',
        title: 'Copy on Select',
        description: 'Copy text to the clipboard as soon as it is selected in a terminal.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'terminal.rightClick',
        title: 'Right-Click',
        description:
          "What a right-click in a terminal does. A right-click on a link always opens the link's " +
          'menu.',
        control: {
          kind: 'select',
          options: [
            { value: 'menu', label: 'Menu (Copy, Paste, Clear, Find)' },
            { value: 'paste', label: 'Paste' },
            { value: 'select-word', label: 'Select Word' },
          ],
        },
        default: 'menu',
      },
      {
        key: 'terminal.warnMultiLinePaste',
        title: 'Warn Before Multi-Line Paste',
        description:
          'Ask before pasting text of more than one line, which a shell may run line by line as ' +
          'soon as it arrives.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'terminal.linkOpening',
        title: 'Link Opening',
        description:
          'How addresses and file paths in terminal output open. Off leaves them as plain text.',
        control: {
          kind: 'select',
          options: [
            { value: 'modifier', label: MODIFIER_CLICK },
            { value: 'click', label: 'Click' },
            { value: 'off', label: 'Off' },
          ],
        },
        default: 'modifier',
      },
      {
        key: 'terminal.bell',
        title: 'Bell',
        description: 'What a terminal does when a program rings its bell.',
        control: {
          kind: 'select',
          options: [
            { value: 'none', label: 'None' },
            { value: 'sound', label: 'Sound' },
            { value: 'visual', label: 'Visual (Flash the Terminal)' },
          ],
        },
        default: 'none',
      },
    ],
  },
  {
    id: 'keyboard',
    label: 'Keyboard',
    settings: [
      {
        key: 'keyboard.overrides',
        title: 'Shortcuts',
        description: 'The keyboard shortcuts for each view, customisable per command.',
        control: { kind: 'custom', component: 'keyboard-bindings' },
        default: {},
      },
    ],
  },
  {
    id: 'ai',
    label: 'AI',
    settings: [
      {
        key: 'ai.connections',
        title: 'Connections',
        description:
          'The configured AI provider connections (each a back-end, credential, and model list).',
        control: { kind: 'custom', component: 'ai-connections' },
        default: SEED_CONNECTIONS,
      },
      {
        key: 'ai.activeConnectionId',
        title: 'Active Connection',
        description: 'The connection the agent runs turns through.',
        control: { kind: 'custom', component: 'ai-connections' },
        default: DEFAULT_CONNECTION_ID,
      },
      {
        key: 'ai.connectionModels',
        title: 'Selected Models',
        description:
          "The model last selected per connection. A missing entry uses the connection's default.",
        control: { kind: 'custom', component: 'ai-connections' },
        default: {},
      },
      {
        key: 'ai.connectionsFormat',
        title: 'Connections Format',
        description:
          'The format the stored connections are in. Written by the settings migration, never by hand.',
        control: { kind: 'custom', component: 'ai-connections' },
        default: 1,
      },
      {
        key: 'ai.autoScroll',
        title: 'Auto-Scroll Transcripts',
        description:
          'Keep agent conversations pinned to the newest message as the response streams. Scrolling ' +
          'up pauses the follow; scrolling back to the bottom resumes it. Applies to every agent view.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'ai.conversationTextSize',
        title: 'Conversation Text Size',
        description:
          'How large agent conversations render: the transcript, and the prompt you type into. ' +
          'Applies to every agent view.',
        control: {
          kind: 'select',
          options: [
            { value: 'small', label: 'Small' },
            { value: 'medium', label: 'Medium' },
            { value: 'large', label: 'Large' },
          ],
        },
        default: 'medium',
      },
      {
        key: 'ai.reportBackgroundTasks',
        title: 'Report Background Tasks Back',
        description:
          'When a task the agent backgrounded finishes, let the agent pick the conversation back up ' +
          'and tell you what it found, rather than only noting that it finished. The agent resumes on ' +
          'its own and spends tokens to do it, so turn this off to keep an idle conversation idle.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'ai.permissionPosture',
        title: 'Permission Posture',
        description:
          'How much agents may do without asking first. Prompt All asks for everything not ' +
          'Denied; Custom uses the level of each permission; Allow All allows everything not Denied.',
        control: {
          kind: 'select',
          options: [
            { value: 'prompt', label: 'Prompt All' },
            { value: 'custom', label: 'Custom' },
            { value: 'auto-all', label: 'Allow All' },
          ],
        },
        default: 'prompt',
      },
      {
        key: 'ai.remoteControlPosture',
        title: 'Remote Control Posture',
        description:
          'How much a remote peer may do on an agent you expose. Each agent chooses only whether it ' +
          'is exposed; this decides what that exposure means.',
        control: {
          kind: 'select',
          options: [
            { value: 'control', label: 'Full Control' },
            { value: 'mirror', label: 'Read-Only' },
          ],
        },
        default: 'control',
      },
      {
        key: 'ai.permissionLevels',
        title: 'Permissions',
        description:
          'What agents may do, each Allowed, Ask or Denied. Custom uses these levels as set; ' +
          'under Prompt All and Allow All, Denied still stands.',
        control: { kind: 'custom', component: 'ai-permission-levels' },
        default: {},
      },
      {
        key: 'ai.deniedTools',
        title: 'Denied Tools',
        description:
          'Tools denied by an earlier version that no permission covers, kept so no Deny is lost. ' +
          'Written by the settings migration, never by hand.',
        control: { kind: 'custom', component: 'ai-permission-levels' },
        default: [],
      },
      {
        key: 'ai.blockHostCommandLine',
        title: "Keep Agents off the Code Host's Command-Line Tool",
        description:
          "While a code-hosting plugin serves the repository, agents may not run that host's own " +
          'command-line tool (gh for GitHub) and go through the plugin instead, which asks before it ' +
          'changes anything. Enforced for Claude and for providers that run commands through ' +
          "Studio's terminal; Codex is only told.",
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'ai.requireOsSandbox',
        title: 'Require OS Sandbox',
        description:
          "Refuse the agent's shell commands on a machine with no OS sandbox, and say why, rather than run them unprotected. macOS always has one; Linux needs bubblewrap and socat; Windows has none. Applies to Claude; Codex always runs in its own sandbox.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'ai.autoAllowSandboxedShell',
        title: 'Auto-Allow Sandboxed Shell Commands',
        description:
          'Let a shell command that runs inside the OS sandbox go ahead without asking. A command that asks to leave the sandbox still asks, and a tool set to Deny stays denied. Applies to Claude.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'ai.allowedWritePaths',
        title: 'Allowed Write Paths',
        description:
          'Extra directories the agent may write to beyond the workspace root (absolute paths).',
        control: { kind: 'custom', component: 'ai-write-paths' },
        default: [],
      },
      {
        key: 'ai.deniedWritePaths',
        title: 'Denied Write Paths',
        description:
          'Paths the agent may never write to, even inside the workspace: an absolute path, or a ' +
          'name matched anywhere in the path (e.g. .git, .env).',
        control: { kind: 'custom', component: 'ai-write-paths' },
        default: [],
      },
      {
        key: 'ai.allowedNetworkLocations',
        title: 'Allowed Network Locations',
        description:
          'Hosts the agent\u2019s shell commands reach without asking (e.g. api.example.com, ' +
          '*.corp.example). Any other host asks first: Allow for this conversation, Allow always ' +
          '(which adds it to Trusted Hosts, or to the workspace), or Deny. A non-empty list also ' +
          'limits the ' +
          'requests the agent sends with the API tools, which may otherwise reach any host. Cloud ' +
          'metadata addresses are always blocked. Codex has no per-host control, so a non-empty ' +
          'list turns its network access off entirely.',
        control: { kind: 'custom', component: 'ai-network-locations' },
        default: [],
      },
      {
        key: 'ai.developmentHosts',
        title: 'Trusted Hosts',
        description:
          'Hosts the agent\u2019s shell commands reach without asking that only widen: they never ' +
          'limit the API tools or Codex. It starts with the code host and package registries, so ' +
          'gh, git push and npm install run inside the sandbox, and a host you allow always, ' +
          'everywhere, is added here. Remove any you do not want. Note that github.com ' +
          'and api.github.com let a command use your gh or git credentials, for example to push ' +
          'or to create a gist.',
        control: { kind: 'custom', component: 'ai-network-locations' },
        default: DEVELOPMENT_HOSTS,
      },
      {
        key: 'ai.deniedNetworkLocations',
        title: 'Denied Network Locations',
        description:
          'Hosts the agent may never reach, even when the allowed list would permit them.',
        control: { kind: 'custom', component: 'ai-network-locations' },
        default: [],
      },
      {
        key: 'ai.excludedCommands',
        title: 'Excluded Commands',
        description:
          'Commands that run outside the OS sandbox in every workspace, such as a toolchain that ' +
          'crashes inside it (e.g. npx ng:*, dotnet:*). They still ask for permission as any ' +
          'command does; only the sandbox is removed. For Codex, an excluded command leaves the ' +
          'sandbox only when Codex asks to run it there, and only as one command of plain words, ' +
          'with nothing a shell could expand or join into a second command.',
        control: { kind: 'custom', component: 'ai-excluded-commands' },
        default: [],
      },
      {
        key: 'ai.tokenCap',
        title: 'Token Cap',
        description: 'The per-request token budget.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Default (no cap)' },
            { value: '4000', label: '4,000' },
            { value: '8000', label: '8,000' },
            { value: '16000', label: '16,000' },
            { value: '32000', label: '32,000' },
            { value: '64000', label: '64,000' },
            { value: '128000', label: '128,000' },
          ],
        },
        default: 0,
      },
      {
        key: 'ai.runTimeoutMinutes',
        title: 'Run Time Limit',
        description:
          'Aborts a run after this long. The clock pauses while the agent waits for your input.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'No limit' },
            { value: '1', label: '1 minute' },
            { value: '2', label: '2 minutes' },
            { value: '5', label: '5 minutes' },
            { value: '10', label: '10 minutes' },
            { value: '30', label: '30 minutes' },
            { value: '60', label: '60 minutes' },
          ],
        },
        default: 10,
      },
      {
        key: 'ai.agentSessionLifetime',
        title: 'Keep Agent Sessions Alive For',
        description:
          'How long an idle agent keeps its live session — and its background process — before it is ' +
          'reaped to free resources. The conversation reopens transparently on your next message, ' +
          'keeping its context. "Indefinitely" never reaps on idle, though a memory-pressure safety ' +
          'valve still caps how many sessions stay live at once.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '30', label: '30 minutes' },
            { value: '60', label: '60 minutes' },
            { value: '1440', label: '1 day' },
            { value: '0', label: 'Indefinitely' },
          ],
        },
        default: 60,
      },
      {
        key: 'ai.defaultReasoningEffort',
        title: 'Default Reasoning Effort',
        description:
          'How hard a new conversation thinks before it answers. Where a provider lacks the level, ' +
          'the nearest one it offers is used. /effort changes it for one conversation.',
        control: {
          kind: 'select',
          options: [
            { value: 'provider', label: 'Provider default' },
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
        },
        default: 'provider',
      },
      {
        key: 'ai.maxStepsPerTurn',
        title: 'Maximum Agent Steps per Turn',
        description:
          'How many steps, each a model reply or a tool call, one turn may take before the agent ' +
          'stops. Applies to OpenAI, Gemini, DeepSeek, Grok, Ollama and other compatible ' +
          'providers; Claude and Codex run their own loop.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '16', label: '16' },
            { value: '32', label: '32' },
            { value: '64', label: '64' },
            { value: '0', label: 'No limit' },
          ],
        },
        default: 16,
      },
      {
        key: 'ai.autoCompactThreshold',
        title: 'Auto-Compact Threshold',
        description:
          "How full a conversation's context window gets before it is compacted into a summary. " +
          'Only where the window is known.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Off' },
            { value: '75', label: '75% of the context window' },
            { value: '90', label: '90% of the context window' },
          ],
        },
        default: 0,
      },
      {
        key: 'ai.autoCompactMode',
        title: 'At Threshold',
        description:
          'Ask first, with a Compact button above the message box, or compact on its own.',
        control: {
          kind: 'select',
          options: [
            { value: 'ask', label: 'Ask' },
            { value: 'automatic', label: 'Automatic' },
          ],
        },
        visibleWhen: { key: 'ai.autoCompactThreshold', equals: [75, 90] },
        default: 'ask',
      },
      {
        key: 'ai.deleteConversationsAfterDays',
        title: 'Delete Conversations After',
        description:
          'Delete saved conversations that have had no new messages for this long. Checked when Studio starts.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '0', label: 'Never' },
            { value: '30', label: '30 days' },
            { value: '90', label: '90 days' },
            { value: '365', label: '365 days' },
          ],
        },
        default: 0,
      },
      {
        key: 'ai.deleteConversationsMode',
        title: 'When Conversations Are Due',
        description: 'Ask first, offering to review which go, or delete them on their own.',
        control: {
          kind: 'select',
          options: [
            { value: 'ask', label: 'Ask' },
            { value: 'automatic', label: 'Automatic' },
          ],
        },
        visibleWhen: { key: 'ai.deleteConversationsAfterDays', equals: [30, 90, 365] },
        default: 'ask',
      },
      {
        key: 'ai.maxLiveSessions',
        title: 'Maximum Live Agent Sessions',
        description:
          'How many agent conversations keep a live session, and its background process, open at ' +
          'once. Beyond this the least recently used is closed; it reopens on its next message.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '4', label: '4' },
            { value: '8', label: '8' },
            { value: '16', label: '16' },
            { value: '32', label: '32' },
            { value: '64', label: '64' },
            { value: '0', label: 'Unlimited' },
          ],
        },
        default: 16,
      },
      {
        key: 'ai.sendMessageWith',
        title: 'Send Message With',
        description: 'The key that sends a message. The other two insert a new line.',
        control: {
          kind: 'select',
          options: [
            { value: 'enter', label: 'Enter' },
            { value: 'mod-enter', label: `${MOD_LABEL}Enter` },
            { value: 'shift-enter', label: 'Shift+Enter' },
          ],
        },
        default: 'enter',
      },
      {
        key: 'ai.quickResponseMode',
        title: 'Quick Responses',
        description:
          'What picking a quick response does in an empty composer. With a draft, it is always added to the draft.',
        control: {
          kind: 'select',
          options: [
            { value: 'send', label: 'Send Immediately' },
            { value: 'insert', label: 'Insert for Editing' },
          ],
        },
        default: 'send',
      },
      {
        key: 'ai.maxImagesPerMessage',
        title: 'Images per Message',
        description: "The most images one message can carry. A provider's own limit still applies.",
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '4', label: '4' },
            { value: '8', label: '8' },
            { value: '16', label: '16' },
          ],
        },
        default: 4,
      },
      {
        key: 'ai.maxImageSizeMb',
        title: 'Size per Image',
        description:
          "The largest image that can be attached. A provider's own limit still applies.",
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '4', label: '4 MB' },
            { value: '8', label: '8 MB' },
            { value: '16', label: '16 MB' },
          ],
        },
        default: 4,
      },
      {
        key: 'ai.expandToolCalls',
        title: 'Expand Tool Calls',
        description: 'Show each tool call open, with its input and output, rather than folded.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'ai.expandThinking',
        title: 'Expand Thinking',
        description: "Show the agent's reasoning open, rather than folded behind its label.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'ai.confirmDeleteConversations',
        title: 'Confirm Before Deleting Conversations',
        description: 'Ask before conversations are deleted from the conversation list.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'ai.claudeExecutable',
        title: 'Claude CLI',
        description:
          'Which Claude Code CLI the Claude (local login) agent uses, for both running turns and ' +
          'discovering models. Bundled comes with the Claude plugin and is tested against it. ' +
          'System uses the claude on your PATH — it may be newer and self-updates, but is not ' +
          'version-matched to the plugin (advanced). Custom uses a specific path.',
        control: {
          kind: 'select',
          options: [
            { value: 'bundled', label: 'Bundled (recommended)' },
            { value: 'system', label: 'System (claude on PATH)' },
            { value: 'custom', label: 'Custom path' },
          ],
        },
        default: 'bundled',
      },
      {
        key: 'ai.claudeExecutablePath',
        title: 'Claude CLI Path',
        description:
          'Absolute path to the claude executable, used when Claude CLI is set to Custom.',
        control: { kind: 'text', placeholder: '/usr/local/bin/claude' },
        default: '',
      },
      {
        key: 'ai.codexExecutable',
        title: 'Codex CLI',
        description:
          'Which Codex the Codex agent runs. Bundled comes with the Codex plugin and is tested ' +
          'against it. System uses the codex on your PATH — it may be newer, but is not ' +
          'version-matched to the plugin (advanced). Custom uses a specific path. Either falls back ' +
          'to Bundled when the Codex it names is not found.',
        control: {
          kind: 'select',
          options: [
            { value: 'bundled', label: 'Bundled (recommended)' },
            { value: 'system', label: 'System (codex on PATH)' },
            { value: 'custom', label: 'Custom path' },
          ],
        },
        default: 'bundled',
      },
      {
        key: 'ai.codexExecutablePath',
        title: 'Codex CLI Path',
        description: 'Absolute path to the codex executable, used when Codex CLI is set to Custom.',
        control: { kind: 'text', placeholder: '/usr/local/bin/codex' },
        default: '',
      },
    ],
  },
  {
    id: 'mission-control',
    label: 'Mission Control',
    settings: [
      {
        key: 'missionControl.tileScrollMode',
        title: 'Agent Scroll Behaviour',
        description:
          'How clicking an agent in the list brings its column into view: the shortest scroll that reveals it, or aligning its left edge to the start of the row (which can leave trailing space at the end).',
        control: {
          kind: 'select',
          options: [
            { value: 'into-view', label: 'Scroll into view' },
            { value: 'absolute-left', label: 'Align to left' },
          ],
        },
        default: 'into-view',
      },
    ],
  },
  {
    id: 'system-monitor',
    label: 'System Monitor',
    settings: [
      {
        key: 'systemMonitor.refreshRate',
        title: 'Refresh Rate',
        description:
          'How often the System Monitor reads the machine while it is showing. A faster rate shows ' +
          'changes sooner and costs a little more to gather; Paused keeps the last readings on ' +
          'screen and reads nothing. Network, disk and GPU refresh every 3 seconds at most, ' +
          'whatever the rate, because reading them is costly.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '500', label: 'High (twice a second)' },
            { value: '1000', label: 'Normal (every second)' },
            { value: '4000', label: 'Low (every 4 seconds)' },
            { value: '0', label: 'Paused' },
          ],
        },
        default: 1000,
      },
      {
        key: 'systemMonitor.graphHistoryMinutes',
        title: 'Graph History',
        description:
          "How far back the graphs reach. It's a span of time, whatever the Refresh Rate.",
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1 minute' },
            { value: '5', label: '5 minutes' },
            { value: '15', label: '15 minutes' },
          ],
        },
        default: 1,
      },
      {
        key: 'systemMonitor.gpuMonitoring',
        title: 'GPU Monitoring',
        description:
          'Read the GPU and show its graph. Off saves running a process every 3 seconds.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'systemMonitor.statusChips',
        title: 'Show CPU and Memory in the Status Strip',
        description: "Show Studio's own CPU and memory on the System Monitor's status strip.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        // Drawn by its own row, a dropdown of severities: a choice of several the renderer cannot model.
        key: 'systemMonitor.defaultSeverities',
        title: 'Severities Shown by Default',
        description:
          'The severities the log shows when it opens; the filter changes them for the session.',
        control: { kind: 'custom', component: 'default-severities' },
        default: ['info', 'warning', 'error'],
      },
      {
        key: 'systemMonitor.liveLogRecords',
        title: 'Live Log Records',
        description: "How many of the running session's records are held in memory for the log.",
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1000', label: '1,000' },
            { value: '5000', label: '5,000' },
            { value: '20000', label: '20,000' },
            { value: '50000', label: '50,000' },
          ],
        },
        default: 5000,
      },
      {
        key: 'systemMonitor.logFileSizeMb',
        title: 'Log File Size',
        description: 'How large studio.log grows before it rotates.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '5', label: '5 MB' },
            { value: '10', label: '10 MB' },
            { value: '50', label: '50 MB' },
          ],
        },
        default: 5,
      },
      {
        key: 'systemMonitor.logRotatedCopies',
        title: 'Rotated Copies',
        description: 'How many rotated copies of studio.log are kept.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '3', label: '3' },
            { value: '5', label: '5' },
            { value: '10', label: '10' },
          ],
        },
        default: 5,
      },
      {
        key: 'systemMonitor.keepSessionLogsDays',
        title: 'Keep Session Logs For',
        description:
          'How long a past session stays in the log. Older ones are deleted at start-up.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '7', label: '7 days' },
            { value: '30', label: '30 days' },
            { value: '90', label: '90 days' },
            { value: '0', label: 'Forever' },
          ],
        },
        default: 30,
      },
      {
        key: 'systemMonitor.logLevel',
        title: 'Log Level',
        description:
          'The least severe records Studio writes to its logs. Automatic keeps Info and above in ' +
          'a release build and everything in a development build. Choose Trace or Debug while ' +
          'investigating a problem, then set it back: those levels write many times more, so the ' +
          'rolling studio.log rotates sooner. The STUDIO_LOG_LEVEL environment variable overrides ' +
          'this for a launch.',
        control: {
          kind: 'select',
          options: [
            { value: 'auto', label: 'Automatic' },
            { value: 'trace', label: 'Trace' },
            { value: 'debug', label: 'Debug' },
            { value: 'info', label: 'Info' },
            { value: 'warning', label: 'Warning' },
            { value: 'error', label: 'Error' },
          ],
        },
        default: 'auto',
      },
    ],
  },
  {
    id: 'api-explorer',
    label: 'API Explorer',
    settings: [
      {
        key: 'apiExplorer.requestTimeoutSeconds',
        title: 'Request Timeout',
        description: "How long a request may take. A request's Settings tab can set its own.",
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '10', label: '10 Seconds' },
            { value: '30', label: '30 Seconds' },
            { value: '60', label: '1 Minute' },
            { value: '300', label: '5 Minutes' },
            { value: '0', label: 'No Limit' },
          ],
        },
        default: 30,
      },
      {
        key: 'apiExplorer.followRedirects',
        title: 'Follow Redirects',
        description:
          "Follow a redirect to where it leads. A request's Settings tab can say otherwise.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'apiExplorer.maxRedirects',
        title: $localize`:Setting title, the most redirects one API Explorer request follows:Maximum Redirects`,
        description: $localize`:Setting description:The most redirects a request follows before it stops. A request's Settings tab can set its own.`,
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1' },
            { value: '5', label: '5' },
            { value: '10', label: '10' },
            { value: '20', label: '20' },
            { value: '50', label: '50' },
          ],
        },
        default: 20,
      },
      {
        key: 'apiExplorer.allowHttp2',
        title: $localize`:Setting title, whether API Explorer requests may use HTTP/2:Allow HTTP/2`,
        description: $localize`:Setting description:Use HTTP/2 when an HTTPS server offers it. Turn it off to send everything as HTTP/1.1. A request's Settings tab can say otherwise.`,
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'apiExplorer.maxResponseMib',
        title: 'Maximum Response Size',
        description:
          'The most of a response body that is read. A longer one is cut there, and says so.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '8', label: '8 MiB' },
            { value: '32', label: '32 MiB' },
            { value: '128', label: '128 MiB' },
          ],
        },
        default: 32,
      },
      {
        key: 'apiExplorer.acceptSelfSigned',
        title: 'Accept Self-Signed Certificates',
        description:
          "Whose certificates are accepted without being verified: nobody's, this machine's, or everybody's.",
        control: {
          kind: 'select',
          options: [
            { value: 'never', label: 'Never' },
            { value: 'localhost', label: 'Localhost Only' },
            { value: 'always', label: 'Always' },
          ],
        },
        default: 'localhost',
      },
      {
        key: 'apiExplorer.historySize',
        title: 'History Size',
        description: 'How many sends the History panel keeps.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '50', label: '50' },
            { value: '100', label: '100' },
            { value: '250', label: '250' },
            { value: '500', label: '500' },
          ],
        },
        default: 100,
      },
      {
        key: 'apiExplorer.keepHistory',
        title: 'Keep History Across Sessions',
        description:
          "Keep a saved workspace's history when it closes. Response bodies are left out.",
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'apiExplorer.prettyPrintJson',
        title: 'Pretty-Print JSON',
        description: 'Lay a JSON response out with indentation.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'apiExplorer.wrapResponseBody',
        title: 'Wrap Response Body',
        description: 'Wrap long lines of a response body.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'apiExplorer.confirmDelete',
        title: 'Confirm Before Deleting',
        description: 'Ask before deleting a request, folder or environment.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'apiExplorer.sampleContent',
        title: 'Start New Workspaces With Sample Content',
        description:
          'Start a new workspace with a collection, a request and an environment to try.',
        control: { kind: 'toggle' },
        default: false,
      },
    ],
  },
  {
    id: 'api-explorer-proxy',
    label: $localize`:Settings page title, under API Explorer:Proxy`,
    settings: [
      {
        key: 'apiExplorer.proxyMode',
        title: 'Proxy',
        description:
          "How requests reach their servers: directly, through the system's proxy, or through your own. This machine is always reached directly.",
        control: {
          kind: 'select',
          options: [
            { value: 'none', label: 'None' },
            { value: 'system', label: 'System' },
            { value: 'custom', label: 'Custom' },
          ],
        },
        default: 'system',
      },
      {
        key: 'apiExplorer.proxyAddress',
        title: 'Proxy Address',
        description: $localize`:Setting description:The proxy to use: host and port for an HTTP proxy, or with https://, socks5:// or socks5h:// in front for those kinds. socks5h:// has the proxy look names up.`,
        control: { kind: 'text', placeholder: 'proxy.example.com:8080' },
        visibleWhen: { key: 'apiExplorer.proxyMode', equals: ['custom'] },
        default: '',
      },
      {
        key: 'apiExplorer.proxyBypass',
        title: 'Proxy Bypass List',
        description:
          'The hosts to reach directly, separated by commas. *.example.com covers a domain.',
        control: { kind: 'text', placeholder: 'internal.example.com, *.corp.example.com' },
        visibleWhen: { key: 'apiExplorer.proxyMode', equals: ['custom'] },
        default: '',
      },
      {
        key: 'apiExplorer.proxyUsername',
        title: $localize`:Setting title, the username the API Explorer's proxy is signed in to with:Proxy Username`,
        description: $localize`:Setting description:The username the proxy asks for, if it asks for one. Its password is kept in the system's secure storage, never in Settings.`,
        control: { kind: 'text', placeholder: '' },
        visibleWhen: { key: 'apiExplorer.proxyMode', equals: ['custom'] },
        default: '',
      },
    ],
  },
  {
    // Drawn by their own rows: lists of files, chosen in the file dialog.
    id: 'api-explorer-certificates',
    label: $localize`:Settings page title, under API Explorer:Certificates`,
    settings: [
      {
        key: 'apiExplorer.clientCertificates',
        title: $localize`:Setting title, client certificates the API Explorer presents to servers:Client Certificates`,
        description: $localize`:Setting description:Certificates shown to the servers that ask for one (mutual TLS), by host. A collection's own come first. Passphrases are kept in the system's secure storage, never in Settings.`,
        control: { kind: 'custom', component: 'api-client-certificates' },
        default: [],
      },
      {
        key: 'apiExplorer.caCertificates',
        title: $localize`:Setting title, extra certificate authorities the API Explorer trusts:Certificate Authorities`,
        description: $localize`:Setting description:PEM files of authorities to trust as well as the usual public ones, such as a company's own. A collection can add its own.`,
        control: { kind: 'custom', component: 'api-certificate-files' },
        default: [],
      },
      {
        key: 'apiExplorer.approvedCertificateFiles',
        title: $localize`:Setting title, certificate files collections have been allowed to use:Allowed Collection Files`,
        description: $localize`:Setting description:Certificate files you've let a collection use on this computer, and the hosts each may be shown to. Remove one and Studio asks again before a collection uses it that way.`,
        control: { kind: 'custom', component: 'api-certificate-files' },
        default: [],
      },
    ],
  },
  {
    id: 'containers',
    label: 'Containers',
    settings: [
      {
        // Drawn by its own row, whose choices are the engines installed.
        key: 'containers.engine',
        title: 'Container Engine',
        description: 'Which installed engine Studio talks to.',
        control: { kind: 'custom', component: 'container-engine' },
        default: 'automatic',
      },
      {
        key: 'containers.engineAddressMode',
        title: 'Engine Address',
        description:
          'Where the engine is. Automatic follows DOCKER_HOST, the active docker context, then the ' +
          "engine's usual socket.",
        control: {
          kind: 'select',
          options: [
            { value: 'automatic', label: 'Automatic' },
            { value: 'custom', label: 'Custom' },
          ],
        },
        default: 'automatic',
      },
      {
        key: 'containers.engineAddress',
        visibleWhen: { key: 'containers.engineAddressMode', equals: ['custom'] },
        title: 'Custom Engine Address',
        description:
          'A socket path, tcp://host:port or ssh://user@host. An ssh:// address needs a key your ' +
          'SSH agent holds, and the engine installed on that host.',
        control: { kind: 'text', placeholder: 'tcp://127.0.0.1:2375' },
        default: '',
      },
      {
        key: 'containers.shell',
        title: 'Open Shell With',
        description:
          'The shell Open Shell starts. Automatic uses bash when the container has it, else sh.',
        control: {
          kind: 'select',
          options: [
            { value: 'automatic', label: 'Automatic' },
            { value: 'bash', label: 'bash' },
            { value: 'sh', label: 'sh' },
            { value: 'zsh', label: 'zsh' },
            { value: 'ash', label: 'ash' },
            { value: 'custom', label: 'Custom' },
          ],
        },
        default: 'automatic',
      },
      {
        key: 'containers.shellCustom',
        visibleWhen: { key: 'containers.shell', equals: ['custom'] },
        title: 'Custom Shell',
        description: 'The command Open Shell runs in the container.',
        control: { kind: 'text', placeholder: '/bin/fish' },
        default: '',
      },
      {
        key: 'containers.logLines',
        title: 'Log Lines',
        description: "How many of a container's most recent log lines are shown.",
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '100', label: '100' },
            { value: '1000', label: '1,000' },
            { value: '5000', label: '5,000' },
          ],
        },
        default: 1000,
      },
      {
        key: 'containers.logRefreshSeconds',
        title: 'Log Refresh',
        description: "How often a container's logs are read again while they are showing.",
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1 second' },
            { value: '2', label: '2 seconds' },
            { value: '5', label: '5 seconds' },
            { value: '10', label: '10 seconds' },
          ],
        },
        default: 2,
      },
      {
        key: 'containers.logTimestamps',
        title: 'Show Timestamps in Logs',
        description: 'Start each log line with the time the engine recorded it.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'containers.confirmRemoval',
        title: 'Confirm Before Removing',
        description: 'Ask before removing a container or a volume.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'containers.removeAnonymousVolumes',
        title: 'Remove Anonymous Volumes',
        description: "Remove a container's anonymous volumes with it. Named volumes always stay.",
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'containers.pullMissing',
        title: 'Pull Missing Images When Running',
        description: "What to do when the image to run isn't on this machine.",
        control: {
          kind: 'select',
          options: [
            { value: 'ask', label: 'Ask' },
            { value: 'automatic', label: 'Pull automatically' },
            { value: 'never', label: 'Never' },
          ],
        },
        default: 'ask',
      },
      {
        // The switch above the list, remembered; it has no row of its own.
        key: 'containers.runningOnly',
        title: 'Only Show Running',
        description: 'Whether the Containers list shows only running containers.',
        control: { kind: 'custom', component: 'containers-running-only' },
        default: false,
      },
    ],
  },
  {
    id: 'ai-manager',
    label: 'AI Manager',
    settings: [
      {
        key: 'aiManager.ollamaAddress',
        title: 'Ollama Server Address',
        description:
          'Where the Ollama server listens. The OLLAMA_HOST environment variable wins when it is ' +
          'set. Takes effect the next time Studio starts.',
        control: { kind: 'text', placeholder: '127.0.0.1:11434' },
        default: '127.0.0.1:11434',
      },
      {
        key: 'aiManager.modelsFolder',
        title: 'Model Storage Folder',
        description:
          'Where a server Studio starts keeps its models. Leave empty for ~/.ollama/models. The ' +
          'OLLAMA_MODELS environment variable wins when it is set.',
        control: { kind: 'folder', placeholder: '~/.ollama/models' },
        default: '',
      },
      {
        key: 'aiManager.runtimeFolder',
        title: 'Runtime Install Folder',
        description:
          "Where Studio installs its own copy of Ollama. Leave empty for Studio's user data. Takes " +
          'effect the next time Studio starts.',
        control: { kind: 'folder', placeholder: "Studio's user data" },
        default: '',
      },
      {
        key: 'aiManager.stopRuntimeOnQuit',
        title: 'Stop Runtime on Quit',
        description:
          "What happens to a server Studio started when Studio quits. Automatic stops Studio's own " +
          'copy and leaves your installed Ollama running. A server Studio did not start is never ' +
          'touched.',
        control: {
          kind: 'select',
          options: [
            { value: 'automatic', label: 'Automatic' },
            { value: 'always', label: 'Always' },
            { value: 'never', label: 'Never' },
          ],
        },
        default: 'automatic',
      },
      {
        key: 'aiManager.startRuntime',
        title: 'Start Runtime',
        description:
          'When Studio starts Ollama: only from the AI Manager, when a model is about to be used, or ' +
          'as Studio launches.',
        control: {
          kind: 'select',
          options: [
            { value: 'manual', label: 'Manually' },
            { value: 'needed', label: 'When needed' },
            { value: 'launch', label: 'On launch' },
          ],
        },
        default: 'needed',
      },
      {
        key: 'aiManager.keepModelsLoadedMinutes',
        title: 'Keep Models Loaded For',
        description:
          'How long a model stays in memory after its last use. On a server Studio did not start, ' +
          'this is applied while the AI Manager is open.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '1', label: '1 minute' },
            { value: '5', label: '5 minutes' },
            { value: '30', label: '30 minutes' },
            { value: '-1', label: 'Until quit' },
          ],
        },
        default: 5,
      },
      {
        key: 'aiManager.searchHuggingFace',
        title: 'Search Hugging Face',
        description: 'Search the Hugging Face Hub for models as well as the curated list.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'aiManager.resultsPerSource',
        title: 'Results per Source',
        description: 'How many models a search brings back from each place it looks.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '10', label: '10' },
            { value: '25', label: '25' },
            { value: '50', label: '50' },
          ],
        },
        default: 25,
      },
      {
        key: 'aiManager.skillLibraryFolder',
        title: 'Skill Library Folder',
        description:
          "Where your skills are kept. Leave empty for Studio's user data. Existing skills are not " +
          'moved. Takes effect the next time Studio starts.',
        control: { kind: 'folder', placeholder: "Studio's user data" },
        default: '',
      },
      {
        // The section left open, which the AI Manager opens at; it has no row of its own.
        key: 'aiManager.lastSection',
        title: 'Last Section',
        description: 'The AI Manager section left open.',
        control: { kind: 'custom', component: 'ai-manager-section' },
        default: '',
      },
    ],
  },
  {
    // Learning the persona in the background (#1516), and how what is learned lands (#1517).
    id: 'ai-manager-persona',
    label: 'Persona',
    settings: [
      {
        // Chosen on the Learning Connection row above the section; it has no row of its own.
        key: 'persona.learningConnectionId',
        title: 'Learning Connection',
        description:
          'The AI connection your conversations are read with. Nothing is learned until one is chosen.',
        control: { kind: 'custom', component: 'persona-learning-connection' },
        default: '',
      },
      {
        key: 'persona.learningModel',
        title: 'Learning Model',
        description: "The model used for learning, or empty for the connection's default.",
        control: { kind: 'custom', component: 'persona-learning-connection' },
        default: '',
      },
      {
        key: 'persona.learningPaused',
        title: 'Pause Learning',
        description: 'Stop reading conversations until you switch this off. Nothing is lost.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'persona.learningSchedule',
        title: 'When Learning Runs',
        description:
          'After a conversation has been idle for a while, or once a day. Either way only what has not been read before is read.',
        control: {
          kind: 'select',
          options: [
            { value: 'idle', label: 'After a conversation goes idle' },
            { value: 'daily', label: 'Once a day' },
          ],
        },
        default: 'idle',
      },
      {
        key: 'persona.learningIdleMinutes',
        title: 'Idle For',
        description: 'How long a conversation has to be quiet before it is read.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '10', label: '10 minutes' },
            { value: '30', label: '30 minutes' },
            { value: '60', label: '1 hour' },
            { value: '240', label: '4 hours' },
          ],
        },
        default: 30,
      },
      {
        key: 'persona.review',
        title: 'Learned Changes',
        description:
          'Ask me first holds what is learned until you approve it, and agents do not use it until then. Update automatically applies it, and lists it so you can undo it.',
        control: {
          kind: 'select',
          options: [
            { value: 'ask', label: 'Ask me first' },
            { value: 'automatic', label: 'Update automatically' },
          ],
        },
        default: 'ask',
      },
    ],
  },
  {
    id: 'database-explorer',
    label: 'Queries',
    settings: [
      {
        key: 'databaseExplorer.selectAction',
        title: 'Select Actions',
        description:
          'What happens when you choose an action that reads data from the Object Explorer, such as ' +
          'Select Top 1000 Rows or Match 25 Nodes. Open the query leaves it for you to run; Open and ' +
          'run the query runs it straight away. Actions that write a script, such as Script as ' +
          'CREATE, only ever open it.',
        control: {
          kind: 'select',
          options: [
            { value: 'open', label: 'Open the query' },
            { value: 'open-and-run', label: 'Open and run the query' },
          ],
        },
        default: 'open',
      },
      {
        key: 'databaseExplorer.matchCount',
        requiresContribution: { slot: 'database-engine', id: 'neo4j' },
        title: 'Neo4j Match Count',
        description: 'How many nodes or relationships the Match actions on a Neo4j label read.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '25', label: '25' },
            { value: '100', label: '100' },
            { value: '500', label: '500' },
          ],
        },
        default: 25,
      },
      {
        key: 'databaseExplorer.queryTimeoutSeconds',
        title: 'Query Timeout',
        description:
          'How long a query may run before Studio stops it. PostgreSQL and Neo4j are told the limit ' +
          'as well, so the server stops it too.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '30', label: '30 seconds' },
            { value: '300', label: '5 minutes' },
            { value: '1800', label: '30 minutes' },
            { value: '3600', label: '60 minutes' },
            { value: '0', label: 'No limit' },
          ],
        },
        default: 3600,
      },
      {
        key: 'databaseExplorer.confirmDestructive',
        title: 'Confirm Destructive Statements',
        description:
          'Ask before running DROP, TRUNCATE, or a DELETE or UPDATE with no WHERE. An agent is ' +
          'governed by its own permissions, not by this.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'databaseExplorer.onError',
        title: 'On Error',
        description:
          'What a script does when one of its statements fails: stop there, or carry on with the ' +
          'next. In a transaction PostgreSQL refuses everything after a failure until it is rolled back.',
        control: {
          kind: 'select',
          options: [
            { value: 'stop', label: 'Stop' },
            { value: 'continue', label: 'Continue' },
          ],
        },
        default: 'stop',
      },
      {
        key: 'databaseExplorer.transactions',
        title: 'Transactions',
        description:
          'Autocommit makes each statement permanent as it runs. Manual keeps them in a transaction, ' +
          'with Commit and Rollback on the ribbon, until you end it; disconnecting rolls it back.',
        control: {
          kind: 'select',
          options: [
            { value: 'autocommit', label: 'Autocommit' },
            { value: 'manual', label: 'Manual' },
          ],
        },
        default: 'autocommit',
      },
      {
        key: 'databaseExplorer.schemaCompletions',
        title: 'Schema Completions',
        description: "Suggest the connected database's tables, columns and labels while you type.",
        control: { kind: 'toggle' },
        default: true,
      },
    ],
  },
  {
    id: 'database-results',
    label: 'Results',
    settings: [
      {
        key: 'databaseExplorer.maxRows',
        title: 'Maximum Rows Kept',
        description:
          'The most rows one result holds. Anything beyond it is dropped, with a message saying so.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '10000', label: '10,000' },
            { value: '100000', label: '100,000' },
            { value: '1000000', label: '1,000,000' },
          ],
        },
        default: 100_000,
      },
      {
        key: 'databaseExplorer.pageSize',
        title: 'Page Size',
        description: 'How many rows a result shows first, and each Load More adds.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '500', label: '500' },
            { value: '1000', label: '1,000' },
            { value: '5000', label: '5,000' },
          ],
        },
        default: 1000,
      },
      {
        key: 'databaseExplorer.nullText',
        title: 'NULL Shown As',
        description: 'The text the results grid shows for a NULL.',
        control: { kind: 'text', placeholder: 'NULL' },
        default: 'NULL',
      },
      {
        key: 'databaseExplorer.valueFormat',
        title: 'Value Format',
        description:
          "How the results grid shows numbers, dates and times: as the database sent them, or in this computer's local format. An export always takes them as sent.",
        control: {
          kind: 'select',
          options: [
            { value: 'as-sent', label: 'As sent' },
            { value: 'local', label: 'Local format' },
          ],
        },
        default: 'as-sent',
      },
      {
        key: 'databaseExplorer.columnSizing',
        title: 'Column Sizing',
        description:
          "How a results grid's columns start out; the buttons above the grid change it for that query.",
        control: {
          kind: 'select',
          options: [
            { value: 'view', label: 'Fit to View' },
            { value: 'data', label: 'Fit to Data' },
          ],
        },
        default: 'view',
      },
      {
        key: 'databaseExplorer.gridlines',
        title: 'Results Gridlines',
        description:
          'The lines drawn between the cells of a results grid: none, a line under each row, or a ' +
          'full grid between rows and columns.',
        control: {
          kind: 'select',
          options: [
            { value: 'none', label: 'None' },
            { value: 'horizontal', label: 'Horizontal' },
            { value: 'full', label: 'Horizontal and vertical' },
          ],
        },
        default: 'horizontal',
      },
      {
        key: 'databaseExplorer.gridlineTone',
        title: 'Results Gridline Colour',
        description:
          'How strongly the gridlines of a results grid are drawn: Light is a faint rule that stays ' +
          'out of the way of the data; Dark is a firm one that makes the grid easy to follow across a ' +
          'wide row.',
        control: {
          kind: 'select',
          options: [
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ],
        },
        default: 'light',
      },
      {
        key: 'databaseExplorer.graphMaxNodes',
        title: 'Graph Maximum Nodes',
        description: 'The most nodes the Graph view draws. A larger result is drawn in part.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '100', label: '100' },
            { value: '300', label: '300' },
            { value: '1000', label: '1,000' },
            { value: '3000', label: '3,000' },
          ],
        },
        default: 300,
      },
      {
        // Chosen in the query panel and remembered, per query; it has no row of its own.
        key: 'databaseExplorer.resultViews',
        title: 'Result Views',
        description: 'How each query last showed its result.',
        control: { kind: 'custom', component: 'database-remembered' },
        default: {},
      },
      {
        // Chosen in the Graph view and remembered, per database; it has no row of its own.
        key: 'databaseExplorer.graphCaptions',
        title: 'Graph Captions',
        description: "The property each label's nodes are captioned with, per database.",
        control: { kind: 'custom', component: 'database-remembered' },
        default: {},
      },
    ],
  },
  {
    id: 'database-connections',
    label: 'Connections',
    settings: [
      {
        key: 'databaseExplorer.rememberPasswords',
        title: 'Remember Passwords by Default',
        description: 'Start a new connection with its password remembered in the document.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'databaseExplorer.secretStorage',
        title: 'Secret Storage',
        description:
          "How a remembered password is sealed. Keychain ties it to this computer's keychain; " +
          'Document Passphrase asks for a passphrase when a document first remembers one, so the ' +
          'document can be opened on any computer.',
        control: {
          kind: 'select',
          options: [
            { value: 'keychain', label: 'Keychain' },
            { value: 'passphrase', label: 'Document passphrase' },
          ],
        },
        default: 'keychain',
      },
      {
        key: 'databaseExplorer.connectionTimeoutSeconds',
        title: 'Connection Timeout',
        description: 'How long to wait for a network database to answer when connecting.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '5', label: '5 seconds' },
            { value: '10', label: '10 seconds' },
            { value: '30', label: '30 seconds' },
            { value: '60', label: '60 seconds' },
          ],
        },
        default: 10,
      },
      {
        key: 'databaseExplorer.showSystemObjects',
        title: 'Show System Schemas and Objects',
        description:
          "List the engine's own schemas and objects in the Object Explorer, such as PostgreSQL's " +
          'pg_catalog and information_schema.',
        control: { kind: 'toggle' },
        default: false,
      },
      {
        key: 'databaseExplorer.disconnectIdleMinutes',
        title: 'Disconnect When Idle',
        description:
          'Close a connection nothing has used for this long. One with a query running or a ' +
          'transaction open stays connected.',
        control: {
          kind: 'select',
          valueType: 'number',
          options: [
            { value: '15', label: '15 minutes' },
            { value: '30', label: '30 minutes' },
            { value: '60', label: '60 minutes' },
            { value: '0', label: 'Never' },
          ],
        },
        default: 0,
      },
      {
        key: 'databaseExplorer.openFirstQuery',
        title: 'Open First Query on Open',
        description: "Open a document's first query when the document opens.",
        control: { kind: 'toggle' },
        default: false,
      },
      {
        // The engine the last connection was made with, which the next one starts on; no row of its own.
        key: 'databaseExplorer.lastEngine',
        title: 'Last Engine',
        description: 'The engine the last connection was made with.',
        control: { kind: 'custom', component: 'database-remembered' },
        default: '',
      },
    ],
  },
  {
    id: 'database-export',
    label: 'Export',
    settings: [
      {
        key: 'databaseExplorer.csvDelimiter',
        title: 'CSV Delimiter',
        description: 'The character between the fields of a CSV export.',
        control: {
          kind: 'select',
          options: [
            { value: 'comma', label: 'Comma' },
            { value: 'semicolon', label: 'Semicolon' },
            { value: 'tab', label: 'Tab' },
          ],
        },
        default: 'comma',
      },
      {
        key: 'databaseExplorer.csvHeaderRow',
        title: 'CSV Header Row',
        description: 'Start a CSV export with a row of the column names.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'databaseExplorer.csvByteOrderMark',
        title: 'CSV Byte-Order Mark',
        description: 'Start a CSV export with a byte-order mark, so Excel reads it as UTF-8.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'databaseExplorer.csvFormulaGuard',
        title: 'CSV Formula Guard',
        description:
          'Start a text cell that begins with =, +, -, @, a tab or a carriage return with an ' +
          'apostrophe, so a spreadsheet opening the export shows it as text and never runs it as a ' +
          'formula. Numbers, amounts, dates and times are never changed. Rows copied to the ' +
          'clipboard are not guarded.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'databaseExplorer.csvNull',
        title: 'CSV NULL As',
        description:
          'What a NULL is written as in a CSV export: nothing, or the text in Results › NULL Shown As.',
        control: {
          kind: 'select',
          options: [
            { value: 'empty', label: 'Empty' },
            { value: 'text', label: 'NULL text' },
          ],
        },
        default: 'empty',
      },
    ],
  },
  {
    id: 'plugins',
    label: 'Plugin Manager',
    settings: [
      {
        key: 'plugins.loadSideloaded',
        // Owned by the main process, which reads it at launch before any plugin is resolved (#979), so
        // it is never in the renderer's settings store. Always on, and locked, in the development app.
        owner: 'plugins',
        title: 'Load Sideloaded Plugins',
        description:
          "Load plugins placed in the plugins folder by hand. These skip Studio's integrity check " +
          'and can replace a plugin from the catalogue, so leave this off unless you put one there ' +
          'yourself. Takes effect after a restart.',
        control: { kind: 'toggle' },
        requiresRestart: true,
      },
      {
        key: 'plugins.notifyUpdates',
        title: 'Notify About Plugin Updates',
        description:
          'Say when a newer version of an installed plugin is available. Updates are never ' +
          'installed without you; the Plugin Manager always shows them.',
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'plugins.suggestPlugins',
        title: 'Suggest Plugins for Missing Support',
        description:
          'Offer a plugin when Studio meets something it cannot handle yet: a language without ' +
          "language support, a file it can't decode, a repository or containers with no plugin. " +
          "Each offer can also be turned off on its own with Don't Suggest This Again.",
        control: { kind: 'toggle' },
        default: true,
      },
      {
        key: 'plugins.dismissedSuggestions',
        title: 'Turned-Down Suggestions',
        description: "The plugin offers turned off with Don't Suggest This Again.",
        control: { kind: 'custom', component: 'plugin-suggestions-dismissed' },
        default: [],
      },
      {
        key: 'plugins.showUnsupported',
        title: 'Show Unsupported Plugins',
        description:
          'List plugins that publish no build for this computer in the Plugin Manager, marked Not ' +
          'Supported. Off hides them.',
        control: { kind: 'toggle' },
        default: true,
      },
    ],
  },
  {
    id: 'security',
    label: 'Security',
    settings: [
      {
        key: 'privacy.confirmExternalLinks',
        title: 'Confirm Before Opening External Links',
        description:
          "Ask before a link opens in your browser: never, only for links in content Studio didn't " +
          'write (agent output, Markdown, web and server content), or always. ' +
          "Studio's own help links are trusted.",
        control: {
          kind: 'select',
          options: [
            { value: 'never', label: 'Never' },
            { value: 'untrusted', label: 'Untrusted Only' },
            { value: 'always', label: 'Always' },
          ],
        },
        default: 'never',
      },
      {
        key: 'security.imagePolicy',
        owner: 'security',
        title: 'Remote Images',
        description:
          'Which image sources content (such as markdown) may load. Restricting this reduces ' +
          'exposure to remote tracking and untrusted content. Takes effect the next time Studio ' +
          'starts.',
        control: {
          kind: 'select',
          options: [
            { value: 'local', label: 'Local only (safest)' },
            { value: 'https', label: 'HTTPS only (safe)' },
            { value: 'all', label: 'HTTP and HTTPS (less safe)' },
          ],
        },
      },
      {
        key: 'security.rememberedFileAccess',
        // Owned by the main process, which enforces it; drawn by its own row on the page.
        owner: 'security',
        title: 'Remembered File Access',
        description:
          'Files and folders you opened through a system dialog, which Studio reopens from the ' +
          'recent items without asking. Forget one and Studio asks again before reopening it.',
        control: { kind: 'custom', component: 'remembered-file-access' },
      },
    ],
  },
];

/**
 * Holds a flattened lookup of every setting definition by key (across all owners).
 */
export const SETTINGS_BY_KEY: ReadonlyMap<string, SettingDef> = new Map(
  SETTINGS_REGISTRY.flatMap((section: SectionDef): readonly [string, SettingDef][] =>
    section.settings.map((setting: SettingDef): [string, SettingDef] => [setting.key, setting]),
  ),
);

/**
 * Holds the default value for every Settings-owned setting key. Foreign-owned settings (Theme,
 * Display, LSP, Security, Plugins) are excluded — their values live in their own services.
 */
export const SETTINGS_DEFAULTS: SettingsValues = Object.fromEntries(
  [...SETTINGS_BY_KEY.values()]
    .filter(isSettingsOwned)
    .map((setting: SettingsOwnedDef): [SettingsKey, unknown] => [setting.key, setting.default]),
) as unknown as SettingsValues;

/**
 * The sections holding the code settings: code-wide behaviour, how code looks, and how it is edited.
 * They were one Text Editor section; the language pages override a subset of them.
 */
export const CODE_SECTION_IDS: readonly string[] = [
  'code-general',
  'code-appearance',
  'code-highlighting',
  'code-editing',
  'code-saving',
  'code-suggestions',
  'code-find',
  'code-diffs',
  'code-language-servers',
];

/**
 * Lists every code setting, across the sections that hold them.
 * @returns Returns the code settings, appearance first.
 */
export function codeSettings(): readonly SettingDef[] {
  return CODE_SECTION_IDS.flatMap(
    (id: string): readonly SettingDef[] => findSection(id)?.settings ?? [],
  );
}

/**
 * Returns the section with the given id, or undefined when it is unknown.
 * @param id The section identifier.
 * @returns Returns the section definition, or undefined.
 */
export function findSection(id: string): SectionDef | undefined {
  return SETTINGS_REGISTRY.find((section: SectionDef): boolean => section.id === id);
}
