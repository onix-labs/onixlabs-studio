import { inject, Service } from '@angular/core';
import { AiRuntime } from '@shared/angular/services/ai-runtime/ai-runtime';
import { Documents } from '@shared/angular/services/documents/documents';
import { Log } from '@shared/angular/services/log/log';
import { countConflicts } from '@shared/angular/services/repository/conflict-resolution';
import { resolveLanguageId } from '@shared/angular/services/monaco/monaco-languages';
import { OpenOptions, Tab, TabType } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import {
  ActiveWorkspace,
  WellDocument,
  WellSourceControl,
  WellTerminal,
  WorkspaceWell,
} from '@shared/angular/services/workspace/active-workspace';
import {
  type AiBridgeScope,
  CREATE_FILE,
  CREATE_FOLDER,
  DELETE_PATH,
  LIST_OPEN_DOCUMENTS,
  LIST_TERMINALS,
  OPEN_DIFF,
  OPEN_DOCUMENT,
  OPEN_FILE,
  OPEN_TERMINAL,
  PROPOSE_MERGE_RESOLUTION,
  MAX_MERGE_PROPOSAL_LENGTH,
  READ_SOURCE_CONTROL_STATUS,
  RENAME_PATH,
  REVEAL_IN_EXPLORER,
  SAVE_DOCUMENT,
} from '@shared/api/ai-types';

/**
 * The title a document opens under when the agent supplies none.
 */
const DEFAULT_TITLE: string = 'Untitled';

/**
 * How the agent's tools open app tabs: in the background, so the user stays on what they are doing.
 */
const BACKGROUND: OpenOptions = { background: true };

/**
 * The result of opening a document.
 */
interface OpenDocumentResult {
  /**
   * Gets whether a tab was opened.
   */
  readonly ok: boolean;

  /**
   * Gets the reason the tab was not opened, when it was not.
   */
  readonly error?: string;

  /**
   * Gets the identifier of the opened tab, which {@link SAVE_DOCUMENT} later refers to.
   */
  readonly id?: string;

  /**
   * Gets the title the tab is showing.
   */
  readonly title?: string;
}

/**
 * The result of offering to save a document.
 */
interface SaveDocumentResult {
  /**
   * Gets whether the document was written to disk.
   */
  readonly ok: boolean;

  /**
   * Gets the reason nothing was written, when nothing was.
   */
  readonly error?: string;

  /**
   * Gets whether the user dismissed the save dialog, which is an ordinary outcome rather than a
   * failure — the agent should not try again.
   */
  readonly cancelled?: boolean;

  /**
   * Gets the path the document was saved to.
   */
  readonly path?: string;
}

/**
 * The result of opening a file into a workspace's document well.
 */
interface OpenFileResult {
  /**
   * Gets whether the file was opened.
   */
  readonly ok: boolean;

  /**
   * Gets the reason the file was not opened, when it was not.
   */
  readonly error?: string;

  /**
   * Gets the absolute path that was opened.
   */
  readonly path?: string;
}

/**
 * The result of listing a well's documents.
 */
interface ListOpenDocumentsResult {
  /**
   * Gets whether a well was found to list.
   */
  readonly ok: boolean;

  /**
   * Gets the reason there was nothing to list, when there was not.
   */
  readonly error?: string;

  /**
   * Gets the workspace root the well belongs to.
   */
  readonly root?: string | null;

  /**
   * Gets the documents, in the well's order.
   */
  readonly documents?: readonly WellDocument[];
}

/**
 * The result of opening a diff into a well.
 */
interface OpenDiffResult {
  /**
   * Gets whether the diff was opened.
   */
  readonly ok: boolean;

  /**
   * Gets the reason it was not, when it was not.
   */
  readonly error?: string;

  /**
   * Gets the absolute path whose diff was opened.
   */
  readonly path?: string;
}

/**
 * The result of reading a workspace's source-control state.
 */
interface SourceControlStatusResult {
  /**
   * Gets whether a well was found to ask.
   */
  readonly ok: boolean;

  /**
   * Gets the reason there was nothing to read, when there was not.
   */
  readonly error?: string;

  /**
   * Gets the state, or null when the workspace is not a repository.
   */
  readonly status?: WellSourceControl | null;
}

