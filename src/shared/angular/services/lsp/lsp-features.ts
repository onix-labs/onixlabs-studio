import {
  STUDIO_LOCATIONS_LENS_COMMAND,
  STUDIO_REFERENCES_LENS_COMMAND,
} from '@shared/angular/services/monaco/monaco-navigation-commands';
import {
  applyAutoInsert,
  isDocCommentTyping,
} from '@shared/angular/services/monaco/monaco-auto-insert';
import { effect, inject, Service } from '@angular/core';
import type * as MonacoApi from 'monaco-editor';
import { Bridge } from '@shared/api/bridge';
import type { RunConfiguration } from '@shared/api/studio';
import { Log } from '@shared/angular/services/log/log';
import { Builds } from '@shared/angular/services/tasks/builds';
import { Debugger } from '@shared/angular/services/debug/debugger';
import { TestAtLocation, TestRunMode, TestRuns } from '@shared/angular/services/tests/test-runs';
import {
  type FoldingProvider,
  type LanguageOverrides,
  Settings,
  type TextEditorSettings,
} from '@shared/angular/services/settings/settings';
import { codeLensKind, CodeLensSwitches, showsCodeLensKind } from './code-lens-kinds';
import { BUILT_IN_FORMATTER_LANGUAGES } from '@shared/angular/services/settings/settings-registry';
import {
  LspChannel,
  LspGeneratedViewKind,
  LspGeneratedViewResult,
  LspSemanticTokensLegend,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from '@shared/api/lsp-channels';
import { Editors } from '@shared/angular/services/editors/editors';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { ProjectChannel } from '@shared/api/project-channels';
import type { DocumentFormatResult } from '@shared/api/project-system';
import { cargoRunConfiguration } from './lsp-cargo-runnable';
import { Monaco } from '@shared/angular/services/monaco/monaco';
import { CodeSymbol, toCodeSymbols } from '@shared/angular/services/lsp/lsp-symbols';
import { LinePreviews } from '@shared/angular/services/references/line-previews';
import type {
  CodeLocation,
  ReferenceItem,
} from '@shared/angular/services/references/reference-list';
import {
  buildHeuristicSemanticTokens,
  HEURISTIC_SEMANTIC_TOKEN_LANGUAGES,
} from '@shared/angular/services/monaco/monaco-heuristic-tokens';
import {
  fromLspWorkspaceEdit,
  WorkspaceTextEdits,
} from '@shared/angular/services/workspace-edit/workspace-edit';
import { markStudioProvider } from '@shared/angular/services/monaco/monaco-editor-capabilities';
import {
  languageSemanticLegend,
  withLanguageModifier,
  withLanguageModifiers,
} from '@shared/angular/services/monaco/syntax-colour-overrides';
import {
  builtInFormattingEdits,
  setFormattingOverride,
} from '@shared/angular/services/monaco/monaco-formatting-route';
import { escapeMarkdown, fenced } from '@shared/angular/services/hover/hover-content';
import type {
  HierarchyDirection,
  HierarchyKind,
  HierarchyNode,
  HierarchySource,
} from '@shared/angular/services/hierarchy/hierarchy';
import type { LspDiagnostic } from './lsp-client';
import {
  completionAnswer,
  LspCompletionAnswer,
  completionContext,
  LspCompletionItem,
  LspCompletionSupport,
  LspSignatureHelpSupport,
  resolvedParts,
  toCompletionItem,
  toLspSignatureHelp,
  toSignatureHelp,
} from './lsp-completion';

// Re-exported so consumers keep importing it from here: the markdown helpers moved to the hover
// content, which the completion list's details and the signature card share (#1021).
export { escapeMarkdown } from '@shared/angular/services/hover/hover-content';

/**
 * References the language-server document an editor model maps to: which session owns it and the
 * `file:` URI the server knows it by.
 */
export interface LspDocumentRef {
  /**
   * Gets the session whose server handles the document.
   */
  readonly sessionId: string;

  /**
   * Gets the document's `file:` URI.
   */
  readonly uri: string;

  /**
   * Gets the server's semantic token legend, or null when the server does not provide semantic tokens.
   */
  readonly semanticLegend?: LspSemanticTokensLegend | null;

  /**
   * Gets whether the server's semantic tokens should be held back in favour of the heuristic
   * colouring. Heavy servers (Roslyn) serve tokens from frozen, partially-loaded compilations while
   * their workspace loads — every identifier classifies as a plain variable — so painting them would
   * visibly downgrade the colouring only to upgrade it again seconds later. The owning client flips
   * this off once the session's semantics have demonstrably settled.
   */
  readonly suppressServerTokens?: boolean;

  /**
   * Brings the server up to date with the editor's text before a request about a position in it.
   *
   * ⛔ The editor's changes reach the server through a chain of updates, so a request made the moment
   * a key is typed — a completion on `.` — overtook the change that typed it, and the server answered
   * for the text before it (#1021: the globals instead of the members after `message.`).
   * @param text The editor's current text.
   * @returns Returns a promise that resolves once any change has been sent.
   */
  readonly sync?: (text: string) => Promise<void>;

  /**
   * Gets how the server renames a symbol (#1015): not at all, straight away, or after saying first
   * whether the symbol at the caret can be renamed and what its name spans. Undefined is taken as the
   * last: asking first is always allowed, and a server that cannot answer is read as refusing.
   */
  readonly rename?: LspRenameSupport;

  /**
   * Gets how the server offers code actions (#1016): not at all, whole, or with their edits filled in
   * when one is chosen. Undefined is taken as not at all.
   */
  readonly codeActions?: LspCodeActionSupport;

  /**
   * Gets the commands the server runs through `workspace/executeCommand` (#1016). Undefined is taken
   * as none.
   */
  readonly commands?: readonly string[];

  /**
   * Gets how the server formats code (#1141). Undefined is taken as not at all.
   */
  readonly formatting?: LspFormattingSupport;

  /**
   * Gets how the server sets hints into the code (#1145). Undefined is taken as not at all.
   */
  readonly inlayHints?: LspInlayHintSupport;

  /**
   * Gets which of the compiler's views of the document's structure the server gives (#1147).
   * Undefined is taken as none.
   */
  readonly structure?: LspStructureSupport;

  /**
   * Gets the characters whose typing the server answers by inserting text (#1148) — Roslyn's `/`
   * (a doc-comment skeleton after `///`), newline, and quotes. Undefined is taken as none.
   */
  readonly autoInsertTriggers?: readonly string[];

  /**
   * Gets how the server shows facts above the document's types and members (#1149). Undefined is
   * taken as not at all.
   */
  readonly codeLens?: LspCodeLensSupport;

  /**
   * Runs the tests a test lens names (#1150) — its argument, as the server gave it — on the session
   * serving the document, reporting what happens. Undefined where nothing runs them.
   */
  readonly runTests?: (lens: unknown) => void;

  /**
   * Gets which navigations beyond Go to Definition the server answers (#1142). Undefined is taken as
   * none.
   */
  readonly navigation?: LspNavigationSupport;

  /**
   * Gets whether the server sorts the document's keys on request (#1214): the JSON server's
   * `json/sort`, which it advertises nowhere. Undefined is taken as not.
   */
  readonly sortsDocument?: boolean;

  /**
   * Gets the version of the document the server was last sent (#1214), which a fix a server offered
   * for one version must not be applied to another. Undefined where it is not known.
   */
  readonly version?: number;

  /**
   * Gets the document's diagnostics exactly as the server sent them, codes and data included, which a
   * code-action request sends back for the span it asks about (#1016). Undefined is taken as none.
   */
  readonly diagnostics?: readonly LspDiagnostic[];

  /**
   * Gets how the server completes (#1021): its trigger characters, and whether it fills a completion
   * in on request. Undefined or null is taken as not at all.
   */
  readonly completion?: LspCompletionSupport | null;

  /**
   * Gets how the server answers signature help (#1021): its trigger and retrigger characters.
   * Undefined or null is taken as not at all.
   */
  readonly signatureHelp?: LspSignatureHelpSupport | null;
}

/**
 * Names how a server offers code actions (#1016): `none` — it does not; `actions` — each comes whole,
 * its edit and command included; `resolve` — each may come without its edit and command, which the
 * server fills in when the action is chosen (`codeAction/resolve`).
 */
export type LspCodeActionSupport = 'none' | 'actions' | 'resolve';

/**
 * A command a code action runs (#1016), as a language server names it.
 */
export interface LspCommand {
  /**
   * Gets the command's title.
   */
  readonly title: string;

  /**
   * Gets the command's identifier.
   */
  readonly command: string;

  /**
   * Gets the arguments it runs with, or undefined for none.
   */
  readonly arguments?: readonly unknown[];
}

/**
 * One code action a language server offers at a span (#1016): a fix, a refactor or a source action.
 */
export interface LspCodeAction {
  /**
   * Gets the action's title, as the menu lists it.
   */
  readonly title: string;

  /**
   * Gets the action's kind (`quickfix`, `refactor.extract`, `source.organizeImports`…), or empty when
   * the server gave none.
   */
  readonly kind: string;

  /**
   * Gets whether the server prefers it among the fixes for the same problem.
   */
  readonly isPreferred: boolean;

  /**
   * Gets why the action cannot be run here, as the server put it, or null when it can.
   */
  readonly disabledReason: string | null;

  /**
   * Gets the edits it makes, by file path, or null when it makes none — or the server fills them in
   * only when it is chosen.
   */
  readonly edit: WorkspaceTextEdits | null;

  /**
   * Gets the command it runs after its edits, or null for none.
   */
  readonly command: LspCommand | null;

  /**
   * Gets the action exactly as the server sent it, which is what a `codeAction/resolve` sends back.
   */
  readonly raw: unknown;

  /**
   * Gets where the action sits among the server's nested actions (#1151) — Roslyn's `CodeActionPath`,
   * `["Suppress or configure issues", "Suppress CS0219", "in Source"]` — or undefined when the server
   * gave none.
   */
  readonly path?: readonly string[];

  /**
   * Gets the scopes the action fixes every occurrence in (#1151) — Roslyn's `FixAllFlavors`:
   * `Document`, `Project`, `Solution`, `ContainingMember`, `ContainingType` — for a fix-all action,
   * whose edit is asked for one scope at a time ({@link LspFeatures.resolveFixAll}); undefined for any
   * other.
   */
  readonly fixAllScopes?: readonly string[];

  /**
   * Gets the actions nested under it (#1151) — Roslyn's "Suppress or configure issues" holds thirty —
   * for an action that only opens them; undefined for any other.
   */
  readonly children?: readonly LspCodeAction[];
}

/**
 * What running a code action's command on its server came to (#1016).
 */
export type LspCommandOutcome =
  | {
      /**
       * Gets that the server ran it.
       */
      readonly ran: true;
    }
  | {
      /**
       * Gets that it was not run, or failed.
       */
      readonly ran: false;

      /**
       * Gets why, for the user.
       */
      readonly reason: string;
    };

/**
 * Names how a server renames a symbol (#1015): `none` — it does not; `rename` — it renames, but
 * cannot say beforehand whether a symbol can be; `prepare` — it says first (`textDocument/prepareRename`).
 */
export type LspRenameSupport = 'none' | 'rename' | 'prepare';

/**
 * Describes which navigations beyond Go to Definition a server answers (#1142).
 */
export interface LspNavigationSupport {
  /**
   * Gets whether it answers Go to Declaration (`textDocument/declaration`, #1213).
   */
  readonly declaration: boolean;

  /**
   * Gets whether it answers Go to Implementation (`textDocument/implementation`).
   */
  readonly implementation: boolean;

  /**
   * Gets whether it answers Go to Type Definition (`textDocument/typeDefinition`).
   */
  readonly typeDefinition: boolean;

  /**
   * Gets whether it shows a member's callers and callees (`textDocument/prepareCallHierarchy`, #1153).
   */
  readonly callHierarchy: boolean;

  /**
   * Gets whether it answers Go to Parent Module (rust-analyzer's `experimental/parentModule`, #1210);
   * undefined for a server with no such thing.
   */
  readonly parentModule?: boolean;

  /**
   * Gets whether it answers Open Cargo.toml (rust-analyzer's `experimental/openCargoToml`, #1210);
   * undefined for a server with no such thing.
   */
  readonly cargoManifest?: boolean;

  /**
   * Gets whether it expands the macro at the caret (rust-analyzer's `rust-analyzer/expandMacro`,
   * #1210); undefined for a server with no such thing.
   */
  readonly expandMacro?: boolean;

  /**
   * Gets whether it shows the HIR of the function at the caret (rust-analyzer's `rust-analyzer/viewHir`,
   * #1210); undefined for a server with no such thing.
   */
  readonly hir?: boolean;

  /**
   * Gets whether it shows the MIR of the function at the caret (rust-analyzer's `rust-analyzer/viewMir`,
   * #1210); undefined for a server with no such thing.
   */
  readonly mir?: boolean;

  /**
   * Gets whether it shows the syntax tree at the caret (clangd's `textDocument/ast`, #1213); undefined
   * for a server with no such thing.
   */
  readonly syntaxTree?: boolean;

  /**
   * Gets whether it says how much memory it uses (clangd's `$/memoryUsage`, #1213); undefined for a
   * server with no such thing.
   */
  readonly memoryUsage?: boolean;

  /**
   * Gets whether it shows a type's base and derived types (`textDocument/prepareTypeHierarchy`).
   */
  readonly typeHierarchy: boolean;

  /**
   * Gets whether it says which file is a file's header or source (`textDocument/switchSourceHeader`,
   * clangd's own, #1213).
   */
  readonly sourceHeader: boolean;
}

/**
 * Names a navigation a server may answer beyond Go to Definition (#1142).
 */
export type LspNavigationKind = keyof LspNavigationSupport;

/**
 * rust-analyzer's own request for the module that declares a file's (#1210).
 */
const PARENT_MODULE_METHOD: string = 'experimental/parentModule';

/**
 * rust-analyzer's own request for the `Cargo.toml` of a file's crate (#1210).
 */
const CARGO_MANIFEST_METHOD: string = 'experimental/openCargoToml';

/**
 * Describes how a server formats code (#1141).
 */
export interface LspFormattingSupport {
  /**
   * Gets whether it formats a whole document (`textDocument/formatting`).
   */
  readonly document: boolean;

  /**
   * Gets whether it formats a range (`textDocument/rangeFormatting`).
   */
  readonly range: boolean;

  /**
   * Gets the characters it formats on as they are typed (`textDocument/onTypeFormatting`), or empty
   * when it does not.
   */
  readonly onTypeTriggers: readonly string[];
}

/**
 * Describes how a server sets hints into the code (#1145): parameter names at call sites, inferred
 * types after `var`.
 */
export interface LspInlayHintSupport {
  /**
   * Gets whether it fills a hint's tooltip in on request (`inlayHint/resolve`), rather than with
   * every hint up front.
   */
  readonly resolve: boolean;
}

/**
 * Describes which of the compiler's views of a document's structure a server gives (#1147): its
 * folds, the occurrences of the symbol under the caret, and the semantic tokens of a range alone.
 */
export interface LspStructureSupport {
  /**
   * Gets whether it folds a document (`textDocument/foldingRange`).
   */
  readonly folding: boolean;

  /**
   * Gets whether it marks the reads and writes of the symbol under the caret
   * (`textDocument/documentHighlight`).
   */
  readonly highlights: boolean;

  /**
   * Gets a value indicating whether the server links ranges that are edited together, such as an HTML
   * tag's opening and closing names.
   */
  readonly linkedEditing: boolean;

  /**
   * Gets whether it colours a range alone (`textDocument/semanticTokens/range`), which paints the
   * screen shown before the rest of a large file.
   */
  readonly rangeTokens: boolean;

  /**
   * Gets whether it gives the syntax nodes around a position (`textDocument/selectionRange`), which
   * Expand and Shrink Selection grow and shrink by (#1155).
   */
  readonly selectionRanges: boolean;

  /**
   * Gets whether it finds the colours written in a document and the ways to write a colour picked in
   * their place (`textDocument/documentColor`, `textDocument/colorPresentation`) — swatches and the
   * colour picker in HTML's `<style>` and `style=`, and in Svelte (#1214). Absent from a support built
   * before colours were read.
   */
  readonly colors?: boolean;

  /**
   * Gets whether it links parts of a document to pages or files (`textDocument/documentLink`) — a Go
   * import path to its documentation, a stylesheet's `url(…)` (#1211). Absent from a support built
   * before links were read.
   */
  readonly links?: boolean;
}

/**
 * The languages Monaco colours itself, through its own CSS and JSON workers: a server's colours there
 * would only show every swatch twice, so they are not asked for (#1214).
 */
const MONACO_COLOR_LANGUAGES: ReadonlySet<string> = new Set<string>([
  'css',
  'scss',
  'less',
  'json',
]);

/**
 * Describes how a server shows facts above a document's types and members (#1149): code lenses —
 * Roslyn's reference counts.
 */
export interface LspCodeLensSupport {
  /**
   * Gets whether it fills a lens in (its title and command) on request (`codeLens/resolve`), rather
   * than with every lens up front.
   */
  readonly resolve: boolean;
}

/**
 * The command Roslyn gives a references lens: its arguments are the document's URI and the symbol's
 * position, and the client is to list the symbol's references (#1149).
 */
const ROSLYN_PEEK_REFERENCES: string = 'roslyn.client.peekReferences';

/**
 * The client command typescript-language-server gives a reference or implementation lens, named after
 * VS Code's (#1207): its arguments are the document's URI, the symbol's position, and the places the
 * lens counted, which Studio has to list itself.
 */
const SHOW_REFERENCES_COMMAND: string = 'editor.action.showReferences';

/**
 * The client command rust-analyzer gives a reference or implementation lens (#1210), with the same
 * arguments as {@link SHOW_REFERENCES_COMMAND}.
 */
const RUST_SHOW_REFERENCES_COMMAND: string = 'rust-analyzer.showReferences';

/**
 * The client command jdtls gives a reference lens (#1208), with the same arguments as
 * {@link SHOW_REFERENCES_COMMAND}. It is not among the commands jdtls runs itself.
 */
const JAVA_SHOW_REFERENCES_COMMAND: string = 'java.show.references';

/**
 * The client command jdtls gives an implementation lens (#1208), with the same arguments as
 * {@link SHOW_REFERENCES_COMMAND}.
 */
const JAVA_SHOW_IMPLEMENTATIONS_COMMAND: string = 'java.show.implementations';

/**
 * The JSON server's own request that sorts a document's keys (#1214), with the document's URI and
 * formatting options, answered with text edits. It is advertised nowhere.
 */
const SORT_DOCUMENT_METHOD: string = 'json/sort';

/**
 * The client command the JSON server's "Sort JSON" source action runs (#1214): VS Code's, which
 * Studio runs as Sort Document.
 */
export const JSON_SORT_COMMAND: string = 'json.sort';

/**
 * The client command the CSS server's quick fixes run (#1214) — `Rename to 'color'` for an unknown
 * property — with the document's URI, its version and the fix's text edits as arguments. VS Code's
 * client applies the edits; Studio does too.
 */
export const CSS_APPLY_CODE_ACTION_COMMAND: string = '_css.applyCodeAction';

/**
 * The client commands that hand a lens the places it counted, for Studio to list itself.
 */
const LOCATIONS_LENS_COMMANDS: ReadonlySet<string> = new Set<string>([
  SHOW_REFERENCES_COMMAND,
  RUST_SHOW_REFERENCES_COMMAND,
  JAVA_SHOW_REFERENCES_COMMAND,
  JAVA_SHOW_IMPLEMENTATIONS_COMMAND,
]);

/**
 * The client command rust-analyzer gives a Run lens (#1210): its argument says what to run.
 */
const RUST_RUN_SINGLE_COMMAND: string = 'rust-analyzer.runSingle';

/**
 * The Monaco command a rust-analyzer Run lens runs (#1210): it hands the run configuration read from
 * the lens to the active workspace's runner. Its argument is that configuration.
 */
export const STUDIO_RUN_LENS_COMMAND: string = 'studio.lsp.runLens';

/**
 * The client command rust-analyzer gives a Debug lens (#1210): its argument is the runnable its Run
 * lens gives.
 */
const RUST_DEBUG_SINGLE_COMMAND: string = 'rust-analyzer.debugSingle';

/**
 * The Monaco command a rust-analyzer Debug lens runs (#1210): it hands the run configuration read from
 * the lens, marked to be debugged, to the active workspace's debugger. Its argument is that
 * configuration.
 */
export const STUDIO_DEBUG_LENS_COMMAND: string = 'studio.lsp.debugLens';

/**
 * The command Roslyn gives a test lens (#1150): its argument names the document, the range of the
 * test or class, and whether to attach a debugger.
 */
const ROSLYN_RUN_TESTS: string = 'dotnet.test.run';

/**
 * The command typescript-language-server runs for Go to Source Definition (#1207): from an import to
 * the JavaScript or TypeScript source behind a package's `.d.ts`. No request does this, so it is offered
 * wherever a server lists this command. Its arguments are the document's URI and the position.
 */
const SOURCE_DEFINITION_COMMAND: string = '_typescript.goToSourceDefinition';

/**
 * typescript-language-server's command that hands a request to tsserver as it is, through which Go to
 * Project Configuration asks which `tsconfig.json` a file belongs to (#1207).
 */
const TSSERVER_REQUEST_COMMAND: string = 'typescript.tsserverRequest';

/**
 * Where tsserver says an inferred project's configuration is: there is none, as no `tsconfig.json` or
 * `jsconfig.json` is above the file.
 */
const INFERRED_PROJECT: string = '/dev/null/';

/**
 * The Monaco command a Run Test lens runs (#1150): it hands the lens's argument to the session that
 * serves the lens's document, which runs the tests. Its arguments are the model's URI and the lens's
 * argument.
 */
export const STUDIO_RUN_TESTS_COMMAND: string = 'studio.lsp.runTests';

/**
 * The Monaco command every Run Test and Debug Test lens runs (#1215), whichever server drew it: it
 * runs the test through the workspace's Tests panel when the panel knows one on the lens's line, and
 * otherwise runs the lens's own command. Its arguments are the model's URI, the lens's 1-based line,
 * `run` or `debug`, and that command (or null for none).
 */
export const STUDIO_TEST_LENS_COMMAND: string = 'studio.lsp.testLens';

/**
 * Says whether a test lens runs its test or debugs it: Roslyn marks a Debug Test lens in its argument,
 * rust-analyzer gives it its own command, and every other server says so in the title.
 * @param command The lens's command.
 * @returns Returns how the lens runs its test.
 */
export function testLensMode(command: LspCommand): TestRunMode {
  const argument: unknown = command.arguments?.[0];
  if (
    command.command === RUST_DEBUG_SINGLE_COMMAND ||
    (typeof argument === 'object' &&
      argument !== null &&
      (argument as { attachDebugger?: unknown }).attachDebugger === true) ||
    /\bdebug\b/i.test(command.title)
  ) {
    return 'debug';
  }
  return 'run';
}

/**
 * The `_vs_textEditFormat` of an auto-insert whose text is a snippet (#1148): Roslyn's doc-comment
 * skeleton, `$0` marking where the caret goes.
 */
const SNIPPET_TEXT_EDIT_FORMAT: number = 2;

/**
 * What a language server says of the symbol at a position before the new name is asked for (#1015).
 */
export type LspRenamePreparation =
  | {
      /**
       * Gets that the symbol can be renamed.
       */
      readonly kind: 'ready';

      /**
       * Gets the span of the name, one-based as the editor counts.
       */
      readonly range: MonacoApi.IRange;

      /**
       * Gets the name as it stands, which the new-name box opens holding.
       */
      readonly placeholder: string;
    }
  | {
      /**
       * Gets that the symbol cannot be renamed.
       */
      readonly kind: 'refused';

      /**
       * Gets why, as the server put it, or null when it gave no reason.
       */
      readonly reason: string | null;
    };

/**
 * A language server's answer to a rename (#1015).
 */
export type LspRenameAnswer =
  | {
      /**
       * Gets that the server answered with the edits.
       */
      readonly kind: 'edits';

      /**
       * Gets the edits, by file path.
       */
      readonly edits: WorkspaceTextEdits;
    }
  | {
      /**
       * Gets that the server refused.
       */
      readonly kind: 'refused';

      /**
       * Gets why, as the server put it, or null when it gave no reason.
       */
      readonly reason: string | null;
    };

/**
 * The outcome of one request to a server: its result, or the error it answered with.
 */
type LspOutcome =
  | {
      /**
       * Gets that the server answered.
       */
      readonly ok: true;

      /**
       * Gets the server's result.
       */
      readonly result: unknown;
    }
  | {
      /**
       * Gets that the server answered with an error, or the request could not be made.
       */
      readonly ok: false;

      /**
       * Gets the error's message, as the server put it.
       */
      readonly message: string;
    };

/**
 * A place a language server says a symbol is defined: the file, and the span of its name there.
 */
export interface LspDefinition {
  /**
   * Gets the absolute path of the file the definition is in.
   */
  readonly path: string;

  /**
   * Gets the span of the definition, one-based as the editor counts.
   */
  readonly range: MonacoApi.IRange;
}

/**
 * Resolves a file path to the language-server document it is open as, or null when the caller does not
 * own it.
 */
export type LspDocumentResolver = (path: string) => LspDocumentRef | null;

/**
 * A zero-based Language Server Protocol position.
 */
interface LspPosition {
  readonly line: number;
  readonly character: number;
}

/**
 * What a formatting request says of a document's last line: the protocol's `FormattingOptions`
 * `insertFinalNewline` and `trimFinalNewlines`.
 */
interface LspFinalNewlineOptions {
  /**
   * Gets whether the formatted document ends with a newline.
   */
  readonly insertFinalNewline: boolean;

  /**
   * Gets whether blank lines after the document's last line are removed.
   */
  readonly trimFinalNewlines: boolean;
}

/**
 * A Language Server Protocol range.
 */
interface LspRange {
  readonly start: LspPosition;
  readonly end: LspPosition;
}

/**
 * Markup content (markdown or plain text) returned by a server.
 */
interface LspMarkup {
  readonly kind?: string;
  readonly value: string;
}

/**
 * A marked string from a server's hover (the protocol's older form): a code snippet in a language.
 */
interface LspMarkedString {
  readonly language: string;
  readonly value: string;
}

/**
 * One part of a server's hover: markdown text (a bare string), a code snippet in a language, or markup
 * content that says whether it is markdown or plain text.
 */
export type LspHoverPart = string | LspMarkup | LspMarkedString;

/**
 * A hover response from a server.
 */
interface LspHover {
  readonly contents: LspHoverPart | readonly LspHoverPart[];
  readonly range?: LspRange;
}

/**
 * A source location returned by a server.
 */
interface LspLocation {
  readonly uri: string;
  readonly range: LspRange;
}

/**
 * A location link returned by a server (the alternative definition shape).
 */
interface LspLocationLink {
  readonly targetUri: string;
  readonly targetSelectionRange: LspRange;
}

/**
 * Holds the languages the editor's language-server features are wired for: every language a server in
 * either catalogue — the built-in one (`language-server-catalogue.ts`) or a plugin's manifest
 * (`curated-plugins.json`) — serves, so a Rust or Go file gets hover, completion, go-to-definition,
 * references, colouring and Go to Symbol as a C# file does (#882). A language with no server running
 * is harmless here: each provider finds no document to ask about and answers nothing. The spec keeps
 * this in step with both catalogues.
 */
export const FEATURE_LANGUAGES: readonly string[] = [
  'c',
  'cpp',
  'csharp',
  'css',
  'dockerfile',
  'go',
  'go.mod',
  'go.work',
  'html',
  'java',
  'javascript',
  'json',
  'kotlin',
  'less',
  'lua',
  'perl',
  'python',
  'rust',
  'scss',
  'shell',
  'sql',
  'svelte',
  'toml',
  'typescript',
  'yaml',
];

/**
 * Names Studio's Monaco command that runs a completion's server command (#1021): accepting a
 * completion whose command the server runs sends it to the server (`workspace/executeCommand`).
 */
export const STUDIO_LSP_COMMAND: string = 'studio.lsp.executeCommand';

/**
 * Lists the client commands a server's completion may run, which are Monaco's own: a completion that
 * asks for the signature card or for another list (after inserting `(`, say) gets it. Studio runs none
 * of a server's other client commands.
 */
export const CLIENT_COMPLETION_COMMANDS: ReadonlySet<string> = new Set<string>([
  'editor.action.triggerParameterHints',
  'editor.action.triggerSuggest',
]);

/**
 * Where a completion came from, kept so it can be filled in (`completionItem/resolve`): the item as
 * the server sent it, and its session.
 */
interface CompletionSource {
  /**
   * Gets the item as the server sent it, with its list's defaults, which a resolve sends back.
   */
  readonly raw: LspCompletionItem;

  /**
   * Gets the session whose server sent it.
   */
  readonly sessionId: string;

  /**
   * Gets whether the server fills completions in.
   */
  readonly resolves: boolean;
}

/**
 * The completion and signature-help support of one started session, which the providers' trigger
 * characters are gathered from.
 */
export interface LspSessionSupport {
  /**
   * Gets how the session's server completes, or null when it does not.
   */
  readonly completion: LspCompletionSupport | null;

  /**
   * Gets how the session's server answers signature help, or null when it does not.
   */
  readonly signatureHelp: LspSignatureHelpSupport | null;
}

/**
 * The fixed semantic token legend every server's own legend is mapped onto by name, so the editor
 * theme colours each language consistently. Each language's providers declare it with that
 * language's own modifier first (#1003), so a language's own syntax colours reach its tokens alone.
 */
const SEMANTIC_LEGEND: { tokenTypes: string[]; tokenModifiers: string[] } = {
  tokenTypes: [...SEMANTIC_TOKEN_TYPES],
  tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
};

/**
 * Maps a server's token-type name (including common spellings that differ from the standard set) to
 * the standard type it is coloured as. A type with no entry and no standard name is dropped (so its
 * range simply keeps its grammar colour).
 *
 * Most entries are Roslyn's: for classifications the standard set has no name for, it sends custom
 * types (`recordClass`, `extensionMethod`, …). Dropping them is how a `record` came to be painted in
 * the plain text colour instead of as a type (#1137). typescript-language-server's `member` is a
 * method by the older name (#1207), clangd's `concept` names a constraint on a type (#1213), and
 * jdtls names annotations and records (#1208); its own modifiers (`public`, `generic`, `constructor`,
 * …) have no standard counterpart and are dropped, as any unknown modifier is. The
 * Rust entries are the types rust-analyzer sends by default (#1210); its finer operator and punctuation
 * types are off until a setting turns them on. Names with no sensible standard equivalent —
 * punctuation, XML doc-comment parts, JSON-in-string parts, a format specifier, a name that resolves to
 * nothing — are deliberately absent, so the grammar's own colour stands.
 */
const TOKEN_TYPE_ALIASES: Readonly<Record<string, string>> = {
  // Members.
  field: 'property',
  // A constant takes the theme's constant colour (the one enum members use), not a local's. Rust's
  // statics are named at the same level, and read the same way.
  constant: 'enumMember',
  const: 'enumMember',
  static: 'enumMember',
  label: 'variable',
  member: 'method',
  extensionMethod: 'method',
  operatorOverloaded: 'method',
  // Types: records are classes and structs; a delegate is a type; a VB module is a class.
  recordClass: 'class',
  recordStruct: 'struct',
  delegate: 'type',
  module: 'class',
  // Rust's types: an `i32` and a `type` alias are types, and a union is laid out as a struct. A
  // lifetime and a const generic are generic parameters like any other.
  builtinType: 'type',
  typeAlias: 'type',
  union: 'struct',
  lifetime: 'typeParameter',
  constParameter: 'typeParameter',
  // Rust's attributes, and the derives and tool names inside them; a procedural macro is a macro.
  attribute: 'decorator',
  builtinAttribute: 'decorator',
  derive: 'decorator',
  deriveHelper: 'decorator',
  toolModule: 'decorator',
  procMacro: 'macro',
  concept: 'type',
  // Java's (#1208): an annotation is a decorator, and its members are declared as methods; a record
  // is a class, and its components are its fields, coloured as jdtls colours them in the body.
  annotation: 'decorator',
  annotationMember: 'method',
  record: 'class',
  recordComponent: 'property',
  // Keywords, comments and strings. `self`, `Self`, `true` and `false` are keywords in Rust.
  controlKeyword: 'keyword',
  selfKeyword: 'keyword',
  selfTypeKeyword: 'keyword',
  boolean: 'keyword',
  character: 'string',
  // Code inside an inactive `#if` is shown as a comment, as Visual Studio dims it.
  excludedCode: 'comment',
  stringVerbatim: 'string',
  // Regular expressions, spelt by Roslyn per part of the pattern.
  regex: 'regexp',
  regexAlternation: 'regexp',
  regexAnchor: 'regexp',
  regexCharacterClass: 'regexp',
  regexGrouping: 'regexp',
  regexOtherEscape: 'regexp',
  regexQuantifier: 'regexp',
  regexSelfEscapedCharacter: 'regexp',
  regexText: 'regexp',
};

/**
 * The fixed-legend index the heuristic scan's `type` classification maps to.
 */
const FIXED_TYPE_INDEX: number = SEMANTIC_TOKEN_TYPES.indexOf('type');

/**
 * The fixed-legend index the heuristic scan's `function` classification maps to.
 */
const FIXED_FUNCTION_INDEX: number = SEMANTIC_TOKEN_TYPES.indexOf('function');

/**
 * Bounds the heuristic-token cache: past this many models the cache is simply cleared, so it can
 * never grow without bound across many opened documents.
 */
const HEURISTIC_CACHE_LIMIT: number = 64;

/**
 * Holds the name and message Monaco reads as a cancelled request rather than a failure. A whole
 * document's token request that ends this way leaves the tokens already painted where they are and is
 * not reported as an error.
 */
const MONACO_CANCELLED: string = 'Canceled';

/**
 * Bounds the lines asked for when finding out whether a server colours a document's ranges (#1211):
 * enough to hold real tokens in any source file, few enough to stay well under gopls's 100,000-byte
 * limit.
 */
const RANGE_PROBE_LINES: number = 50;

/**
 * Describes the part of Monaco's internal text-model tokenization that says whether a model's
 * semantic tokens are complete (Monaco 0.57; not in its public typings), as far as
 * {@link LspFeatures} reads and resets it (#1211).
 */
interface SemanticTokensCompleteness {
  /**
   * Gets whether the model's semantic tokens cover the whole document, after which Monaco neither
   * asks for nor paints a range's.
   * @returns Returns true when they are complete.
   */
  hasCompleteSemanticTokens(): boolean;

  /**
   * Replaces the model's semantic tokens.
   * @param tokens The tokens, or null to clear them.
   * @param isComplete Whether they cover the whole document.
   */
  setSemanticTokens(tokens: null, isComplete: boolean): void;
}

/**
 * Registers Monaco language features (completion, hover, go-to-definition, references) backed by the
 * application's language servers. Monaco's providers are global per language, so this root service
 * owns them and routes each request to the workspace whose client owns the model — clients register a
 * resolver that maps a file path to its session. Requests and responses are translated between
 * Monaco's one-based and the protocol's zero-based coordinates here. Cross-file navigation resolves
 * to a target only when that file is already open as an editor model.
 */
/**
 * Names Roslyn's client command for a fix-all action (#1151): the client offers its scopes, and asks
 * for the chosen scope's edit with `codeAction/resolveFixAll`.
 */
const FIX_ALL_COMMAND: string = 'roslyn.client.fixAllCodeAction';

/**
 * Names Roslyn's client command for a group of nested actions (#1151): the client opens them.
 */
const NESTED_ACTIONS_COMMAND: string = 'roslyn.client.nestedCodeAction';

/**
 * Names the request that walks a hierarchy one level in each direction (#1153).
 */
const HIERARCHY_METHODS: Readonly<Record<HierarchyDirection, string>> = {
  callers: 'callHierarchy/incomingCalls',
  callees: 'callHierarchy/outgoingCalls',
  supertypes: 'typeHierarchy/supertypes',
  subtypes: 'typeHierarchy/subtypes',
};

@Service()
export class LspFeatures {
  /**
   * Holds the Monaco service used to load the editor and register providers.
   */
  private readonly monaco: Monaco = inject(Monaco);

  /**
   * Holds the settings, whose Semantic Highlighting choices ask for tokens again when they change.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the editor registry used to map a model URI to its file path and back.
   */
  private readonly editors: Editors = inject(Editors);

  /**
   * Holds the notifications, which say why a document could not be formatted (#1212).
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the reader of each reference's line, for Find All References (#1014).
   */
  private readonly linePreviews: LinePreviews = inject(LinePreviews);

  /**
   * Holds the active workspace's runner, which a Run lens runs through (#1210).
   */
  private readonly builds: Builds = inject(Builds);

  /**
   * Holds the active workspace's debugger, which a Debug lens launches through (#1210).
   */
  private readonly debugger: Debugger = inject(Debugger);

  /**
   * Holds the run/debug-a-test seam, which a test lens runs through when the workspace's Tests panel
   * knows the test (#1215).
   */
  private readonly testRuns: TestRuns = inject(TestRuns);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the generic transport, or undefined outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the registered document resolvers contributed by the workspace clients.
   */
  private readonly resolvers: Set<LspDocumentResolver> = new Set<LspDocumentResolver>();

  /**
   * Holds whether the Monaco providers have been registered, so registration happens once.
   */
  private registered: boolean = false;

  /**
   * Holds the formatting providers registered so far, by `<language>:<document|range|onType>`, so
   * each is registered once (#1141), and one Default Formatter withdraws can be disposed.
   */
  private readonly formattingRegistered: Map<string, MonacoApi.IDisposable> = new Map<
    string,
    MonacoApi.IDisposable
  >();

  /**
   * Holds how a server formats each language with a built-in formatter, so Default Formatter can add
   * or withdraw the server's formatter whenever it changes.
   */
  private readonly formattingOffered: Map<string, LspFormattingSupport> = new Map<
    string,
    LspFormattingSupport
  >();

  /**
   * Holds the languages hints are registered for (#1145).
   */
  private readonly inlayHintsRegistered: Set<string> = new Set<string>();

  /**
   * Holds the structure providers registered (#1147), keyed `<language>:<folding|highlights|rangeTokens>`.
   */
  private readonly structureRegistered: Set<string> = new Set<string>();

  /**
   * Holds the languages code lenses are registered for (#1149).
   */
  private readonly codeLensRegistered: Set<string> = new Set<string>();

  /**
   * Holds the event that asks every editor showing code lenses to ask again, made with the first
   * registration.
   */
  private codeLensChanged: MonacoApi.Emitter<MonacoApi.languages.CodeLensProvider> | undefined;

  /**
   * Holds the code lens providers registered, one per language, each told to ask again on a refresh.
   */
  private readonly codeLensProviders: MonacoApi.languages.CodeLensProvider[] = [];

  /**
   * Holds, for each lens shown, the server's own lens and its session, for resolving it.
   */
  private readonly codeLensOrigins: WeakMap<
    MonacoApi.languages.CodeLens,
    { lens: unknown; sessionId: string }
  > = new WeakMap<MonacoApi.languages.CodeLens, { lens: unknown; sessionId: string }>();

  /**
   * Holds the event that asks every editor showing hints to ask again, made with the first
   * registration.
   */
  private inlayHintsChanged: MonacoApi.Emitter<void> | undefined;

  /**
   * Holds, for each hint shown from a server that fills hints in on request, the server's own hint
   * and its session, for resolving it when hovered.
   */
  private readonly inlayHintOrigins: WeakMap<
    MonacoApi.languages.InlayHint,
    { hint: LspInlayHint; sessionId: string }
  > = new WeakMap<MonacoApi.languages.InlayHint, { hint: LspInlayHint; sessionId: string }>();

  /**
   * Fires to ask Monaco to re-request semantic tokens, one emitter per registered language. Monaco
   * requests tokens when a document first opens — before its language server has started — and caches
   * the empty result; firing a language's emitter once its server is ready makes Monaco ask again so
   * the tokens actually paint. Emitters are per-language so one server becoming ready does not fan a
   * full-document token request out to every open model of every other language.
   */
  private readonly semanticTokensChanged: Map<string, MonacoApi.Emitter<void>> = new Map<
    string,
    MonacoApi.Emitter<void>
  >();

  /**
   * Fires to ask Monaco to re-request the range tokens of a language's open models, one emitter per
   * language whose server colours ranges (#1211). Monaco asks for a range only on scrolls, edits and
   * a provider's change, so a refresh that re-asks for the whole document must re-ask for the screen
   * too, or a file the server will not colour whole stays as it was.
   */
  private readonly rangeTokensChanged: Map<string, MonacoApi.Emitter<void>> = new Map<
    string,
    MonacoApi.Emitter<void>
  >();

  /**
   * Holds the URIs of the models a server has coloured a range of with real tokens (#1211). Only for
   * these is a refused whole-document request left to the ranges; anything else keeps the heuristic,
   * so a server that colours neither never leaves a document uncoloured.
   */
  private readonly rangeColoured: Set<string> = new Set<string>();

  /**
   * Holds the listeners notified when a server demonstrably serves a session (a request returns a
   * useful result). Clients use this to flip a session's status to ready even when the server never
   * sends the diagnostics or initialisation notifications the status otherwise waits for.
   */
  private readonly servedListeners: Set<(sessionId: string) => void> = new Set<
    (sessionId: string) => void
  >();

  /**
   * Holds the in-flight semantic-token request per model URI, so bursts of refreshes coalesce into a
   * single server round-trip instead of piling requests onto a slow server.
   */
  private readonly pendingTokenRequests: Map<
    string,
    Promise<MonacoApi.languages.SemanticTokens | undefined>
  > = new Map<string, Promise<MonacoApi.languages.SemanticTokens | undefined>>();

  /**
   * Caches the heuristic fallback tokens per model URI and version, so repeated fallback passes while
   * a server is still loading do not re-tokenize the whole document each time.
   */
  private readonly heuristicCache: Map<string, { version: number; data: Uint32Array }> = new Map<
    string,
    { version: number; data: Uint32Array }
  >();

  /**
   * Holds each started session's completion and signature-help support (#1021).
   */
  private readonly sessionSupport: Map<string, LspSessionSupport> = new Map<
    string,
    LspSessionSupport
  >();

  /**
   * Holds each language's completion and signature-help providers, re-registered when the trigger
   * characters change (Monaco reads a provider's trigger characters when it is registered).
   */
  private readonly triggerRegistrations: Map<string, MonacoApi.IDisposable[]> = new Map<
    string,
    MonacoApi.IDisposable[]
  >();

  /**
   * Holds the trigger characters the providers were last registered with, as a key, so they are
   * re-registered only when the characters change.
   */
  private triggerKey: string = '';

  /**
   * Holds where each completion handed to Monaco came from, so it can be filled in.
   */
  private readonly completionSources: WeakMap<
    MonacoApi.languages.CompletionItem,
    CompletionSource
  > = new WeakMap<MonacoApi.languages.CompletionItem, CompletionSource>();

  /**
   * Initializes the service, registering the Monaco providers once Monaco has loaded.
   */
  public constructor() {
    if (this.bridge === undefined) {
      return;
    }
    void this.monaco.ensureLoaded().then((): void => this.registerProviders());
    let previous: string | undefined;
    effect((): void => {
      const choices: string = this.settings.semanticHighlightingChoices();
      if (previous !== undefined) {
        this.refreshSemanticTokens();
      }
      previous = choices;
    });
    effect((): void => {
      this.settings.defaultFormatterChoices();
      this.applyDefaultFormatter();
    });
    // A code-lens switch changed (#1215), globally or for a language: every editor asks again, and
    // the lenses it shows are filtered afresh.
    let lensChoices: string | undefined;
    effect((): void => {
      const choices: string = codeLensChoices(
        this.settings.globalTextEditor(),
        this.settings.languageOverrides(),
      );
      if (lensChoices !== undefined && choices !== lensChoices) {
        this.refreshCodeLenses();
      }
      lensChoices = choices;
    });
  }

  /**
   * Registers a resolver that maps a file path to the document a workspace client owns.
   * @param resolver The resolver to add.
   * @returns Returns a function that removes the resolver.
   */
  public registerDocuments(resolver: LspDocumentResolver): () => void {
    this.resolvers.add(resolver);
    return (): void => {
      this.resolvers.delete(resolver);
    };
  }

  /**
   * Registers a listener notified with a session id whenever that session's server demonstrably
   * serves (a semantic-token or feature request returns a useful result). Clients use this as a
   * readiness signal for servers that never send diagnostics or an initialisation notification.
   * @param listener The listener to add.
   * @returns Returns a function that removes the listener.
   */
  public registerServedListener(listener: (sessionId: string) => void): () => void {
    this.servedListeners.add(listener);
    return (): void => {
      this.servedListeners.delete(listener);
    };
  }

  /**
   * Records how a started session's server completes and answers signature help (#1021), or forgets
   * it when the session ends. The completion and signature-help providers are registered with every
   * session's trigger characters together — Monaco reads them per provider, and one provider per
   * language serves every session — and each answers only its own server's characters.
   * @param sessionId The session.
   * @param support How its server completes and answers signature help, or null to forget it.
   */
  public setSessionSupport(sessionId: string, support: LspSessionSupport | null): void {
    if (support === null) {
      this.sessionSupport.delete(sessionId);
    } else {
      this.sessionSupport.set(sessionId, support);
    }
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (this.registered && monaco !== undefined) {
      this.registerTriggerProviders(monaco);
    }
  }

  /**
   * Notifies the served listeners that a session's server answered a request with a useful result.
   * @param sessionId The session whose server served.
   */
  private notifyServed(sessionId: string): void {
    for (const listener of this.servedListeners) {
      listener(sessionId);
    }
  }

  /**
   * Turns on formatting for a language, with what a server serving it can do (#1141): Format
   * Document, Format Selection, and formatting as the user types its trigger characters.
   *
   * Registered on demand, when a session that formats starts serving a document of the language,
   * rather than for every language up front: Monaco offers Format Document (in the menu, on its chord,
   * on the ribbon) exactly when a formatter is registered for the language, and one registered for a
   * language whose server cannot format would offer a command that does nothing. Each kind is
   * registered once per language.
   *
   * A language Monaco already formats (see {@link BUILT_IN_FORMATTER_LANGUAGES}) gets the server's
   * formatter only while Default Formatter asks for it. Monaco runs the formatter registered last, and
   * offers no way to choose per call, so the choice is made by what is registered.
   * @param language The Monaco language identifier.
   * @param support How the serving server formats.
   */
  public enableFormatting(language: string, support: LspFormattingSupport): void {
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (monaco === undefined) {
      return;
    }
    if (BUILT_IN_FORMATTER_LANGUAGES.has(language)) {
      this.formattingOffered.set(language, support);
      if (this.settings.resolveSettingsForLanguage(language).defaultFormatter === 'built-in') {
        return;
      }
    }
    const registered: Map<string, MonacoApi.IDisposable> = this.formattingRegistered;
    if (support.document && !registered.has(`${language}:document`)) {
      const provider: MonacoApi.languages.DocumentFormattingEditProvider = {
        provideDocumentFormattingEdits: (
          model: MonacoApi.editor.ITextModel,
          options: MonacoApi.languages.FormattingOptions,
          token: MonacoApi.CancellationToken,
        ): Promise<MonacoApi.languages.TextEdit[] | undefined> =>
          this.serverFormats(model, 'document')
            ? this.provideFormatting(model, 'textDocument/formatting', options)
            : builtInFormattingEdits(monaco, model, options, token, undefined),
      };
      // Monaco's own formatter for the language routes to this one for a model a server formats, and
      // this one to Monaco's for a model none does (#1214).
      markStudioProvider(provider);
      registered.set(
        `${language}:document`,
        monaco.languages.registerDocumentFormattingEditProvider(language, provider),
      );
    }
    if (support.range && !registered.has(`${language}:range`)) {
      const provider: MonacoApi.languages.DocumentRangeFormattingEditProvider = {
        provideDocumentRangeFormattingEdits: (
          model: MonacoApi.editor.ITextModel,
          range: MonacoApi.Range,
          options: MonacoApi.languages.FormattingOptions,
          token: MonacoApi.CancellationToken,
        ): Promise<MonacoApi.languages.TextEdit[] | undefined> =>
          this.serverFormats(model, 'range')
            ? this.formatRange(model, range, options)
            : builtInFormattingEdits(monaco, model, options, token, range),
      };
      markStudioProvider(provider);
      registered.set(
        `${language}:range`,
        monaco.languages.registerDocumentRangeFormattingEditProvider(language, provider),
      );
    }
    if (support.onTypeTriggers.length > 0 && !registered.has(`${language}:onType`)) {
      const provider: MonacoApi.languages.OnTypeFormattingEditProvider = {
        autoFormatTriggerCharacters: [...support.onTypeTriggers],
        provideOnTypeFormattingEdits: async (
          model: MonacoApi.editor.ITextModel,
          position: MonacoApi.Position,
          ch: string,
          options: MonacoApi.languages.FormattingOptions,
        ): Promise<MonacoApi.languages.TextEdit[] | undefined> => {
          const typed: MonacoApi.languages.TextEdit[] | undefined = await this.provideFormatting(
            model,
            'textDocument/onTypeFormatting',
            options,
            { position: toLspPosition(position), ch },
          );
          if (ch !== '\n' || (typed !== undefined && typed.length > 0)) {
            return typed;
          }
          return (await this.placeOpeningBrace(model, position, options)) ?? typed;
        },
      };
      registered.set(
        `${language}:onType`,
        monaco.languages.registerOnTypeFormattingEditProvider(language, provider),
      );
    }
  }

  /**
   * Adds or withdraws the servers' formatters of the languages Monaco also formats, to match Default
   * Formatter.
   */
  private applyDefaultFormatter(): void {
    for (const [language, support] of this.formattingOffered) {
      if (this.settings.resolveSettingsForLanguage(language).defaultFormatter !== 'built-in') {
        this.enableFormatting(language, support);
        continue;
      }
      for (const kind of ['document', 'range', 'onType']) {
        this.formattingRegistered.get(`${language}:${kind}`)?.dispose();
        this.formattingRegistered.delete(`${language}:${kind}`);
      }
    }
  }

  /**
   * Determines whether a language server formats a model, as Studio has registered it to (#1214): the
   * model's server formats this way, and Default Formatter has not given its language to Monaco.
   * @param model The model.
   * @param kind Whether the whole document or a range is formatted.
   * @returns Returns true when the server formats it.
   */
  private serverFormats(model: MonacoApi.editor.ITextModel, kind: 'document' | 'range'): boolean {
    const support: LspFormattingSupport | undefined = this.resolve(model)?.formatting;
    return (
      support !== undefined &&
      (kind === 'document' ? support.document : support.range) &&
      this.formattingRegistered.has(`${model.getLanguageId()}:${kind}`)
    );
  }

  /**
   * Asks a model's server to format a range of it.
   * @param model The model.
   * @param range The range, one-based.
   * @param options The editor's indentation.
   * @returns Returns the edits, or undefined when the server does not answer.
   */
  private formatRange(
    model: MonacoApi.editor.ITextModel,
    range: MonacoApi.IRange,
    options: MonacoApi.languages.FormattingOptions,
  ): Promise<MonacoApi.languages.TextEdit[] | undefined> {
    return this.provideFormatting(model, 'textDocument/rangeFormatting', options, {
      range: {
        start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
        end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
      },
    });
  }

  /**
   * Places the opening brace of a block just opened with Enter (#1177): with the caret on the blank
   * line between an auto-closed `{` and `}`, asks the server to format the block and keeps the edits
   * on the brace's line and above — so the brace goes where the language's formatter puts it (its own
   * line, for Allman), while the caret's line and the closing brace are left as Enter made them.
   *
   * A server's own newline handling only indents (Roslyn answers `\n` with no edits): Visual Studio
   * moves the brace with a brace-completion service of its own, which this stands in for.
   * @param model The model.
   * @param position The caret, just after the newline.
   * @param options The editor's indentation.
   * @returns Returns the edits, or undefined when the caret is not inside a just-opened block or the
   * server cannot format a range.
   */
  private async placeOpeningBrace(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.Position,
    options: MonacoApi.languages.FormattingOptions,
  ): Promise<MonacoApi.languages.TextEdit[] | undefined> {
    const caret: number = position.lineNumber;
    if (!opensBlockAt(model, caret)) {
      return undefined;
    }
    const edits: MonacoApi.languages.TextEdit[] | undefined = await this.provideFormatting(
      model,
      'textDocument/rangeFormatting',
      options,
      {
        range: {
          start: { line: caret - 2, character: 0 },
          end: { line: caret, character: model.getLineMaxColumn(caret + 1) - 1 },
        },
      },
    );
    return edits?.filter(
      (edit: MonacoApi.languages.TextEdit): boolean => edit.range.endLineNumber < caret,
    );
  }

  /**
   * Answers a character typed with what the document's server inserts (#1148): after `///` above a
   * member, Roslyn's doc-comment skeleton — `<summary>`, a `<param>` per parameter, `<returns>` — the
   * caret left in the summary; after Enter in a doc comment, the next line's `///`. Asked only for a
   * character the server declares (Roslyn's `_vs_onAutoInsert`), and applied only when the document
   * has not changed while the server answered, so a quick typist's next keystrokes are never undone.
   * @param editor The editor typed in.
   * @param ch The character typed (`\n` for Enter).
   * @returns Returns a promise that resolves once the answer is applied, or found not to be.
   */
  private async autoInsert(editor: MonacoApi.editor.ICodeEditor, ch: string): Promise<void> {
    const model: MonacoApi.editor.ITextModel | null = editor.getModel();
    const position: MonacoApi.Position | null = editor.getPosition();
    if (model === null || position === null || this.bridge === undefined) {
      return;
    }
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || ref.autoInsertTriggers?.includes(ch) !== true) {
      return;
    }
    if (
      !this.settings.resolveSettingsForLanguage(model.getLanguageId()).docCommentAutoInsert &&
      isDocCommentTyping(model, position, ch)
    ) {
      return;
    }
    const version: number = model.getVersionId();
    await ref.sync?.(model.getValue());
    const options: MonacoApi.editor.TextModelResolvedOptions = model.getOptions();
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/_vs_onAutoInsert',
        {
          _vs_textDocument: { uri: ref.uri },
          _vs_position: toLspPosition(position),
          _vs_ch: ch,
          _vs_options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
        },
      );
    } catch {
      return;
    }
    const answer: {
      _vs_textEditFormat?: unknown;
      _vs_textEdit?: { range?: LspRange; newText?: unknown };
    } | null = (result as typeof answer) ?? null;
    const edit: { range?: LspRange; newText?: unknown } | undefined = answer?._vs_textEdit;
    if (
      edit?.range === undefined ||
      typeof edit.newText !== 'string' ||
      model.isDisposed() ||
      model.getVersionId() !== version
    ) {
      return;
    }
    applyAutoInsert(
      editor,
      this.toRange(edit.range),
      edit.newText,
      answer?._vs_textEditFormat === SNIPPET_TEXT_EDIT_FORMAT,
    );
  }

  /**
   * Turns on code lenses for a language (#1149) — facts shown above its types and members, Roslyn's
   * reference counts — when a session that shows them starts serving a document of it. Registered
   * once per language; whether a server shows them is its own setting (Settings › Language
   * Providers), which it is told of without a restart.
   * @param language The Monaco language identifier.
   */
  public enableCodeLens(language: string): void {
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (monaco === undefined || this.codeLensRegistered.has(language)) {
      return;
    }
    this.codeLensRegistered.add(language);
    this.codeLensChanged ??= new monaco.Emitter<MonacoApi.languages.CodeLensProvider>();
    const provider: MonacoApi.languages.CodeLensProvider = {
      onDidChange: this.codeLensChanged.event,
      provideCodeLenses: (
        model: MonacoApi.editor.ITextModel,
      ): Promise<MonacoApi.languages.CodeLensList | undefined> => this.provideCodeLenses(model),
      resolveCodeLens: (
        model: MonacoApi.editor.ITextModel,
        lens: MonacoApi.languages.CodeLens,
      ): Promise<MonacoApi.languages.CodeLens> => this.resolveCodeLens(model, lens),
    };
    this.codeLensProviders.push(provider);
    monaco.languages.registerCodeLensProvider(language, provider);
  }

  /**
   * Asks every editor showing code lenses to ask for them again: the server said they are stale
   * (`workspace/codeLens/refresh`) — a reference was added elsewhere, a setting changed (#1149).
   */
  public refreshCodeLenses(): void {
    for (const provider of this.codeLensProviders) {
      this.codeLensChanged?.fire(provider);
    }
  }

  /**
   * Asks the server serving a model for its code lenses, leaving each to be filled in as Monaco
   * shows it.
   * @param model The model.
   * @returns Returns the lenses, or undefined when no server serving the model shows them.
   */
  private async provideCodeLenses(
    model: MonacoApi.editor.ITextModel,
  ): Promise<MonacoApi.languages.CodeLensList | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined || ref.codeLens === undefined) {
      return undefined;
    }
    // Lenses switched off for the language are not asked for at all (#1215).
    const switches: CodeLensSwitches = this.settings.resolveSettingsForLanguage(
      model.getLanguageId(),
    );
    if (!switches.codeLens) {
      return undefined;
    }
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/codeLens',
        {
          textDocument: { uri: ref.uri },
        },
      );
    } catch {
      return undefined;
    }
    const lenses: MonacoApi.languages.CodeLens[] = [];
    for (const candidate of Array.isArray(result) ? (result as readonly unknown[]) : []) {
      const range: LspRange | undefined = (candidate as { range?: LspRange } | null)?.range;
      if (range === undefined || !this.showsLens(switches, candidate)) {
        continue;
      }
      const command: { command?: MonacoApi.languages.Command } | null = this.lensCommand(
        model,
        ref,
        candidate,
      );
      if (command === null) {
        continue;
      }
      const lens: MonacoApi.languages.CodeLens = { range: this.toRange(range), ...command };
      this.codeLensOrigins.set(lens, { lens: candidate, sessionId: ref.sessionId });
      lenses.push(lens);
    }
    return { lenses, dispose: (): void => undefined };
  }

  /**
   * Fills a lens in as Monaco shows it: the server gives its title (`4 references`) and command on
   * request.
   * @param model The model.
   * @param lens The lens.
   * @returns Returns the lens, filled in when the server answered.
   */
  private async resolveCodeLens(
    model: MonacoApi.editor.ITextModel,
    lens: MonacoApi.languages.CodeLens,
  ): Promise<MonacoApi.languages.CodeLens> {
    const origin: { lens: unknown; sessionId: string } | undefined = this.codeLensOrigins.get(lens);
    const ref: LspDocumentRef | null = this.resolve(model);
    if (
      lens.command !== undefined ||
      origin === undefined ||
      ref === null ||
      this.bridge === undefined
    ) {
      return lens;
    }
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        origin.sessionId,
        'codeLens/resolve',
        origin.lens,
      );
    } catch {
      return lens;
    }
    // A lens comes filled in as a kind switched off (#1215): the server had no switch of its own to
    // leave it out by, so it shows nothing.
    if (!this.showsLens(this.settings.resolveSettingsForLanguage(model.getLanguageId()), result)) {
      return { ...lens, command: { id: '', title: '' } };
    }
    return { ...lens, ...(this.lensCommand(model, ref, result) ?? {}) };
  }

  /**
   * Runs one of Studio's own lens and completion commands: the one dispatcher Monaco calls them
   * through, so a test lens can fall back to whichever of them its server's lens maps to (#1215).
   * @param monaco The Monaco API.
   * @param id The command.
   * @param args Its arguments.
   */
  private async runLensCommand(
    monaco: typeof MonacoApi,
    id: string,
    args: readonly unknown[],
  ): Promise<void> {
    switch (id) {
      case STUDIO_RUN_TESTS_COMMAND: {
        // A Run Test lens runs its tests on the session serving its document (#1150).
        const model: MonacoApi.editor.ITextModel | undefined = this.modelWithUri(monaco, args[0]);
        if (model !== undefined) {
          this.resolve(model)?.runTests?.(args[1]);
        }
        return;
      }
      case STUDIO_RUN_LENS_COMMAND:
        // A rust-analyzer Run lens runs in the active workspace's run terminal (#1210). Pressed again,
        // it replaces the run it started, as a run configuration does.
        this.builds.runConfiguration(args[0] as RunConfiguration, [], { restart: true });
        return;
      case STUDIO_DEBUG_LENS_COMMAND:
        // A Debug lens builds what its Run lens would run and launches it under CodeLLDB (#1210), in
        // the active workspace's debugger: one session at a time, as from the ribbon.
        if (this.debugger.running()) {
          this.log.info('LspFeatures', 'Debug lens ignored: a debug session is already running');
          return;
        }
        this.debugger.launch(args[0] as RunConfiguration);
        return;
      case STUDIO_LSP_COMMAND:
        // A completion's or lens's server command, run on its session (#1021).
        await this.runCompletionCommand(args[0], args[1]);
        return;
      case STUDIO_TEST_LENS_COMMAND:
        await this.runTestLens(monaco, args);
        return;
      default:
        return;
    }
  }

  /**
   * Runs a Run Test or Debug Test lens (#1215): through the workspace's Tests panel when the panel
   * knows a test on the lens's line — a debug only when the test's adapter can debug it — and
   * otherwise through the lens's own command, as before.
   * @param monaco The Monaco API.
   * @param args The model's URI, the lens's 1-based line, `run` or `debug`, and the lens's own
   * command or null.
   */
  private async runTestLens(monaco: typeof MonacoApi, args: readonly unknown[]): Promise<void> {
    const [modelUri, line, mode, fallback] = args;
    const runMode: TestRunMode = mode === 'debug' ? 'debug' : 'run';
    const model: MonacoApi.editor.ITextModel | undefined = this.modelWithUri(monaco, modelUri);
    const document: string | undefined = model === undefined ? undefined : this.resolve(model)?.uri;
    if (document !== undefined && typeof line === 'number') {
      // The session's own file URI, not the model's: a model's URI need not be a path.
      const path: string = this.uriToPath(document);
      const test: TestAtLocation | null = this.testRuns.testAt(path, line);
      if (
        test !== null &&
        (runMode === 'run' || test.debuggable) &&
        (await this.testRuns.run(path, test, runMode))
      ) {
        return;
      }
    }
    const command: { id?: unknown; arguments?: unknown } | null =
      typeof fallback === 'object' ? fallback : null;
    if (
      typeof command?.id === 'string' &&
      command.id.length > 0 &&
      command.id !== STUDIO_TEST_LENS_COMMAND
    ) {
      await this.runLensCommand(
        monaco,
        command.id,
        Array.isArray(command.arguments) ? (command.arguments as readonly unknown[]) : [],
      );
    }
  }

  /**
   * Finds the open model a lens command names by its URI.
   * @param monaco The Monaco API.
   * @param uri The model's URI, untrusted.
   * @returns Returns the model, or undefined when none is open with that URI.
   */
  private modelWithUri(
    monaco: typeof MonacoApi,
    uri: unknown,
  ): MonacoApi.editor.ITextModel | undefined {
    return monaco.editor
      .getModels()
      .find((candidate: MonacoApi.editor.ITextModel): boolean => candidate.uri.toString() === uri);
  }

  /**
   * Determines whether a lens is of a kind its language shows (#1215). A lens not yet filled in has no
   * kind yet, and is shown until it is.
   * @param switches The language's code-lens switches.
   * @param lens The server's lens, untrusted.
   * @returns Returns true when it is shown.
   */
  private showsLens(switches: CodeLensSwitches, lens: unknown): boolean {
    const command: LspCommand | null = toCommand((lens as { command?: unknown } | null)?.command);
    return (
      command === null || showsCodeLensKind(switches, codeLensKind(command.command, command.title))
    );
  }

  /**
   * Reads the places a lens brought with it.
   * @param raw The lens's list of locations, untrusted.
   * @returns Returns the places by path, leaving out any it cannot read.
   */
  private lensPlaces(raw: unknown): readonly LspDefinition[] {
    if (!Array.isArray(raw)) {
      return [];
    }
    const places: LspDefinition[] = [];
    for (const entry of raw as readonly (Partial<LspLocation> | null)[]) {
      if (typeof entry?.uri === 'string' && entry.range !== undefined) {
        places.push({ path: this.uriToPath(entry.uri), range: this.toRange(entry.range) });
      }
    }
    return places;
  }

  /**
   * Maps a lens's command to what clicking it does: a references lens lists the symbol's references
   * in the References panel (through {@link STUDIO_REFERENCES_LENS_COMMAND}), or the places it brought
   * (through {@link STUDIO_LOCATIONS_LENS_COMMAND}); a command the server runs itself is run there; a
   * Run Test or Debug Test lens runs its tests on the session (#1150); a rust-analyzer Run lens runs as
   * any run configuration does (#1210); any other shows its title alone.
   * @param model The model the lens is in.
   * @param ref The document's session.
   * @param lens The server's lens, untrusted.
   * @returns Returns the lens's command, nothing for a lens not yet filled in, or null for a lens not
   * offered.
   */
  private lensCommand(
    model: MonacoApi.editor.ITextModel,
    ref: LspDocumentRef,
    lens: unknown,
  ): { command?: MonacoApi.languages.Command } | null {
    const mapped: { command?: MonacoApi.languages.Command } | null = this.serverLensCommand(
      model,
      ref,
      lens,
    );
    const command: LspCommand | null = toCommand((lens as { command?: unknown } | null)?.command);
    const line: number | undefined = (lens as { range?: LspRange } | null)?.range?.start.line;
    if (
      mapped === null ||
      command === null ||
      line === undefined ||
      codeLensKind(command.command, command.title) !== 'tests'
    ) {
      return mapped;
    }
    // A Run Test or Debug Test lens goes through the workspace's Tests panel when the panel knows the
    // test it sits on (#1215): the run then shows in the Tests terminal and its result in the panel,
    // whichever server drew the lens. Otherwise the lens does what it did before.
    return {
      command: {
        id: STUDIO_TEST_LENS_COMMAND,
        title: command.title,
        arguments: [
          model.uri.toString(),
          line + 1,
          testLensMode(command),
          mapped.command?.id ? mapped.command : null,
        ],
      },
    };
  }

  /**
   * Maps a lens's command to what the server or Studio's own lens commands do with it, before a test
   * lens is offered to the Tests panel ({@link lensCommand}).
   * @param model The model the lens is in.
   * @param ref The document's session.
   * @param lens The server's lens, untrusted.
   * @returns Returns the lens's command, nothing for a lens not yet filled in, or null for a lens not
   * offered.
   */
  private serverLensCommand(
    model: MonacoApi.editor.ITextModel,
    ref: LspDocumentRef,
    lens: unknown,
  ): { command?: MonacoApi.languages.Command } | null {
    const command: LspCommand | null = toCommand((lens as { command?: unknown } | null)?.command);
    if (command === null) {
      return {};
    }
    if (command.command === ROSLYN_RUN_TESTS) {
      // Run Test and Debug Test alike: a Debug Test lens's argument asks for the debugger, which
      // attaches to the test host the server starts (#1150).
      const argument: unknown = command.arguments?.[0];
      return ref.runTests === undefined
        ? { command: { id: '', title: command.title } }
        : {
            command: {
              id: STUDIO_RUN_TESTS_COMMAND,
              title: command.title,
              arguments: [model.uri.toString(), argument],
            },
          };
    }
    if (command.command === ROSLYN_PEEK_REFERENCES) {
      const position: unknown =
        command.arguments?.[1] ?? (lens as { range?: LspRange } | null)?.range?.start;
      return {
        command: {
          id: STUDIO_REFERENCES_LENS_COMMAND,
          title: command.title,
          arguments: [model.uri.toString(), position],
        },
      };
    }
    if (command.command === RUST_RUN_SINGLE_COMMAND) {
      const configuration: RunConfiguration | null = cargoRunConfiguration(command.arguments?.[0]);
      return {
        command:
          configuration === null
            ? { id: '', title: command.title }
            : { id: STUDIO_RUN_LENS_COMMAND, title: command.title, arguments: [configuration] },
      };
    }
    if (command.command === RUST_DEBUG_SINGLE_COMMAND) {
      const configuration: RunConfiguration | null = cargoRunConfiguration(
        command.arguments?.[0],
        'debug',
      );
      return {
        command:
          configuration === null
            ? { id: '', title: command.title }
            : { id: STUDIO_DEBUG_LENS_COMMAND, title: command.title, arguments: [configuration] },
      };
    }
    if (LOCATIONS_LENS_COMMANDS.has(command.command)) {
      const position: unknown =
        command.arguments?.[1] ?? (lens as { range?: LspRange } | null)?.range?.start;
      return {
        command: {
          id: STUDIO_LOCATIONS_LENS_COMMAND,
          title: command.title,
          // Most servers send both kinds of lens one command, so only the count's wording tells them
          // apart; jdtls gives each its own.
          arguments: [
            model.uri.toString(),
            position,
            command.command === JAVA_SHOW_IMPLEMENTATIONS_COMMAND ||
            /implementation/i.test(command.title)
              ? 'implementations'
              : 'references',
            this.lensPlaces(command.arguments?.[2]),
          ],
        },
      };
    }
    if ((ref.commands ?? []).includes(command.command)) {
      return {
        command: {
          id: STUDIO_LSP_COMMAND,
          title: command.title,
          arguments: [ref.sessionId, command],
        },
      };
    }
    // A reference count with no command of its own — lua-language-server's, Svelte's — lists the
    // references of the symbol it sits on, as any other reference count does (#1215). A count of none
    // (TypeScript's) has nothing to list, and shows its title alone.
    if (
      command.command === '' &&
      codeLensKind('', command.title) === 'references' &&
      !/^\s*0\b/.test(command.title)
    ) {
      return {
        command: {
          id: STUDIO_REFERENCES_LENS_COMMAND,
          title: command.title,
          arguments: [model.uri.toString(), (lens as { range?: LspRange } | null)?.range?.start],
        },
      };
    }
    return { command: { id: '', title: command.title } };
  }

  /**
   * Turns on the compiler's views of a language's structure (#1147), when a session that gives them
   * starts serving a document of it: its folds — members, regions, usings, comments, from their
   * declaration line, as Visual Studio folds — the reads and writes of the symbol under the caret,
   * a range's semantic tokens, so a large file's visible screen is coloured before the rest, and the
   * syntax nodes Expand and Shrink Selection grow and shrink by (#1155). Each
   * is registered once per language; a document no server serves keeps the heuristic folding and
   * Monaco's own word highlighting.
   * @param language The Monaco language identifier.
   * @param support Which the server gives.
   */
  public enableStructure(language: string, support: LspStructureSupport): void {
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (monaco === undefined) {
      return;
    }
    const registered: Set<string> = this.structureRegistered;
    if (support.folding && !registered.has(`${language}:folding`)) {
      registered.add(`${language}:folding`);
      monaco.languages.registerFoldingRangeProvider(language, {
        provideFoldingRanges: (
          model: MonacoApi.editor.ITextModel,
        ): Promise<MonacoApi.languages.FoldingRange[] | undefined> =>
          this.provideFoldingRanges(monaco, model, language),
      });
    }
    if (support.highlights && !registered.has(`${language}:highlights`)) {
      registered.add(`${language}:highlights`);
      monaco.languages.registerDocumentHighlightProvider(language, {
        provideDocumentHighlights: (
          model: MonacoApi.editor.ITextModel,
          position: MonacoApi.Position,
        ): Promise<MonacoApi.languages.DocumentHighlight[] | undefined> =>
          this.provideDocumentHighlights(monaco, model, position),
      });
    }
    if (
      support.colors === true &&
      !MONACO_COLOR_LANGUAGES.has(language) &&
      !registered.has(`${language}:colors`)
    ) {
      registered.add(`${language}:colors`);
      monaco.languages.registerColorProvider(language, {
        provideDocumentColors: (
          model: MonacoApi.editor.ITextModel,
        ): Promise<MonacoApi.languages.IColorInformation[] | undefined> =>
          this.provideDocumentColors(model),
        provideColorPresentations: (
          model: MonacoApi.editor.ITextModel,
          color: MonacoApi.languages.IColorInformation,
        ): Promise<MonacoApi.languages.IColorPresentation[] | undefined> =>
          this.provideColorPresentations(model, color),
      });
    }
    if (support.linkedEditing && !registered.has(`${language}:linkedEditing`)) {
      registered.add(`${language}:linkedEditing`);
      monaco.languages.registerLinkedEditingRangeProvider(language, {
        provideLinkedEditingRanges: (
          model: MonacoApi.editor.ITextModel,
          position: MonacoApi.Position,
        ): Promise<MonacoApi.languages.LinkedEditingRanges | undefined> =>
          this.provideLinkedEditingRanges(model, position),
      });
    }
    if (support.rangeTokens && !registered.has(`${language}:rangeTokens`)) {
      registered.add(`${language}:rangeTokens`);
      const rangeTokensChanged: MonacoApi.Emitter<void> = new monaco.Emitter<void>();
      this.rangeTokensChanged.set(language, rangeTokensChanged);
      const legend: MonacoApi.languages.SemanticTokensLegend = languageSemanticLegend(
        SEMANTIC_LEGEND,
        language,
      );
      monaco.languages.registerDocumentRangeSemanticTokensProvider(language, {
        onDidChange: rangeTokensChanged.event,
        getLegend: (): MonacoApi.languages.SemanticTokensLegend => legend,
        provideDocumentRangeSemanticTokens: (
          model: MonacoApi.editor.ITextModel,
          range: MonacoApi.IRange,
        ): Promise<MonacoApi.languages.SemanticTokens | null> =>
          this.provideRangeSemanticTokens(model, range),
      });
    }
    if (support.selectionRanges && !registered.has(`${language}:selectionRanges`)) {
      registered.add(`${language}:selectionRanges`);
      monaco.languages.registerSelectionRangeProvider(language, {
        provideSelectionRanges: (
          model: MonacoApi.editor.ITextModel,
          positions: MonacoApi.Position[],
        ): Promise<MonacoApi.languages.SelectionRange[][] | undefined> =>
          this.provideSelectionRanges(model, positions),
      });
    }
    if (support.links === true && !registered.has(`${language}:links`)) {
      registered.add(`${language}:links`);
      monaco.languages.registerLinkProvider(language, {
        provideLinks: (
          model: MonacoApi.editor.ITextModel,
        ): Promise<MonacoApi.languages.ILinksList | undefined> => this.provideLinks(model),
      });
    }
  }

  /**
   * Asks the server serving a model for the parts of it that link elsewhere (#1211): a Go import path
   * to its documentation on pkg.go.dev. A link is followed as any other in the editor, a web page
   * through the external-link policy. Links the server leaves to be resolved later are left out, as are
   * targets that are not web pages or files.
   * @param model The model.
   * @returns Returns the links, or undefined when no server serving the model gives them.
   */
  private async provideLinks(
    model: MonacoApi.editor.ITextModel,
  ): Promise<MonacoApi.languages.ILinksList | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined || ref.structure?.links !== true) {
      return undefined;
    }
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/documentLink',
        {
          textDocument: { uri: ref.uri },
        },
      );
    } catch {
      return undefined;
    }
    if (!Array.isArray(result)) {
      return undefined;
    }
    const links: MonacoApi.languages.ILink[] = [];
    for (const item of result as readonly unknown[]) {
      const link: { range?: unknown; target?: unknown; tooltip?: unknown } | null =
        typeof item === 'object' && item !== null ? item : null;
      if (
        link === null ||
        !isLspRange(link.range) ||
        typeof link.target !== 'string' ||
        !/^(https?|file):/i.test(link.target)
      ) {
        continue;
      }
      links.push({
        range: this.toRange(link.range),
        url: link.target,
        ...(typeof link.tooltip === 'string' ? { tooltip: link.tooltip } : {}),
      });
    }
    return { links };
  }

  /**
   * Asks the server serving a model for the syntax nodes around each position (#1155) — identifier,
   * expression, statement, block, member, type — innermost first, which Monaco's Expand Selection
   * climbs (merged with its own word ranges) and Shrink Selection descends.
   * @param model The model.
   * @param positions The carets.
   * @returns Returns each caret's ranges, innermost first, or undefined when no server serving the
   * model gives them.
   */
  private async provideSelectionRanges(
    model: MonacoApi.editor.ITextModel,
    positions: readonly MonacoApi.Position[],
  ): Promise<MonacoApi.languages.SelectionRange[][] | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined || ref.structure?.selectionRanges !== true) {
      return undefined;
    }
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/selectionRange',
        { textDocument: { uri: ref.uri }, positions: positions.map(toLspPosition) },
      );
    } catch {
      return undefined;
    }
    if (!Array.isArray(result) || result.length !== positions.length) {
      return undefined;
    }
    return (result as readonly unknown[]).map(
      (chain: unknown): MonacoApi.languages.SelectionRange[] => {
        const ranges: MonacoApi.languages.SelectionRange[] = [];
        // The server nests each node in its parent; the depth bound only stops a malformed cycle.
        let node: { range?: LspRange; parent?: unknown } | null = chain as typeof node;
        while (node?.range !== undefined && ranges.length < 256) {
          ranges.push({ range: this.toRange(node.range) });
          node = node.parent ?? null;
        }
        return ranges;
      },
    );
  }

  /**
   * Asks the server serving a model for its folds, and maps them to Monaco's.
   * @param monaco The Monaco namespace.
   * @param model The model.
   * @param language The model's language.
   * @returns Returns the folds, or undefined when no server serving the model folds it, or Folding
   * Provider leaves the language to something else.
   */
  private async provideFoldingRanges(
    monaco: typeof MonacoApi,
    model: MonacoApi.editor.ITextModel,
    language: string,
  ): Promise<MonacoApi.languages.FoldingRange[] | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined || ref.structure?.folding !== true) {
      return undefined;
    }
    const provider: FoldingProvider =
      this.settings.resolveSettingsForLanguage(language).foldingProvider;
    if (provider === 'braces' || provider === 'indentation') {
      return undefined;
    }
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/foldingRange',
        {
          textDocument: { uri: ref.uri },
        },
      );
    } catch {
      return undefined;
    }
    if (!Array.isArray(result)) {
      return undefined;
    }
    const kinds: Record<string, MonacoApi.languages.FoldingRangeKind> = {
      comment: monaco.languages.FoldingRangeKind.Comment,
      imports: monaco.languages.FoldingRangeKind.Imports,
      region: monaco.languages.FoldingRangeKind.Region,
    };
    const ranges: MonacoApi.languages.FoldingRange[] = [];
    for (const fold of result as readonly {
      startLine?: unknown;
      endLine?: unknown;
      kind?: unknown;
    }[]) {
      if (typeof fold?.startLine !== 'number' || typeof fold.endLine !== 'number') {
        continue;
      }
      if (fold.endLine <= fold.startLine) {
        continue;
      }
      const kind: MonacoApi.languages.FoldingRangeKind | undefined =
        typeof fold.kind === 'string' ? kinds[fold.kind] : undefined;
      ranges.push({
        start: fold.startLine + 1,
        end: fold.endLine + 1,
        ...(kind === undefined ? {} : { kind }),
      });
    }
    return ranges;
  }

  /**
   * Asks the server serving a document for the colours written in it, each with its range, for the
   * editor's swatches and colour picker (#1214).
   * @param model The model.
   * @returns Returns the colours, or undefined when no server serving the model finds colours.
   */
  private async provideDocumentColors(
    model: MonacoApi.editor.ITextModel,
  ): Promise<MonacoApi.languages.IColorInformation[] | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined || ref.structure?.colors !== true) {
      return undefined;
    }
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/documentColor',
        { textDocument: { uri: ref.uri } },
      );
    } catch {
      return undefined;
    }
    if (!Array.isArray(result)) {
      return undefined;
    }
    const colors: MonacoApi.languages.IColorInformation[] = [];
    for (const entry of result as readonly ({ range?: LspRange; color?: unknown } | null)[]) {
      const color: MonacoApi.languages.IColor | null = toColor(entry?.color);
      if (entry?.range !== undefined && color !== null) {
        colors.push({ range: this.toRange(entry.range), color });
      }
    }
    return colors;
  }

  /**
   * Asks the server serving a document how a colour picked in the colour picker should be written in
   * a colour's place (`rgb(…)`, `#rrggbb`, `hsl(…)`), the first of which the picker writes (#1214).
   * @param model The model.
   * @param color The colour picked, with the range it replaces.
   * @returns Returns the ways to write it, or undefined when the server gave none.
   */
  private async provideColorPresentations(
    model: MonacoApi.editor.ITextModel,
    color: MonacoApi.languages.IColorInformation,
  ): Promise<MonacoApi.languages.IColorPresentation[] | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined || ref.structure?.colors !== true) {
      return undefined;
    }
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/colorPresentation',
        {
          textDocument: { uri: ref.uri },
          color: color.color,
          range: toLspRange(color.range),
        },
      );
    } catch {
      return undefined;
    }
    if (!Array.isArray(result)) {
      return undefined;
    }
    const presentations: MonacoApi.languages.IColorPresentation[] = [];
    for (const entry of result as readonly ({
      label?: unknown;
      textEdit?: { range?: LspRange; newText?: unknown };
      additionalTextEdits?: readonly { range?: LspRange; newText?: unknown }[];
    } | null)[]) {
      if (typeof entry?.label !== 'string') {
        continue;
      }
      const edit: MonacoApi.languages.TextEdit | null = this.toTextEdit(entry.textEdit);
      const additional: MonacoApi.languages.TextEdit[] = (entry.additionalTextEdits ?? [])
        .map((candidate): MonacoApi.languages.TextEdit | null => this.toTextEdit(candidate))
        .filter((candidate): candidate is MonacoApi.languages.TextEdit => candidate !== null);
      presentations.push({
        label: entry.label,
        ...(edit === null ? {} : { textEdit: edit }),
        ...(additional.length === 0 ? {} : { additionalTextEdits: additional }),
      });
    }
    return presentations;
  }

  /**
   * Turns a server's text edit into Monaco's.
   * @param edit The server's edit, untrusted.
   * @returns Returns the edit, or null when it is not one.
   */
  private toTextEdit(
    edit: { range?: LspRange; newText?: unknown } | undefined,
  ): MonacoApi.languages.TextEdit | null {
    return edit?.range === undefined || typeof edit.newText !== 'string'
      ? null
      : { range: this.toRange(edit.range), text: edit.newText };
  }

  /**
   * Asks the server serving a model which ranges are edited together with the one at a position.
   * @param model The model.
   * @param position The caret.
   * @returns Returns the ranges, or undefined when no server serving the model links any there.
   */
  private async provideLinkedEditingRanges(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.Position,
  ): Promise<MonacoApi.languages.LinkedEditingRanges | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined || ref.structure?.linkedEditing !== true) {
      return undefined;
    }
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/linkedEditingRange',
        { textDocument: { uri: ref.uri }, position: toLspPosition(position) },
      );
    } catch {
      return undefined;
    }
    const answer: { ranges?: unknown; wordPattern?: unknown } | null =
      (result as { ranges?: unknown; wordPattern?: unknown } | null) ?? null;
    if (!Array.isArray(answer?.ranges) || answer.ranges.length === 0) {
      return undefined;
    }
    return {
      ranges: (answer.ranges as readonly LspRange[]).map((range: LspRange): MonacoApi.IRange =>
        this.toRange(range),
      ),
      ...(typeof answer.wordPattern === 'string'
        ? { wordPattern: new RegExp(answer.wordPattern) }
        : {}),
    };
  }

  /**
   * Asks the server serving a model for the occurrences of the symbol at a position, each marked a
   * read or a write, and maps them to Monaco's.
   * @param monaco The Monaco namespace.
   * @param model The model.
   * @param position The caret.
   * @returns Returns the occurrences, or undefined when no server serving the model marks them.
   */
  private async provideDocumentHighlights(
    monaco: typeof MonacoApi,
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.Position,
  ): Promise<MonacoApi.languages.DocumentHighlight[] | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined || ref.structure?.highlights !== true) {
      return undefined;
    }
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/documentHighlight',
        { textDocument: { uri: ref.uri }, position: toLspPosition(position) },
      );
    } catch {
      return undefined;
    }
    if (!Array.isArray(result)) {
      return undefined;
    }
    const kinds: Record<number, MonacoApi.languages.DocumentHighlightKind> = {
      1: monaco.languages.DocumentHighlightKind.Text,
      2: monaco.languages.DocumentHighlightKind.Read,
      3: monaco.languages.DocumentHighlightKind.Write,
    };
    return (result as readonly { range?: LspRange; kind?: unknown }[])
      .filter((highlight: { range?: LspRange }): boolean => highlight?.range !== undefined)
      .map(
        (highlight: {
          range?: LspRange;
          kind?: unknown;
        }): MonacoApi.languages.DocumentHighlight => ({
          range: this.toRange(highlight.range!),
          kind:
            (typeof highlight.kind === 'number' ? kinds[highlight.kind] : undefined) ??
            monaco.languages.DocumentHighlightKind.Text,
        }),
      );
  }

  /**
   * Asks the server serving a model for the semantic tokens of a range — what is on screen — remapped
   * onto the fixed legend. Only real tokens are given: while the server cannot serve them, the whole
   * document's tokens (with their heuristic stand-in) colour it. Monaco asks until the whole
   * document's tokens arrive, so for a file the server will not colour whole (gopls past 100,000
   * bytes, #1211) these are the only colours it gets, asked again on every scroll and edit. Whether
   * the server answered with real tokens is remembered per model, which decides what a refused
   * whole-document request falls back to.
   * @param model The model.
   * @param range The range shown.
   * @returns Returns the tokens, or null to leave the range to the whole document's.
   */
  private async provideRangeSemanticTokens(
    model: MonacoApi.editor.ITextModel,
    range: MonacoApi.IRange,
  ): Promise<MonacoApi.languages.SemanticTokens | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    const legend: LspSemanticTokensLegend | null | undefined = ref?.semanticLegend;
    if (
      ref === null ||
      this.bridge === undefined ||
      legend === undefined ||
      legend === null ||
      ref.structure?.rangeTokens !== true ||
      ref.suppressServerTokens === true ||
      !this.monaco.semanticHighlightingEnabled(model)
    ) {
      return null;
    }
    // The tokens are positions in the text, so the server must have the text on screen: a range asked
    // for just after a keystroke would otherwise be coloured as the text before it.
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/semanticTokens/range',
        {
          textDocument: { uri: ref.uri },
          range: {
            start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
            end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
          },
        },
      );
    } catch {
      this.rangeColoured.delete(model.uri.toString());
      return null;
    }
    const data: unknown = (result as { data?: unknown } | null)?.data;
    const remapped: Uint32Array = Array.isArray(data)
      ? this.remapSemanticTokens(data as number[], legend)
      : new Uint32Array(0);
    if (remapped.length === 0) {
      this.rangeColoured.delete(model.uri.toString());
      return null;
    }
    this.rangeColoured.add(model.uri.toString());
    return { data: remapped };
  }

  /**
   * Turns on hints set into the code for a language (#1145) — parameter names at call sites, inferred
   * types after `var` — when a session that serves them starts serving a document of it. Registered
   * once per language; which hints a server sets is its own settings' business (Settings › Language
   * Providers), which it is told of without a restart.
   * @param language The Monaco language identifier.
   */
  public enableInlayHints(language: string): void {
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (monaco === undefined || this.inlayHintsRegistered.has(language)) {
      return;
    }
    this.inlayHintsRegistered.add(language);
    this.inlayHintsChanged ??= new monaco.Emitter<void>();
    monaco.languages.registerInlayHintsProvider(language, {
      onDidChangeInlayHints: this.inlayHintsChanged.event,
      provideInlayHints: (
        model: MonacoApi.editor.ITextModel,
        range: MonacoApi.Range,
      ): Promise<MonacoApi.languages.InlayHintList | undefined> =>
        this.provideInlayHints(model, range),
      resolveInlayHint: (
        hint: MonacoApi.languages.InlayHint,
      ): Promise<MonacoApi.languages.InlayHint> => this.resolveInlayHint(hint),
    });
  }

  /**
   * Asks every editor showing hints to ask for them again: the server said they are stale
   * (`workspace/inlayHint/refresh`) — a setting changed, or a project finished loading (#1145).
   */
  public refreshInlayHints(): void {
    this.inlayHintsChanged?.fire();
  }

  /**
   * Asks the server serving a model for the hints in a range, and maps them to Monaco's.
   * @param model The model.
   * @param range The range shown.
   * @returns Returns the hints, or undefined when no server serving the model sets them.
   */
  private async provideInlayHints(
    model: MonacoApi.editor.ITextModel,
    range: MonacoApi.Range,
  ): Promise<MonacoApi.languages.InlayHintList | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined || ref.inlayHints === undefined) {
      return undefined;
    }
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/inlayHint',
        {
          textDocument: { uri: ref.uri },
          range: {
            start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
            end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
          },
        },
      );
    } catch {
      return undefined;
    }
    if (!Array.isArray(result)) {
      return { hints: [], dispose: (): void => undefined };
    }
    const hints: MonacoApi.languages.InlayHint[] = [];
    for (const candidate of result as readonly LspInlayHint[]) {
      const hint: MonacoApi.languages.InlayHint | null = this.toInlayHint(candidate);
      if (hint !== null) {
        if (ref.inlayHints.resolve) {
          this.inlayHintOrigins.set(hint, { hint: candidate, sessionId: ref.sessionId });
        }
        hints.push(hint);
      }
    }
    return { hints, dispose: (): void => undefined };
  }

  /**
   * Fills a hint in when it is hovered: its tooltip — the parameter's or type's signature — and the
   * text a double-click inserts, which the server leaves out of the first answer.
   * @param hint The hint.
   * @returns Returns the hint, filled in when the server answered.
   */
  private async resolveInlayHint(
    hint: MonacoApi.languages.InlayHint,
  ): Promise<MonacoApi.languages.InlayHint> {
    const origin: { hint: LspInlayHint; sessionId: string } | undefined =
      this.inlayHintOrigins.get(hint);
    if (origin === undefined || this.bridge === undefined) {
      return hint;
    }
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        origin.sessionId,
        'inlayHint/resolve',
        origin.hint,
      );
    } catch {
      return hint;
    }
    const resolved: MonacoApi.languages.InlayHint | null = this.toInlayHint(result as LspInlayHint);
    return resolved === null
      ? hint
      : {
          ...hint,
          label: resolved.label,
          tooltip: resolved.tooltip ?? hint.tooltip,
          textEdits: resolved.textEdits ?? hint.textEdits,
        };
  }

  /**
   * Maps a server's hint to Monaco's, or null for one that is malformed.
   * @param hint The server's hint, untrusted.
   * @returns Returns the hint.
   */
  private toInlayHint(hint: LspInlayHint | null | undefined): MonacoApi.languages.InlayHint | null {
    const position: LspPosition | undefined = hint?.position;
    if (
      hint === null ||
      hint === undefined ||
      typeof position?.line !== 'number' ||
      typeof position.character !== 'number'
    ) {
      return null;
    }
    const label: string | MonacoApi.languages.InlayHintLabelPart[] | null =
      typeof hint.label === 'string'
        ? hint.label
        : Array.isArray(hint.label)
          ? hint.label
              .filter((part: LspInlayHintLabelPart): boolean => typeof part?.value === 'string')
              .map((part: LspInlayHintLabelPart): MonacoApi.languages.InlayHintLabelPart => ({
                label: part.value,
                ...(part.tooltip === undefined ? {} : { tooltip: toTooltip(part.tooltip) }),
              }))
          : null;
    if (label === null || label.length === 0) {
      return null;
    }
    return {
      label,
      position: { lineNumber: position.line + 1, column: position.character + 1 },
      ...(hint.kind === 1 || hint.kind === 2 ? { kind: hint.kind } : {}),
      ...(hint.paddingLeft === true ? { paddingLeft: true } : {}),
      ...(hint.paddingRight === true ? { paddingRight: true } : {}),
      ...(hint.tooltip === undefined ? {} : { tooltip: toTooltip(hint.tooltip) }),
      ...(Array.isArray(hint.textEdits)
        ? {
            textEdits: hint.textEdits
              .filter(
                (edit: { range?: LspRange; newText?: unknown }): boolean =>
                  edit?.range !== undefined && typeof edit.newText === 'string',
              )
              .map(
                (edit: { range?: LspRange; newText?: unknown }): MonacoApi.languages.TextEdit => ({
                  range: this.toRange(edit.range!),
                  text: edit.newText as string,
                }),
              ),
          }
        : {}),
    };
  }

  /**
   * Formats a saved document with the tool its project uses, for a language whose server does not
   * format (#1212), and says once, on a coalescing toast, why it could not when it cannot.
   * @param model The model to format.
   * @returns Returns one edit replacing the text, none when it is already formatted, or undefined when
   * the document is not one a project system formats or it could not be formatted.
   */
  private async provideProjectFormatting(
    model: MonacoApi.editor.ITextModel,
  ): Promise<MonacoApi.languages.TextEdit[] | undefined> {
    const path: string | null | undefined = this.editors.locate(model.uri.toString())?.path;
    if (path === null || path === undefined || this.bridge === undefined) {
      return undefined;
    }
    const text: string = model.getValue();
    let result: DocumentFormatResult | null;
    try {
      result = await this.bridge.invoke(ProjectChannel.DocumentFormat, path, text);
    } catch (error: unknown) {
      this.log.warn('LspFeatures', 'Project formatting failed', error);
      return undefined;
    }
    if (result === null) {
      return undefined;
    }
    if (result.text === null) {
      this.notifications.notify({
        severity: 'warning',
        title: 'Could Not Format the File',
        detail: result.error ?? undefined,
        key: 'project-format',
      });
      return undefined;
    }
    return result.text === text ? [] : [{ range: model.getFullModelRange(), text: result.text }];
  }

  /**
   * Asks the server serving a model to format it — the whole document, a range, or around a character
   * just typed — and maps its edits to Monaco's.
   * @param model The model to format.
   * @param method The formatting request.
   * @param options The editor's indentation, which the server is told to follow.
   * @param extra The request's own parameters (a range, or the position and character typed).
   * @returns Returns the edits, or undefined when no server serves the model, it does not format this
   * way, or the request fails.
   */
  private async provideFormatting(
    model: MonacoApi.editor.ITextModel,
    method:
      'textDocument/formatting' | 'textDocument/rangeFormatting' | 'textDocument/onTypeFormatting',
    options: MonacoApi.languages.FormattingOptions,
    extra?: Record<string, unknown>,
  ): Promise<MonacoApi.languages.TextEdit[] | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    const support: LspFormattingSupport | undefined = ref?.formatting;
    if (ref === null || this.bridge === undefined || support === undefined) {
      return undefined;
    }
    const offered: boolean =
      method === 'textDocument/formatting'
        ? support.document
        : method === 'textDocument/rangeFormatting'
          ? support.range
          : typeof extra?.['ch'] === 'string' && support.onTypeTriggers.includes(extra['ch']);
    if (!offered) {
      return undefined;
    }
    // The server must have the text the edits will apply to — above all for on-type formatting, which
    // is asked the moment the character lands.
    await ref.sync?.(model.getValue());
    let result: unknown;
    try {
      result = await this.bridge.invoke(LspChannel.Request, ref.sessionId, method, {
        textDocument: { uri: ref.uri },
        options: {
          tabSize: options.tabSize,
          insertSpaces: options.insertSpaces,
          ...this.finalNewlineOptions(model),
        },
        ...extra,
      });
    } catch {
      return undefined;
    }
    if (!Array.isArray(result)) {
      return undefined;
    }
    return (result as readonly { range?: LspRange; newText?: unknown }[])
      .filter(
        (edit: { range?: LspRange; newText?: unknown }): boolean =>
          edit.range !== undefined && typeof edit.newText === 'string',
      )
      .map((edit: { range?: LspRange; newText?: unknown }): MonacoApi.languages.TextEdit => ({
        range: this.toRange(edit.range!),
        text: edit.newText as string,
      }));
  }

  /**
   * Builds what a formatting request says of the document's last line (#1214), which the JSON, CSS and
   * HTML servers act on: without being told to keep it, the JSON server's formatting dropped a file's
   * final newline. A final newline is kept when the document has one or Insert Final Newline asks for
   * one, and extra blank lines go when Trim Final Newlines asks.
   * @param model The model being formatted.
   * @returns Returns the protocol's `insertFinalNewline` and `trimFinalNewlines` options.
   */
  private finalNewlineOptions(model: MonacoApi.editor.ITextModel): LspFinalNewlineOptions {
    const editing: TextEditorSettings = this.settings.resolveSettingsForLanguage(
      model.getLanguageId(),
    );
    const lines: number = model.getLineCount();
    return {
      insertFinalNewline:
        editing.insertFinalNewline || (lines > 1 && model.getLineLength(lines) === 0),
      trimFinalNewlines: editing.trimFinalNewlines,
    };
  }

  /**
   * Registers the Monaco feature providers for every supported language.
   */
  private registerProviders(): void {
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (monaco === undefined || this.registered) {
      return;
    }
    this.registered = true;
    // Monaco's own formatters of JSON, CSS, HTML and the rest hand a model a server formats to the
    // server, whichever Monaco picks (#1214).
    setFormattingOverride(
      monaco,
      (
        model: MonacoApi.editor.ITextModel,
        options: MonacoApi.languages.FormattingOptions,
        range: MonacoApi.Range | undefined,
      ): Promise<MonacoApi.languages.TextEdit[] | undefined> | undefined => {
        if (range === undefined) {
          return this.serverFormats(model, 'document')
            ? this.provideFormatting(model, 'textDocument/formatting', options)
            : undefined;
        }
        return this.serverFormats(model, 'range')
          ? this.formatRange(model, range, options)
          : undefined;
      },
    );
    // Suppress Monaco's heuristic semantic tokens for any model a language server can serve, so the
    // server's accurate tokens are the sole source and the heuristic does no redundant work.
    this.monaco.suppressHeuristicTokensWhen((model: MonacoApi.editor.ITextModel): boolean =>
      this.servesSemanticTokens(model),
    );
    // A document a server serves lists only what the server suggests: the document's words would only
    // stand in for the server's silence (#1021).
    this.monaco.suppressWordSuggestionsWhen((model: MonacoApi.editor.ITextModel): boolean =>
      this.servesDocument(model),
    );
    // What a server inserts in answer to a character typed — Roslyn's doc-comment skeleton after
    // `///` (#1148).
    this.monaco.useAutoInsert((editor: MonacoApi.editor.ICodeEditor, ch: string): void => {
      void this.autoInsert(editor, ch);
    });
    // A document whose server folds it is folded by the server alone (#1147).
    this.monaco.suppressBraceFoldingWhen(
      (model: MonacoApi.editor.ITextModel): boolean =>
        this.resolve(model)?.structure?.folding === true,
    );
    // Studio's own lens commands (#1150, #1210, #1215), each run through one dispatcher so a test lens
    // can fall back to any of them.
    for (const id of [
      STUDIO_RUN_TESTS_COMMAND,
      STUDIO_RUN_LENS_COMMAND,
      STUDIO_DEBUG_LENS_COMMAND,
      STUDIO_LSP_COMMAND,
      STUDIO_TEST_LENS_COMMAND,
    ]) {
      monaco.editor.registerCommand(
        id,
        (_accessor: unknown, ...args: unknown[]): void =>
          void this.runLensCommand(monaco, id, args),
      );
    }
    this.registerTriggerProviders(monaco);
    // Python whose language server does not format (ty does not) is formatted by its project's tool,
    // ruff or black (#1212). Registered first, so a server that does format registers later and wins.
    monaco.languages.registerDocumentFormattingEditProvider('python', {
      provideDocumentFormattingEdits: (
        model: MonacoApi.editor.ITextModel,
      ): Promise<MonacoApi.languages.TextEdit[] | undefined> =>
        this.provideProjectFormatting(model),
    });
    for (const language of FEATURE_LANGUAGES) {
      const hoverProvider: MonacoApi.languages.HoverProvider = {
        provideHover: (
          model: MonacoApi.editor.ITextModel,
          position: MonacoApi.Position,
        ): Promise<MonacoApi.languages.Hover | undefined> =>
          this.provideHover(monaco, model, position),
      };
      monaco.languages.registerHoverProvider(language, hoverProvider);
      // Marked as Studio's, so a hover card prefers the language server's answer to the one Monaco's
      // own worker gives for the same language (#1020): both answering showed the docs twice.
      markStudioProvider(hoverProvider);
      monaco.languages.registerDefinitionProvider(language, {
        provideDefinition: (
          model: MonacoApi.editor.ITextModel,
          position: MonacoApi.Position,
        ): Promise<MonacoApi.languages.Location[] | undefined> =>
          this.provideLocations(monaco, model, position, 'textDocument/definition'),
      });
      monaco.languages.registerReferenceProvider(language, {
        provideReferences: (
          model: MonacoApi.editor.ITextModel,
          position: MonacoApi.Position,
        ): Promise<MonacoApi.languages.Location[] | undefined> =>
          this.provideLocations(monaco, model, position, 'textDocument/references', {
            context: { includeDeclaration: true },
          }),
      });
      // The document's symbols, which Monaco's own Go to Symbol (⌘⇧O) lists; the editor strip's
      // Type and Member dropdowns read the same answer through {@link documentSymbols} (#882).
      monaco.languages.registerDocumentSymbolProvider(language, {
        provideDocumentSymbols: async (
          model: MonacoApi.editor.ITextModel,
        ): Promise<MonacoApi.languages.DocumentSymbol[] | undefined> => {
          const symbols: readonly CodeSymbol[] | null = await this.documentSymbols(model);
          return symbols === null
            ? undefined
            : symbols.map((symbol: CodeSymbol): MonacoApi.languages.DocumentSymbol =>
                this.toMonacoSymbol(symbol),
              );
        },
      });
      const semanticTokensChanged: MonacoApi.Emitter<void> = new monaco.Emitter<void>();
      this.semanticTokensChanged.set(language, semanticTokensChanged);
      const legend: MonacoApi.languages.SemanticTokensLegend = languageSemanticLegend(
        SEMANTIC_LEGEND,
        language,
      );
      monaco.languages.registerDocumentSemanticTokensProvider(language, {
        onDidChange: semanticTokensChanged.event,
        getLegend: (): MonacoApi.languages.SemanticTokensLegend => legend,
        provideDocumentSemanticTokens: (
          model: MonacoApi.editor.ITextModel,
        ): Promise<MonacoApi.languages.SemanticTokens | undefined> =>
          this.provideSemanticTokens(model),
        releaseDocumentSemanticTokens: (): void => undefined,
      });
    }
    this.log.info(
      'LspFeatures',
      `Registered Monaco language features for ${FEATURE_LANGUAGES.length} language(s)`,
    );
  }

  /**
   * Asks Monaco to re-request semantic tokens for the open models of the given languages (or of every
   * registered language when none are given). Called when a language server becomes ready, so a
   * document opened before its server started gets coloured without an edit. Scoping to the ready
   * server's languages keeps a slow server's readiness from fanning full-document token requests out
   * to every other language's models.
   * @param languages The Monaco language identifiers to refresh, or undefined for all.
   */
  public refreshSemanticTokens(languages?: readonly string[]): void {
    for (const [language, emitter] of this.semanticTokensChanged) {
      if (languages === undefined || languages.includes(language)) {
        emitter.fire();
      }
    }
    // Monaco re-asks for the screen only when its range provider changes, so the ranges are refreshed
    // with the whole document: a file the server colours only by range would otherwise keep the
    // colours it had before the refresh (#1211).
    for (const [language, emitter] of this.rangeTokensChanged) {
      if (languages === undefined || languages.includes(language)) {
        emitter.fire();
      }
    }
  }

  /**
   * Gets whether a language server can serve semantic tokens for a model: it owns the model and has
   * reported a token legend. Used to suppress Monaco's heuristic tokens for documents the server
   * colours, while leaving server-less documents (and documents whose server has not started) to the
   * heuristic.
   * @param model The model a token request is for.
   * @returns Returns true when a server serves semantic tokens for the model.
   */
  private servesSemanticTokens(model: MonacoApi.editor.ITextModel): boolean {
    const legend: LspSemanticTokensLegend | null | undefined = this.resolve(model)?.semanticLegend;
    return legend !== undefined && legend !== null;
  }

  /**
   * Handles a document semantic-tokens request, coalescing concurrent requests for the same model
   * into a single fetch so refresh bursts do not pile requests onto a slow server.
   * @param model The model the tokens are requested for.
   * @returns Returns the semantic tokens, or undefined when no server owns the model and no heuristic
   * applies.
   */
  private provideSemanticTokens(
    model: MonacoApi.editor.ITextModel,
  ): Promise<MonacoApi.languages.SemanticTokens | undefined> {
    if (!this.monaco.semanticHighlightingEnabled(model)) {
      return Promise.resolve(undefined);
    }
    const key: string = model.uri.toString();
    const pending: Promise<MonacoApi.languages.SemanticTokens | undefined> | undefined =
      this.pendingTokenRequests.get(key);
    if (pending !== undefined) {
      return pending;
    }
    const request: Promise<MonacoApi.languages.SemanticTokens | undefined> =
      this.fetchSemanticTokens(model).finally((): void => {
        this.pendingTokenRequests.delete(key);
      });
    this.pendingTokenRequests.set(key, request);
    return request;
  }

  /**
   * Fetches a model's semantic tokens from its server, remapping the server's legend onto the fixed
   * one. While the server yields nothing useful — it errors, returns no data, or returns an empty set
   * (heavy servers such as Roslyn advertise semantic tokens at the handshake but serve none until the
   * whole project has loaded) — the heuristic tokens are returned instead, so the colouring a document
   * had before its server started is never torn down during the load window. Once the server returns
   * real tokens they win, and the served listeners are notified.
   * @param model The model the tokens are requested for.
   * @returns Returns the semantic tokens, or undefined when no server owns the model and no heuristic
   * applies.
   * @throws {Error} Throws an error Monaco reads as cancelled when the request fails for a server that
   * has coloured a range of the document, so the range tokens colour it instead.
   */
  private async fetchSemanticTokens(
    model: MonacoApi.editor.ITextModel,
  ): Promise<MonacoApi.languages.SemanticTokens | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined) {
      return undefined;
    }
    const legend: LspSemanticTokensLegend | null | undefined = ref.semanticLegend;
    if (legend === undefined || legend === null) {
      return undefined;
    }
    // While the server's compilation is still loading its tokens are degraded (see the ref's
    // `suppressServerTokens`); keep the heuristic colouring rather than briefly painting worse.
    if (ref.suppressServerTokens === true) {
      return this.heuristicFallback(model);
    }
    let result: unknown;
    try {
      result = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/semanticTokens/full',
        {
          textDocument: { uri: ref.uri },
        },
      );
    } catch {
      // A server that also colours a range can refuse the whole document yet still colour the screen:
      // gopls refuses a file over 100,000 bytes (#1211). Whatever is returned here Monaco takes as the
      // whole document's tokens, painted over the screen's and ending its range requests, so the
      // heuristic would replace the server's colours on a large file. Once the server is known to
      // colour this document's ranges, ending as cancelled leaves the range tokens painted and the
      // range requests going, on every scroll and edit; otherwise the heuristic stays.
      if (ref.structure?.rangeTokens === true && (await this.coloursRanges(model))) {
        this.reopenForRanges(model);
        this.rangeTokensChanged.get(model.getLanguageId())?.fire();
        const cancelled: Error = new Error(MONACO_CANCELLED);
        cancelled.name = MONACO_CANCELLED;
        throw cancelled;
      }
      return this.heuristicFallback(model);
    }
    const data: unknown = (result as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) {
      return this.heuristicFallback(model);
    }
    const remapped: Uint32Array = this.remapSemanticTokens(data as number[], legend);
    if (remapped.length === 0) {
      return this.heuristicFallback(model);
    }
    this.notifyServed(ref.sessionId);
    return { data: remapped };
  }

  /**
   * Determines whether the server serving a model colours its ranges (#1211): known once a range of
   * it has come back with real tokens, and otherwise found out by asking for the document's first
   * lines. Monaco asks for the screen only about 100 ms after the whole document, so the first refusal
   * usually comes before any range has, and must not be taken as the server colouring nothing.
   * @param model The model.
   * @returns Returns true when a range of it has been coloured with real tokens.
   */
  private async coloursRanges(model: MonacoApi.editor.ITextModel): Promise<boolean> {
    if (this.rangeColoured.has(model.uri.toString())) {
      return true;
    }
    const endLineNumber: number = Math.min(model.getLineCount(), RANGE_PROBE_LINES);
    await this.provideRangeSemanticTokens(model, {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber,
      endColumn: model.getLineMaxColumn(endLineNumber),
    });
    return this.rangeColoured.has(model.uri.toString());
  }

  /**
   * Lets Monaco ask for a model's ranges again after it has taken the model's tokens as complete
   * (#1211). Any answer to a whole-document request, the heuristic's or none, marks them complete,
   * and from then on Monaco neither asks for a range nor paints one: a file opened before its server
   * was ready, or coloured again after Semantic Highlighting was turned off and on, would stay as it
   * was. Clearing the tokens as incomplete undoes that; the range tokens asked for next repaint it.
   * @param model The model.
   */
  private reopenForRanges(model: MonacoApi.editor.ITextModel): void {
    // ⛔ `tokenization` is Monaco's internal text-model part (0.57), absent from its public typings:
    // nothing public marks a model's semantic tokens incomplete. It is narrowly typed and checked
    // before use, so a Monaco without it leaves the model as it is rather than throwing.
    const tokenization: Partial<SemanticTokensCompleteness> | undefined = (
      model as unknown as { tokenization?: Partial<SemanticTokensCompleteness> }
    ).tokenization;
    if (
      typeof tokenization?.hasCompleteSemanticTokens === 'function' &&
      typeof tokenization.setSemanticTokens === 'function' &&
      tokenization.hasCompleteSemanticTokens()
    ) {
      tokenization.setSemanticTokens(null, false);
    }
  }

  /**
   * Builds the heuristic semantic tokens for a model whose server cannot serve tokens yet, re-based
   * onto the fixed legend the LSP provider declares. Results are cached per model version so repeated
   * fallback passes while a server loads do not re-tokenize the document each time.
   * @param model The model the tokens are built for.
   * @returns Returns the heuristic tokens, or undefined for a language the heuristic does not cover.
   */
  private heuristicFallback(
    model: MonacoApi.editor.ITextModel,
  ): MonacoApi.languages.SemanticTokens | undefined {
    const languageId: string = model.getLanguageId();
    if (!HEURISTIC_SEMANTIC_TOKEN_LANGUAGES.includes(languageId)) {
      return undefined;
    }
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (monaco === undefined) {
      return undefined;
    }
    const key: string = model.uri.toString();
    const version: number = model.getVersionId();
    const cached: { version: number; data: Uint32Array } | undefined = this.heuristicCache.get(key);
    if (cached?.version === version) {
      return { data: cached.data };
    }
    const source: string = model.getValue();
    const monarchLines: MonacoApi.Token[][] = monaco.editor.tokenize(source, languageId);
    const data: Uint32Array = this.rebaseHeuristicTokens(
      buildHeuristicSemanticTokens(source, monarchLines),
    );
    if (this.heuristicCache.size >= HEURISTIC_CACHE_LIMIT) {
      this.heuristicCache.clear();
    }
    this.heuristicCache.set(key, { version, data });
    return { data };
  }

  /**
   * Re-bases heuristic token data (whose legend is `['type', 'function']`) onto the language's legend
   * the LSP semantic-tokens provider declares, so the fallback paints with the same theme rules.
   * @param data The heuristic delta-packed token data.
   * @returns Returns the re-based token data.
   */
  private rebaseHeuristicTokens(data: Uint32Array): Uint32Array {
    const rebased: Uint32Array = withLanguageModifiers(data);
    for (let index: number = 3; index < rebased.length; index += 5) {
      rebased[index] = rebased[index] === 0 ? FIXED_TYPE_INDEX : FIXED_FUNCTION_INDEX;
    }
    return rebased;
  }

  /**
   * Re-bases a server's packed semantic tokens onto the fixed legend: it decodes each token to an
   * absolute position, drops tokens whose type has no standard colour, remaps the remaining token
   * types and modifiers by name, and re-encodes the result as Monaco's delta-packed array.
   * @param data The server's packed token data (groups of five integers).
   * @param legend The server's legend the data indexes into.
   * @returns Returns the remapped, delta-packed token data.
   */
  private remapSemanticTokens(data: number[], legend: LspSemanticTokensLegend): Uint32Array {
    const out: number[] = [];
    let line: number = 0;
    let char: number = 0;
    let prevLine: number = 0;
    let prevChar: number = 0;
    for (let i: number = 0; i + 4 < data.length; i += 5) {
      const deltaLine: number = data[i];
      line += deltaLine;
      char = deltaLine === 0 ? char + data[i + 1] : data[i + 1];
      const type: number | undefined = this.fixedTypeIndex(legend.tokenTypes[data[i + 3]] ?? '');
      if (type === undefined) {
        continue;
      }
      const modifiers: number = this.remapModifiers(data[i + 4], legend);
      const emitLine: number = line - prevLine;
      const emitChar: number = emitLine === 0 ? char - prevChar : char;
      out.push(emitLine, emitChar, data[i + 2], type, modifiers);
      prevLine = line;
      prevChar = char;
    }
    return new Uint32Array(out);
  }

  /**
   * Resolves a server token-type name to its index in the fixed legend, applying known aliases.
   * @param name The server's token-type name.
   * @returns Returns the fixed-legend index, or undefined when the type has no standard colour.
   */
  private fixedTypeIndex(name: string): number | undefined {
    const canonical: string = TOKEN_TYPE_ALIASES[name] ?? name;
    const index: number = SEMANTIC_TOKEN_TYPES.indexOf(canonical);
    return index >= 0 ? index : undefined;
  }

  /**
   * Maps a server's token-modifier bitmask onto the modifier bits of the language's legend the
   * providers declare, dropping modifiers the fixed legend does not define, and setting the language's
   * own modifier (#1003).
   * @param mask The server's modifier bitmask.
   * @param legend The server's legend.
   * @returns Returns the remapped bitmask.
   */
  private remapModifiers(mask: number, legend: LspSemanticTokensLegend): number {
    if (mask === 0) {
      return withLanguageModifier(0);
    }
    let result: number = 0;
    for (let bit: number = 0; bit < legend.tokenModifiers.length; bit += 1) {
      if ((mask & (1 << bit)) === 0) {
        continue;
      }
      const fixed: number = SEMANTIC_TOKEN_MODIFIERS.indexOf(legend.tokenModifiers[bit]);
      if (fixed >= 0) {
        result |= 1 << fixed;
      }
    }
    return withLanguageModifier(result);
  }

  /**
   * Registers each language's completion and signature-help providers with every started session's
   * trigger characters (#1021), replacing the ones registered before — unless the characters are the
   * same, when nothing is re-registered. Both are marked as Studio's.
   * @param monaco The loaded Monaco namespace.
   */
  private registerTriggerProviders(monaco: typeof MonacoApi): void {
    const completion: string[] = this.gathered(
      (support: LspSessionSupport): readonly string[] =>
        support.completion?.triggerCharacters ?? [],
    );
    const signature: string[] = this.gathered(
      (support: LspSessionSupport): readonly string[] =>
        support.signatureHelp?.triggerCharacters ?? [],
    );
    const retrigger: string[] = this.gathered(
      (support: LspSessionSupport): readonly string[] =>
        support.signatureHelp?.retriggerCharacters ?? [],
    );
    const key: string = JSON.stringify([completion, signature, retrigger]);
    if (key === this.triggerKey && this.triggerRegistrations.size > 0) {
      return;
    }
    this.triggerKey = key;
    for (const language of FEATURE_LANGUAGES) {
      for (const registration of this.triggerRegistrations.get(language) ?? []) {
        registration.dispose();
      }
      const completionProvider: MonacoApi.languages.CompletionItemProvider = {
        triggerCharacters: completion,
        provideCompletionItems: (
          model: MonacoApi.editor.ITextModel,
          position: MonacoApi.Position,
          context: MonacoApi.languages.CompletionContext,
        ): Promise<MonacoApi.languages.CompletionList | undefined> =>
          this.provideCompletion(monaco, model, position, context),
        resolveCompletionItem: (
          item: MonacoApi.languages.CompletionItem,
        ): Promise<MonacoApi.languages.CompletionItem> => this.resolveCompletion(item),
      };
      const signatureProvider: MonacoApi.languages.SignatureHelpProvider = {
        signatureHelpTriggerCharacters: signature,
        signatureHelpRetriggerCharacters: retrigger,
        provideSignatureHelp: (
          model: MonacoApi.editor.ITextModel,
          position: MonacoApi.Position,
          _token: MonacoApi.CancellationToken,
          context: MonacoApi.languages.SignatureHelpContext,
        ): Promise<MonacoApi.languages.SignatureHelpResult | undefined> =>
          this.provideSignatureHelp(model, position, context),
      };
      // Marked as Studio's, as the hover and code-action providers are: they answer for the
      // language server, and Studio's own surfaces draw what they answer.
      markStudioProvider(completionProvider);
      markStudioProvider(signatureProvider);
      this.triggerRegistrations.set(language, [
        monaco.languages.registerCompletionItemProvider(language, completionProvider),
        monaco.languages.registerSignatureHelpProvider(language, signatureProvider),
      ]);
    }
  }

  /**
   * Gathers characters across every started session, sorted and without repeats.
   * @param of Picks a session's characters.
   * @returns Returns the characters.
   */
  private gathered(of: (support: LspSessionSupport) => readonly string[]): string[] {
    const characters: Set<string> = new Set<string>();
    for (const support of this.sessionSupport.values()) {
      for (const character of of(support)) {
        characters.add(character);
      }
    }
    return [...characters].sort();
  }

  /**
   * Handles a completion request (#1021): asks the document's server — unless a trigger character
   * started it that the server does not trigger on (the provider is registered with every server's) —
   * with the trigger as the protocol's context, and maps its answer to Monaco's completions, keeping
   * whether the list is incomplete (so typing further asks the server again).
   * @param monaco The loaded Monaco namespace.
   * @param model The model the completion was requested in.
   * @param position The one-based cursor position.
   * @param context What started the request, or undefined when nothing says.
   * @returns Returns the completion list, or undefined when there is no server or no result.
   */
  private async provideCompletion(
    monaco: typeof MonacoApi,
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.Position,
    context?: MonacoApi.languages.CompletionContext,
  ): Promise<MonacoApi.languages.CompletionList | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null) {
      return undefined;
    }
    const triggeredBy: string | undefined = context?.triggerCharacter;
    if (
      triggeredBy !== undefined &&
      ref.completion !== undefined &&
      ref.completion !== null &&
      !ref.completion.triggerCharacters.includes(triggeredBy)
    ) {
      return undefined;
    }
    const result: unknown = await this.request(model, 'textDocument/completion', position, {
      context: completionContext(context),
    });
    if (result === null || result === undefined) {
      return undefined;
    }
    const answer: LspCompletionAnswer = completionAnswer(result);
    const word: MonacoApi.editor.IWordAtPosition = model.getWordUntilPosition(position);
    const range: MonacoApi.IRange = {
      startLineNumber: position.lineNumber,
      endLineNumber: position.lineNumber,
      startColumn: word.startColumn,
      endColumn: word.endColumn,
    };
    const resolves: boolean = ref.completion?.resolve === true;
    return {
      suggestions: answer.items.map(
        (item: LspCompletionItem): MonacoApi.languages.CompletionItem => {
          const mapped: MonacoApi.languages.CompletionItem = toCompletionItem(
            monaco,
            item,
            range,
            (raw: unknown): MonacoApi.languages.Command | undefined =>
              this.completionCommand(ref, raw),
          );
          this.completionSources.set(mapped, { raw: item, sessionId: ref.sessionId, resolves });
          return mapped;
        },
      ),
      incomplete: answer.incomplete,
    };
  }

  /**
   * Fills a completion in (`completionItem/resolve`, #1021) — its detail, documentation and extra
   * edits — for a server that does so. A completion of a server that does not, and a resolve that
   * fails, stay as they were.
   * @param item The completion, as handed to Monaco.
   * @returns Returns the completion, filled in where the server filled it in.
   */
  private async resolveCompletion(
    item: MonacoApi.languages.CompletionItem,
  ): Promise<MonacoApi.languages.CompletionItem> {
    const source: CompletionSource | undefined = this.completionSources.get(item);
    if (!source?.resolves) {
      return item;
    }
    const outcome: LspOutcome = await this.ask(
      { sessionId: source.sessionId, uri: '' },
      'completionItem/resolve',
      source.raw,
    );
    return outcome.ok ? { ...item, ...resolvedParts(outcome.result) } : item;
  }

  /**
   * Maps a completion's command to the Monaco command accepting it runs: one of Monaco's own that a
   * server may ask for (the signature card, another list) as it is, one the server runs as Studio's
   * command that sends it to the server, and any other — a client command Studio does not run — to
   * none.
   * @param ref The document the completion is for.
   * @param raw The command, untrusted.
   * @returns Returns the Monaco command, or undefined for none.
   */
  private completionCommand(
    ref: LspDocumentRef,
    raw: unknown,
  ): MonacoApi.languages.Command | undefined {
    const command: LspCommand | null = toCommand(raw);
    if (command === null) {
      return undefined;
    }
    if (CLIENT_COMPLETION_COMMANDS.has(command.command)) {
      return {
        id: command.command,
        title: command.title,
        arguments: [...(command.arguments ?? [])],
      };
    }
    if ((ref.commands ?? []).includes(command.command)) {
      return { id: STUDIO_LSP_COMMAND, title: command.title, arguments: [ref.sessionId, command] };
    }
    this.log.debug('LspFeatures', `A completion's command is not one Studio runs`, command.command);
    return undefined;
  }

  /**
   * Runs an accepted completion's server command on its server (`workspace/executeCommand`). Whatever
   * the command changes, the server sends as a `workspace/applyEdit`, which is applied as it arrives.
   * @param sessionId The session, untrusted (it comes through Monaco's command).
   * @param command The command, untrusted.
   */
  private async runCompletionCommand(sessionId: unknown, command: unknown): Promise<void> {
    const parsed: LspCommand | null = toCommand(command);
    if (typeof sessionId !== 'string' || parsed === null) {
      return;
    }
    const outcome: LspOutcome = await this.ask({ sessionId, uri: '' }, 'workspace/executeCommand', {
      command: parsed.command,
      ...(parsed.arguments === undefined ? {} : { arguments: [...parsed.arguments] }),
    });
    if (!outcome.ok) {
      this.log.warn('LspFeatures', `A completion's command failed`, outcome.message);
    }
  }

  /**
   * Handles a signature-help request (#1021): asks the document's server — when it answers signature
   * help — with the trigger and the signatures showing as the protocol's context, and maps its answer
   * to Monaco's.
   * @param model The model.
   * @param position The one-based cursor position.
   * @param context What started (or updated) the request.
   * @returns Returns the signatures, or undefined when there is no server or none.
   */
  private async provideSignatureHelp(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.Position,
    context: MonacoApi.languages.SignatureHelpContext,
  ): Promise<MonacoApi.languages.SignatureHelpResult | undefined> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref?.signatureHelp === undefined || ref.signatureHelp === null) {
      return undefined;
    }
    const result: unknown = await this.request(model, 'textDocument/signatureHelp', position, {
      context: {
        // Monaco and the protocol number the kinds alike: Invoke 1, TriggerCharacter 2, ContentChange 3.
        triggerKind: context.triggerKind,
        ...(context.triggerCharacter === undefined
          ? {}
          : { triggerCharacter: context.triggerCharacter }),
        isRetrigger: context.isRetrigger,
        ...(context.activeSignatureHelp === undefined
          ? {}
          : { activeSignatureHelp: toLspSignatureHelp(context.activeSignatureHelp) }),
      },
    });
    const help: MonacoApi.languages.SignatureHelp | null = toSignatureHelp(result);
    return help === null ? undefined : { value: help, dispose: (): void => undefined };
  }

  /**
   * Handles a hover request, mapping the server's hover to Monaco's hover shape — each part as
   * markdown (see {@link hoverContents}), which Studio's hover card renders (#1020).
   * @param monaco The loaded Monaco namespace.
   * @param model The model the hover was requested in.
   * @param position The one-based cursor position.
   * @returns Returns the hover, or undefined when there is no server or no result.
   */
  private async provideHover(
    monaco: typeof MonacoApi,
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.Position,
  ): Promise<MonacoApi.languages.Hover | undefined> {
    const result: unknown = await this.request(model, 'textDocument/hover', position);
    if (result === null) {
      return undefined;
    }
    const hover: LspHover = result as LspHover;
    return {
      contents: hoverContents(hover.contents),
      range: hover.range === undefined ? undefined : this.toRange(hover.range),
    };
  }

  /**
   * Handles a definition or references request, mapping the server's locations to Monaco locations
   * for files that are open as editor models.
   * @param monaco The loaded Monaco namespace.
   * @param model The model the request was made in.
   * @param position The one-based cursor position.
   * @param method The protocol method to call.
   * @param extra Extra parameters merged into the request (for example the references context).
   * @returns Returns the locations, or undefined when there is no server or no result.
   */
  private async provideLocations(
    monaco: typeof MonacoApi,
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.Position,
    method: string,
    extra?: Record<string, unknown>,
  ): Promise<MonacoApi.languages.Location[] | undefined> {
    const result: unknown = await this.request(model, method, position, extra);
    if (result === null) {
      return undefined;
    }
    const raw: readonly (LspLocation | LspLocationLink)[] = Array.isArray(result)
      ? (result as (LspLocation | LspLocationLink)[])
      : [result as LspLocation];
    const locations: MonacoApi.languages.Location[] = [];
    for (const entry of raw) {
      const location: MonacoApi.languages.Location | null = this.toLocation(monaco, entry);
      if (location !== null) {
        locations.push(location);
      }
    }
    return locations;
  }

  /**
   * Sends a positional request to the server that owns the model.
   * @param model The model the request concerns.
   * @param method The protocol method to call.
   * @param position The one-based cursor position.
   * @param extra Extra parameters merged into the request.
   * @returns Returns the server's result, or null when no server owns the model or the request fails.
   */
  private async request(
    model: MonacoApi.editor.ITextModel,
    method: string,
    position: MonacoApi.Position,
    extra?: Record<string, unknown>,
  ): Promise<unknown> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined) {
      return null;
    }
    await ref.sync?.(model.getValue());
    const params: Record<string, unknown> = {
      textDocument: { uri: ref.uri },
      position: { line: position.lineNumber - 1, character: position.column - 1 },
      ...extra,
    };
    try {
      const result: unknown = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        method,
        params,
      );
      // A useful answer proves the server is serving; surface that to the readiness listeners, since
      // some servers never send the diagnostics the status indicator otherwise waits for.
      if (result !== null && result !== undefined) {
        this.notifyServed(ref.sessionId);
      }
      return result;
    } catch {
      return null;
    }
  }

  /**
   * Determines whether a language server serves a document — whether one is running for it — whatever
   * it can yet answer.
   * @param model The editor model.
   * @returns Returns true when a server owns the document.
   */
  public servesDocument(model: MonacoApi.editor.ITextModel): boolean {
    return this.resolve(model) !== null;
  }

  /**
   * Asks the language server that serves a document where the symbol at a position is defined, for
   * the editor's right-click Go to Definition (#1012). Unlike the definition provider Monaco calls,
   * which can only name files already open in an editor, this answers with paths — so a definition in
   * a file nobody has opened yet can be opened and gone to.
   * @param model The editor model.
   * @param position The one-based position.
   * @returns Returns the definitions, in the server's order, or null when no server serves the
   * document (an empty list is a server answering that it knows of none).
   */
  public definitions(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
  ): Promise<readonly LspDefinition[] | null> {
    return this.locationsByPath(model, position, 'textDocument/definition');
  }

  /**
   * Determines whether the language server that serves a document answers a navigation beyond Go to
   * Definition (#1142), so the command is offered only where something will answer.
   * @param model The editor model.
   * @param kind The navigation.
   * @returns Returns true when the serving server answers it.
   */
  public servesNavigation(model: MonacoApi.editor.ITextModel, kind: LspNavigationKind): boolean {
    return this.resolve(model)?.navigation?.[kind] === true;
  }

  /**
   * Asks the language server that serves a document where the symbol at a position is implemented —
   * for an interface or abstract member, the classes that implement it — for Go to Implementation
   * (#1142). Answered by path, like {@link definitions}.
   * @param model The editor model.
   * @param position The one-based position.
   * @returns Returns the implementations, or null when no server serves the document or it does not
   * answer this.
   */
  public implementations(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
  ): Promise<readonly LspDefinition[] | null> {
    return this.servesNavigation(model, 'implementation')
      ? this.locationsByPath(model, position, 'textDocument/implementation')
      : Promise.resolve(null);
  }

  /**
   * Asks the language server that serves a document where the symbol at a position is declared, for
   * Go to Declaration (#1213): in C++, the line in the header where Go to Definition goes to the
   * source file. Answered by path, like {@link definitions}.
   * @param model The editor model.
   * @param position The one-based position.
   * @returns Returns the declarations, or null when no server serves the document or it does not
   * answer this.
   */
  public declarations(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
  ): Promise<readonly LspDefinition[] | null> {
    return this.servesNavigation(model, 'declaration')
      ? this.locationsByPath(model, position, 'textDocument/declaration')
      : Promise.resolve(null);
  }

  /**
   * Asks clangd which file is a document's header or source, for Switch Header/Source (#1213). It
   * answers a URI, or nothing when the file has no counterpart.
   * @param model The editor model.
   * @returns Returns the counterpart's path, or null when there is none or the server does not answer
   * this.
   */
  public async sourceHeaderOf(model: MonacoApi.editor.ITextModel): Promise<string | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || !this.servesNavigation(model, 'sourceHeader')) {
      return null;
    }
    const outcome: LspOutcome = await this.ask(ref, 'textDocument/switchSourceHeader', {
      uri: ref.uri,
    });
    return outcome.ok && typeof outcome.result === 'string' ? this.uriToPath(outcome.result) : null;
  }

  /**
   * Determines whether the language server that serves a document sorts it on request, for Sort
   * Document (#1214): the JSON server does.
   * @param model The editor model.
   * @returns Returns true when it does.
   */
  public servesDocumentSorting(model: MonacoApi.editor.ITextModel): boolean {
    return this.resolve(model)?.sortsDocument === true;
  }

  /**
   * Sorts a document's keys, for Sort Document (#1214): asks the JSON server (`json/sort`), which
   * answers with the document sorted and laid out with the editor's indentation, and applies its edits
   * to the model as one step of undo. A final newline is kept as Format Document keeps it. Nothing is applied when the document changed while the server
   * answered, so nothing typed meanwhile is lost.
   * @param model The editor model.
   * @returns Returns whether it was sorted, or why it was not.
   */
  public async sortDocument(model: MonacoApi.editor.ITextModel): Promise<LspCommandOutcome> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref?.sortsDocument !== true) {
      return { ran: false, reason: 'No language server sorts this document.' };
    }
    const version: number = model.getVersionId();
    await ref.sync?.(model.getValue());
    const indentation: MonacoApi.editor.TextModelResolvedOptions = model.getOptions();
    const outcome: LspOutcome = await this.ask(ref, SORT_DOCUMENT_METHOD, {
      uri: ref.uri,
      options: {
        tabSize: indentation.tabSize,
        insertSpaces: indentation.insertSpaces,
        ...this.finalNewlineOptions(model),
      },
    });
    if (!outcome.ok) {
      return { ran: false, reason: outcome.message };
    }
    const edits: MonacoApi.editor.IIdentifiedSingleEditOperation[] | null = textEditsOf(
      outcome.result,
    );
    if (edits === null) {
      return { ran: false, reason: "The language server's answer couldn't be read." };
    }
    if (model.isDisposed() || model.getVersionId() !== version) {
      return { ran: false, reason: 'The document changed while it was being sorted. Try again.' };
    }
    applyAsOneStep(model, edits);
    return { ran: true };
  }

  /**
   * Applies a CSS quick fix (#1214): the edits its `_css.applyCodeAction` command carries, to the
   * document they name, as one step of undo. The server made them for one version of the document:
   * once the server is up to date with the editor, a fix offered for an older version is refused,
   * since its edits would land in the wrong places.
   * @param model The editor model the fix was offered in.
   * @param ref The document.
   * @param command The command.
   * @returns Returns whether the fix was applied, or why it was not.
   */
  private async applyCssCodeAction(
    model: MonacoApi.editor.ITextModel,
    ref: LspDocumentRef,
    command: LspCommand,
  ): Promise<LspCommandOutcome> {
    const [uri, version, raw]: readonly unknown[] = command.arguments ?? [];
    const edits: MonacoApi.editor.IIdentifiedSingleEditOperation[] | null = textEditsOf(raw);
    if (uri !== ref.uri || typeof version !== 'number' || edits === null) {
      return { ran: false, reason: "The language server's fix couldn't be read." };
    }
    await ref.sync?.(model.getValue());
    const current: number | undefined = this.resolve(model)?.version;
    if (current !== undefined && current !== version) {
      return {
        ran: false,
        reason: 'The document changed after the fix was offered. Open Quick Fix again.',
      };
    }
    applyAsOneStep(model, edits);
    return { ran: true };
  }

  /**
   * Determines whether the language server that serves a document answers Go to Parent Module (#1210).
   * @param model The editor model.
   * @returns Returns true when it does.
   */
  public servesParentModule(model: MonacoApi.editor.ITextModel): boolean {
    return this.resolve(model)?.navigation?.parentModule === true;
  }

  /**
   * Asks the language server that serves a document for what declares the module at a position, for
   * Go to Parent Module (#1210): the `mod` item, or at a crate's root its `Cargo.toml`.
   * @param model The editor model.
   * @param position The one-based position.
   * @returns Returns the places, or null when the server does not answer this.
   */
  public async parentModules(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
  ): Promise<readonly LspDefinition[] | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || !this.servesParentModule(model)) {
      return null;
    }
    await ref.sync?.(model.getValue());
    const outcome: LspOutcome = await this.ask(ref, PARENT_MODULE_METHOD, {
      textDocument: { uri: ref.uri },
      position: { line: position.lineNumber - 1, character: position.column - 1 },
    });
    return outcome.ok ? this.toPlaces(outcome.result) : null;
  }

  /**
   * Determines whether the language server that serves a document answers Open Cargo.toml (#1210).
   * @param model The editor model.
   * @returns Returns true when it does.
   */
  public servesCargoManifest(model: MonacoApi.editor.ITextModel): boolean {
    return this.resolve(model)?.navigation?.cargoManifest === true;
  }

  /**
   * Asks the language server that serves a document for the `Cargo.toml` of its crate (#1210).
   * @param model The editor model.
   * @returns Returns the places, or null when the server does not answer this.
   */
  public async cargoManifests(
    model: MonacoApi.editor.ITextModel,
  ): Promise<readonly LspDefinition[] | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || !this.servesCargoManifest(model)) {
      return null;
    }
    const outcome: LspOutcome = await this.ask(ref, CARGO_MANIFEST_METHOD, {
      textDocument: { uri: ref.uri },
    });
    return outcome.ok ? this.toPlaces(outcome.result) : null;
  }

  /**
   * Determines whether the language server that serves a document answers Go to Project Configuration:
   * it lists tsserver's pass-through command among those it runs (#1207).
   * @param model The editor model.
   * @returns Returns true when it does.
   */
  public servesProjectConfiguration(model: MonacoApi.editor.ITextModel): boolean {
    return (this.resolve(model)?.commands ?? []).includes(TSSERVER_REQUEST_COMMAND);
  }

  /**
   * Asks the language server that serves a document which `tsconfig.json` or `jsconfig.json` its
   * project is configured by, for Go to Project Configuration (#1207), as tsserver's `projectInfo`
   * says. A file with none above it is in an inferred project, which has no configuration to go to.
   * @param model The editor model.
   * @returns Returns the configuration's place, none for an inferred project, or null when the server
   * does not answer this.
   */
  public async projectConfigurations(
    model: MonacoApi.editor.ITextModel,
  ): Promise<readonly LspDefinition[] | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || !this.servesProjectConfiguration(model)) {
      return null;
    }
    const outcome: LspOutcome = await this.ask(ref, 'workspace/executeCommand', {
      command: TSSERVER_REQUEST_COMMAND,
      arguments: ['projectInfo', { file: ref.uri, needFileNameList: false }],
    });
    if (!outcome.ok) {
      return null;
    }
    const config: unknown = (outcome.result as { body?: { configFileName?: unknown } } | null)?.body
      ?.configFileName;
    return typeof config === 'string' && config.length > 0 && !config.startsWith(INFERRED_PROJECT)
      ? [
          {
            path: config,
            range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
          },
        ]
      : [];
  }

  /**
   * Asks the language server that serves a document for a view of the code at a place (#1210, #1213):
   * the expansion of the macro there, the HIR or MIR of the function there, the syntax tree there, or
   * the server's memory. The main process writes it where the editor opens it read-only.
   * @param model The editor model.
   * @param kind The view.
   * @param selection The one-based range asked about: the caret, or what is selected.
   * @returns Returns the view's path, or why there is none; null when the server gives no such view.
   */
  public async generatedView(
    model: MonacoApi.editor.ITextModel,
    kind: LspGeneratedViewKind,
    selection: MonacoApi.IRange,
  ): Promise<LspGeneratedViewResult | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || ref.navigation?.[kind] !== true || this.bridge === undefined) {
      return null;
    }
    await ref.sync?.(model.getValue());
    try {
      return await this.bridge.invoke<LspGeneratedViewResult>(
        LspChannel.GeneratedView,
        ref.sessionId,
        kind,
        {
          uri: ref.uri,
          line: selection.startLineNumber - 1,
          character: selection.startColumn - 1,
          endLine: selection.endLineNumber - 1,
          endCharacter: selection.endColumn - 1,
        },
      );
    } catch (error: unknown) {
      this.log.debug('LspFeatures', `The ${kind} view failed`, error);
      return { error: serverMessage(error) };
    }
  }

  /**
   * Determines whether the language server that serves a document answers Go to Source Definition: it
   * lists the command among those it runs (#1207).
   * @param model The editor model.
   * @returns Returns true when it does.
   */
  public servesSourceDefinition(model: MonacoApi.editor.ITextModel): boolean {
    return (this.resolve(model)?.commands ?? []).includes(SOURCE_DEFINITION_COMMAND);
  }

  /**
   * Asks the language server that serves a document for the source behind the symbol at a position,
   * for Go to Source Definition (#1207). Answered by path, like {@link definitions}.
   * @param model The editor model.
   * @param position The one-based position.
   * @returns Returns the places, or null when the server does not answer this.
   */
  public async sourceDefinitions(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
  ): Promise<readonly LspDefinition[] | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || !this.servesSourceDefinition(model)) {
      return null;
    }
    await ref.sync?.(model.getValue());
    const outcome: LspOutcome = await this.ask(ref, 'workspace/executeCommand', {
      command: SOURCE_DEFINITION_COMMAND,
      arguments: [ref.uri, { line: position.lineNumber - 1, character: position.column - 1 }],
    });
    return outcome.ok ? this.toPlaces(outcome.result) : null;
  }

  /**
   * Asks the language server that serves a document where the type of the symbol at a position is
   * declared — from a variable or parameter to its type — for Go to Type Definition (#1142).
   * @param model The editor model.
   * @param position The one-based position.
   * @returns Returns the type definitions, or null when no server serves the document or it does not
   * answer this.
   */
  public typeDefinitions(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
  ): Promise<readonly LspDefinition[] | null> {
    return this.servesNavigation(model, 'typeDefinition')
      ? this.locationsByPath(model, position, 'textDocument/typeDefinition')
      : Promise.resolve(null);
  }

  /**
   * Asks the language server that serves a document for the hierarchy of the symbol at a position
   * (#1153) — a member's callers and callees, or a type's base and derived types — as its roots and a
   * way to walk one level from any node, through the same server. The server's items go back to it
   * untouched: Roslyn's carry the symbol's key in their `data`.
   * @param model The editor model.
   * @param position The one-based position.
   * @param kind Which hierarchy.
   * @returns Returns the hierarchy (with no roots when the caret names no symbol that has one), or null
   * when no server serving the document answers it.
   */
  public async hierarchy(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
    kind: HierarchyKind,
  ): Promise<HierarchySource | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    const navigation: LspNavigationKind = kind === 'calls' ? 'callHierarchy' : 'typeHierarchy';
    if (ref === null || this.bridge === undefined || ref.navigation?.[navigation] !== true) {
      return null;
    }
    const bridge: Bridge = this.bridge;
    const sessionId: string = ref.sessionId;
    const prepared: unknown = await this.request(
      model,
      kind === 'calls' ? 'textDocument/prepareCallHierarchy' : 'textDocument/prepareTypeHierarchy',
      position as MonacoApi.Position,
    );
    const roots: readonly HierarchyNode[] = Array.isArray(prepared)
      ? this.hierarchyNodes(prepared)
      : [];
    return {
      kind,
      roots,
      children: async (
        node: HierarchyNode,
        direction: HierarchyDirection,
      ): Promise<readonly HierarchyNode[] | null> => {
        let result: unknown;
        try {
          result = await bridge.invoke(
            LspChannel.Request,
            sessionId,
            HIERARCHY_METHODS[direction],
            { item: node.item },
          );
        } catch {
          return null;
        }
        if (!Array.isArray(result)) {
          return result === null ? [] : null;
        }
        // A call is reported as the caller (`from`) or the callee (`to`) with the spans of the calls
        // themselves; the hierarchy lists the members.
        const items: readonly unknown[] =
          direction === 'callers'
            ? result.map((call: { from?: unknown } | null): unknown => call?.from)
            : direction === 'callees'
              ? result.map((call: { to?: unknown } | null): unknown => call?.to)
              : result;
        return this.hierarchyNodes(items);
      },
    };
  }

  /**
   * Maps a server's hierarchy items to nodes, dropping any that are malformed.
   * @param items The items: `CallHierarchyItem`s or `TypeHierarchyItem`s.
   * @returns Returns the nodes.
   */
  private hierarchyNodes(items: readonly unknown[]): readonly HierarchyNode[] {
    const nodes: HierarchyNode[] = [];
    for (const item of items) {
      const candidate: {
        name?: unknown;
        detail?: unknown;
        kind?: unknown;
        uri?: unknown;
        range?: LspRange;
        selectionRange?: LspRange;
      } | null = (item as typeof candidate) ?? null;
      const range: LspRange | undefined = candidate?.selectionRange ?? candidate?.range;
      if (
        typeof candidate?.name !== 'string' ||
        typeof candidate.uri !== 'string' ||
        range === undefined
      ) {
        continue;
      }
      nodes.push({
        name: candidate.name,
        ...(typeof candidate.detail === 'string' && candidate.detail.length > 0
          ? { detail: candidate.detail }
          : {}),
        kind: typeof candidate.kind === 'number' ? candidate.kind : 0,
        location: { path: this.uriToPath(candidate.uri), range: this.toRange(range) },
        item,
      });
    }
    return nodes;
  }

  /**
   * Asks the serving language server a location request and answers its places by path.
   * @param model The editor model.
   * @param position The one-based position.
   * @param method The location request.
   * @returns Returns the places, in the server's order, or null when no server serves the document (an
   * empty list is a server answering that it knows of none).
   */
  private async locationsByPath(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
    method:
      | 'textDocument/definition'
      | 'textDocument/declaration'
      | 'textDocument/implementation'
      | 'textDocument/typeDefinition',
  ): Promise<readonly LspDefinition[] | null> {
    if (this.resolve(model) === null) {
      return null;
    }
    return this.toPlaces(await this.request(model, method, position as MonacoApi.Position));
  }

  /**
   * Reads a server's answer of one or several locations or location links as places by path.
   * @param result The server's answer.
   * @returns Returns the places, empty for no answer.
   */
  private toPlaces(result: unknown): readonly LspDefinition[] {
    if (result === null || result === undefined) {
      return [];
    }
    const raw: readonly (LspLocation | LspLocationLink)[] = Array.isArray(result)
      ? (result as (LspLocation | LspLocationLink)[])
      : [result as LspLocation];
    return raw.map((entry: LspLocation | LspLocationLink): LspDefinition => ({
      path: this.uriToPath('uri' in entry ? entry.uri : entry.targetUri),
      range: this.toRange('range' in entry ? entry.range : entry.targetSelectionRange),
    }));
  }

  /**
   * Asks the language server that serves a document for every reference to the symbol at a position,
   * its declaration included, for Find All References (#1014). Like {@link definitions}, this answers
   * with paths rather than the open models Monaco's reference provider is limited to, so references in
   * files nobody has opened are listed too — each with its line, read from the open editor where there
   * is one and from disk otherwise (see {@link LinePreviews}).
   * @param model The editor model.
   * @param position The one-based position.
   * @returns Returns the references, in the server's order, or null when no server serves the document
   * (an empty list is a server answering that it knows of none).
   */
  public async references(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
  ): Promise<readonly ReferenceItem[] | null> {
    if (this.resolve(model) === null) {
      return null;
    }
    const result: unknown = await this.request(
      model,
      'textDocument/references',
      position as MonacoApi.Position,
      { context: { includeDeclaration: true } },
    );
    if (!Array.isArray(result)) {
      return [];
    }
    const locations: readonly CodeLocation[] = (result as LspLocation[]).map(
      (entry: LspLocation): CodeLocation => ({
        path: this.uriToPath(entry.uri),
        range: this.toRange(entry.range),
      }),
    );
    return this.linePreviews.fill(locations, this.monaco.getMonaco());
  }

  /**
   * Determines whether a language server that serves a document can rename a symbol in it (#1015).
   * @param model The editor model.
   * @returns Returns true when a server serves the document and renames.
   */
  public servesRename(model: MonacoApi.editor.ITextModel): boolean {
    const ref: LspDocumentRef | null = this.resolve(model);
    return ref !== null && ref.rename !== 'none';
  }

  /**
   * Asks the language server that serves a document whether the symbol at a position can be renamed,
   * and what its name spans, for Rename Symbol (#1015). A server that cannot say beforehand is
   * answered for by the word at the position.
   * @param model The editor model.
   * @param position The one-based position.
   * @returns Returns what the server says, or null when no server that renames serves the document.
   */
  public async prepareRename(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
  ): Promise<LspRenamePreparation | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || ref.rename === 'none') {
      return null;
    }
    if (ref.rename === 'rename') {
      return wordPreparation(model, position);
    }
    const outcome: LspOutcome = await this.ask(ref, 'textDocument/prepareRename', {
      textDocument: { uri: ref.uri },
      position: toLspPosition(position),
    });
    if (!outcome.ok) {
      return { kind: 'refused', reason: outcome.message };
    }
    const result: unknown = outcome.result;
    if (result === null || result === undefined || typeof result !== 'object') {
      return { kind: 'refused', reason: null };
    }
    // Three shapes: a bare range, a range with the name to show, or "the default" — the word.
    const answer: {
      range?: unknown;
      placeholder?: unknown;
      defaultBehavior?: unknown;
      start?: unknown;
    } = result;
    if (answer.defaultBehavior === true) {
      return wordPreparation(model, position);
    }
    const raw: unknown = answer.start !== undefined ? result : answer.range;
    if (typeof raw !== 'object' || raw === null || !('start' in raw) || !('end' in raw)) {
      return { kind: 'refused', reason: null };
    }
    const range: MonacoApi.IRange = this.toRange(raw as LspRange);
    return {
      kind: 'ready',
      range,
      placeholder:
        typeof answer.placeholder === 'string' ? answer.placeholder : model.getValueInRange(range),
    };
  }

  /**
   * Asks the language server that serves a document for the edits that rename the symbol at a
   * position (#1015), keyed by file path — so files nobody has opened are renamed too. Both shapes a
   * server may answer in are read: per-file `changes`, or versioned `documentChanges`, whose file
   * operations are refused and named.
   * @param model The editor model.
   * @param position The one-based position.
   * @param newName The new name.
   * @returns Returns the server's answer, or null when no server that renames serves the document.
   */
  public async rename(
    model: MonacoApi.editor.ITextModel,
    position: MonacoApi.IPosition,
    newName: string,
  ): Promise<LspRenameAnswer | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || ref.rename === 'none') {
      return null;
    }
    const outcome: LspOutcome = await this.ask(ref, 'textDocument/rename', {
      textDocument: { uri: ref.uri },
      position: toLspPosition(position),
      newName,
    });
    if (!outcome.ok) {
      return { kind: 'refused', reason: outcome.message };
    }
    return {
      kind: 'edits',
      edits: fromLspWorkspaceEdit(outcome.result, (uri: string): string => this.uriToPath(uri)),
    };
  }

  /**
   * Determines whether a language server that serves a document offers code actions in it (#1016).
   * @param model The editor model.
   * @returns Returns true when a server serves the document and offers code actions.
   */
  public servesCodeActions(model: MonacoApi.editor.ITextModel): boolean {
    const ref: LspDocumentRef | null = this.resolve(model);
    return ref !== null && (ref.codeActions ?? 'none') !== 'none';
  }

  /**
   * Asks the language server that serves a document for the code actions at a span (#1016) — the
   * fixes for its problems there, and the refactors and source actions it offers — sending back the
   * diagnostics that touch the span exactly as the server sent them, so it can find its fixes by
   * their codes and data. Edits come back keyed by file path, so files nobody has opened change too.
   * @param model The editor model.
   * @param range The span, one-based: the selection, or the caret as an empty span.
   * @param only The kinds to ask for (`quickfix`, `refactor`…), or undefined for every kind.
   * @param automatic Whether the request was made without the user asking (the fix icon), rather than
   * by the user (the menu).
   * @returns Returns the actions, in the server's order, or null when no server that offers code
   * actions serves the document (an empty list is a server answering that it has none).
   */
  public async codeActions(
    model: MonacoApi.editor.ITextModel,
    range: MonacoApi.IRange,
    only?: readonly string[],
    automatic: boolean = false,
  ): Promise<readonly LspCodeAction[] | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || (ref.codeActions ?? 'none') === 'none') {
      return null;
    }
    // Edits are computed against what the server holds, and a stale text would land them wrongly.
    await ref.sync?.(model.getValue());
    const diagnostics: readonly LspDiagnostic[] = (ref.diagnostics ?? []).filter(
      (diagnostic: LspDiagnostic): boolean => touches(diagnostic.range, range),
    );
    const outcome: LspOutcome = await this.ask(ref, 'textDocument/codeAction', {
      textDocument: { uri: ref.uri },
      range: {
        start: toLspPosition({ lineNumber: range.startLineNumber, column: range.startColumn }),
        end: toLspPosition({ lineNumber: range.endLineNumber, column: range.endColumn }),
      },
      context: {
        diagnostics,
        ...(only === undefined ? {} : { only: [...only] }),
        // CodeActionTriggerKind: 1 when the user asked, 2 when it was asked for them.
        triggerKind: automatic ? 2 : 1,
      },
    });
    if (!outcome.ok || !Array.isArray(outcome.result)) {
      return [];
    }
    const actions: LspCodeAction[] = [];
    for (const raw of outcome.result as unknown[]) {
      const action: LspCodeAction | null = this.toCodeAction(raw);
      if (action !== null && !isMisplaced(action, model)) {
        actions.push(action);
      }
    }
    return actions;
  }

  /**
   * Fills in a chosen code action's edit and command (#1016), for a server that leaves them out until
   * an action is chosen (`codeAction/resolve`). An action that is already whole, a server that does
   * not resolve, and a resolve that fails all leave the action as it was.
   * @param model The editor model the action was offered in.
   * @param action The action.
   * @returns Returns the action, filled in where the server filled it in.
   */
  public async resolveCodeAction(
    model: MonacoApi.editor.ITextModel,
    action: LspCodeAction,
  ): Promise<LspCodeAction> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref?.codeActions !== 'resolve' || isCommand(action.raw)) {
      return action;
    }
    const outcome: LspOutcome = await this.ask(ref, 'codeAction/resolve', action.raw);
    const resolved: LspCodeAction | null = outcome.ok ? this.toCodeAction(outcome.result) : null;
    if (resolved === null) {
      return action;
    }
    return {
      ...resolved,
      edit: resolved.edit ?? action.edit,
      command: resolved.command ?? action.command,
    };
  }

  /**
   * Asks the language server that serves a document for a fix-all action's edit in one scope (#1151):
   * every occurrence of the problem it fixes in the document, member, type, project or solution
   * (Roslyn's `codeAction/resolveFixAll`, which answers with the edit across every file it touches).
   * @param model The editor model the action was offered in.
   * @param action The fix-all action.
   * @param scope The scope, one of its {@link LspCodeAction.fixAllScopes}.
   * @returns Returns the action with its edit for that scope, or with none when the server gave none.
   */
  public async resolveFixAll(
    model: MonacoApi.editor.ITextModel,
    action: LspCodeAction,
    scope: string,
  ): Promise<LspCodeAction> {
    const ref: LspDocumentRef | null = this.resolve(model);
    const unresolved: LspCodeAction = { ...action, edit: null, command: null };
    if (ref === null) {
      return unresolved;
    }
    const outcome: LspOutcome = await this.ask(ref, 'codeAction/resolveFixAll', {
      title: action.title,
      data: actionDataOf(action.raw),
      scope,
    });
    const resolved: LspCodeAction | null = outcome.ok ? this.toCodeAction(outcome.result) : null;
    // The fix-all's own command is the client's to run — this is that run — so none is kept.
    return resolved === null ? unresolved : { ...resolved, title: action.title, command: null };
  }

  /**
   * Runs a code action's command on the language server that serves a document (#1016)
   * (`workspace/executeCommand`). Only a command the server lists among those it runs is sent: any
   * other is a command for the client, which Studio does not run. Whatever the command changes, the
   * server sends as a `workspace/applyEdit`, which is applied as it arrives.
   * @param model The editor model the action was offered in.
   * @param command The command.
   * @returns Returns whether the server ran it, or why it was not run.
   */
  public async executeCommand(
    model: MonacoApi.editor.ITextModel,
    command: LspCommand,
  ): Promise<LspCommandOutcome> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null) {
      return { ran: false, reason: 'No language server serves this document any more.' };
    }
    // The JSON server's "Sort JSON" source action runs a client command of VS Code's; Studio runs it
    // as its own Sort Document (#1214).
    if (command.command === JSON_SORT_COMMAND && ref.sortsDocument === true) {
      return this.sortDocument(model);
    }
    if (command.command === CSS_APPLY_CODE_ACTION_COMMAND) {
      return this.applyCssCodeAction(model, ref, command);
    }
    if (!(ref.commands ?? []).includes(command.command)) {
      return {
        ran: false,
        reason: `“${command.title.length > 0 ? command.title : command.command}” is a step Studio can't run yet.`,
      };
    }
    const outcome: LspOutcome = await this.ask(ref, 'workspace/executeCommand', {
      command: command.command,
      ...(command.arguments === undefined ? {} : { arguments: [...command.arguments] }),
    });
    return outcome.ok ? { ran: true } : { ran: false, reason: outcome.message };
  }

  /**
   * Reads one entry of a server's code-action answer: a code action, or a bare command, which is an
   * action that only runs its command.
   * @param raw The entry, untrusted.
   * @returns Returns the action, or null when it is malformed.
   */
  private toCodeAction(raw: unknown): LspCodeAction | null {
    if (typeof raw !== 'object' || raw === null) {
      return null;
    }
    const entry: {
      title?: unknown;
      kind?: unknown;
      isPreferred?: unknown;
      disabled?: unknown;
      edit?: unknown;
      command?: unknown;
    } = raw;
    if (typeof entry.title !== 'string') {
      return null;
    }
    if (isCommand(raw)) {
      return {
        title: entry.title,
        kind: '',
        isPreferred: false,
        disabledReason: null,
        edit: null,
        command: toCommand(raw),
        raw,
      };
    }
    const disabled: unknown = entry.disabled;
    const reason: unknown = (disabled as { reason?: unknown } | undefined)?.reason;
    const command: LspCommand | null = toCommand(entry.command);
    const data: {
      CodeActionPath?: unknown;
      FixAllFlavors?: unknown;
      NestedCodeActions?: unknown;
    } | null = (actionDataOf(raw) as typeof data) ?? null;
    const path: readonly string[] | undefined = Array.isArray(data?.CodeActionPath)
      ? data.CodeActionPath.filter((step: unknown): step is string => typeof step === 'string')
      : undefined;
    // Roslyn's two client commands (#1151): a fix-all, whose scopes the client offers and resolves one
    // at a time, and a group of nested actions, which the client opens.
    const fixAllScopes: readonly string[] | undefined =
      command?.command === FIX_ALL_COMMAND && Array.isArray(data?.FixAllFlavors)
        ? data.FixAllFlavors.filter((scope: unknown): scope is string => typeof scope === 'string')
        : undefined;
    const children: readonly LspCodeAction[] | undefined =
      command?.command === NESTED_ACTIONS_COMMAND && Array.isArray(data?.NestedCodeActions)
        ? data.NestedCodeActions.map((child: unknown): LspCodeAction | null =>
            this.toCodeAction(child),
          ).filter((child: LspCodeAction | null): child is LspCodeAction => child !== null)
        : undefined;
    return {
      ...(path === undefined ? {} : { path }),
      ...(fixAllScopes === undefined ? {} : { fixAllScopes }),
      ...(children === undefined ? {} : { children }),
      title: entry.title,
      kind: typeof entry.kind === 'string' ? entry.kind : '',
      isPreferred: entry.isPreferred === true,
      disabledReason:
        typeof disabled !== 'object' || disabled === null
          ? null
          : typeof reason === 'string' && reason.length > 0
            ? reason
            : "It can't be applied here.",
      edit:
        typeof entry.edit === 'object' && entry.edit !== null
          ? fromLspWorkspaceEdit(entry.edit, (uri: string): string => this.uriToPath(uri))
          : null,
      command,
      raw,
    };
  }

  /**
   * Sends a request to a document's server, keeping the server's error rather than swallowing it: a
   * rename's refusal is the server's message, for the user.
   * @param ref The document.
   * @param method The protocol method to call.
   * @param params The request's parameters.
   * @returns Returns the server's result, or its error's message.
   */
  private async ask(ref: LspDocumentRef, method: string, params: unknown): Promise<LspOutcome> {
    if (this.bridge === undefined) {
      return { ok: false, message: 'No language server is available.' };
    }
    try {
      const result: unknown = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        method,
        params,
      );
      if (result !== null && result !== undefined) {
        this.notifyServed(ref.sessionId);
      }
      return { ok: true, result };
    } catch (error: unknown) {
      this.log.debug('LspFeatures', `${method} failed`, error);
      return { ok: false, message: serverMessage(error) };
    }
  }

  /**
   * Reads the symbols a language server reports for a document — its types and their members, nested
   * — for the editor strip's navigation and Monaco's Go to Symbol (#882).
   * @param model The editor model.
   * @returns Returns the document's top-level symbols, or null when no server serves the document or
   * it could not answer.
   */
  public async documentSymbols(
    model: MonacoApi.editor.ITextModel,
  ): Promise<readonly CodeSymbol[] | null> {
    const ref: LspDocumentRef | null = this.resolve(model);
    if (ref === null || this.bridge === undefined) {
      return null;
    }
    try {
      const result: unknown = await this.bridge.invoke(
        LspChannel.Request,
        ref.sessionId,
        'textDocument/documentSymbol',
        { textDocument: { uri: ref.uri } },
      );
      if (result === null || result === undefined) {
        return null;
      }
      this.notifyServed(ref.sessionId);
      return toCodeSymbols(result);
    } catch {
      return null;
    }
  }

  /**
   * Converts a symbol to Monaco's shape, with its children. Monaco numbers symbol kinds from zero, in
   * the protocol's order, which numbers them from one.
   * @param symbol The symbol.
   * @returns Returns Monaco's symbol.
   */
  private toMonacoSymbol(symbol: CodeSymbol): MonacoApi.languages.DocumentSymbol {
    return {
      name: symbol.name,
      detail: '',
      kind: symbol.kind - 1,
      tags: [],
      range: this.toRange(symbol.range),
      selectionRange: this.toRange(symbol.selectionRange),
      children: symbol.children.map((child: CodeSymbol): MonacoApi.languages.DocumentSymbol =>
        this.toMonacoSymbol(child),
      ),
    };
  }

  /**
   * Resolves the document an editor model maps to, by asking the registered resolvers.
   * @param model The editor model to resolve.
   * @returns Returns the document reference, or null when none owns it.
   */
  private resolve(model: MonacoApi.editor.ITextModel): LspDocumentRef | null {
    const path: string | null = this.editors.locate(model.uri.toString())?.path ?? null;
    if (path === null) {
      return null;
    }
    for (const resolver of this.resolvers) {
      const ref: LspDocumentRef | null = resolver(path);
      if (ref !== null) {
        return ref;
      }
    }
    return null;
  }

  /**
   * Maps a server location (or location link) to a Monaco location, when its file is open as a model.
   * @param monaco The loaded Monaco namespace.
   * @param entry The server location or location link.
   * @returns Returns the Monaco location, or null when the target file is not open.
   */
  private toLocation(
    monaco: typeof MonacoApi,
    entry: LspLocation | LspLocationLink,
  ): MonacoApi.languages.Location | null {
    const uri: string = 'uri' in entry ? entry.uri : entry.targetUri;
    const range: LspRange = 'range' in entry ? entry.range : entry.targetSelectionRange;
    const path: string = this.uriToPath(uri);
    const modelUri: string | undefined = this.editors.modelUriForPath(path);
    if (modelUri === undefined) {
      return null;
    }
    return { uri: monaco.Uri.parse(modelUri), range: this.toRange(range) };
  }

  /**
   * Maps a protocol range to a Monaco range, converting zero-based to one-based coordinates.
   * @param range The protocol range.
   * @returns Returns the Monaco range.
   */
  private toRange(range: LspRange): MonacoApi.IRange {
    return {
      startLineNumber: range.start.line + 1,
      startColumn: range.start.character + 1,
      endLineNumber: range.end.line + 1,
      endColumn: range.end.character + 1,
    };
  }

  /**
   * Converts a `file:` URI to an absolute path.
   * @param uri The file URI.
   * @returns Returns the absolute path.
   */
  private uriToPath(uri: string): string {
    const withoutScheme: string = decodeURI(uri).replace(/^file:\/\//, '');
    return /^\/[a-zA-Z]:/.test(withoutScheme) ? withoutScheme.slice(1) : withoutScheme;
  }
}

