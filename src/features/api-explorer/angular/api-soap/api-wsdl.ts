import { inject, Service, signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { ApiFolder, ApiRequest, HttpField, HttpOutcome } from '@shared/api/api-client-types';
import { ApiGrpcClient } from '../api-grpc/api-grpc-client';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { readWsdl, WsdlDescription, WsdlOperation } from './wsdl';
import { XmlError } from './xml-reader';

/**
 * What is known of the WSDL a SOAP request last read: being read, read, or why it couldn't be.
 */
export type WsdlState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly description: WsdlDescription; readonly from: string }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * Gets an address's host, lower-cased, or an empty string when it isn't an address.
 * @param address The address.
 * @returns Returns the host.
 */
export function hostOf(address: string): string {
  try {
    return new URL(address.trim()).host.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Turns a WSDL's text into what it offers, or into why it couldn't be read.
 * @param text The WSDL.
 * @param from Where it came from, an address or a file's name.
 * @returns Returns the state.
 */
export function wsdlState(text: string, from: string): WsdlState {
  try {
    return { kind: 'ready', description: readWsdl(text), from };
  } catch (error: unknown) {
    const reason: string = error instanceof Error ? error.message : String(error);
    return {
      kind: 'failed',
      message:
        error instanceof XmlError
          ? $localize`:Shown when a WSDL could not be read; the placeholder says why:The WSDL couldn't be read: ${reason}:reason:`
          : reason,
    };
  }
}

/**
 * The WSDLs SOAP requests read (#1673): from an address, fetched as a request is sent — with the
 * request's headers, auth and settings, after the same questions — or from a file chosen in the main
 * process's dialog. What a WSDL offers is held per request for the tab's lifetime, never saved; an
 * operation chosen from it fills the request's address, version, action and envelope.
 *
 * A WSDL is anyone's: it is read by a strict reader that refuses a DOCTYPE and fetches nothing, and a
 * request filled from one is marked as not written by the user, so sending a value from this computer
 * with it asks first.
 */
@Service()
export class ApiWsdl {
  /**
   * Holds the API workspace the requests are read from and written to.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the engine's client, which opens a WSDL file in the main process.
   */
  private readonly client: ApiGrpcClient = inject(ApiGrpcClient);

  /**
   * Holds the file system, whose confirmation dialog asks before a WSDL moves a request's host.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds each request's WSDL, by request id.
   */
  private readonly states: WritableSignal<ReadonlyMap<string, WsdlState>> = signal<
    ReadonlyMap<string, WsdlState>
  >(new Map<string, WsdlState>());

  /**
   * Gets what is known of a request's WSDL. Reactive.
   * @param requestId The request's id.
   * @returns Returns the state, or undefined when none has been read this session.
   */
  public stateOf(requestId: string): WsdlState | undefined {
    return this.states().get(requestId);
  }

  /**
   * Reads a WSDL from an address, fetched as the request would be: its headers, auth and settings,
   * with a GET of the address in place of its own.
   * @param requestId The request's id.
   * @param url The WSDL's address, which may hold `{{variables}}`.
   * @returns Returns a promise resolving once it has been read, or failed to be.
   */
  public async loadFromUrl(requestId: string, url: string): Promise<void> {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    if (request === undefined || url.trim() === '') {
      return;
    }
    this.set(requestId, { kind: 'loading' });
    this.remember(requestId, url.trim());
    let outcome: HttpOutcome;
    try {
      outcome = await this.workspace.fetch({
        ...request,
        kind: undefined,
        soap: undefined,
        method: 'GET',
        url: url.trim(),
        params: [],
        body: { kind: 'none', text: '', fields: [] },
      });
    } catch (error: unknown) {
      this.set(requestId, {
        kind: 'failed',
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (outcome.kind === 'failure') {
      this.set(requestId, { kind: 'failed', message: outcome.message });
    } else if (outcome.status >= 400) {
      const status: number = outcome.status;
      this.set(requestId, {
        kind: 'failed',
        message: $localize`:Shown when fetching a WSDL got an error status; the placeholder is the HTTP status:The server answered ${status}:status: instead of a WSDL.`,
      });
    } else {
      this.set(requestId, wsdlState(outcome.body, url.trim()));
    }
    this.log.info('api-explorer.soap', 'Read a WSDL from an address', {
      requestId,
      state: this.stateOf(requestId)?.kind,
    });
  }

  /**
   * Reads a WSDL from a file the user chooses in the main process's dialog.
   * @param requestId The request's id.
   * @returns Returns a promise resolving once it has been read, failed to be, or the user cancelled.
   */
  public async loadFromFile(requestId: string): Promise<void> {
    if (this.workspace.request(requestId) === undefined) {
      return;
    }
    let file: { readonly name: string; readonly text: string } | null;
    try {
      file = await this.client.openWsdlFile();
    } catch (error: unknown) {
      this.set(requestId, {
        kind: 'failed',
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (file === null) {
      return;
    }
    this.remember(requestId, file.name);
    this.set(requestId, wsdlState(file.text, file.name));
    this.log.info('api-explorer.soap', 'Read a WSDL file', {
      requestId,
      state: this.stateOf(requestId)?.kind,
    });
  }

  /**
   * Fills a request from one of its WSDL's operations: its address (when the WSDL gives one), its
   * version and action, and its envelope. The request is then marked as not written by the user.
   *
   * A WSDL is anyone's, and its address may be another host than the one the request goes to now.
   * When the request would carry auth or headers there — its own or its folders' — the user is asked
   * first; if they say no, the address is left as it was and the rest is filled in.
   * @param requestId The request's id.
   * @param operation The operation.
   * @returns Returns a promise resolving once the request is filled.
   */
  public async use(requestId: string, operation: WsdlOperation): Promise<void> {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    if (request === undefined) {
      return;
    }
    const moving: boolean =
      operation.address !== '' &&
      this.isAnotherHost(operation.address, this.currentHost(request)) &&
      this.carriesCredentials(request);
    const allowed: boolean = !moving || (await this.allowNewHost([operation.address]));
    const current: ApiRequest | undefined = this.workspace.request(requestId);
    if (current === undefined) {
      return;
    }
    this.workspace.updateRequest(requestId, {
      kind: 'soap',
      url: operation.address === '' || !allowed ? current.url : operation.address,
      soap: { ...current.soap, version: operation.version, action: operation.action },
      body: { kind: 'xml', text: operation.envelope, fields: current.body.fields },
    });
    this.workspace.distrust(requestId);
    this.log.info('api-explorer.soap', 'Filled a request from a WSDL operation', {
      requestId,
      addressKept: !allowed,
    });
  }

  /**
   * Adds a request for every operation of a request's WSDL, in a new folder beside the request named
   * after the WSDL. Each is marked as not written by the user.
   *
   * The new requests inherit their folders' auth and headers. When an operation's address is another
   * host than the request's and those would go with it, the user is asked once; if they say no,
   * those requests are added without an address, which says where the WSDL put them instead.
   * @param requestId The request whose WSDL it is.
   * @returns Returns a promise resolving the new folder, or null when there was nothing to add.
   */
  public async addAll(requestId: string): Promise<ApiFolder | null> {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    const state: WsdlState | undefined = this.stateOf(requestId);
    if (
      request === undefined ||
      state?.kind !== 'ready' ||
      state.description.operations.length === 0
    ) {
      return null;
    }
    const description: WsdlDescription = state.description;
    const host: string = this.currentHost(request);
    // What a request in a new folder beside this one would inherit: no auth or headers of its own.
    const child: ApiRequest = { ...request, auth: { kind: 'inherit' }, headers: [] };
    const elsewhere: readonly string[] = description.operations
      .map((operation: WsdlOperation): string => operation.address)
      .filter((address: string): boolean => address !== '' && this.isAnotherHost(address, host));
    const allowed: boolean =
      elsewhere.length === 0 ||
      !this.carriesCredentials(child) ||
      (await this.allowNewHost(elsewhere));
    const folder: ApiFolder | null = this.workspace.addFolder(
      request.parentId,
      description.name === '' ? state.from : description.name,
    );
    if (folder === null) {
      return null;
    }
    const versions: ReadonlySet<string> = new Set<string>(
      description.operations.map((operation: WsdlOperation): string => operation.version),
    );
    for (const operation of description.operations) {
      const held: boolean = !allowed && elsewhere.includes(operation.address);
      const address: string = operation.address;
      const added: ApiRequest = this.workspace.addRequest(folder.id, {
        kind: 'soap',
        name: versions.size > 1 ? `${operation.name} (SOAP ${operation.version})` : operation.name,
        method: 'POST',
        url: held ? '' : operation.address,
        soap: { version: operation.version, action: operation.action, wsdl: state.from },
        body: { kind: 'xml', text: operation.envelope, fields: [] },
        ...(held
          ? {
              description: $localize`:Description of a request added from a WSDL whose address was not filled in; the placeholder is the address the WSDL gave:The WSDL gives this operation's address as ${address}:address:. It wasn't filled in, so the auth and headers this request inherits don't go there unless you choose to.`,
            }
          : {}),
      });
      this.workspace.distrust(added.id);
    }
    this.log.info('api-explorer.soap', 'Added requests from a WSDL', {
      requestId,
      count: description.operations.length,
      held: allowed ? 0 : elsewhere.length,
    });
    return folder;
  }

  /**
   * Gets the host a request goes to now: its address's, after variables, or for a request with no
   * address yet, the host its WSDL was fetched from.
   * @param request The request.
   * @returns Returns the host, or an empty string when there is none.
   */
  private currentHost(request: ApiRequest): string {
    const own: string = hostOf(this.workspace.preview(request.url, request));
    if (own !== '') {
      return own;
    }
    const state: WsdlState | undefined = this.stateOf(request.id);
    return state?.kind === 'ready' ? hostOf(state.from) : '';
  }

  /**
   * Determines whether an address is on another host than a request's.
   * @param address The address.
   * @param host The request's host, or an empty string for none.
   * @returns Returns true when it is another, or the request has none to compare.
   */
  private isAnotherHost(address: string, host: string): boolean {
    const target: string = hostOf(address);
    return target === '' || target !== host;
  }

  /**
   * Determines whether a request goes with credentials: an auth, its own or a folder's, or a header,
   * its own or a folder's.
   * @param request The request.
   * @returns Returns true when it does.
   */
  private carriesCredentials(request: ApiRequest): boolean {
    const auth: string = this.workspace.effectiveAuth(request).auth.kind;
    return (
      (auth !== 'none' && auth !== 'inherit') ||
      this.workspace
        .effectiveHeaders(request)
        .some((field: HttpField): boolean => field.enabled && field.name.trim() !== '')
    );
  }

  /**
   * Asks the user whether a request's auth and headers may go to the hosts a WSDL names.
   * @param addresses The WSDL's addresses.
   * @returns Returns a promise resolving true when the user allows it.
   */
  private allowNewHost(addresses: readonly string[]): Promise<boolean> {
    const hosts: string = [...new Set<string>(addresses.map(hostOf))].join(', ');
    return this.fileSystem.confirmDestructive({
      title: $localize`:Title of the question asked before a WSDL's address replaces a request's:Use the WSDL's Address?`,
      message: $localize`:Asked before a WSDL's address replaces a request's; the placeholder is the WSDL's hosts:The WSDL puts this service at ${hosts}:hosts:.`,
      detail: $localize`:Detail of the question asked before a WSDL's address replaces a request's:This request's auth and headers would be sent there. A WSDL can name any address, so use it only if you trust where the WSDL came from.`,
      confirmLabel: $localize`:Button that lets a WSDL's address replace a request's:Use Address`,
    });
  }

  /**
   * Remembers on the request where its WSDL was last read from.
   * @param requestId The request's id.
   * @param from The address or the file's name.
   */
  private remember(requestId: string, from: string): void {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    if (request?.soap !== undefined && request.soap.wsdl !== from) {
      this.workspace.updateRequest(requestId, { soap: { ...request.soap, wsdl: from } });
    }
  }

  /**
   * Records what is known of a request's WSDL.
   * @param requestId The request's id.
   * @param state The state.
   */
  private set(requestId: string, state: WsdlState): void {
    this.states.update(
      (states: ReadonlyMap<string, WsdlState>): ReadonlyMap<string, WsdlState> =>
        new Map<string, WsdlState>([...states, [requestId, state]]),
    );
  }
}
