import {
  computed,
  DestroyRef,
  inject,
  Service,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import type { ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import { ApiMockRoute, ApiMockServer, mockRoutesOf } from '@shared/api/api-mocks';
import { CollectionTree, requestsWithin } from '../api-export/collection-tree';
import { ApiHttp } from '../api-http/api-http';
import { ApiWorkspace } from '../api-workspace/api-workspace';

/**
 * Serves a collection's saved examples from a mock server on this computer (#1675): each request
 * with an example answers its method and path with the first one kept, so an app can be built
 * against the API before it exists, or while it is down. The server listens on `127.0.0.1` alone,
 * and is started and stopped from the collection's context menu; it stops when the tab closes.
 *
 * What is served is the examples as they were when it started: a restart serves any kept since.
 *
 * Provided by the API Explorer view, one per tab.
 */
@Service()
export class ApiMocks {
  /**
   * Holds the request engine client the servers are started through.
   */
  private readonly http: ApiHttp = inject(ApiHttp);

  /**
   * Holds the document the collections are read from.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the notifications that say where a server is.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the server running for each collection, by the collection's id.
   */
  private readonly runningSignal: WritableSignal<ReadonlyMap<string, ApiMockServer>> = signal<
    ReadonlyMap<string, ApiMockServer>
  >(new Map<string, ApiMockServer>());

  /**
   * Gets the ids of the collections with a mock server running.
   */
  public readonly serving: Signal<ReadonlySet<string>> = computed(
    (): ReadonlySet<string> => new Set<string>(this.runningSignal().keys()),
  );

  /**
   * Stops this tab's servers when the tab goes.
   */
  public constructor() {
    inject(DestroyRef).onDestroy((): void => {
      for (const server of this.runningSignal().values()) {
        void this.http.stopMock(server.id);
      }
    });
  }

  /**
   * Starts a mock server for a collection, or says why there is nothing to serve.
   * @param collectionId The collection's id.
   * @param cors Whether the examples' CORS headers are sent, so pages in a browser can read the
   * answers; off unless the user starts it for browsers.
   * @returns Returns a promise resolving the server, or null when none was started.
   */
  public async start(collectionId: string, cors: boolean = false): Promise<ApiMockServer | null> {
    const collection: ApiFolder | undefined = this.workspace
      .folders()
      .find((folder: ApiFolder): boolean => folder.id === collectionId && folder.parentId === null);
    if (collection === undefined || this.runningSignal().has(collectionId)) {
      return this.runningSignal().get(collectionId) ?? null;
    }
    const tree: CollectionTree = {
      collection,
      folders: this.workspace.folders(),
      requests: this.workspace.requests(),
      environment: null,
    };
    const routes: readonly ApiMockRoute[] = mockRoutesOf(
      requestsWithin(tree).map(
        (entry: { readonly request: ApiRequest }): ApiRequest => entry.request,
      ),
    );
    const name: string = collection.name;
    if (routes.length === 0) {
      this.notifications.notify({
        severity: 'info',
        title: $localize`:Title of the notice when an API collection has no examples to serve from a mock server; the placeholder is its name:${name}:name: has no examples to serve`,
        detail: $localize`:Detail of the notice when an API collection has no examples to serve from a mock server:Send a request and keep its response as an example, then start the mock server again.`,
      });
      return null;
    }
    let server: ApiMockServer;
    try {
      server = await this.http.startMock(routes, cors);
    } catch (error: unknown) {
      this.log.warn('api-explorer.mocks', 'Could not start a mock server', error);
      this.notifications.notify({
        severity: 'error',
        title: $localize`:Title of the notice when a mock server for an API collection can't start; the placeholder is its name:Couldn’t start a mock server for ${name}:name:`,
      });
      return null;
    }
    this.runningSignal.set(
      new Map<string, ApiMockServer>(this.runningSignal()).set(collectionId, server),
    );
    this.log.info('api-explorer.mocks', 'Started a mock server', {
      url: server.url,
      routes: server.routes,
    });
    const url: string = server.url;
    this.notifications.notify({
      severity: 'success',
      sticky: true,
      title: $localize`:Title of the notice when a mock server for an API collection has started; the placeholder is its name:Mock server for ${name}:name: running`,
      detail: $localize`:Detail of the notice when a mock server has started; the placeholder is its address:Answering at ${url}:url: with the examples kept, on this computer only.`,
      actions: [
        {
          label: $localize`:Button that stops a mock server:Stop`,
          run: (): void => {
            void this.stop(collectionId);
          },
        },
      ],
    });
    return server;
  }

  /**
   * Stops a collection's mock server.
   * @param collectionId The collection's id.
   * @returns Returns a promise resolving once stopped.
   */
  public async stop(collectionId: string): Promise<void> {
    const server: ApiMockServer | undefined = this.runningSignal().get(collectionId);
    if (server === undefined) {
      return;
    }
    const left: Map<string, ApiMockServer> = new Map<string, ApiMockServer>(this.runningSignal());
    left.delete(collectionId);
    this.runningSignal.set(left);
    await this.http.stopMock(server.id);
    this.log.info('api-explorer.mocks', 'Stopped a mock server', { url: server.url });
  }
}