/**
 * The result of opening a terminal.
 */
interface OpenTerminalResult {
  /**
   * Gets whether a terminal was opened.
   */
  readonly ok: boolean;

  /**
   * Gets the identifier of the opened terminal — a top-level tab's id, or a workspace terminal's
   * session id — which the terminal tools address it by.
   */
  readonly id?: string;

  /**
   * Gets where the terminal opened: in the workspace's dock, or as a top-level tab.
   */
  readonly where?: 'workspace' | 'tab';
}

/**
 * The result of a mutation of the workspace tree: a create, rename or delete.
 */
interface TreeMutationResult {
  /**
   * Gets whether the mutation happened.
   */
  readonly ok: boolean;

  /**
   * Gets the reason it did not, when it did not.
   */
  readonly error?: string;

  /**
   * Gets the absolute path the mutation produced or acted on.
   */
  readonly path?: string;

  /**
   * Gets whether a delete moved the entry to the trash rather than removing it permanently.
   */
  readonly trashed?: boolean;
}

/**
 * The result of putting an agent's resolution of a conflicted file into its merge tool (#1531).
 */
interface MergeProposalResult {
  /**
   * Gets whether the proposal is in the merge tool.
   */
  readonly ok: boolean;

  /**
   * Gets the reason it is not, when it is not.
   */
  readonly error?: string;

  /**
   * Gets the absolute path of the file the proposal is for.
   */
  readonly path?: string;

  /**
   * Gets how many conflict blocks the proposal itself still holds, so the agent can be told that Mark
   * Resolved will refuse it.
   */
  readonly conflictsLeft?: number;
}

/**
 * The result of listing a workspace's terminals.
 */
interface ListTerminalsResult {
  /**
   * Gets whether a workspace was found to list.
   */
  readonly ok: boolean;

  /**
   * Gets the reason there was nothing to list, when there was not.
   */
  readonly error?: string;

  /**
   * Gets the terminals.
   */
  readonly terminals?: readonly WellTerminal[];
}

/**
 * Registers the workbench agent capabilities with the {@link AiRuntime} registry: opening a new
 * document tab and filling it, offering to save it, and opening a terminal tab.
 *
 * Unlike the other capability registrations, which belong to a view and live only while such a tab is
 * open, these are **application-global and permanent**. Opening a top-level tab is not something the
 * agent's own surface does — it is something the workbench does — so an agent docked to a terminal, a
 * binary or an API collection reaches the same registry as one docked to an editor. They are
 * registered from the application root and never released; there is no owning view to release them
 * with, and the registry they write into is the root one that outlives every tab.
 *
 * That root scoping is the point of registering here rather than inside a feature: {@link Documents}
 * is re-provided per workspace for the document well, and a workspace-scoped instance would put the
 * agent's report inside whichever workspace happened to be open rather than in a tab of its own. The
 * injector at the root resolves the root registries, which is what backs standalone tabs.
 *
 * Content lands **unsaved**. The user reviews it in the editor and decides whether to keep it; the
 * agent never writes to disk on its own, and {@link SAVE_DOCUMENT} only reaches the file system
 * through the operating system's own save dialog.
 */
@Service()
export class WorkbenchAgentCapabilities {
  /**
   * Holds the agent runtime the capabilities are registered with.
   */
  private readonly runtime: AiRuntime = inject(AiRuntime);

  /**
   * Holds the global tab registry the capabilities open into.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the root document registry backing standalone code and markdown tabs.
   */
  private readonly documents: Documents = inject(Documents);

  /**
   * Holds the seam that resolves which workspace's document well a file opens into.
   */
  private readonly workspace: ActiveWorkspace = inject(ActiveWorkspace);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds which run opened each agent document, keyed by document id: the owner key of the run (see
   * {@link ownerKey}). What confines saving and revising a document to the agent that wrote it.
   */
  private readonly owners: Map<string, string> = new Map<string, string>();

