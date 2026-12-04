import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import type { ApiOAuth2Outcome, ApiOAuth2Status } from '@shared/api/api-auth-types';
import { type ApiTokenTarget, ApiWorkspace } from '../api-workspace/api-workspace';

/**
 * Represents the token row of an OAuth 2.0 auth: what the main process keeps (masked), Get New Token,
 * and Forget Token. The token itself never comes here — only whether one is kept, its last four
 * characters and when it expires.
 */
@Component({
  selector: 'app-api-oauth2-token',
  imports: [Button],
  templateUrl: './api-oauth2-token.html',
  styleUrl: './api-oauth2-token.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiOAuth2Token {
  /**
   * Gets the request or folder whose token this is.
   */
  public readonly target: InputSignal<ApiTokenTarget> = input.required<ApiTokenTarget>();

  /**
   * Holds the workspace the token is got through.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds whether a token is being got.
   */
  protected readonly busy: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds why the last Get New Token got none, or an empty string.
   */
  protected readonly problem: WritableSignal<string> = signal<string>('');

  /**
   * Gets the texts the template shows, marked here because a binding can't be.
   */
  protected readonly text: Readonly<Record<'get' | 'forget' | 'cancel' | 'busy', string>> = {
    get: $localize`:Button that gets a new OAuth 2.0 token:Get New Token`,
    forget: $localize`:Button that forgets the OAuth 2.0 token Studio keeps:Forget Token`,
    cancel: $localize`:Button that stops getting an OAuth 2.0 token:Cancel`,
    busy: $localize`:Shown while an OAuth 2.0 token is being got:Getting a token… If your browser opens, sign in there.`,
  };

  /**
   * Gets what is known of the token.
   */
  protected readonly status: Signal<ApiOAuth2Status | null> = computed((): ApiOAuth2Status | null =>
    this.workspace.tokenStatus(this.target()),
  );

  /**
   * Gets the sentence saying what is kept.
   */
  protected readonly summary: Signal<string> = computed((): string => {
    const status: ApiOAuth2Status | null = this.status();
    if (status === null || status.state === 'none') {
      return $localize`:Shown when no OAuth 2.0 token is kept:No token yet. Sending gets one, or press Get New Token.`;
    }
    if (status.state === 'expired') {
      return status.refreshable
        ? $localize`:Shown when the OAuth 2.0 token kept has expired and can be refreshed:Token ${status.masked}:token: has expired. Sending refreshes it.`
        : $localize`:Shown when the OAuth 2.0 token kept has expired:Token ${status.masked}:token: has expired. Sending gets a new one.`;
    }
    return status.expiresAt === undefined
      ? $localize`:Shown when an OAuth 2.0 token is kept that doesn't say when it expires:Token ${status.masked}:token:, kept until Studio quits.`
      : $localize`:Shown when an OAuth 2.0 token is kept, with the time it expires:Token ${status.masked}:token:, expires at ${new Date(status.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}:time:.`;
  });

  /**
   * Initializes a new instance of the {@link ApiOAuth2Token} class, asking what is kept whenever the
   * target or the document changes — an edit to the auth may name another token.
   */
  public constructor() {
    effect((): void => {
      const target: ApiTokenTarget = this.target();
      this.workspace.requests();
      this.workspace.folders();
      void this.workspace.refreshTokenStatus(target);
    });
  }

  /**
   * Gets a new token.
   * @returns Returns a promise resolving once it is got, or why not is shown.
   */
  protected async getToken(): Promise<void> {
    this.busy.set(true);
    this.problem.set('');
    try {
      const outcome: ApiOAuth2Outcome = await this.workspace.getToken(this.target());
      this.problem.set(outcome.ok ? '' : outcome.message);
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Stops getting a token: the browser's sign-in is no longer waited for.
   */
  protected cancel(): void {
    const target: ApiTokenTarget = this.target();
    this.workspace.cancel('requestId' in target ? target.requestId : target.folderId);
  }

  /**
   * Forgets the token kept.
   * @returns Returns a promise resolving once it is forgotten.
   */
  protected async forget(): Promise<void> {
    this.problem.set('');
    await this.workspace.forgetToken(this.target());
  }
}
