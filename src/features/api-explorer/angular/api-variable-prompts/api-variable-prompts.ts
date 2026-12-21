import { Service, Signal, signal, WritableSignal } from '@angular/core';

/**
 * Specifies what a set of questions asks for: the answers to a request's `{{?Question}}` prompts, or
 * secrets this computer doesn't have (#1665).
 */
export type ApiPromptKind = 'prompts' | 'secrets';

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
   * Holds what the open questions ask for.
   */
  private readonly kindSignal: WritableSignal<ApiPromptKind> = signal<ApiPromptKind>('prompts');

  /**
   * Holds how the open questions are answered.
   */
  private answer: ((answers: ReadonlyMap<string, string> | null) => void) | null = null;

  /**
   * Gets the questions being asked, or null while none are.
   */
  public readonly questions: Signal<readonly string[] | null> = this.questionsSignal.asReadonly();

  /**
   * Gets what the open questions ask for, which the dialog explains.
   */
  public readonly kind: Signal<ApiPromptKind> = this.kindSignal.asReadonly();

  /**
   * Asks the user some questions. Questions still open are answered as cancelled first: only one set
   * is shown at a time.
   * @param questions The questions, each asked once.
   * @param kind What they ask for: a request's prompts, kept nowhere, or secrets this computer
   * doesn't have, kept in its keychain.
   * @returns Returns a promise resolving the answers by question, or null when the user cancelled.
   */
  public ask(
    questions: readonly string[],
    kind: ApiPromptKind = 'prompts',
  ): Promise<ReadonlyMap<string, string> | null> {
    this.answer?.(null);
    this.kindSignal.set(kind);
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
