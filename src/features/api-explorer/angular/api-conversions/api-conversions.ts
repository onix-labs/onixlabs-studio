import { computed, inject, Service, Signal, signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import {
  ApiEnvironment,
  ApiFolder,
  ApiHistoryEntry,
  ApiRequest,
  HttpAuth,
  HttpField,
} from '@shared/api/api-client-types';
import { authFields } from '@shared/api/api-auth-types';
import { CODE_LANGUAGES, codeLanguage, CodeLanguageInfo } from '../api-code/code-languages';
import { toCodeRequest } from '../api-code/code-request';
import { CurlImport, CurlImportError, importCurl, isCurlCommand } from '../api-curl/curl-import';
import { asHttpRequest } from '../api-graphql/as-http-request';
import { ApiRequestOpener } from '../api-request-opener/api-request-opener';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { isOnlyVariables } from '../api-variables/only-variables';
import {
  AUTH_SECRET_PLACEHOLDERS,
  authSecretFields,
  withSecretPlaceholders,
} from '@shared/api/api-secrets';

/**
 * Says a request can't be written as code: a WebSocket's handshake is all an HTTP client could show.
 * @returns Returns the text.
 */
const NOT_AS_CODE: () => string = (): string =>
  $localize`:Shown instead of code, or as a notification, for a WebSocket request, which code generation and Copy as cURL don't support:Code generation and Copy as cURL work for HTTP, GraphQL and event-stream requests only.`;

/**
 * The name a request is given when it is added, which an import replaces with one of its own.
 */
const DEFAULT_REQUEST_NAME: string = 'New request';

/**
 * The headers whose values are credentials, by lower-case name.
 */
const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set<string>([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'api-key',
]);

/**
 * Gets a request as code writes it: see {@link asHttpRequest}.
 */
export const asCodeRequest: (request: ApiRequest) => ApiRequest | null = asHttpRequest;

/**
 * Replaces a value with a placeholder unless it is only variables already.
 * @param value The value.
 * @param placeholder The placeholder's name.
 * @returns Returns the value, or `{{placeholder}}`.
 */
function placeholderFor(value: string, placeholder: string): string {
  return isOnlyVariables(value) ? value : `{{${placeholder}}}`;
}

/**
 * Copies a request with the credentials written into it replaced by placeholders: its auth scheme's
 * secret, and the values of the headers that carry credentials.
 * @param request The request.
 * @returns Returns the copy.
 */
function withoutCredentials(request: ApiRequest): ApiRequest {
  return {
    ...request,
    headers: request.headers.map((header: HttpField): HttpField =>
      CREDENTIAL_HEADERS.has(header.name.trim().toLowerCase())
        ? { ...header, value: placeholderFor(header.value, 'credential') }
        : header,
    ),
    auth: withoutSecrets(request.auth),
  };
}

/**
 * Copies an auth with every field its scheme marks secret replaced by a placeholder, unless it is
 * written as variables already.
 * @param auth The auth.
 * @returns Returns the copy.
 */
function withoutSecrets(auth: HttpAuth): HttpAuth {
  const copy: Record<string, unknown> = { ...auth };
  for (const field of authFields(auth.kind)) {
    const value: unknown = copy[field.key];
    if (field.secret && typeof value === 'string') {
      copy[field.key] = placeholderFor(value, field.placeholder ?? snakeCase(field.key));
    }
  }
  return copy as unknown as HttpAuth;
}

/**
 * Writes a field's name in snake case, as a placeholder is named: `clientSecret` as `client_secret`.
 * @param name The name.
 * @returns Returns the name in snake case.
 */
function snakeCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter: string): string => `_${letter.toLowerCase()}`);
}

/**
 * Specifies how a request's `{{variables}}` are written into code: replaced by the active
 * environment's values, or kept as they are written.
 */
export type CodeVariables = 'substitute' | 'keep';

/**
 * Represents a request imported from a cURL command, with what the command had that was not used.
 */