  /**
   * Registers the capabilities. Deliberately never released — see the class remarks.
   */
  public constructor() {
    this.runtime.registerCapability(
      OPEN_DOCUMENT,
      (input: unknown, scope: AiBridgeScope): OpenDocumentResult => this.openDocument(input, scope),
    );
    this.runtime.registerCapability(
      SAVE_DOCUMENT,
      (input: unknown, scope: AiBridgeScope): Promise<SaveDocumentResult> =>
        this.saveDocument(input, scope),
    );
    this.runtime.registerCapability(
      OPEN_TERMINAL,
      (input: unknown, scope: AiBridgeScope): OpenTerminalResult => this.openTerminal(input, scope),
    );
    this.runtime.registerCapability(
      OPEN_FILE,
      (input: unknown, scope: AiBridgeScope): Promise<OpenFileResult> =>
        this.openFile(input, scope),
    );
    // The workspace surface's own view of its well (#713). Registered here with the other well-based
    // capabilities: they resolve the well the same way, and the surface that offers them is decided in
    // the main process.
    this.runtime.registerCapability(
      LIST_OPEN_DOCUMENTS,
      (_input: unknown, scope: AiBridgeScope): ListOpenDocumentsResult =>
        this.listOpenDocuments(scope),
    );
    this.runtime.registerCapability(
      OPEN_DIFF,
      (input: unknown, scope: AiBridgeScope): Promise<OpenDiffResult> =>
        this.openDiff(input, scope),
    );
    this.runtime.registerCapability(
      READ_SOURCE_CONTROL_STATUS,
      (_input: unknown, scope: AiBridgeScope): SourceControlStatusResult =>
        this.readSourceControlStatus(scope),
    );
    this.runtime.registerCapability(
      PROPOSE_MERGE_RESOLUTION,
      (input: unknown, scope: AiBridgeScope): Promise<MergeProposalResult> =>
        this.proposeMergeResolution(input, scope),
    );
    this.runtime.registerCapability(
      LIST_TERMINALS,
      (_input: unknown, scope: AiBridgeScope): ListTerminalsResult => this.listTerminals(scope),
    );
    // Acting on the tree (#713 phase 4): the Explorer's own operations, reached through the well so
    // the Explorer reflects them, and confined by the main process to the open workspace.
    this.runtime.registerCapability(
      CREATE_FILE,
      (input: unknown, scope: AiBridgeScope): Promise<TreeMutationResult> =>
        this.createFile(input, scope),
    );
    this.runtime.registerCapability(
      CREATE_FOLDER,
      (input: unknown, scope: AiBridgeScope): Promise<TreeMutationResult> =>
        this.createFolder(input, scope),
    );
    this.runtime.registerCapability(
      RENAME_PATH,
      (input: unknown, scope: AiBridgeScope): Promise<TreeMutationResult> =>
        this.renamePath(input, scope),
    );
    this.runtime.registerCapability(
      DELETE_PATH,
      (input: unknown, scope: AiBridgeScope): Promise<TreeMutationResult> =>
        this.deletePath(input, scope),
    );
    this.runtime.registerCapability(
      REVEAL_IN_EXPLORER,
      (input: unknown, scope: AiBridgeScope): Promise<TreeMutationResult> =>
        this.revealInExplorer(input, scope),
    );
    this.log.info('workbench.agent', 'Workbench agent capabilities registered');
  }

  /**
   * Opens a new unsaved document tab and fills it with the agent's content.
   *
   * The document is seeded here rather than left to the view: a code or markdown view calls
   * `Documents.ensure` when it mounts, which happens a render later, and it returns the existing entry
   * when one is already there. Creating the entry first therefore wins the race without depending on
   * it — the view finds the document already populated instead of replacing it with an empty one.
   * @param input The tool input: format, title, content and optional language.
   * @param scope The run the request comes from.
   * @returns Returns the {@link OpenDocumentResult}.
   */
  private openDocument(input: unknown, scope: AiBridgeScope): OpenDocumentResult {
    const args: {
      format?: unknown;
      title?: unknown;
      content?: unknown;
      language?: unknown;
    } = input ?? {};
    const format: string = typeof args.format === 'string' ? args.format : 'markdown';
    if (format !== 'markdown' && format !== 'code') {
      return { ok: false, error: `Unknown document format "${format}"; use markdown or code.` };
    }
    const content: string = typeof args.content === 'string' ? args.content : '';
    const title: string =
      typeof args.title === 'string' && args.title.trim().length > 0
        ? args.title.trim()
        : DEFAULT_TITLE;

    const type: TabType = format === 'markdown' ? 'markdown' : 'code';
    // No resource key: an agent's document is not backed by a file, so nothing should ever dedup
    // against it — two reports asked for in one conversation are two tabs. In the background: the user
    // may be in the middle of something else, and an agent never takes them away from it.
    const tab: Tab = this.tabs.open(type, undefined, BACKGROUND);
    this.documents.ensure(tab.id, title);
    this.documents.setContent(tab.id, content);
    this.documents.setLanguage(tab.id, this.languageFor(format, args.language));
    this.owners.set(tab.id, this.ownerKey(scope));
    this.log.info('workbench.agent', `Agent opened a ${format} document`, tab.id, title);
    return { ok: true, id: tab.id, title };
  }