/**
 * A part of a hint's label, as a server sends it.
 */
interface LspInlayHintLabelPart {
  readonly value: string;
  readonly tooltip?: string | { readonly kind?: string; readonly value?: string };
}

/**
 * A hint set into the code, as a server sends it (`textDocument/inlayHint`).
 */
interface LspInlayHint {
  readonly position?: LspPosition;
  readonly label?: string | readonly LspInlayHintLabelPart[];
  readonly kind?: number;
  readonly paddingLeft?: boolean;
  readonly paddingRight?: boolean;
  readonly tooltip?: string | { readonly kind?: string; readonly value?: string };
  readonly textEdits?: readonly { range?: LspRange; newText?: unknown }[];
}

/**
 * Maps a server's tooltip — plain text or markup — to Monaco's.
 * @param tooltip The tooltip.
 * @returns Returns Monaco's tooltip.
 */
function toTooltip(
  tooltip: string | { readonly kind?: string; readonly value?: string },
): string | MonacoApi.IMarkdownString {
  if (typeof tooltip === 'string') {
    return tooltip;
  }
  return tooltip.kind === 'markdown' ? { value: tooltip.value ?? '' } : (tooltip.value ?? '');
}

/**
 * Determines whether a line is the blank line Enter makes inside a just-opened block: the line above
 * ends with `{`, the line itself holds only whitespace, and the line below starts with `}`.
 * @param model The model.
 * @param line The one-based line — the caret's, just after the newline.
 * @returns Returns true when it is.
 */
