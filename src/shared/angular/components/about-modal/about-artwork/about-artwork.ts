import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { TooltipTrigger } from '@shared/angular/components/tooltip/tooltip-trigger';
import { Icon } from '@shared/angular/icons/icon';
import { Licences } from '@shared/angular/services/licences/licences';
import { Shell } from '@shared/angular/services/shell/shell';

/**
 * The About dialog's Fonts & Artwork section (#1614): the icon fonts, the maths fonts and the
 * background textures Studio ships, each with its licence and the credit line the build recorded for
 * it. Creative Commons Attribution asks that the credit reach the user, not only the source (#1613),
 * and this is where it does.
 *
 * The credits are the authors' own words about their work, and are not translated.
 */
@Component({
  selector: 'app-about-artwork',
  imports: [AppIcon, TooltipTrigger],
  templateUrl: './about-artwork.html',
  styleUrl: './about-artwork.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AboutArtwork {
  /**
   * Holds the third-party list, whose fonts and artwork this shows.
   */
  protected readonly licences: Licences = inject(Licences);

  /**
   * Holds the shell client, which opens an entry's links.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the tooltip of an entry's link to its source.
   */
  protected readonly sourceLabel: string = $localize`:The About dialog's link to a font's or artwork's source:Source`;

  /**
   * Gets the tooltip of an entry's link to its home page.
   */
  protected readonly homepageLabel: string = $localize`:The About dialog's link to a font's or artwork's home page:Home page`;

  /**
   * Opens one of an entry's links in the browser.
   * @param url The link.
   */
  protected open(url: string): void {
    void this.shell.openExternal(url, 'content');
  }
}
