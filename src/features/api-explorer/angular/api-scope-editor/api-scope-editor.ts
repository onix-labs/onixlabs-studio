import { Service, Signal, signal, WritableSignal } from '@angular/core';

/**
 * Defines a Set as Variable in progress: the text chosen, and what to do once it has a name.
 */
export interface ApiSetAsVariable {
  /**
   * Gets the text that becomes the variable's value.
   */
  readonly value: string;

  /**
   * Gets the identifier of the request the text was chosen in, which decides the scopes offered.
   */
  readonly requestId: string;

  /**
   * Puts the reference where the text was.
   * @param reference The reference, such as `{{token}}`.
   */
  readonly replace: (reference: string) => void;
}

/**
 * Owns the API Explorer's variable dialogs: which collection's or folder's variables, headers and
 * auth are being edited, whether the global variables are, and a Set as Variable in progress.
 *
 * The view renders the dialogs, so the tree's menus, the Environment panel and a request's tool strip
 * all raise the same ones. Provided by the API Explorer view; it lives as long as the tab.
 */
@Service()
export class ApiScopeEditor {
  /**
   * Holds the identifier of the collection or folder being edited, or null.
   */
  private readonly folderSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds whether the global variables are being edited.
   */
  private readonly globalsSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the Set as Variable in progress, or null.
   */
  private readonly setAsSignal: WritableSignal<ApiSetAsVariable | null> =
    signal<ApiSetAsVariable | null>(null);

  /**
   * Gets the identifier of the collection or folder whose variables, headers and auth are being
   * edited, or null.
   */
  public readonly folder: Signal<string | null> = this.folderSignal.asReadonly();

  /**
   * Gets whether the global variables are being edited.
   */
  public readonly globals: Signal<boolean> = this.globalsSignal.asReadonly();

  /**
   * Gets the Set as Variable in progress, or null.
   */
  public readonly setAs: Signal<ApiSetAsVariable | null> = this.setAsSignal.asReadonly();

  /**
   * Opens a collection's or folder's variables, headers and auth.
   * @param id The collection or folder.
   */
  public editFolder(id: string): void {
    this.folderSignal.set(id);
  }

  /**
   * Closes the collection's or folder's dialog.
   */
  public closeFolder(): void {
    this.folderSignal.set(null);
  }

  /**
   * Opens the global variables.
   */
  public editGlobals(): void {
    this.globalsSignal.set(true);
  }

  /**
   * Closes the global variables.
   */
  public closeGlobals(): void {
    this.globalsSignal.set(false);
  }

  /**
   * Starts a Set as Variable on some chosen text.
   * @param setAs The text, where it was chosen, and how to put the reference in its place.
   */
  public startSetAs(setAs: ApiSetAsVariable): void {
    this.setAsSignal.set(setAs);
  }

  /**
   * Ends the Set as Variable, whether it was confirmed or cancelled.
   */
  public endSetAs(): void {
    this.setAsSignal.set(null);
  }
}