  /**
   * Decides whether a run may act on a document: only one it opened itself, through
   * {@link OPEN_DOCUMENT}, and only while that document is still open. Never a document the user
   * opened, and never one another agent — another workspace's — opened.
   * @param id The document's id, as {@link OPEN_DOCUMENT} returned it.
   * @param scope The run's bridge scope.
   * @returns Returns null when the run may act on it, or the refusal to report.
   */
  public refuseDocument(id: string, scope: AiBridgeScope): string | null {
    if (this.documents.get(id) === undefined) {
      this.owners.delete(id);
      return `No open document with id "${id}". It may have been closed; open a new one instead.`;
    }
    if (this.owners.get(id) !== this.ownerKey(scope)) {
      this.log.warn('workbench.agent', 'Agent refused a document it did not open', id);
      return `The document "${id}" was not opened by you, so you cannot change it.`;
    }
    return null;
  }

  /**
   * Derives the key a run's documents are owned under.
   * @param scope The run's bridge scope.
   * @returns Returns the key.
   */
  private ownerKey(scope: AiBridgeScope): string {
    return scope.owningTabId ?? '';
  }

  /**
   * Resolves the editor language a new document opens under. Markdown is fixed — the markdown view
   * renders it — while a code document takes whatever the agent named, falling back to plain text so
   * an unrecognised language still opens rather than failing.
   * @param format The document format.
   * @param language The language the agent named, if any.
   * @returns Returns the editor language id.
   */
  private languageFor(format: string, language: unknown): string {
    if (format === 'markdown') {
      return 'markdown';
    }
    if (typeof language !== 'string' || language.trim().length === 0) {
      return 'plaintext';
    }
    return resolveLanguageId(language) ?? 'plaintext';
  }

  /**
   * Offers to save a document the agent opened, through the operating system's save dialog.
   * @param input The tool input: the id of the document to save.
   * @param scope The run the request comes from.
   * @returns Returns the {@link SaveDocumentResult}.
   */
  private async saveDocument(input: unknown, scope: AiBridgeScope): Promise<SaveDocumentResult> {
    const args: { id?: unknown } = input ?? {};
    const id: string = typeof args.id === 'string' ? args.id : '';
    const refusal: string | null = this.refuseDocument(id, scope);
    if (refusal !== null) {
      return { ok: false, error: refusal };
    }
    const saved: boolean = await this.documents.saveAs(id);
    if (!saved) {
      // saveAs reports false both for a dismissed dialog and for a failed write. The dismissal is by
      // far the common case and is not an error the agent should retry, so it is reported as its own
      // outcome rather than as a failure.
      this.log.info('workbench.agent', 'Agent save was declined or failed', id);
      return { ok: false, cancelled: true };
    }
    const path: string | null = this.documents.get(id)?.filePath() ?? null;
    this.log.info('workbench.agent', 'Agent document saved', id, path ?? '');
    return { ok: true, path: path ?? undefined };
  }

