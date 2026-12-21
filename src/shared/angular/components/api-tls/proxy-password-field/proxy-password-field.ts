import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import type { ApiPassphraseStatus } from '@shared/api/api-client-channels';
import { Button } from '@shared/angular/components/forms/button/button';
import { PasswordField } from '@shared/angular/components/forms/password-field/password-field';
import { ApiCertificates } from '@shared/angular/services/api-certificates/api-certificates';

/**
 * Names the texts the field shows.
 */
type FieldText = 'password' | 'save' | 'forget';

/**
 * Takes a proxy's password for the API Explorer (#1674) and hands it straight to the main process,
 * which keeps it in the system's secure storage under the proxy and username it signs in with. It is
 * never shown again, and never goes into Settings or a collection file. Used by Settings › API
 * Explorer › Proxy and by a collection's proxy dialog.
 */
@Component({
  selector: 'app-proxy-password-field',
  imports: [Button, PasswordField],
  templateUrl: './proxy-password-field.html',
  styleUrl: './proxy-password-field.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProxyPasswordField {
  /**
   * Gets the proxy and username the password is for, from `proxyCredentialKey`, or null while the
   * proxy has no usable address or no username.
   */
  public readonly proxyKey: InputSignal<string | null> = input.required<string | null>();

  /**
   * Holds the passwords the main process keeps.
   */
  private readonly secrets: ApiCertificates = inject(ApiCertificates);

  /**
   * Holds what the main process keeps of the password.
   */
  protected readonly status: WritableSignal<ApiPassphraseStatus> = signal<ApiPassphraseStatus>({
    persistent: true,
    kept: [],
  });

  /**
   * Holds the password being typed.
   */
  protected readonly draft: WritableSignal<string> = signal<string>('');

  /**
   * Gets whether a password is kept for the proxy and username.
   */
  protected readonly kept: Signal<boolean> = computed((): boolean => {
    const key: string | null = this.proxyKey();
    return key !== null && this.status().kept.includes(key);
  });

  /**
   * Gets the texts the template shows, marked for translation here because a binding can't be.
   */
  protected readonly text: Readonly<Record<FieldText, string>> = {
    password: $localize`:Placeholder of the field a proxy's password is typed in:Proxy password`,
    save: $localize`:Button that keeps a typed proxy password:Save Password`,
    forget: $localize`:Button that forgets a kept proxy password:Forget Password`,
  };

  /**
   * Asks the main process whether it keeps a password whenever the proxy or username changes.
   */
  public constructor() {
    effect((): void => {
      void this.refresh(this.proxyKey());
    });
  }

  /**
   * Hands the typed password to the main process to keep, and clears the field.
   * @returns Returns a promise resolving once kept.
   */
  protected async save(): Promise<void> {
    const key: string | null = this.proxyKey();
    const password: string = this.draft();
    if (key === null || password === '') {
      return;
    }
    this.draft.set('');
    await this.secrets.setProxyPassword(key, password);
    await this.refresh(key);
  }

  /**
   * Has the main process forget the password.
   * @returns Returns a promise resolving once forgotten.
   */
  protected async forget(): Promise<void> {
    const key: string | null = this.proxyKey();
    if (key === null) {
      return;
    }
    await this.secrets.forgetProxyPassword(key);
    await this.refresh(key);
  }

  /**
   * Asks the main process whether it keeps the password.
   * @param key The proxy and username, or null.
   * @returns Returns a promise resolving once known.
   */
  private async refresh(key: string | null): Promise<void> {
    this.status.set(await this.secrets.proxyPasswordStatus(key === null ? [] : [key]));
  }
}
