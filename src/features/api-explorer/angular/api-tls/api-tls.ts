import { Service, Signal, signal, WritableSignal } from '@angular/core';

/**
 * A passphrase being asked for.
 */
export interface PassphraseQuestion {
  /**
   * Gets the key or PFX file it unlocks.
   */
  readonly path: string;

  /**
   * Gets whether one was tried and was wrong.
   */
  readonly wrong: boolean;
}

/**
 * Owns the API Explorer's TLS dialogs (#1674): which collection's TLS or proxy is being edited, and
 * the question that asks for a key's passphrase when a send finds it locked.
 *
 * The view renders both, so the tree's menu, a send from the ribbon and a send the agent asked for all
 * raise the same ones. Provided by the API Explorer view; it lives as long as the tab.
 */
@Service()
export class ApiTls {
  /**
   * Holds the identifier of the collection whose TLS is being edited, or null.
   */
  private readonly editingSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the passphrase being asked for, or null.
   */
  private readonly questionSignal: WritableSignal<PassphraseQuestion | null> =
    signal<PassphraseQuestion | null>(null);

  /**
   * Holds how the open question is answered.
   */
  private answer: ((passphrase: string | null) => void) | null = null;

  /**
   * Holds the identifier of the collection whose proxy is being edited, or null.
   */
  private readonly editingProxySignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the identifier of the collection whose TLS is being edited, or null.
   */
  public readonly editing: Signal<string | null> = this.editingSignal.asReadonly();

  /**
   * Gets the identifier of the collection whose proxy is being edited, or null.
   */
  public readonly editingProxy: Signal<string | null> = this.editingProxySignal.asReadonly();

  /**
   * Gets the passphrase being asked for, or null.
   */
  public readonly question: Signal<PassphraseQuestion | null> = this.questionSignal.asReadonly();

  /**
   * Holds the client certificate entries the user edited in this tab since its document was loaded.
   */
  private readonly authoredCertificates: Set<string> = new Set<string>();

  /**
   * Holds the requests the user turned certificate checks off for in this tab since its document was
   * loaded.
   */
  private readonly authoredUnverified: Set<string> = new Set<string>();

  /**
   * Holds the proxies the user set on collections in this tab since its document was loaded, by
   * collection and route (`collectionRouteKey`).
   */
  private readonly authoredProxies: Set<string> = new Set<string>();

  /**
   * Records that the user set a collection's proxy to a route here, so sending that way is the user's
   * own choice and is not asked about. Only that route: a file that later says otherwise is asked.
   * @param id The collection's identifier.
   * @param route The route, from `collectionRouteKey`.
   */
  public authorProxy(id: string, route: string): void {
    this.authoredProxies.add(`${id}\u0000${route}`);
  }

  /**
   * Determines whether the user set a collection's proxy to a route here.
   * @param id The collection's identifier.
   * @param route The route, from `collectionRouteKey`.
   * @returns Returns true when they did.
   */
  public isAuthoredProxy(id: string, route: string): boolean {
    return this.authoredProxies.has(`${id}\u0000${route}`);
  }

  /**
   * Records that the user edited a client certificate entry here, so what it uses is the user's own
   * choice and is allowed when it is sent rather than asked about.
   * @param id The entry's identifier.
   */
  public authorCertificate(id: string): void {
    this.authoredCertificates.add(id);
  }

  /**
   * Records that the user turned certificate checks off for a request here.
   * @param id The request's identifier.
   */
  public authorUnverified(id: string): void {
    this.authoredUnverified.add(id);
  }

  /**
   * Determines whether the user edited a client certificate entry here.
   * @param id The entry's identifier.
   * @returns Returns true when they did.
   */
  public isAuthoredCertificate(id: string): boolean {
    return this.authoredCertificates.has(id);
  }

  /**
   * Determines whether the user turned certificate checks off for a request here.
   * @param id The request's identifier.
   * @returns Returns true when they did.
   */
  public isAuthoredUnverified(id: string): boolean {
    return this.authoredUnverified.has(id);
  }

  /**
   * Forgets what the user edited, because a document from disk has replaced it: the file's ids are
   * the file's to choose, so an edit made before must not vouch for an entry it happens to share an
   * id with.
   */
  public forgetAuthored(): void {
    this.authoredCertificates.clear();
    this.authoredUnverified.clear();
    this.authoredProxies.clear();
  }

  /**
   * Opens a collection's TLS dialog.
   * @param collectionId The collection.
   */
  public edit(collectionId: string): void {
    this.editingSignal.set(collectionId);
  }

  /**
   * Closes the collection's TLS dialog.
   */
  public closeEditor(): void {
    this.editingSignal.set(null);
  }

  /**
   * Opens a collection's proxy dialog.
   * @param collectionId The collection.
   */
  public editProxy(collectionId: string): void {
    this.editingProxySignal.set(collectionId);
  }

  /**
   * Closes the collection's proxy dialog.
   */
  public closeProxyEditor(): void {
    this.editingProxySignal.set(null);
  }

  /**
   * Asks for a key's passphrase. A question still open is answered as cancelled first: only one is
   * shown at a time.
   * @param path The key or PFX file.
   * @param wrong Whether one was tried and was wrong.
   * @returns Returns a promise resolving the passphrase, or null when the user cancelled.
   */
  public ask(path: string, wrong: boolean): Promise<string | null> {
    this.answer?.(null);
    this.questionSignal.set({ path, wrong });
    return new Promise<string | null>((resolve: (passphrase: string | null) => void): void => {
      this.answer = resolve;
    });
  }

  /**
   * Answers the open question.
   * @param passphrase The passphrase, or null to cancel.
   */
  public reply(passphrase: string | null): void {
    const answer: ((passphrase: string | null) => void) | null = this.answer;
    this.answer = null;
    this.questionSignal.set(null);
    answer?.(passphrase);
  }
}