export function opensBlockAt(model: MonacoApi.editor.ITextModel, line: number): boolean {
  if (line < 2 || line >= model.getLineCount()) {
    return false;
  }
  return (
    model
      .getLineContent(line - 1)
      .trimEnd()
      .endsWith('{') &&
    model.getLineContent(line).trim().length === 0 &&
    model
      .getLineContent(line + 1)
      .trimStart()
      .startsWith('}')
  );
}

/**
 * Converts a one-based editor position to a zero-based protocol position.
 * @param position The editor position.
 * @returns Returns the protocol position.
 */
function toLspPosition(position: MonacoApi.IPosition): LspPosition {
  return { line: position.lineNumber - 1, character: position.column - 1 };
}

/**
 * Converts a one-based editor span to a zero-based protocol range.
 * @param range The editor span.
 * @returns Returns the protocol range.
 */
function toLspRange(range: MonacoApi.IRange): LspRange {
  return {
    start: toLspPosition({ lineNumber: range.startLineNumber, column: range.startColumn }),
    end: toLspPosition({ lineNumber: range.endLineNumber, column: range.endColumn }),
  };
}

/**
 * Reads a protocol colour — red, green, blue and alpha, each from 0 to 1 — as Monaco's, which has the
 * same shape.
 * @param value The server's colour, untrusted.
 * @returns Returns the colour, or null when it is not one.
 */
