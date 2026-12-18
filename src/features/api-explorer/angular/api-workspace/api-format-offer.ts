import { inject, Service, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';

/**
 * The most documents remembered as offered; the oldest are dropped first.
 */
const MAX_OFFERED: number = 500;

/**
 * Offers, once per document, to save a document kept in one `*.api.json` file as an OpenCollection
 * folder instead (#1675): on the first save to the file, a notice with a button, never a question in
 * the way. Taken up, it is Save As, which writes the folder beside the file and leaves the file as it
 * was; until then the document goes on saving to its file, so nothing in a repository changes
 * unasked and a teammate on an older build can still open it.
 *
 * It also says what became of a conversion, and why a save to a folder didn't happen when the folder
 * holds files that aren't the collection's.
 *
 * Provided by the API Explorer view, one per tab.
 */
@Service()
export class ApiFormatOffer {
  /**
   * Holds the notifications the offer is made through.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the documents offered already, by id, across launches.
   */
  private readonly offered: WritableSignal<readonly string[]> = inject(
    RememberedState,
  ).acrossLaunches<readonly string[]>('apiExplorer.folderFormatOffered', []);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Makes the offer for a document just saved to a `*.api.json` file, unless it was made before.
   * @param documentId The document's own identifier.
   * @param accept Saves the document as a folder when the user takes the offer up.
   */
  public offer(documentId: string, accept: () => void): void {
    if (this.offered().includes(documentId)) {
      return;
    }
    this.offered.set([...this.offered(), documentId].slice(-MAX_OFFERED));
    this.log.info('api-explorer.format', 'Offered to save the document as a folder');
    this.notifications.notify({
      severity: 'info',
      sticky: true,
      title: $localize`:Notice when an API document saved in one file is opened:This file holds the whole collection`,
      detail: $localize`:Detail of the notice offering to save an API document as a folder with a file for each request:Save it as a folder with a file for each request, so changes are easier to review and merge. This file stays as it is.`,
      actions: [
        {
          label: $localize`:Button that saves an API document as a folder with a file for each request:Save as Folder…`,
          run: accept,
        },
      ],
    });
  }

  /**
   * Says a document from a file was saved as a folder, and that the file was left alone.
   * @param fileName The name of the file it came from.
   */
  public converted(fileName: string): void {
    this.notifications.notify({
      severity: 'info',
      title: $localize`:Notice after an API document from one file is saved as a folder:Saved as a folder`,
      detail: $localize`:Detail of the notice after an API document is saved as a folder; the placeholder is the old file's name:${fileName}:fileName: wasn’t changed or removed. You can delete it once you no longer need it.`,
    });
  }

  /**
   * Says a save to a folder didn't happen because the folder holds files that aren't the
   * collection's, naming the one in the way when there is one.
   * @param file The path, within the folder, of the file in the way, or undefined when the folder
   * as a whole was refused.
   */
  public occupied(file?: string): void {
    this.notifications.notify({
      severity: 'warning',
      title: $localize`:Notice when an API collection can't be saved to the folder chosen:Couldn’t save to that folder`,
      detail:
        file === undefined
          ? $localize`:Detail of the notice when an API collection can't be saved to a folder that holds other files:The folder already has other files in it. Choose an empty folder, or a new one.`
          : $localize`:Detail of the notice when an API collection can't be saved because a file that isn't the collection's has the name one of its files needs; the placeholder is that file's path in the folder:${file}:file: is in the way: it isn’t one of this collection’s files, so it wasn’t written over. Move or rename it, or rename the request.`,
    });
  }
}
