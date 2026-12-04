import { computed, Service, Signal, signal, WritableSignal } from '@angular/core';

/**
 * The contract the active API Explorer view implements so the ribbon can drive it. Mirrors the
 * Containers / Model Manager command-registry pattern: the ribbon is rendered by the shell, outside
 * the view's injector, so it cannot reach the view's services directly. The view registers a handler
 * while it is active, the ribbon calls the forwarding methods, and each is a no-op when no API
 * Explorer tab is active.
 */
export interface ApiExplorerCommandHandler {
  /**
   * Gets whether a request is open in the well and can therefore be sent.
   */
  readonly canSend: Signal<boolean>;

  /**
   * Gets whether the open request is currently in flight, so the ribbon can offer Cancel.
   */
  readonly sending: Signal<boolean>;

  /**
   * Gets the name of the active environment, or null when none is active.
   */
  readonly environmentName: Signal<string | null>;

  /**
   * Gets whether the document has edits that have not been written to its file.
   */
  readonly documentDirty: Signal<boolean>;

  /**
   * Sends the request open in the well, or cancels it when it is already in flight.
   */
  send(): void;

  /**
   * Saves the workspace to its file, asking for one when it is still untitled.
   */
  saveDocument(): void;

  /**
   * Saves the workspace to a newly chosen file.
   */
  saveDocumentAs(): void;

  /**
   * Adds a request to the first collection and opens it.
   */
  newRequest(): void;

  /**
   * Names and adds a collection.
   */
  newCollection(): void;

  /**
   * Names and adds a folder inside a collection.
   */
  newFolder(): void;

  /**
   * Names and adds an environment.
   */
  newEnvironment(): void;

  /**
   * Asks for a file from another API tool and imports it.
   */
  importFile(): void;

  /**
   * Opens the dialog that imports a cURL command as a new request.
   */
  importCurl(): void;

  /**
   * Activates the next environment, so the user can switch where requests go from the keyboard or the
   * API menu without reaching for the tree.
   */
  cycleEnvironment(): void;
}

/**
 * The registry the API Explorer ribbon calls into. The active view registers its handler; the ribbon's
 * derived state and forwarding methods read through whichever handler is current.
 */
@Service()
export class ApiExplorerCommands {
  /**
   * Holds the active view's command handler, or null when no API Explorer tab is active.
   */
  private readonly handler: WritableSignal<ApiExplorerCommandHandler | null> =
    signal<ApiExplorerCommandHandler | null>(null);

  /**
   * Gets whether the active view has a request that can be sent.
   */
  public readonly canSend: Signal<boolean> = computed(
    (): boolean => this.handler()?.canSend() ?? false,
  );

  /**
   * Gets whether the active view's open request is in flight.
   */
  public readonly sending: Signal<boolean> = computed(
    (): boolean => this.handler()?.sending() ?? false,
  );

  /**
   * Gets the active view's environment name, or null.
   */
  public readonly environmentName: Signal<string | null> = computed(
    (): string | null => this.handler()?.environmentName() ?? null,
  );

  /**
   * Gets whether the active view's document has unsaved edits.
   */
  public readonly documentDirty: Signal<boolean> = computed(
    (): boolean => this.handler()?.documentDirty() ?? false,
  );

  /**
   * Registers the active view's handler.
   * @param handler The handler to register.
   */
  public register(handler: ApiExplorerCommandHandler): void {
    this.handler.set(handler);
  }

  /**
   * Clears a handler when its view is destroyed, ignoring a stale clear from a view that has already
   * been replaced by another.
   * @param handler The handler to clear.
   */
  public clear(handler: ApiExplorerCommandHandler): void {
    if (this.handler() === handler) {
      this.handler.set(null);
    }
  }

  /**
   * Sends (or cancels) the open request.
   */
  public send(): void {
    this.handler()?.send();
  }

  /**
   * Saves the workspace to its file.
   */
  public saveDocument(): void {
    this.handler()?.saveDocument();
  }

  /**
   * Saves the workspace to a newly chosen file.
   */
  public saveDocumentAs(): void {
    this.handler()?.saveDocumentAs();
  }

  /**
   * Adds a request.
   */
  public newRequest(): void {
    this.handler()?.newRequest();
  }

  /**
   * Names and adds a collection.
   */
  public newCollection(): void {
    this.handler()?.newCollection();
  }

  /**
   * Names and adds a folder.
   */
  public newFolder(): void {
    this.handler()?.newFolder();
  }

  /**
   * Names and adds an environment.
   */
  public newEnvironment(): void {
    this.handler()?.newEnvironment();
  }

  /**
   * Asks for a file from another API tool and imports it.
   */
  public importFile(): void {
    this.handler()?.importFile();
  }

  /**
   * Opens the dialog that imports a cURL command.
   */
  public importCurl(): void {
    this.handler()?.importCurl();
  }

  /**
   * Switches to the next environment.
   */
  public cycleEnvironment(): void {
    this.handler()?.cycleEnvironment();
  }
}