export interface ImportedRequest {
  /**
   * Gets the saved request.
   */
  readonly request: ApiRequest;

  /**
   * Gets what the command had that was not used, as written.
   */
  readonly ignored: readonly string[];
}

/**
 * The API Explorer's conversions between a request and code: a cURL command pasted into the URL field
 * or imported from the menu, Copy as cURL, and the Generate Code dialog. The agent's tools use the
 * same conversions, through {@link importCommand} and {@link codeFor}.
 *
 * Provided by the API Explorer view, so each tab converts into its own workspace.
 */
@Service()
export class ApiConversions {
  /**
   * Holds the workspace requests are read from and imported into.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the opener, so an imported request is shown.
   */
  private readonly opener: ApiRequestOpener = inject(ApiRequestOpener);

  /**
   * Holds the notifications an import reports what it left out through.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds whether the Import cURL dialog is open.
   */
  private readonly importOpenSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds why the command in the Import cURL dialog could not be imported, or null.
   */
  private readonly importErrorSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the identifier of the collection or folder the Import cURL dialog adds to, or undefined
   * for the first collection.
   */
  private importFolderId: string | undefined;

  /**
   * Holds the identifier of the request the Generate Code dialog is showing, or null when it is
   * closed.
   */
  private readonly codeRequestIdSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets whether the Import cURL dialog is open.
   */
  public readonly importOpen: Signal<boolean> = this.importOpenSignal.asReadonly();

  /**
   * Gets why the command in the Import cURL dialog could not be imported, or null.
   */
  public readonly importError: Signal<string | null> = this.importErrorSignal.asReadonly();

  /**
   * Holds the command typed or pasted into the Import cURL dialog.
   */
  public readonly importText: WritableSignal<string> = signal<string>('');

  /**
   * Holds the language the Generate Code dialog writes in, remembered from one time to the next.
   */
  public readonly language: WritableSignal<string> = inject(RememberedState).acrossLaunches<string>(
    'apiExplorer.codeLanguage',
    'curl',
  );

  /**
   * Holds how the Generate Code dialog writes variables.
   */
  public readonly variables: WritableSignal<CodeVariables> = signal<CodeVariables>('substitute');

  /**
   * Gets the request the Generate Code dialog is showing, or null when it is closed or the request
   * has gone.
   */
  public readonly codeRequest: Signal<ApiRequest | null> = computed((): ApiRequest | null => {
    const id: string | null = this.codeRequestIdSignal();
    return id === null
      ? null
      : (this.workspace.requests().find((request: ApiRequest): boolean => request.id === id) ??
          null);
  });

  /**
   * Gets the language the Generate Code dialog writes in.
   */
  public readonly codeLanguage: Signal<CodeLanguageInfo> = computed(
    (): CodeLanguageInfo => codeLanguage(this.language()) ?? CODE_LANGUAGES[0],
  );

  /**
   * Gets the code the Generate Code dialog shows.
   */
  public readonly code: Signal<string> = computed((): string => {
    const request: ApiRequest | null = this.codeRequest();
    // Read so a change to the active environment's values rewrites the code.
    this.workspace.activeEnvironment();
    return request === null ? '' : this.write(request, this.codeLanguage(), this.variables());
  });

  /**
   * Turns pasted text into the request when it is a cURL command, so a command copied from a
   * browser's developer tools or a document becomes the request rather than its address.
   * @param requestId The identifier of the request pasted into.
   * @param text The pasted text.
   * @returns Returns true when the text was a cURL command and was handled, so it is not pasted.
   */
  public pasteInto(requestId: string, text: string): boolean {
    if (!isCurlCommand(text) || this.workspace.request(requestId) === undefined) {
      return false;
    }
    try {
      this.applyTo(requestId, importCurl(text));
    } catch (error: unknown) {
      this.reportFailure(error);
    }
    return true;
  }