export function toColor(value: unknown): MonacoApi.languages.IColor | null {
  const color: { red?: unknown; green?: unknown; blue?: unknown; alpha?: unknown } | null =
    typeof value === 'object' && value !== null ? value : null;
  const channel: (raw: unknown) => number | null = (raw: unknown): number | null =>
    typeof raw === 'number' && raw >= 0 && raw <= 1 ? raw : null;
  const red: number | null = channel(color?.red);
  const green: number | null = channel(color?.green);
  const blue: number | null = channel(color?.blue);
  const alpha: number | null = channel(color?.alpha);
  return red === null || green === null || blue === null || alpha === null
    ? null
    : { red, green, blue, alpha };
}

/**
 * Determines whether a server diagnostic's span touches a span of the editor's — overlaps it, or
 * meets it at an end, as a caret at either end of a problem is on it.
 * @param diagnostic The diagnostic's span, zero-based.
 * @param range The editor's span, one-based.
 * @returns Returns true when they touch.
 */
function touches(diagnostic: LspRange, range: MonacoApi.IRange): boolean {
  const startLine: number = diagnostic.start.line + 1;
  const startColumn: number = diagnostic.start.character + 1;
  const endLine: number = diagnostic.end.line + 1;
  const endColumn: number = diagnostic.end.character + 1;
  const startsBeforeRangeEnds: boolean =
    startLine < range.endLineNumber ||
    (startLine === range.endLineNumber && startColumn <= range.endColumn);
  const endsAfterRangeStarts: boolean =
    endLine > range.startLineNumber ||
    (endLine === range.startLineNumber && endColumn >= range.startColumn);
  return startsBeforeRangeEnds && endsAfterRangeStarts;
}

