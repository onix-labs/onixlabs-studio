import { inject, Service } from '@angular/core';
import { PROPOSE_MERGE_RESOLUTION } from '@shared/api/ai-types';
import type { AgentContextRef } from '@shared/api/ai-types';
import type { GitOperationState } from '@shared/api/source-control-channels';
import { Agent } from '@shared/angular/services/agent/agent';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import { DockTabContext } from '@shared/angular/services/dock-layout/dock-tab-context';
import { CodeDocument, Documents } from '@shared/angular/services/documents/documents';
import { Log } from '@shared/angular/services/log/log';
import {
  CONFLICT_CONTEXT,
  ConflictContext,
} from '@shared/angular/services/repository/conflict-context';
import {
  ConflictSides,
  conflictVersions,
  ConflictVersions,
  describeOperation,
} from '@shared/angular/services/repository/conflict-resolution';
import { Repository } from '@shared/angular/services/repository/repository';
import { MergeToolOpener } from './merge-tool-opener';
import { MergeAgentHandoff, MergeTools } from './merge-tools';

/**
 * How long one side of a conflicted file may be before it is left out of the handoff, in characters.
 * A side longer than this is named instead, with the command that reads it: the model can fetch it
 * itself, and a handoff that fills the context window leaves no room to think about the conflicts.
 */
const MAX_SIDE_LENGTH: number = 60_000;

/**
 * Describes everything the handoff to the agent says about one conflicted file (#1531).
 */
export interface MergeAgentRequest {
  /**
   * Gets the file's path relative to the repository root, the way git names it.
   */
  readonly path: string;

  /**
   * Gets the operation that stopped on the conflicts.
   */
  readonly operation: GitOperationState;

  /**
   * Gets the branch checked out, or null when the head is detached.
   */
  readonly currentBranch: string | null;

  /**
   * Gets the names of the two sides.
   */
  readonly sides: ConflictSides;

  /**
   * Gets whether git wrote the user's own work below the divider (a rebase).
   */
  readonly swapped: boolean;

  /**
   * Gets the file as each side would have it, read from its markers.
   */
  readonly versions: ConflictVersions;
}

/**
 * Hands a conflicted file to this view's agent and takes its proposed resolution back into the file's
 * merge tool (#1531).
 *
 * The hand-off goes the way Open in Agent sends an issue (`IssueAgent`): a message into this view's own
 * conversation with the agent panel brought forward. It does not start a new conversation — the
 * conversation may hold the very work that led to the merge, and nothing about resolving a conflict
 * calls for discarding it. The sides go with the message as attached context rather than in its text,
 * so the transcript shows what was asked rather than three copies of the file.
 *
 * The answer comes back through the {@link PROPOSE_MERGE_RESOLUTION} tool, which reaches
 * {@link receive} through the workspace's published well. ⛔ It goes into the file's open document and
 * no further: nothing is saved, staged or marked resolved. Mark Resolved — which still refuses while
 * markers remain — is the user's acceptance.
 *
 * Provided per view, beside {@link Agent}, {@link MergeToolOpener} and the view's
 * {@link CONFLICT_CONTEXT}, and offered to the merge tool and the Commit panel as their
 * `MERGE_AGENT`; deliberately not auto-provided, for the reason `IssueAgent` gives.
 */
@Service({ autoProvided: false })
export class MergeAgent implements MergeAgentHandoff {
  /**
   * Holds this view's agent, which the file is handed to.
   */
  private readonly agent: Agent = inject(Agent);

  /**
   * Holds this view's dock reveal helper, which brings the agent panel forward.
   */
  private readonly dockReveal: DockReveal = inject(DockReveal);

  /**
   * Holds this view's tab identity, which the agent's run is owned by.
   */
  private readonly tabContext: DockTabContext = inject(DockTabContext);

  /**
   * Holds this view's repository, which knows the operation in flight and the repository root.
   */
  private readonly repository: Repository = inject(Repository);

  /**
   * Holds this view's view of the conflicts: the sides' names, which way round git wrote them, and
   * which files are conflicted.
   */
  private readonly conflicts: ConflictContext = inject(CONFLICT_CONTEXT);

