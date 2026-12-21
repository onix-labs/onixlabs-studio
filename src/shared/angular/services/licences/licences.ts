import { computed, inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import { BuildAssets } from '@shared/angular/services/build-assets/build-assets';
import type { LicenceEntry } from './licence-entry';
import type { LicencesStatus } from './licences-status';
import { parseLicenceEntries } from './parse-licence-entries';

/**
 * The file the build writes the third-party list to, beside the renderer.
 */
const LICENCES_FILE: string = 'licences.json';

/**
 * The third-party software Studio ships, with each licence and its text, as the About dialog shows it
 * (#1614).
 *
 * The list is several hundred entries with every text, so it is read only when a section that shows it
 * is first opened, and kept for the rest of the session.
 */
@Service()
export class Licences {
  /**
   * Holds the reader of the build's own files.
   */
  private readonly assets: BuildAssets = inject(BuildAssets);

  /**
   * Holds where the list stands.
   */
  private readonly state: WritableSignal<LicencesStatus> = signal<LicencesStatus>('idle');

  /**
   * Holds the entries once read.
   */
  private readonly list: WritableSignal<readonly LicenceEntry[]> = signal<readonly LicenceEntry[]>(
    [],
  );

  /**
   * Gets where the list stands.
   */
  public readonly status: Signal<LicencesStatus> = this.state.asReadonly();

  /**
   * Gets every entry, components first and then packages by name, as the build lists them.
   */
  public readonly entries: Signal<readonly LicenceEntry[]> = this.list.asReadonly();

  /**
   * Gets the fonts and artwork, whose credits CC BY and the OFL ask to reach the user (#1613).
   */
  public readonly artwork: Signal<readonly LicenceEntry[]> = computed((): readonly LicenceEntry[] =>
    this.list().filter((entry: LicenceEntry): boolean => entry.scopes.includes('artwork')),
  );

  /**
   * Reads the list, once: a second call while it is being read, or after, does nothing.
   * @returns Returns a promise that resolves once the list has been read, or found missing.
   */
  public async load(): Promise<void> {
    if (this.state() !== 'idle') {
      return;
    }
    this.state.set('loading');
    const entries: readonly LicenceEntry[] | undefined = parseLicenceEntries(
      await this.assets.read(LICENCES_FILE),
    );
    this.list.set(entries ?? []);
    this.state.set(entries === undefined ? 'unavailable' : 'ready');
  }
}
