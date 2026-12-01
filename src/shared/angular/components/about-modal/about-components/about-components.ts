import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { HostVersions } from '@shared/api/host';
import { Button } from '@shared/angular/components/forms/button/button';
import { Shell } from '@shared/angular/services/shell/shell';

/**
 * One runtime the Components section lists.
 */
interface RuntimeComponent {
  /**
   * Gets the runtime's name, which is not translated.
   */
  readonly name: string;

  /**
   * Gets the version running, or null when the runtime does not report one.
   */
  readonly version: string | null;
}

/**
 * The About dialog's Components section (#1614): the runtimes Studio is built on, with the version of
 * each running, and a way to open Chromium's notices, which Electron installs with the application and
 * which credit Chromium, Node.js, V8, FFmpeg and everything they carry.
 */
@Component({
  selector: 'app-about-components',
  imports: [Button],
  templateUrl: './about-components.html',
  styleUrl: './about-components.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AboutComponents {
  /**
   * Holds the shell client, which opens Chromium's notices.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Holds whether opening Chromium's notices found nothing to open.
   */
  private readonly noticesMissing: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets whether opening Chromium's notices found nothing to open, so the section can say so.
   */
  protected readonly missing: Signal<boolean> = this.noticesMissing.asReadonly();

  /**
   * Gets the runtimes, in the order each is carried by the one before: Electron carries Chromium and
   * Node.js, both run on V8, and Chromium carries FFmpeg, which reports no version of its own.
   */
  protected readonly components: readonly RuntimeComponent[] = runtimeComponents(
    window.host?.versions,
  );

  /**
   * Opens Chromium's notices, or says they are not installed with this build.
   */
  protected async openNotices(): Promise<void> {
    this.noticesMissing.set(!(await this.shell.openChromiumNotices()));
  }
}

/**
 * Lists the runtimes beneath Studio with their versions.
 * @param versions The versions the host reports, or undefined outside Electron.
 * @returns Returns the runtimes.
 */
function runtimeComponents(versions: HostVersions | undefined): readonly RuntimeComponent[] {
  const known: (value: string | undefined) => string | null = (
    value: string | undefined,
  ): string | null => (value === undefined || value.length === 0 ? null : value);
  return [
    { name: 'Electron', version: known(versions?.electron) },
    { name: 'Chromium', version: known(versions?.chromium) },
    { name: 'Node.js', version: known(versions?.node) },
    { name: 'V8', version: known(versions?.v8) },
    { name: 'FFmpeg', version: null },
  ];
}