  /**
   * Holds this view's merge tool opener, which the proposal is shown in.
   */
  private readonly opener: MergeToolOpener = inject(MergeToolOpener);

  /**
   * Holds the store of what each merge tool shows, where a proposal waits for the user.
   */
  private readonly mergeTools: MergeTools = inject(MergeTools);

  /**
   * Holds this view's documents, one of which is the conflicted file.
   */
  private readonly documents: Documents = inject(Documents);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Hands a conflicted file to the agent: opens its merge tool, where the proposal will arrive, and
   * asks the agent to resolve it.
   * @param path The file's absolute path.
   * @returns Returns true once the agent has been asked; false when the file is not conflicted, could
   * not be opened in the merge tool, or the conversation is in chat mode.
   */
  public async resolve(path: string): Promise<boolean> {
    if (!this.conflicts.isConflicted(path)) {
      this.log.warn('MergeAgent', `'${path}' is not conflicted; nothing to hand over`);
      return false;
    }
    if (this.agent.mode() === 'chat') {
      // ⛔ A chat turn is offered nothing that changes anything, the proposal tool included, so asking
      // would end in an agent unable to answer. The mode is the user's to change, not this click's.
      this.agent.note(
        $localize`:Notice in the agent transcript when Resolve with Agent is used in chat mode:Switch to Agent mode to have the agent resolve a conflict`,
        $localize`:Detail of the notice shown when Resolve with Agent is used in chat mode:In chat mode the agent can read the conflict but cannot put a resolution into the merge tool.`,
      );
      this.dockReveal.reveal('agent');
      return false;
    }
    // Opened first, so the user is looking at where the proposal will land, and so the file's text —
    // with any edits not yet saved — is what the agent is shown.
    if (!(await this.opener.open(path))) {
      return false;
    }
    const document: CodeDocument | undefined = this.documentFor(path);
    if (document === undefined) {
      return false;
    }
    const request: MergeAgentRequest = {
      path: this.relativePath(path),
      operation: this.repository.operation(),
      currentBranch: this.repository.currentBranch()?.name ?? null,
      sides: this.conflicts.conflictSides(),
      swapped: this.conflicts.conflictMarkersSwapped(),
      versions: conflictVersions(document.content(), this.conflicts.conflictMarkersSwapped()),
    };
    for (const reference of mergeAgentContext(request)) {
      this.agent.attachContext(reference);
    }
    this.log.info('MergeAgent', `Handing '${request.path}' to the agent`);
    const owner: string = this.tabContext.tabId();
    this.agent.send(mergeAgentPrompt(request), owner.length === 0 ? undefined : owner, 'workspace');
    this.dockReveal.reveal('agent');
    return true;
  }

  /**
   * Takes the agent's proposed resolution of a file into its merge tool: the file's open document,
   * where the user reviews it. Nothing is saved, staged or marked resolved.
   * @param path The file's absolute path.
   * @param content The whole file as the agent would have it.
   * @returns Returns null when the proposal is in the merge tool, or the reason it is not.
   */
  public async receive(path: string, content: string): Promise<string | null> {
    if (!this.conflicts.isConflicted(path)) {
      return (
        `"${path}" is not a conflicted file. Only a file the repository reports as conflicted can ` +
        'have a resolution proposed for it.'
      );
    }
    if (!(await this.opener.open(path))) {
      return `"${path}" could not be opened in the merge tool.`;
    }
    const document: CodeDocument | undefined = this.documentFor(path);
    if (document === undefined) {
      return `"${path}" could not be opened in the merge tool.`;
    }
    if (document.readOnly()) {
      return `"${path}" is open read-only, so no resolution can be put into it.`;
    }
    this.mergeTools.recordProposal(path, document.content(), content);
    this.documents.setContent(document.id, content);
    this.log.info('MergeAgent', `The agent's resolution of '${path}' is in the merge tool`);
    return null;
  }

  /**
   * Finds a file's open document.
   * @param path The file's absolute path.
   * @returns Returns the document, or undefined when the file is not open.
   */
  private documentFor(path: string): CodeDocument | undefined {
    const id: string | undefined = this.documents.findIdByPath(path);
    return id === undefined ? undefined : this.documents.get(id);
  }

