import { InjectionToken, Service, Signal, signal, WritableSignal } from '@angular/core';

/**
 * Asks an open merge tool to bring one of its conflicts into view: the Compare on a conflict's row in
 * the code editor, or the merge tool being opened on a particular conflict.
 */
export interface MergeToolReveal {
  /**
   * Gets the merge tool's panel identifier.
   */
  readonly panelId: string;

  /**
   * Gets the conflict's position in the file, counting from 0.
   */
  readonly index: number;

  /**
   * Gets a number that differs for every request, so asking for the same conflict twice is still
   * heard.
   */
  readonly sequence: number;
}

/**
 * Hands a conflicted file to the workspace's agent (#1531). A seam, so the merge tool and the Commit
 * panel can offer Resolve with Agent without importing the service behind it, which itself opens the
 * merge tool.
 */
export interface MergeAgentHandoff {
  /**
   * Hands a conflicted file to the agent, opening its merge tool where the proposal will arrive.
   * @param path The file's absolute path.
   * @returns Returns true once the agent has been asked.
   */
  resolve(path: string): Promise<boolean>;
}

/**
 * Provides the view's {@link MergeAgentHandoff}. Optional: a view without an agent offers no hand-off.
 */
export const MERGE_AGENT: InjectionToken<MergeAgentHandoff> = new InjectionToken<MergeAgentHandoff>(
  'MERGE_AGENT',
);

/**
 * An agent's resolution of a conflicted file, waiting in the file's merge tool for the user (#1531).
 */
export interface MergeProposal {
  /**
   * Gets the identifier of the document the proposal was put into. A proposal belongs to that
   * document: once it is closed, the file reopened is a different document and the proposal is gone.
   */
  readonly documentId: string;

  /**
   * Gets the file's text as it stood before the agent's first proposal into this document — the user's
   * own text, which Discard puts back.
   */
  readonly previous: string;

  /**
   * Gets the text the agent proposed most recently.
   */
  readonly proposed: string;

  /**
   * Gets the file's text on disk when the proposal arrived. Once that changes — the user saved, or the
   * file was reloaded from disk — the proposal is no longer what the note says it is.
   */
  readonly saved: string;
}

/**
 * Holds what each open merge tool shows (#1321): which file, by its panel, and the latest request to
 * bring a conflict into view.
 *
 * Kept apart from the opener, which names the panel's component, so the panel can read it without the
 * two importing each other — the same split as the diffs' store and their opener.
 */
@Service()
export class MergeTools {
  /**
   * Holds each merge tool's file, by its panel identifier.
   */
  private readonly paths: WritableSignal<ReadonlyMap<string, string>> = signal<
    ReadonlyMap<string, string>
  >(new Map<string, string>());

  /**
   * Holds the latest request to bring a conflict into view, or null before any.
   */
  private readonly revealSignal: WritableSignal<MergeToolReveal | null> =
    signal<MergeToolReveal | null>(null);

  /**
   * Holds the agent's proposals waiting for the user, by the file's absolute path (#1531).
   */
  private readonly proposals: WritableSignal<ReadonlyMap<string, MergeProposal>> = signal<
    ReadonlyMap<string, MergeProposal>
  >(new Map<string, MergeProposal>());

  /**
   * Holds the number the next reveal request is given.
   */
  private nextSequence: number = 0;

  /**
   * Gets the latest request to bring a conflict into view.
   */
  public readonly reveal: Signal<MergeToolReveal | null> = this.revealSignal.asReadonly();

  /**
   * Gets the panel identifier of the merge tool for a file.
   * @param path The file's absolute path.
   * @returns Returns the identifier.
   */
  public idForPath(path: string): string {
    return `merge-tool:${path}`;
  }

  /**
   * Records which file a merge tool shows.
   * @param panelId The merge tool's panel identifier.
   * @param path The file's absolute path.
   */
  public put(panelId: string, path: string): void {
    if (this.paths().get(panelId) === path) {
      return;
    }
    this.paths.set(new Map<string, string>(this.paths()).set(panelId, path));
  }

  /**
   * Gets the file a merge tool shows. Reads a signal, so a computed that calls it follows it.
   * @param panelId The merge tool's panel identifier.
   * @returns Returns the file's absolute path, or null for a panel that is not a merge tool.
   */
  public pathOf(panelId: string): string | null {
    return this.paths().get(panelId) ?? null;
  }

  /**
   * Asks a merge tool to bring one of its conflicts into view.
   * @param panelId The merge tool's panel identifier.
   * @param index The conflict's position in the file, counting from 0.
   */
  public requestReveal(panelId: string, index: number): void {
    this.nextSequence += 1;
    this.revealSignal.set({ panelId, index, sequence: this.nextSequence });
  }

  /**
   * Records an agent's proposal for a file (#1531), replacing any earlier one. The caller carries the
   * first proposal's {@link MergeProposal.previous} forward, so Discard puts back the user's own text.
   * @param path The file's absolute path.
   * @param proposal The proposal.
   */
  public recordProposal(path: string, proposal: MergeProposal): void {
    this.proposals.set(new Map<string, MergeProposal>(this.proposals()).set(path, proposal));
  }

  /**
   * Gets every proposal waiting, by the file's absolute path. Reads a signal.
   * @returns Returns the proposals.
   */
  public allProposals(): ReadonlyMap<string, MergeProposal> {
    return this.proposals();
  }

  /**
   * Gets the proposal waiting for a file. Reads a signal, so a computed that calls it follows it.
   * @param path The file's absolute path.
   * @returns Returns the proposal, or null when none is waiting.
   */
  public proposalFor(path: string): MergeProposal | null {
    return this.proposals().get(path) ?? null;
  }

  /**
   * Forgets the proposal for a file: once the user has accepted it with Mark Resolved, or discarded it.
   * @param path The file's absolute path.
   */
  public clearProposal(path: string): void {
    if (!this.proposals().has(path)) {
      return;
    }
    const next: Map<string, MergeProposal> = new Map<string, MergeProposal>(this.proposals());
    next.delete(path);
    this.proposals.set(next);
  }
}