  /**
   * Opens the Import cURL dialog on an empty command.
   * @param folderId The identifier of the collection or folder the request goes in, when it was
   * opened from one's menu; otherwise the first collection.
   */
  public promptImport(folderId?: string): void {
    this.importFolderId = folderId;
    this.importText.set('');
    this.importErrorSignal.set(null);
    this.importOpenSignal.set(true);
  }

  /**
   * Closes the Import cURL dialog without importing.
   */
  public cancelImport(): void {
    this.importOpenSignal.set(false);
  }

  /**
   * Imports the command in the Import cURL dialog as a new request and opens it, or says in the
   * dialog why it could not.
   */
  public confirmImport(): void {
    try {
      const imported: ImportedRequest = this.importCommand(this.importText(), this.importFolderId);
      this.importOpenSignal.set(false);
      this.opener.open(imported.request.id);
      this.reportIgnored(imported.ignored);
    } catch (error: unknown) {
      this.importErrorSignal.set(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Imports a cURL command as a new request in a collection or folder.
   * @param command The command.
   * @param folderId The identifier of the collection or folder to add it to, or undefined — or one
   * that has since gone — for the first collection (made when there is none).
   * @returns Returns the saved request and what the command had that was not used.
   * @throws {@link CurlImportError} When the command cannot become a request.
   */
  public importCommand(command: string, folderId?: string): ImportedRequest {
    const imported: CurlImport = importCurl(command);
    const named: ApiFolder | undefined = this.workspace
      .folders()
      .find((folder: ApiFolder): boolean => folder.id === folderId);
    const parent: string = (named ?? this.firstCollection()).id;
    const added: ApiRequest = this.workspace.addRequest(parent, imported.request);
    // addRequest keeps only what a new request starts with; the settings an option set come after.
    // A `-k` is deliberately not recorded as the user's own choice, as turning verification off in
    // the Settings tab is: text pasted from a page, or a command the agent chose, is not a decision
    // the user made, so the first send asks before skipping the certificate check.
    this.workspace.updateRequest(added.id, imported.request);
    // Pasted, or the agent's: not something the user wrote, so its first send with .env values or
    // globals asks first.
    this.workspace.distrust(added.id);
    this.log.info('api-explorer.conversions', 'Imported a cURL command', {
      id: added.id,
      ignored: imported.ignored.length,
    });
    return { request: this.workspace.request(added.id) ?? added, ignored: imported.ignored };
  }

  /**
   * Writes a saved request as code.
   * @param requestId The request's identifier.
   * @param language The language's identifier.
   * @param variables How variables are written.
   * @returns Returns the code, or undefined when there is no such request or language.
   */
  public codeFor(
    requestId: string,
    language: string,
    variables: CodeVariables,
  ): string | undefined {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    const info: CodeLanguageInfo | undefined = codeLanguage(language);
    return request === undefined || info === undefined
      ? undefined
      : this.write(this.effective(request), info, variables);
  }

  /**
   * Gives a request the auth and headers it is sent with — those it inherits from its collection and
   * folders as well as its own — so the code sends what Send does.
   * @param request The request.
   * @returns Returns the copy.
   */
  private effective(request: ApiRequest): ApiRequest {
    return {
      ...request,
      auth: this.workspace.effectiveAuth(request).auth,
      headers: this.workspace.effectiveHeaders(request),
    };
  }

  /**
   * Writes a saved request as code for the agent, whose answer goes to the model's provider: its
   * `{{variables}}` are kept as written, and credentials written into the request itself — its auth,
   * and the headers that carry credentials — are written as placeholders.
   * @param requestId The request's identifier.
   * @param language The language's identifier.
   * @returns Returns the code, or undefined when there is no such request or language.
   */
  public codeForAgent(requestId: string, language: string): string | undefined {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    const info: CodeLanguageInfo | undefined = codeLanguage(language);
    return request === undefined || info === undefined
      ? undefined
      : this.write(withoutCredentials(this.effective(request)), info, 'keep');
  }

  /**
   * Copies a request to the clipboard as a cURL command.
   * @param requestId The request's identifier.
   * @param variables How variables are written.
   * @returns Returns a promise that settles once it is copied, or the failure is reported.
   */
  public async copyAsCurl(requestId: string, variables: CodeVariables): Promise<void> {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    if (request !== undefined && asCodeRequest(request) === null) {
      this.notifications.notify({
        severity: 'warning',
        title: NOT_AS_CODE(),
      });
      return;
    }
    const command: string | undefined = this.codeFor(requestId, 'curl', variables);
    if (command !== undefined) {
      await this.copy(command);
    }
  }

  /**
   * Writes what a history entry sent as a cURL command: its method, address, headers and body as they
   * went out, but the auth as it was written, `{{variables}}` kept — the same credential-free record
   * Open as Sent makes a request from, so a token that went out is not put on the clipboard. An entry
   * kept from an earlier session has only its method and address.
   * @param entry The history entry.
   * @returns Returns the command.
   */
  public historyAsCurl(entry: ApiHistoryEntry): string {
    const body: string | null = entry.sent?.body ?? null;
    const request: ApiRequest = {
      id: entry.id,
      parentId: '',
      name: entry.name,
      method: entry.method,
      url: entry.url,
      params: [],
      headers: Object.entries(entry.sent?.headers ?? {}).map(
        ([name, value]: [string, string]): HttpField => ({
          id: name,
          name,
          value,
          enabled: true,
        }),
      ),
      body: { kind: body === null ? 'none' : 'text', text: body ?? '', fields: [] },
      auth: entry.sent?.auth ?? { kind: 'none' },
      description: '',
    };
    return this.write(request, CODE_LANGUAGES[0], 'keep');
  }

  /**
   * Copies what a history entry sent to the clipboard as a cURL command, credentials left out.
   * @param entry The history entry.
   * @returns Returns a promise that settles once it is copied, or the failure is reported.
   */
  public async copyHistoryAsCurl(entry: ApiHistoryEntry): Promise<void> {
    await this.copy(this.historyAsCurl(entry));
  }

  /**
   * Opens the Generate Code dialog on a request.
   * @param requestId The request's identifier.
   */
  public openCode(requestId: string): void {
    this.codeRequestIdSignal.set(requestId);
  }

  /**
   * Closes the Generate Code dialog.
   */
  public closeCode(): void {
    this.codeRequestIdSignal.set(null);
  }

  /**
   * Copies the Generate Code dialog's code to the clipboard.
   * @returns Returns a promise that settles once it is copied, or the failure is reported.
   */
  public async copyCode(): Promise<void> {
    const request: ApiRequest | null = this.codeRequest();
    if (request !== null && asCodeRequest(request) === null) {
      return;
    }
    await this.copy(this.code());
  }

  /**
   * Writes a request in a language.
   * @param request The request.
   * @param language The language.
   * @param variables How variables are written.
   * @returns Returns the code.
   */
  private write(request: ApiRequest, language: CodeLanguageInfo, variables: CodeVariables): string {
    const written: ApiRequest | null = asCodeRequest(request);
    if (written === null) {
      return NOT_AS_CODE();
    }
    // A secret field's value isn't in the document: the code says so with a placeholder, for the user
    // as for the agent, so a token kept in the keychain never ends up pasted into a script. The
    // placeholder is never substituted, even by a variable of the same name.
    const placeholders: ReadonlySet<string> = new Set<string>(
      authSecretFields(written.auth).map(
        (field: string): string => AUTH_SECRET_PLACEHOLDERS[field] ?? field,
      ),
    );
    return language.generate(
      toCodeRequest(
        { ...written, auth: withSecretPlaceholders(written.auth) },
        {
          variables: variables === 'keep' ? null : this.environmentValues(),
          ...(placeholders.size === 0 ? {} : { placeholders }),
        },
      ),
    );
  }

  /**
   * Gets the active environment's values, by name. A name that reads as a `.env`, prompt or dynamic
   * reference is left out, so none of those is ever written into code (#1667): `.env` values and
   * prompt answers only exist at send time. So is a secret (#1665), which stays a `{{reference}}`.
   * @returns Returns the values; none when no environment is active.
   */
  private environmentValues(): ReadonlyMap<string, string> {
    const environment: ApiEnvironment | null = this.workspace.activeEnvironment();
    return new Map<string, string>(
      (environment?.variables ?? [])
        .filter(
          (variable: HttpField): boolean =>
            variable.enabled &&
            variable.secret !== true &&
            !/^(?:process\.env\.|[?$])/.test(variable.name.trim()),
        )
        .map((variable: HttpField): [string, string] => [variable.name, variable.value]),
    );
  }

  /**
   * Replaces a request's values with an import's, keeping its name unless it has only the name every
   * new request starts with.
   * @param requestId The request's identifier.
   * @param imported The import.
   */
  private applyTo(requestId: string, imported: CurlImport): void {
    const current: ApiRequest | undefined = this.workspace.request(requestId);
    if (current === undefined) {
      return;
    }
    const { name, ...values }: CurlImport['request'] = imported.request;
    this.workspace.distrust(requestId);
    this.workspace.updateRequest(requestId, {
      ...values,
      // Named even when the command leaves them out, so what the request had before goes with it.
      timeoutSeconds: values.timeoutSeconds,
      followRedirects: values.followRedirects,
      maxRedirects: values.maxRedirects,
      verifyTls: values.verifyTls,
      allowHttp2: values.allowHttp2,
      ...(current.name === DEFAULT_REQUEST_NAME || current.name.trim() === '' ? { name } : {}),
    });
    this.opener.retitle(requestId, this.workspace.request(requestId)?.name ?? current.name);
    this.reportIgnored(imported.ignored);
    this.log.info('api-explorer.conversions', 'Pasted a cURL command into a request', {
      id: requestId,
      ignored: imported.ignored.length,
    });
  }

  /**
   * Finds the collection an imported request goes in: the first, made when there is none.
   * @returns Returns the collection.
   */
  private firstCollection(): ApiFolder {
    return (
      this.workspace.folders().find((folder: ApiFolder): boolean => folder.parentId === null) ??
      this.workspace.addCollection('My API')
    );
  }

  /**
   * Tells the user what an import left out, when it left anything.
   * @param ignored What was left out, as written.
   */
  private reportIgnored(ignored: readonly string[]): void {
    if (ignored.length === 0) {
      return;
    }
    this.notifications.notify({
      severity: 'warning',
      title: $localize`:Notification title when a cURL command was imported but some of its options were not used:Some of the cURL command wasn't used`,
      detail: $localize`:Notification detail listing the options of an imported cURL command that were not used; the placeholder is the list:Left out: ${ignored.join(', ')}:options:`,
    });
  }

  /**
   * Tells the user a pasted cURL command could not be imported.
   * @param error Why.
   */
  private reportFailure(error: unknown): void {
    if (!(error instanceof CurlImportError)) {
      this.log.error('api-explorer.conversions', 'A cURL import failed', error);
    }
    this.notifications.notify({
      severity: 'error',
      title: $localize`:Notification title when a pasted cURL command could not be turned into a request:The cURL command couldn't be read`,
      detail: error instanceof Error ? error.message : String(error),
    });
  }

  /**
   * Copies text to the clipboard, saying so, or saying it could not.
   * @param text The text.
   * @returns Returns a promise that settles once it is copied, or the failure is reported.
   */
  private async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.notifications.notify({
        severity: 'success',
        title: $localize`:Notification when a request was copied to the clipboard as code:Copied to the clipboard`,
        route: 'toast-only',
      });
    } catch (error: unknown) {
      this.log.error('api-explorer.conversions', 'Copying to the clipboard failed', error);
      this.notifications.notify({
        severity: 'error',
        title: $localize`:Notification when a request could not be copied to the clipboard:The request couldn't be copied`,
      });
    }
  }
}