  /**
   * Opens an existing workspace file into that workspace's document well, behind what the user is
   * reading.
   *
   * ⛔ Nothing is brought forward — not the workspace's tab, not the document in its well. The user
   * may be working in another tab, or reading another file, and an agent never moves them off it
   * without their say-so; the tool's result tells the agent to say what it opened instead.
   * @param input The tool input: the path to open.
   * @param scope The run the request comes from.
   * @returns Returns the {@link OpenFileResult}.
   */
  private async openFile(input: unknown, scope: AiBridgeScope): Promise<OpenFileResult> {
    const args: { path?: unknown } = input ?? {};
    const requested: string = typeof args.path === 'string' ? args.path.trim() : '';
    if (requested.length === 0) {
      return { ok: false, error: 'No path was given.' };
    }
    const well: WorkspaceWell | null = this.workspace.wellForRun(scope);
    if (well === null) {
      return {
        ok: false,
        error: 'No workspace is open, so there is no document well to open the file into.',
      };
    }
    const path: string = this.absolutePath(requested, well.root);
    const opened: boolean = await well.open(path);
    if (!opened) {
      return {
        ok: false,
        error:
          `"${path}" could not be opened. It may not exist, may lie outside the open workspace, ` +
          'or may be a directory.',
      };
    }
    this.log.info('workbench.agent', 'Agent opened a file in the well', path);
    return { ok: true, path };
  }

  /**
   * Lists the documents open in the active workspace's well (#713).
   * @param scope The run the request comes from.
   * @returns Returns the {@link ListOpenDocumentsResult}.
   */
  private listOpenDocuments(scope: AiBridgeScope): ListOpenDocumentsResult {
    const well: WorkspaceWell | null = this.workspace.wellForRun(scope);
    if (well === null) {
      return { ok: false, error: 'No workspace is open, so there is no document well to list.' };
    }
    const documents: readonly WellDocument[] = well.documents();
    this.log.debug('workbench.agent', `Agent listed ${documents.length} well document(s)`);
    return { ok: true, root: well.root, documents };
  }

  /**
   * Opens a changed file's diff into the active workspace's well, behind what the user is reading
   * (#713). Nothing is brought forward (see {@link openFile}).
   * @param input The tool input: the path whose diff to open.
   * @param scope The run the request comes from.
   * @returns Returns the {@link OpenDiffResult}.
   */
  private async openDiff(input: unknown, scope: AiBridgeScope): Promise<OpenDiffResult> {
    const args: { path?: unknown } = input ?? {};
    const requested: string = typeof args.path === 'string' ? args.path.trim() : '';
    if (requested.length === 0) {
      return { ok: false, error: 'No path was given.' };
    }
    const well: WorkspaceWell | null = this.workspace.wellForRun(scope);
    if (well === null) {
      return {
        ok: false,
        error: 'No workspace is open, so there is no document well to open the diff into.',
      };
    }
    const path: string = this.absolutePath(requested, well.root);
    const refusal: string | null = await well.openDiff(path);
    if (refusal !== null) {
      this.log.debug('workbench.agent', `Agent diff refused: ${refusal}`);
      return { ok: false, error: refusal };
    }
    this.log.info('workbench.agent', 'Agent opened a diff in the well', path);
    return { ok: true, path };
  }

  /**
   * Reads the active workspace's source-control state (#713).
   * @param scope The run the request comes from.
   * @returns Returns the {@link SourceControlStatusResult}.
   */
  private readSourceControlStatus(scope: AiBridgeScope): SourceControlStatusResult {
    const well: WorkspaceWell | null = this.workspace.wellForRun(scope);
    if (well === null) {
      return { ok: false, error: 'No workspace is open, so there is no repository to read.' };
    }
    return { ok: true, status: well.sourceControl() };
  }

  /**
   * Puts an agent's resolution of a conflicted file into that file's merge tool for the user to review
   * (#1531). The run's own workspace or none, as for a tree mutation: a proposal for another
   * workspace's file would land in a merge tool its user is not looking at.
   * @param input The tool input: the path and the resolved content.
   * @param scope The run the request comes from.
   * @returns Returns the {@link MergeProposalResult}.
   */
  private async proposeMergeResolution(
    input: unknown,
    scope: AiBridgeScope,
  ): Promise<MergeProposalResult> {
    const target: { well: WorkspaceWell; path: string } | { error: string } =
      this.resolveTreeTarget(input, scope);
    if ('error' in target) {
      return { ok: false, error: target.error };
    }
    const args: { content?: unknown } = input ?? {};
    if (typeof args.content !== 'string') {
      return { ok: false, error: 'No content was given: pass the whole resolved file.' };
    }
    if (args.content.length > MAX_MERGE_PROPOSAL_LENGTH) {
      return { ok: false, error: 'The resolution is too long for the merge tool.' };
    }
    const refusal: string | null = await target.well.proposeMergeResolution(
      target.path,
      args.content,
    );
    if (refusal !== null) {
      this.log.debug('workbench.agent', `Agent merge proposal refused: ${refusal}`);
      return { ok: false, error: refusal };
    }
    this.log.info('workbench.agent', 'Agent proposed a merge resolution', target.path);
    return { ok: true, path: target.path, conflictsLeft: countConflicts(args.content) };
  }