/**
 * Determines whether an entry of a code-action answer is a bare command — `command` naming it, rather
 * than a code action's `command` holding one.
 * @param raw The entry, untrusted.
 * @returns Returns true when it is.
 */
function isCommand(raw: unknown): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    typeof (raw as { command?: unknown }).command === 'string'
  );
}

/**
 * The server commands that convert a file from one language, keyed by that language. A server offers
 * them wherever it is asked, and kotlin-language-server offers Convert Java to Kotlin on every span of
 * a Kotlin file (#1209), where there is no Java to convert.
 */
const CONVERSIONS_FROM: Readonly<Record<string, string>> = { convertJavaToKotlin: 'java' };

/**
 * Determines whether a code action converts from a language other than the document's, so it has
 * nothing to work on there.
 * @param action The action.
 * @param model The document's model.
 * @returns Returns true when it does.
 */
function isMisplaced(action: LspCodeAction, model: MonacoApi.editor.ITextModel): boolean {
  const from: string | undefined =
    action.command === null ? undefined : CONVERSIONS_FROM[action.command.command];
  return from !== undefined && from !== model.getLanguageId();
}

/**
 * Reads the data a code action carries for its server: its own `data`, or — for a Roslyn action whose
 * command the client runs — its command's first argument, which carries the same.
 * @param raw The action, untrusted.
 * @returns Returns the data, or undefined when it carries none.
 */
