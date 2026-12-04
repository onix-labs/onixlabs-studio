import { Service, Signal, signal, WritableSignal } from '@angular/core';

/**
 * Owns the questions a request's `{{?Question}}` references ask at send time: which are open, and how
 * the answers get back to the send that asked.
 *
 * The answers are handed to that one send and kept nowhere — not in the document, not in the history,
 * not here once the dialog closes — which is the point of a prompt: a one-time code or a password is
 * typed when it is needed and never written down. The view renders the dialog, so a send from the
 * request's tool strip, the ribbon or the agent all ask the same way.
 *
 * Provided by the API Explorer view; it lives as long as the tab.
 */
@Service()
export class ApiVariablePrompts {
  /**
   * Holds the questions being asked, or null while none are.
   */
  private readonly questionsSignal: WritableSignal<readonly string[] | null> = signal<
    readonly string[] | null
  >(null);

  /**
   * Holds how the open questions are answered.
   */
  private answer: ((answers: ReadonlyMap<string, string> | null) => void) | null = null;

  /**
   * Gets the questions being asked, or null while none are.
   */
  public readonly questions: Signal<readonly string[] | null> = this.questionsSignal.asReadonly();

  /**
   * Asks the user some questions. Questions still open are answered as cancelled first: only one set
   * is shown at a time.
   * @param questions The questions, each asked once.
   * @returns Returns a promise resolving the answers by question, or null when the user cancelled.
   */
  public ask(questions: readonly string[]): Promise<ReadonlyMap<string, string> | null> {
    this.answer?.(null);
    this.questionsSignal.set(questions);
    return new Promise<ReadonlyMap<string, string> | null>(
      (resolve: (answers: ReadonlyMap<string, string> | null) => void): void => {
        this.answer = resolve;
      },
    );
  }

  /**
   * Answers the open questions and closes the dialog.
   * @param answers The answers by question, or null to cancel the send.
   */
  public reply(answers: ReadonlyMap<string, string> | null): void {
    const answer: ((answers: ReadonlyMap<string, string> | null) => void) | null = this.answer;
    this.answer = null;
    this.questionsSignal.set(null);
    answer?.(answers);
  }
}
