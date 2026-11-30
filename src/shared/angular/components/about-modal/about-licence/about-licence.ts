import { ChangeDetectionStrategy, Component } from '@angular/core';
import { describeLicence, StudioLicence } from '@shared/angular/services/help/studio-licence';
import { STUDIO_LICENCE_TEXT } from '@shared/angular/services/help/studio-licence-text';

/**
 * The About dialog's Licence section (#1614): the licence Studio is released under and who holds its
 * copyright, then the licence's whole text, warranty disclaimer and all.
 *
 * Everything shown is read from the repository's `LICENSE` when the renderer is built, so the dialog
 * follows the file when the licence changes (#1611) rather than repeating it in code. The text is the
 * licence itself, and is not translated.
 */
@Component({
  selector: 'app-about-licence',
  templateUrl: './about-licence.html',
  styleUrl: './about-licence.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AboutLicence {
  /**
   * Gets Studio's licence, as its `LICENSE` states it.
   */
  protected readonly licence: StudioLicence = describeLicence(STUDIO_LICENCE_TEXT);
}