  /**
   * Names a file the way git does: relative to the repository root, with forward slashes.
   * @param path The file's absolute path.
   * @returns Returns the relative path, or the absolute path when it is outside the repository.
   */
  private relativePath(path: string): string {
    const root: string | undefined = this.repository.info()?.root.replace(/[\\/]+$/, '');
    if (root === undefined || !(path.startsWith(`${root}/`) || path.startsWith(`${root}\\`))) {
      return path;
    }
    return path.slice(root.length + 1).replace(/\\/g, '/');
  }
}

/**
 * Builds the message that hands a conflicted file to the agent (#1531): what stopped and where, which
 * side is whose, where git keeps each whole version, and what to do with the answer.
 *
 * The closing instruction carries the ruling: the resolution goes through
 * {@link PROPOSE_MERGE_RESOLUTION} into the merge tool, and the agent neither writes the file, stages it
 * nor marks it resolved — the user does, once they have reviewed it.
 * @param request What the handoff says about the file.
 * @returns Returns the message.
 */
export function mergeAgentPrompt(request: MergeAgentRequest): string {
  const operation: string = describeOperation(request.operation, request.currentBranch);
  const yours: string = request.sides.yours ?? 'the branch checked out';
  const theirs: string = request.sides.theirs ?? 'the other side';
  const count: number = request.versions.regions.length;
  const conflicts: string = count === 1 ? '1 conflict' : `${count} conflicts`;
  // git's own words are `ours` and `theirs`, which a rebase swaps: spelling out which index stage is the
  // user's saves the model reading `:2:` as the user's work when it is the branch being replayed onto.
  const ourStage: number = request.swapped ? 3 : 2;
  const theirStage: number = request.swapped ? 2 : 3;
  return [
    `Resolve the merge conflicts in ${request.path} (${conflicts}).`,
    '',
    `${operation.length === 0 ? 'Git' : `${operation}: git`} stopped on this file. "Yours" is ${yours}, my own work; "theirs" is ${theirs}.`,
    `In the file, yours is written ${request.swapped ? 'below' : 'above'} each \`=======\` divider. ` +
      `The whole versions are in git's index: \`git show :1:${request.path}\` is the common ancestor, ` +
      `\`:${ourStage}:\` is yours and \`:${theirStage}:\` is theirs.`,
    'The sides, as the merge tool shows them, are attached where they are short enough to send. ' +
      'Read the surrounding history with your own tools where it helps (the log and diffs of ' +
      'both branches, blame).',
    '',
    `When you have decided, call \`${PROPOSE_MERGE_RESOLUTION}\` with the whole file, every conflict ` +
      'settled and no conflict markers left. Do not edit the file on disk, stage it or mark it ' +
      'resolved: your proposal goes into the merge tool, where I will review it and accept it myself. ' +
      'Then tell me in a sentence or two what you chose for each conflict, and why.',
  ].join('\n');
}

/**
 * Builds the context attached with the handoff: the file as each side would have it, labelled by role
 * and branch. A side too long to send is left out; the message already says how to read it.
 * @param request What the handoff says about the file.
 * @returns Returns the references to attach, yours first.
 */
export function mergeAgentContext(request: MergeAgentRequest): readonly AgentContextRef[] {
  const label: (role: string, name: string | null) => string = (
    role: string,
    name: string | null,
  ): string => `${request.path} — ${role}${name === null ? '' : ` (${name})`}`;
  const sides: { readonly path: string; readonly content: string | null }[] = [
    { path: label('yours', request.sides.yours), content: request.versions.yours },
    { path: label('theirs', request.sides.theirs), content: request.versions.theirs },
    { path: label('common ancestor', null), content: request.versions.base },
  ];
  return sides
    .filter(
      (side: { readonly content: string | null }): boolean =>
        side.content !== null && side.content.length <= MAX_SIDE_LENGTH,
    )
    .map((side: { readonly path: string; readonly content: string | null }): AgentContextRef => ({
      path: side.path,
      kind: 'selection',
      content: side.content ?? '',
    }));
}
