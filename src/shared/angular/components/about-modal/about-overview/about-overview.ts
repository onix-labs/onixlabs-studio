import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { AboutFacts, Help } from '@shared/angular/services/help/help';
import { interfaceLocale } from '@shared/angular/services/locale/interface-locale';

/**
 * How much of a commit's hash is shown, as `git log --oneline` shows it.
 */
const SHORT_COMMIT_LENGTH: number = 8;

/**
 * The About dialog's first section (#1614): the application's name and logo, the build's version,
 * date and commit, the contracts it implements and the platform it runs on, with a Copy button that
 * puts them all, runtimes included, on the clipboard for a bug report.
 */
@Component({
  selector: 'app-about-overview',
  imports: [Button],
  templateUrl: './about-overview.html',
  styleUrl: './about-overview.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AboutOverview {
  /**
   * Holds the help service, which holds the facts.
   */
  private readonly help: Help = inject(Help);

  /**
   * Holds whether the last copy succeeded, so the button can say so.
   */
  private readonly copiedRecently: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets the Copy button's label.
   */
  protected readonly copyLabel: string = $localize`:The About dialog's button that copies the versions:Copy`;

  /**
   * Gets the Copy button's label once the copy has succeeded.
   */
  protected readonly copiedLabel: string = $localize`:The About dialog's Copy button, once it has copied:Copied`;

  /**
   * Gets whether the facts were just copied.
   */
  protected readonly copied: Signal<boolean> = this.copiedRecently.asReadonly();

  /**
   * Gets the facts to show, re-read whenever the dialog opens so a revision that arrived late is not
   * missed.
   */
  protected readonly facts: Signal<AboutFacts> = computed((): AboutFacts => {
    this.help.aboutOpen();
    return this.help.facts();
  });

  /**
   * Gets the catalogue revision for display, standing in a dash when it is unknown.
   */
  protected readonly revision: Signal<string> = computed((): string => {
    const revision: number | null = this.facts().catalogueRevision;
    return revision === null ? '—' : `${revision}`;
  });

  /**
   * Gets when the build ran, in the interface's language, or null for a development build.
   */
  protected readonly buildDate: Signal<string | null> = computed((): string | null => {
    const date: string | null = this.facts().buildDate;
    return date === null
      ? null
      : new Intl.DateTimeFormat(interfaceLocale(), {
          dateStyle: 'long',
          timeStyle: 'short',
        }).format(new Date(date));
  });

  /**
   * Gets the commit built, shortened, or null when the build could not say.
   */
  protected readonly commit: Signal<string | null> = computed((): string | null => {
    const commit: string | null = this.facts().commit;
    return commit === null ? null : commit.slice(0, SHORT_COMMIT_LENGTH);
  });

  /**
   * Copies the version summary to the clipboard, reporting the outcome on the button.
   */
  protected async copy(): Promise<void> {
    this.copiedRecently.set(await this.help.copySummary());
  }
}
