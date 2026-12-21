import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { CategoryItem, CategoryList } from '@shared/angular/components/category-list/category-list';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Icon } from '@shared/angular/icons/icon';
import { Help } from '@shared/angular/services/help/help';
import { Licences } from '@shared/angular/services/licences/licences';
import { AboutArtwork } from './about-artwork/about-artwork';
import { AboutComponents } from './about-components/about-components';
import { AboutLicence } from './about-licence/about-licence';
import { AboutOverview } from './about-overview/about-overview';
import { AboutPlugins } from './about-plugins/about-plugins';
import { AboutSection, isAboutSection } from './about-section';
import { AboutThirdParty } from './about-third-party/about-third-party';

/**
 * The sections that show the third-party list, which is read the first time one of them is shown.
 */
const READS_LICENCES: ReadonlySet<AboutSection> = new Set<AboutSection>([
  AboutSection.ThirdParty,
  AboutSection.Artwork,
]);

/**
 * What the running build is and what it is made of (#1614): Studio's version and build, its licence,
 * the runtimes beneath it, the third-party software, fonts and artwork it ships, and the plugins
 * installed, each under its own terms. The first section has a Copy button, because the first place
 * these facts are needed is a bug report.
 *
 * Laid out as the setup wizard is, a list of sections beside a pane, but the list is the Plugin
 * Manager's {@link CategoryList}: every section can be visited in any order, which a wizard's rail does
 * not allow.
 *
 * Mounted once at the application root and driven by {@link Help}, since the entry that opens it lives
 * in the native menu and can only call back into the renderer.
 */
@Component({
  selector: 'app-about-modal',
  imports: [
    Modal,
    ModalContent,
    CategoryList,
    AboutOverview,
    AboutLicence,
    AboutComponents,
    AboutThirdParty,
    AboutArtwork,
    AboutPlugins,
  ],
  templateUrl: './about-modal.html',
  styleUrl: './about-modal.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AboutModal {
  /**
   * Holds the help service that owns the dialog's state and its facts.
   */
  protected readonly help: Help = inject(Help);

  /**
   * Holds the third-party list, read when a section that shows it is first opened.
   */
  private readonly licences: Licences = inject(Licences);

  /**
   * Gets the section names, exposed for the template.
   */
  protected readonly AboutSection: typeof AboutSection = AboutSection;

  /**
   * Holds the section shown.
   */
  private readonly current: WritableSignal<AboutSection> = signal<AboutSection>(
    AboutSection.Overview,
  );

  /**
   * Gets the section shown.
   */
  protected readonly section: Signal<AboutSection> = this.current.asReadonly();

  /**
   * Gets the list of sections.
   */
  protected readonly sections: readonly CategoryItem[] = [
    {
      id: AboutSection.Overview,
      label: $localize`:About dialog section:About`,
      icon: Icon.ABOUT_OVERVIEW,
    },
    {
      id: AboutSection.Licence,
      label: $localize`:About dialog section:Licence`,
      icon: Icon.ABOUT_LICENCE,
    },
    {
      id: AboutSection.Components,
      label: $localize`:About dialog section:Components`,
      icon: Icon.ABOUT_COMPONENTS,
    },
    {
      id: AboutSection.ThirdParty,
      label: $localize`:About dialog section:Third-Party Software`,
      icon: Icon.ABOUT_THIRD_PARTY,
    },
    {
      id: AboutSection.Artwork,
      label: $localize`:About dialog section:Fonts & Artwork`,
      icon: Icon.ABOUT_ARTWORK,
    },
    {
      id: AboutSection.Plugins,
      label: $localize`:About dialog section:Plugins`,
      icon: Icon.ABOUT_PLUGINS,
    },
  ];

  /**
   * Gets the heading of the section shown, which is its name in the list.
   */
  protected readonly heading: Signal<string> = computed(
    (): string =>
      this.sections.find((item: CategoryItem): boolean => item.id === `${this.current()}`)?.label ??
      '',
  );

  /**
   * Shows a section, reading the third-party list first if it is the first to need it.
   * @param id The section's identifier, as the list reports it.
   */
  protected select(id: string): void {
    if (!isAboutSection(id)) {
      return;
    }
    this.current.set(id);
    if (READS_LICENCES.has(id)) {
      void this.licences.load();
    }
  }

  /**
   * Closes the dialog, so it opens on its first section next time.
   */
  protected close(): void {
    this.current.set(AboutSection.Overview);
    this.help.hideAbout();
  }
}
