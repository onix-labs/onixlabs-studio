import { ChangeDetectionStrategy, Component, computed, inject, Signal } from '@angular/core';
import { proxyCredentialKeyFor } from '@shared/api/api-proxy';
import { ProxyPasswordField } from '@shared/angular/components/api-tls/proxy-password-field/proxy-password-field';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { Settings } from '@shared/angular/services/settings/settings';

/**
 * Represents the Proxy Password row of Settings › API Explorer › Proxy (#1674): the password of the
 * Custom proxy's username, handed to the main process to keep in the system's secure storage rather
 * than stored as a setting.
 */
@Component({
  selector: 'app-api-proxy-password',
  imports: [ProxyPasswordField, SettingRow],
  templateUrl: './api-proxy-password.html',
  styleUrls: ['../section.scss', './api-proxy-password.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiProxyPassword {
  /**
   * Holds the settings the proxy is read from.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Gets the texts the row shows.
   */
  protected readonly text: Readonly<Record<'title' | 'description', string>> = {
    title: $localize`:Setting title, the password of the API Explorer's proxy:Proxy Password`,
    description: $localize`:Setting description:The password for the proxy's username. Studio keeps it in the system's secure storage, never in Settings, and sends it only to this proxy.`,
  };

  /**
   * Gets whether the row is shown: only for a Custom proxy, as the other proxy settings are.
   */
  protected readonly shown: Signal<boolean> = computed(
    (): boolean => this.settings.value('apiExplorer.proxyMode')() === 'custom',
  );

  /**
   * Gets the proxy and username the password is for, or null while either is missing.
   */
  protected readonly proxyKey: Signal<string | null> = computed((): string | null =>
    proxyCredentialKeyFor(
      this.settings.value('apiExplorer.proxyAddress')(),
      this.settings.value('apiExplorer.proxyUsername')(),
    ),
  );
}