function actionDataOf(raw: unknown): unknown {
  const entry: { data?: unknown; command?: { arguments?: unknown } } | null =
    typeof raw === 'object' && raw !== null ? raw : null;
  if (entry?.data !== undefined) {
    return entry.data;
  }
  const args: unknown = entry?.command?.arguments;
  return Array.isArray(args) ? args[0] : undefined;
}

/**
 * Reads a server's command.
 * @param raw The command, untrusted.
 * @returns Returns the command, or null when there is none or it is malformed.
 */
function toCommand(raw: unknown): LspCommand | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const entry: { title?: unknown; command?: unknown; arguments?: unknown } = raw;
  if (typeof entry.command !== 'string') {
    return null;
  }
  return {
    title: typeof entry.title === 'string' ? entry.title : '',
    command: entry.command,
    ...(Array.isArray(entry.arguments) ? { arguments: entry.arguments as unknown[] } : {}),
  };
}

/**
 * Sums up every code-lens switch, globally and for each language that overrides one (#1215), so a
 * change to any of them is seen as one.
 * @param global The global code settings.
 * @param overrides Every language's overrides.
 * @returns Returns the summary.
 */
function codeLensChoices(global: CodeLensSwitches, overrides: LanguageOverrides): string {
  const pick: (from: Partial<CodeLensSwitches>) => unknown[] = (
    from: Partial<CodeLensSwitches>,
  ): unknown[] => [
    from.codeLens,
    from.codeLensReferences,
    from.codeLensImplementations,
    from.codeLensTests,
    from.codeLensOther,
  ];
  return JSON.stringify([
    pick(global),
    Object.entries(overrides).map(([language, own]: [string, Partial<CodeLensSwitches>]) => [
      language,
      pick(own),
    ]),
  ]);
}