  /**
   * Resolves the well and the absolute path a tree operation acts on.
   * @param input The tool input.
   * @param scope The run the request comes from.
   * @returns Returns the well and path, or the refusal to report.
   */
  private resolveTreeTarget(
    input: unknown,
    scope: AiBridgeScope,
  ): { readonly well: WorkspaceWell; readonly path: string } | { readonly error: string } {
    const args: { path?: unknown } = input ?? {};
    const requested: string = typeof args.path === 'string' ? args.path.trim() : '';
    if (requested.length === 0) {
      return { error: 'No path was given.' };
    }
    // No fallback: a tree mutation acts on the run's own workspace or on none. Following the user's
    // focus here would let an agent create or delete files in a workspace it does not belong to.
    const well: WorkspaceWell | null = this.workspace.wellForRun(scope, false);
    if (well === null) {
      return { error: 'No workspace is open.' };
    }
    return { well, path: this.absolutePath(requested, well.root) };
  }

  /**
   * Creates a file in the active workspace (#713).
   * @param input The tool input: the path, and optionally the content.
   * @param scope The run the request comes from.
   * @returns Returns the {@link TreeMutationResult}.
   */
  private async createFile(input: unknown, scope: AiBridgeScope): Promise<TreeMutationResult> {
    const target: { well: WorkspaceWell; path: string } | { error: string } =
      this.resolveTreeTarget(input, scope);
    if ('error' in target) {
      return { ok: false, error: target.error };
    }
    const args: { content?: unknown } = input ?? {};
    const content: string | null = typeof args.content === 'string' ? args.content : null;
    const refusal: string | null = await target.well.createFile(target.path, content);
    if (refusal !== null) {
      return { ok: false, error: refusal };
    }
    this.log.info('workbench.agent', 'Agent created a file', target.path);
    return { ok: true, path: target.path };
  }

  /**
   * Creates a folder in the active workspace (#713).
   * @param input The tool input: the path.
   * @param scope The run the request comes from.
   * @returns Returns the {@link TreeMutationResult}.
   */
  private async createFolder(input: unknown, scope: AiBridgeScope): Promise<TreeMutationResult> {
    const target: { well: WorkspaceWell; path: string } | { error: string } =
      this.resolveTreeTarget(input, scope);
    if ('error' in target) {
      return { ok: false, error: target.error };
    }
    const refusal: string | null = await target.well.createFolder(target.path);
    if (refusal !== null) {
      return { ok: false, error: refusal };
    }
    this.log.info('workbench.agent', 'Agent created a folder', target.path);
    return { ok: true, path: target.path };
  }

  /**
   * Renames an entry in the active workspace (#713).
   * @param input The tool input: the path and the new name.
   * @param scope The run the request comes from.
   * @returns Returns the {@link TreeMutationResult}.
   */
  private async renamePath(input: unknown, scope: AiBridgeScope): Promise<TreeMutationResult> {
    const target: { well: WorkspaceWell; path: string } | { error: string } =
      this.resolveTreeTarget(input, scope);
    if ('error' in target) {
      return { ok: false, error: target.error };
    }
    const args: { name?: unknown } = input ?? {};
    const name: string = typeof args.name === 'string' ? args.name.trim() : '';
    if (name.length === 0 || /[\\/]/.test(name)) {
      return { ok: false, error: 'The new name must be a single path segment.' };
    }
    const renamed: { path: string | null; error: string | null } = await target.well.rename(
      target.path,
      name,
    );
    if (renamed.error !== null) {
      return { ok: false, error: renamed.error };
    }
    this.log.info('workbench.agent', 'Agent renamed an entry', target.path, name);
    return { ok: true, path: renamed.path ?? undefined };
  }

