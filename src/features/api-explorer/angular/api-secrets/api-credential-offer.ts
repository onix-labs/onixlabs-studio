import { inject, Service, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import type { ApiDocument } from '@shared/api/api-client-types';
import { ApiCredential, credentialCandidates } from './credential-candidates';

/**
 * The most documents remembered as offered; the oldest are dropped first.
 */
const MAX_OFFERED: number = 500;

/**
 * Offers, once per document, to move the values in it that look like credentials into secrets
 * (#1665): on the first save that finds any, a notice with a button, which never stands in the way of
 * the save itself. A document is offered once whether or not the user takes it up, and remembered by
 * its own id, so a moved or renamed file isn't offered again.
 *
 * Provided by the API Explorer view, one per tab.
 */
@Service()
export class ApiCredentialOffer {
  /**
   * Holds the notifications the offer is made through.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the documents offered already, by id, across launches.
   */
  private readonly offered: WritableSignal<readonly string[]> = inject(
    RememberedState,
  ).acrossLaunches<readonly string[]>('apiExplorer.secretsOffered', []);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Makes the offer for a document just saved, unless it was made before or the document holds
   * nothing that looks like a credential.
   * @param documentId The document's own identifier.
   * @param document The document as saved.
   * @param accept Moves the values when the user takes the offer up.
   */
  public offer(documentId: string, document: ApiDocument, accept: () => void): void {
    if (this.offered().includes(documentId)) {
      return;
    }
    const candidates: readonly ApiCredential[] = credentialCandidates(document);
    if (candidates.length === 0) {
      return;
    }
    this.offered.set([...this.offered(), documentId].slice(-MAX_OFFERED));
    this.log.info('api-explorer.secrets', 'Offered to move credentials into secrets', {
      candidates: candidates.length,
    });
    this.notifications.notify({
      severity: 'info',
      sticky: true,
      title: $localize`:Notice after saving an API document that holds values that look like passwords or tokens:This file holds values that look like passwords or tokens`,
      detail: $localize`:Detail of the notice offering to move credentials out of an API document into the keychain:Move them into this computer's keychain, so the file only says they're secret. Anyone who opens the file elsewhere is asked for them.`,
      actions: [
        {
          label: $localize`:Button that moves credentials out of an API document into the keychain:Move to Keychain`,
          run: accept,
        },
      ],
    });
  }
}