/**
 * Answers a rename's preparation with the word at a position, for a server that cannot say itself.
 * @param model The model.
 * @param position The one-based position.
 * @returns Returns the word's span and text, or a refusal when there is no word there.
 */
function wordPreparation(
  model: MonacoApi.editor.ITextModel,
  position: MonacoApi.IPosition,
): LspRenamePreparation {
  const word: MonacoApi.editor.IWordAtPosition | null = model.getWordAtPosition(position);
  if (word === null) {
    return { kind: 'refused', reason: null };
  }
  return {
    kind: 'ready',
    range: {
      startLineNumber: position.lineNumber,
      startColumn: word.startColumn,
      endLineNumber: position.lineNumber,
      endColumn: word.endColumn,
    },
    placeholder: word.word,
  };
}

/**
 * Reads a server's error message out of a failed request: the IPC layer wraps it as "Error invoking
 * remote method '…': Error: <message>", and only the message is for the user.
 * @param error The failure.
 * @returns Returns the message.
 */
function serverMessage(error: unknown): string {
  const message: string = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
}

/**
 * Maps a server's hover contents to markdown blocks (#1020), as the protocol means each form: a bare
 * string is markdown; a marked string (`{ language, value }`) is a code snippet, fenced in its
 * language so it is highlighted; markup content is markdown when it says so and plain text otherwise,
 * whose markdown characters are escaped so it reads exactly as sent. Empty parts are dropped.
 * @param contents The server's hover contents: one part, or several.
 * @returns Returns the blocks, in the server's order.
 */