  /**
   * Deletes an entry in the active workspace (#713).
   * @param input The tool input: the path.
   * @param scope The run the request comes from.
   * @returns Returns the {@link TreeMutationResult}.
   */
  private async deletePath(input: unknown, scope: AiBridgeScope): Promise<TreeMutationResult> {
    const target: { well: WorkspaceWell; path: string } | { error: string } =
      this.resolveTreeTarget(input, scope);
    if ('error' in target) {
      return { ok: false, error: target.error };
    }
    const deleted: { trashed: boolean; error: string | null } = await target.well.delete(
      target.path,
    );
    if (deleted.error !== null) {
      return { ok: false, error: deleted.error };
    }
    this.log.info('workbench.agent', 'Agent deleted an entry', target.path, deleted.trashed);
    return { ok: true, path: target.path, trashed: deleted.trashed };
  }

  /**
   * Reveals an entry in the active workspace's Explorer (#713).
   * @param input The tool input: the path.
   * @param scope The run the request comes from.
   * @returns Returns the {@link TreeMutationResult}.
   */
  private async revealInExplorer(
    input: unknown,
    scope: AiBridgeScope,
  ): Promise<TreeMutationResult> {
    const target: { well: WorkspaceWell; path: string } | { error: string } =
      this.resolveTreeTarget(input, scope);
    if ('error' in target) {
      return { ok: false, error: target.error };
    }
    const revealed: boolean = await target.well.reveal(target.path);
    if (!revealed) {
      return { ok: false, error: `"${target.path}" is not inside the open workspace.` };
    }
    // Shown in the workspace's own Explorer; the workspace's tab is not brought forward.
    return { ok: true, path: target.path };
  }

  /**
   * Resolves a requested path against the workspace root, so a model that names a file the way the
   * repository does (`src/app/main.ts`) reaches the same file as one that gives a full path.
   * @param requested The requested path, absolute or workspace-relative.
   * @param root The workspace root, or null when the tab has no folder open.
   * @returns Returns the absolute path.
   */
  private absolutePath(requested: string, root: string | null): string {
    const absolute: boolean = requested.startsWith('/') || /^[A-Za-z]:[\\/]/.test(requested);
    if (absolute || root === null) {
      return requested;
    }
    const separator: string = root.includes('\\') && !root.includes('/') ? '\\' : '/';
    return `${root.replace(/[\\/]+$/, '')}${separator}${requested.replace(/^[\\/]+/, '')}`;
  }

  /**
   * Opens a terminal: into the active workspace's dock when the caller asks for one and a workspace
   * is open (#713) — so the conversation and the terminal it drives share a tab — and otherwise as a
   * top-level terminal tab.
   * @param input The tool input: whether the terminal belongs in the workspace.
   * @param scope The run the request comes from.
   * @returns Returns the {@link OpenTerminalResult}.
   */
  private openTerminal(input: unknown, scope: AiBridgeScope): OpenTerminalResult {
    const args: { workspace?: unknown } = input ?? {};
    const well: WorkspaceWell | null =
      args.workspace === true ? this.workspace.wellForRun(scope, false) : null;
    if (well !== null) {
      const terminal: WellTerminal = well.openTerminal();
      this.log.info('workbench.agent', 'Agent opened a workspace terminal', terminal.id);
      return { ok: true, id: terminal.id, where: 'workspace' };
    }
    const tab: Tab = this.tabs.open('terminal', undefined, BACKGROUND);
    this.log.info('workbench.agent', 'Agent opened a terminal', tab.id);
    return { ok: true, id: tab.id, where: 'tab' };
  }

  /**
   * Lists the active workspace's terminals (#713).
   * @param scope The run the request comes from.
   * @returns Returns the {@link ListTerminalsResult}.
   */
  private listTerminals(scope: AiBridgeScope): ListTerminalsResult {
    // No fallback: listing another workspace's terminals is how one workspace's agent came to read
    // what another's was running.
    const well: WorkspaceWell | null = this.workspace.wellForRun(scope, false);
    if (well === null) {
      return { ok: false, error: 'No workspace is open, so there are no workspace terminals.' };
    }
    return { ok: true, terminals: well.terminals() };
  }
}
