import { Service, Signal, signal, WritableSignal } from '@angular/core';

/**
 * A passphrase being asked for.
 */
export interface PassphraseQuestion {
  /**
   * Gets the key or PFX file it unlocks.
   */
  readonly path: string;

  /**
   * Gets whether one was tried and was wrong.
   */
  readonly wrong: boolean;
}

/**
 * Owns the API Explorer's TLS dialogs (#1674): which collection's TLS is being edited, and the
 * question that asks for a key's passphrase when a send finds it locked.
 *
 * The view renders both, so the tree's menu, a send from the ribbon and a send the agent asked for all
 * raise the same ones. Provided by the API Explorer view; it lives as long as the tab.
 */
@Service()
export class ApiTls {
  /**
   * Holds the identifier of the collection whose TLS is being edited, or null.
   */
  private readonly editingSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the passphrase being asked for, or null.
   */
  private readonly questionSignal: WritableSignal<PassphraseQuestion | null> =
    signal<PassphraseQuestion | null>(null);

  /**
   * Holds how the open question is answered.
   */
  private answer: ((passphrase: string | null) => void) | null = null;

  /**
   * Gets the identifier of the collection whose TLS is being edited, or null.
   */
  public readonly editing: Signal<string | null> = this.editingSignal.asReadonly();

  /**
   * Gets the passphrase being asked for, or null.
   */
  public readonly question: Signal<PassphraseQuestion | null> = this.questionSignal.asReadonly();

  /**
   * Opens a collection's TLS dialog.
   * @param collectionId The collection.
   */
  public edit(collectionId: string): void {
    this.editingSignal.set(collectionId);
  }

  /**
   * Closes the collection's TLS dialog.
   */
  public closeEditor(): void {
    this.editingSignal.set(null);
  }

  /**
   * Asks for a key's passphrase. A question still open is answered as cancelled first: only one is
   * shown at a time.
   * @param path The key or PFX file.
   * @param wrong Whether one was tried and was wrong.
   * @returns Returns a promise resolving the passphrase, or null when the user cancelled.
   */
  public ask(path: string, wrong: boolean): Promise<string | null> {
    this.answer?.(null);
    this.questionSignal.set({ path, wrong });
    return new Promise<string | null>((resolve: (passphrase: string | null) => void): void => {
      this.answer = resolve;
    });
  }

  /**
   * Answers the open question.
   * @param passphrase The passphrase, or null to cancel.
   */
  public reply(passphrase: string | null): void {
    const answer: ((passphrase: string | null) => void) | null = this.answer;
    this.answer = null;
    this.questionSignal.set(null);
    answer?.(passphrase);
  }
}