export function hoverContents(
  contents: LspHoverPart | readonly LspHoverPart[],
): MonacoApi.IMarkdownString[] {
  const parts: readonly LspHoverPart[] = Array.isArray(contents)
    ? (contents as readonly LspHoverPart[])
    : [contents as LspHoverPart];
  const blocks: MonacoApi.IMarkdownString[] = [];
  for (const part of parts) {
    let value: string;
    if (typeof part === 'string') {
      value = part;
    } else if ('language' in part && typeof part.language === 'string') {
      value = fenced(part.value, part.language);
    } else if ((part as LspMarkup).kind === 'markdown') {
      value = part.value;
    } else {
      value = escapeMarkdown(part.value);
    }
    if (value.trim().length > 0) {
      blocks.push({ value });
    }
  }
  return blocks;
}

/**
 * Applies edits to a model as one step of undo, apart from the typing around them (#1214).
 * @param model The model.
 * @param edits The edits; none is no step at all.
 */
function applyAsOneStep(
  model: MonacoApi.editor.ITextModel,
  edits: MonacoApi.editor.IIdentifiedSingleEditOperation[],
): void {
  if (edits.length === 0) {
    return;
  }
  model.pushStackElement();
  model.pushEditOperations(null, edits, (): null => null);
  model.pushStackElement();
}

/**
 * Reads a server's text edits (#1214) — the JSON server's answer to a sort, the CSS server's quick
 * fix — into Monaco's edit operations.
 * @param result The edits, untrusted.
 * @returns Returns the edits, or null when the answer is not a list of text edits.
 */
function textEditsOf(result: unknown): MonacoApi.editor.IIdentifiedSingleEditOperation[] | null {
  if (!Array.isArray(result)) {
    return null;
  }
  const edits: MonacoApi.editor.IIdentifiedSingleEditOperation[] = [];
  for (const entry of result as readonly unknown[]) {
    const range: unknown = (entry as { range?: unknown } | null)?.range;
    const text: unknown = (entry as { newText?: unknown } | null)?.newText;
    if (!isLspRange(range) || typeof text !== 'string') {
      return null;
    }
    edits.push({
      range: {
        startLineNumber: range.start.line + 1,
        startColumn: range.start.character + 1,
        endLineNumber: range.end.line + 1,
        endColumn: range.end.character + 1,
      },
      text,
    });
  }
  return edits;
}

/**
 * Determines whether a server's value is a range: a start and an end, each a line and a character.
 * @param value The value, untrusted.
 * @returns Returns true when it is.
 */
function isLspRange(value: unknown): value is LspRange {
  const isPosition: (candidate: unknown) => boolean = (candidate: unknown): boolean =>
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as { line?: unknown }).line === 'number' &&
    typeof (candidate as { character?: unknown }).character === 'number';
  return (
    typeof value === 'object' &&
    value !== null &&
    isPosition((value as { start?: unknown }).start) &&
    isPosition((value as { end?: unknown }).end)
  );
}
