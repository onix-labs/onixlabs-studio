import { EditorConfigs } from '@shared/angular/services/editor-config/editor-configs';
import type { ApiDocumentClaim } from '@shared/api/api-client-channels';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import type { TextEditorSettings } from '@shared/angular/services/settings/settings';
import type { EditorConfigProperties } from '@shared/api/editor-config-channels';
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
import { SettingsStore } from '@shared/angular/services/settings-store/settings-store';
import {
  API_DOCUMENT_KIND,
  API_DOCUMENT_SUFFIX,
  apiDocumentVersion,
  ApiClientCertificate,
  ApiCollectionProxy,
  ApiCollectionTls,
  ApiDocument,
  ApiFileUse,
  ApiEnvironment,
  ApiFolder,
  ApiHistoryEntry,
  ApiProxy,
  ApiRequest,
  ApiSavedMessage,
  HttpAuth,
  HttpBody,
  HttpBodyKind,
  HttpField,
  HttpMethod,
  HttpOutcome,
  isApiRequestKind,
  requestKindOf,
  ResolvedHttpRequest,
  ResolvedTls,
} from '@shared/api/api-client-types';
import {
  collectionUses,
  effectivePort,
  sanitizeCertificatePaths,
  sanitizeClientCertificates,
  secretPathOf,
  usesOf,
} from '@shared/api/api-tls';
import {
  type ApiCollectionRoute,
  collectionRoute,
  collectionRouteKey,
} from '@shared/api/api-proxy';
import { ApiCertificates } from '@shared/angular/services/api-certificates/api-certificates';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Settings } from '@shared/angular/services/settings/settings';
import {
  isNetworkLocationAllowed,
  networkLocationRefusal,
  sanitizeNetworkLocations,
} from '@shared/api/network-locations';
import { FileWriteResult } from '@shared/api/file-channels';
import { EMPTY_OPERATION, graphqlBody } from '../api-graphql/graphql-schema';
import { addSoapHeaders } from '../api-soap/soap-request';
import {
  type ApiDynamicVariable,
  type ApiResolvedVariable,
  type ApiVariableReference,
  type ApiVariableScope,
  type ApiVariableSources,
  canBuildOn,
  DOTENV_PREFIX,
  DYNAMIC_VARIABLES,
  environmentChain,
  holdsSendTimeSecret,
  promptQuestions,
  referencesDotenv,
  reachedVariables,
  reachesSecret,
  referencesIn,
  resolveReference,
  substituteVariables,
  undefinedReferences,
} from '@shared/api/api-variables';
import {
  type ApiSecretScope,
  authSecretFields,
  documentSecretKey,
  documentSecretPrefix,
  fillAuthSecrets,
  globalSecretKey,
  withoutSecretValues,
} from '@shared/api/api-secrets';
import { ApiHttp } from '../api-http/api-http';
import {
  isUploadBody,
  uploadOf,
  withBytesOnlyRecent,
  withoutSessionParts,
} from '../api-uploads/api-request-bytes';
import { type ResolvedUpload, uploadPaths, uploadScopeOf } from '@shared/api/api-client-bytes';
import { type ApiCookie, cookieApplies } from '@shared/api/api-cookies';
import { ApiSecrets } from '../api-secrets/api-secrets';
import { ApiCredentialOffer } from '../api-secrets/api-credential-offer';
import { ApiFormatOffer } from './api-format-offer';
import {
  ApiCollectionSaveOutcome,
  isCollectionRootName,
  OPENCOLLECTION_ROOT_FILE,
} from '@shared/api/api-collections';
import { displayNameOf } from '@shared/angular/services/api-files/api-files';
import {
  type ApiCredential,
  credentialCandidates,
  credentialKey,
  markedSecret,
} from '../api-secrets/credential-candidates';
import { maskSecretValues, secretForms } from '../api-secrets/secret-masking';
import {
  type ApiCarriedValues,
  type ApiSendScope,
  carriedDetail,
  carriedNames,
  carriedValues,
} from '../api-secrets/carried-values';
import { ApiTls } from '../api-tls/api-tls';
import { ApiVariablePrompts } from '../api-variable-prompts/api-variable-prompts';
import { type ApiScriptDocument, type ApiScriptGate, ApiScripts } from '../api-scripts/api-scripts';
import {
  applyEdits,
  documentSources,
  hasAssertions,
  hasScript,
  keptReport,
  preRequestView,
  responseView,
  scriptVariables,
  sentView,
  substitutedAssertions,
  testReport,
} from '../api-scripts/api-script-runs';
import type { ApiScriptOutcome, ApiScriptPhase, ApiTestReport } from '@shared/api/api-scripts';
import {
  type ApiEffectiveAuth,
  authTexts,
  effectiveAuth,
  effectiveHeaders,
  signingOf,
  upsertField,
  variableLayers,
} from './api-request-scopes';
import type {
  ApiOAuth2Outcome,
  ApiOAuth2Status,
  ResolvedOAuth2,
  ResolvedSigning,
} from '@shared/api/api-auth-types';

/**
 * How many times one send asks for a passphrase before reporting the failure: a wrong passphrase is
 * asked for again, but not for ever.
 */
const PASSPHRASE_ATTEMPTS: number = 3;

/**
 * The most requests remembered as allowed to skip certificate checks; the oldest are dropped first.
 */
const MAX_ALLOWED_UNVERIFIED: number = 1000;

/**
 * The most document and host pairs remembered as allowed to receive `.env` values and global
 * variables; the oldest are dropped first.
 */
const MAX_ALLOWED_SECRET_HOSTS: number = 500;

/**
 * What the agent is told when it asks to send a request only the user may send.
 */
const AGENT_MAY_NOT_SEND: string =
  'Not sent: this request asks the user for a value or reads the .env file, so only the user can send it. Ask them to press Send.';

/**
 * What the agent is told when a request it asked to send needs a secret this computer doesn't have.
 */
const AGENT_SECRET_MISSING: string =
  "Not sent: a secret this request needs isn't kept on this computer, so only the user can send it. Ask them to press Send.";

/**
 * How many rounds a send reads secrets in: a secret's value can reference another secret, and each
 * round reads those the last one found, to the depth the resolver follows references.
 */
const SECRET_ROUNDS: number = 10;

/**
 * What the agent is told when it asks to send a request whose scripts the user hasn't allowed.
 */
const AGENT_SCRIPTS_NOT_ALLOWED: string =
  "Not sent: this request has scripts the user hasn't allowed to run. Ask them to press Send; do not try to work around this.";

/**
 * Names the server an address reaches, for remembering what may be sent to it.
 * @param url The address.
 * @returns Returns its scheme, host and port, or the whole address when it doesn't parse.
 */
function originOf(url: string): string {
  try {
    const parsed: URL = new URL(url);
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}:${effectivePort(parsed)}`;
  } catch {
    return url;
  }
}

/**
 * The most collection proxies remembered as allowed; the oldest are dropped first.
 */
const MAX_ALLOWED_PROXIES: number = 500;

/**
 * The store key untitled workspaces used to share, kept only to hand its contents to the first tab
 * opened after upgrading and then delete it.
 *
 * It was a single global key, so **every** untitled tab read and wrote the same document: two of them
 * showed the same collections and overwrote each other's edits (#417). Nothing writes it any more.
 */
const LEGACY_SCRATCH_KEY: string = 'api-explorer.workspace';

/**
 * How many sends the history keeps. Old entries fall off the end rather than growing without bound.
 */
const BYTES_PER_MIB: number = 1024 * 1024;

/**
 * The default per-request timeout, in milliseconds.
 */
const MS_PER_SECOND: number = 1000;

/**
 * Who asked for a send: the user working in the view, or the agent through its tools. Only the
 * agent's sends are checked against the allowed network locations.
 */
export type SendOrigin = 'user' | 'agent';

/**
 * The name an unsaved workspace goes by, in the tab and in the save dialog.
 */
const UNTITLED_NAME: string = 'Untitled';

/**
 * Removes query parameters by name from an address, leaving every other part of it exactly as it was
 * written — no re-encoding, which would change the address the user is shown.
 * @param url The address.
 * @param names The parameter names to remove, as they were before encoding.
 * @returns Returns the address without them.
 */
function withoutQueryNames(url: string, names: readonly string[]): string {
  const at: number = url.indexOf('?');
  if (at < 0 || names.length === 0) {
    return url;
  }
  const hash: number = url.indexOf('#', at);
  const end: number = hash < 0 ? url.length : hash;
  const removed: ReadonlySet<string> = new Set<string>(names);
  const kept: readonly string[] = url
    .slice(at + 1, end)
    .split('&')
    .filter((pair: string): boolean => {
      const name: string = pair.split('=')[0];
      try {
        return !removed.has(decodeURIComponent(name.replace(/\+/g, ' ')));
      } catch {
        return !removed.has(name);
      }
    });
  return `${url.slice(0, at)}${kept.length === 0 ? '' : `?${kept.join('&')}`}${url.slice(end)}`;
}

/**
 * The name an OAuth 2.0 token goes by in the question before values from this computer are sent.
 */
const OAUTH2_TOKEN_NAME: string = $localize`:Listed among the values a request sends from this computer, for the OAuth 2.0 token it is sent with:OAuth 2.0 access token`;

/**
 * Defines where a send that may carry values from this computer goes, and what it carries.
 */
interface SecretsTarget {
  /**
   * Gets the address it goes to.
   */
  readonly url: string;

  /**
   * Gets who asked for it.
   */
  readonly origin: SendOrigin;

  /**
   * Gets whether it carries an OAuth 2.0 token.
   */
  readonly token?: boolean;

  /**
   * Gets whether a script someone other than the user wrote changed it, which asks whoever sends.
   */
  readonly steered?: boolean;

  /**
   * Gets the files on this computer it uploads, by path (#1672).
   */
  readonly files?: readonly string[];

  /**
   * Lists the cookies the collection's jar adds to it, by name (#1672), asked only when needed.
   */
  readonly cookies?: () => Promise<readonly string[]>;
}

/**
 * Says who may get an OAuth 2.0 token for a send: the user's sends may sign in or refresh, and the
 * agent's only use a token the user already got (#1668), since a flow it could start would open the
 * user's browser or send a secret to a token endpoint of a document's choosing.
 * @param request The request as it goes.
 * @param origin Who asked for the send.
 * @returns Returns the request, its OAuth 2.0 told whether it may get a token.
 */
function withTokenAcquisition(
  request: ResolvedHttpRequest,
  origin: SendOrigin,
): ResolvedHttpRequest {
  return request.signing?.kind === 'oauth2'
    ? { ...request, signing: { ...request.signing, acquire: origin === 'user' } }
    : request;
}

/**
 * Defines whose OAuth 2.0 token is meant: a request's (its own auth's, or the one it inherits), or a
 * collection's or folder's.
 */
export type ApiTokenTarget = { readonly requestId: string } | { readonly folderId: string };

/**
 * Defines what a send knows that a preview doesn't: the answers to its prompts and the values of the
 * `.env` file.
 */
export interface ApiSendValues {
  /**
   * Gets the answers to the request's `{{?Question}}` prompts, by question.
   */
  readonly prompts?: ReadonlyMap<string, string>;

  /**
   * Gets the values of the `.env` file beside the document, by name.
   */
  readonly dotenv?: ReadonlyMap<string, string>;

  /**
   * Gets the values of the secrets the send reaches, read from the keychain, by key.
   */
  readonly secrets?: ReadonlyMap<string, string>;
}

/**
 * Defines one reference a request makes, as its Variables tab and its hover show it.
 */
export interface ApiVariableUse {
  /**
   * Gets the reference.
   */
  readonly reference: ApiVariableReference;

  /**
   * Gets what it resolves to now, or undefined when it has no value yet. A dynamic or prompt
   * reference has none until the send; a `.env` one has a masked value.
   */
  readonly resolved: ApiResolvedVariable | undefined;
}

/**
 * A collection or folder just added to a workspace, as the tree is told of it.
 */
export interface ApiAddedFolder {
  /**
   * Gets the identifier of the collection or folder.
   */
  readonly id: string;
}

/**
 * Drops what a kept history entry has no room for: a response's body, the headers and body that
 * were sent, and its scripts' console and the values its assertions read. The auth's own header and query value are already out of the entry (see
 * {@link ApiWorkspace.historyEntry}); the rest of what was sent stays in the session, since a header
 * the user wrote by hand may hold a substituted secret of its own.
 * @param entry The entry.
 * @returns Returns the entry as it is kept.
 */
function withoutBody(entry: ApiHistoryEntry): ApiHistoryEntry {
  const kept: ApiHistoryEntry = {
    id: entry.id,
    requestId: entry.requestId,
    name: entry.name,
    method: entry.method,
    url: entry.url,
    at: entry.at,
    outcome: entry.outcome,
    ...(entry.tests === undefined ? {} : { tests: keptReport(entry.tests) }),
  };
  if (kept.outcome.kind !== 'response') {
    return kept;
  }
  return { ...kept, outcome: { ...withoutSessionParts(kept.outcome), body: '' } };
}

/**
 * Picks the body kind a request opened as sent is edited as, from the content type it was sent with,
 * so a JSON body comes back as JSON rather than as plain text.
 * @param headers The headers that were sent.
 * @param body The body that was sent, or null.
 * @returns Returns the body kind.
 */
function sentBodyKind(
  headers: Readonly<Record<string, string>>,
  body: string | null,
): HttpBodyKind {
  if (body === null) {
    return 'none';
  }
  const type: string =
    Object.entries(headers)
      .find(([name]: [string, string]): boolean => name.toLowerCase() === 'content-type')?.[1]
      .toLowerCase() ?? '';
  if (type.includes('json')) {
    return 'json';
  }
  return type.includes('xml') ? 'xml' : 'text';
}

/**
 * Mints an identifier for a folder, request, environment, field or history entry.
 * @returns Returns a new unique identifier.
 */
function newId(): string {
  return crypto.randomUUID();
}

/**
 * Reads the file name out of a path, on either platform's separator.
 * @param path The path to read, or null.
 * @returns Returns the file name, or null when there is no path.
 */
function fileNameOf(path: string | null): string | null {
  return path === null ? null : (/[^\\/]*$/.exec(path)?.[0] ?? path);
}

/**
 * Suggests the folder a document is saved to as an OpenCollection collection (#1675): beside the
 * `*.api.json` file it came from, named after it; the folder it is already in; or `Untitled`.
 * @param path The path the document is bound to, or null while it is untitled.
 * @returns Returns the folder's path, or its name alone for an untitled document.
 */
function suggestedFolderOf(path: string | null): string {
  if (path === null) {
    return UNTITLED_NAME;
  }
  if (isCollectionRootName(path)) {
    return path.slice(0, path.length - OPENCOLLECTION_ROOT_FILE.length - 1);
  }
  return path.toLowerCase().endsWith(API_DOCUMENT_SUFFIX)
    ? path.slice(0, -API_DOCUMENT_SUFFIX.length)
    : path;
}

/**
 * Builds an editable name/value row.
 * @param name The field name.
 * @param value The field value.
 * @returns Returns the new field, enabled.
 */
export function newField(name: string = '', value: string = ''): HttpField {
  return { id: newId(), name, value, enabled: true };
}

/**
 * Puts a value into one row of a list: how a secret made plain again gets its value back.
 * @param fields The rows, or undefined.
 * @param rowId The row's identifier.
 * @param value The value.
 * @returns Returns the rows.
 */
function withRowValue(
  fields: readonly HttpField[] | undefined,
  rowId: string,
  value: string,
): readonly HttpField[] {
  return (fields ?? []).map((field: HttpField): HttpField =>
    field.id === rowId ? { ...field, value } : field,
  );
}

/**
 * Puts a value into one of an auth's fields: how a secret field made plain again gets its value back.
 * @param auth The auth.
 * @param field The field.
 * @param value The value.
 * @returns Returns the auth; unchanged when its scheme has no such field.
 */
function withAuthValue(auth: HttpAuth, field: string, value: string): HttpAuth {
  return field in auth ? { ...auth, [field]: value } : auth;
}

/**
 * The API Explorer's document model: the collections, requests, environments and history of one API
 * Explorer tab, the resolution of a saved request into something sendable, and the sending itself.
 *
 * It is deliberately the only place that understands variables. The engine in main is handed a
 * finished request and holds no opinion about `{{base_url}}`; the panels edit and display; this sits
 * between them. That boundary is what lets the agent create a request through the same API a user
 * does, and what would let a second transport (gRPC, GraphQL) reuse the tree without reusing the HTTP
 * semantics.
 *
 * It is also the tab's *document*, and behaves like every other document in Studio: edits mark it
 * dirty, closing it offers to save, and saving an untitled one asks where. Opened from a `*.api.json`
 * or saved to one, it is bound to that file from then on.
 *
 * **Each tab is a distinct workspace** — one suite of endpoints, the way a second window of an API
 * client is a second workspace rather than another view of the first. Untitled workspaces used to
 * auto-save to one shared session key, which made every untitled tab the same document: two of them
 * showed the same collections and overwrote each other's edits (#417). Nothing is shared now, and the
 * cost is that an untitled scratch is unsaved work rather than something that quietly reappears — so
 * it asks to be saved on the way out instead of being kept somewhere the user cannot see it.
 *
 * Provided by the API Explorer view, so it lives exactly as long as the tab.
 */
@Service()
export class ApiWorkspace {
  /**
   * Holds the persistence store.
   */
  private readonly store: SettingsStore = inject(SettingsStore);

  /**
   * Holds the request engine client.
   */
  private readonly http: ApiHttp = inject(ApiHttp);

  /**
   * Holds the file system the document is saved through.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the settings the agent's allowed network locations are read from.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the history kept across sessions, and the file's indentation's source.
   */
  private readonly remembered: RememberedState = inject(RememberedState);

  /**
   * Holds what EditorConfig says about the document's file.
   */
  private readonly editorConfigs: EditorConfigs = inject(EditorConfigs);

  /**
   * Holds the certificate files the user has allowed, and the passphrases the main process keeps.
   */
  private readonly certificates: ApiCertificates = inject(ApiCertificates);

  /**
   * Holds the TLS dialogs, which ask for a passphrase a send finds missing.
   */
  private readonly tls: ApiTls = inject(ApiTls);

  /**
   * Holds the questions a request's prompts ask at send time.
   */
  private readonly prompter: ApiVariablePrompts = inject(ApiVariablePrompts);

  /**
   * Holds the secrets kept on this computer, and what moves values between the document and them.
   */
  private readonly secrets: ApiSecrets = inject(ApiSecrets);

  /**
   * Holds the one-time offer to move values that look like credentials into secrets.
   */
  private readonly credentialOffer: ApiCredentialOffer = inject(ApiCredentialOffer);

  /**
   * Holds the offer to move a document saved in one file to a folder (#1675), and what is said about
   * a save to a folder.
   */
  private readonly formatOffer: ApiFormatOffer = inject(ApiFormatOffer);

  /**
   * Holds the request scripts: who wrote each, whether it may run, and running it.
   */
  private readonly scripts: ApiScripts = inject(ApiScripts);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the global variables: kept in Studio, across launches and across every API document, and
   * never written into a file.
   */
  private readonly globalsSignal: WritableSignal<readonly HttpField[]> =
    this.remembered.acrossLaunches<readonly HttpField[]>('apiExplorer.globalVariables', []);

  /**
   * Holds the runtime variables: set by the agent (or, later, a script) for this session, winning over
   * every other scope, and never saved.
   */
  private readonly runtimeSignal: WritableSignal<ReadonlyMap<string, string>> = signal<
    ReadonlyMap<string, string>
  >(new Map<string, string>());

  /**
   * Holds the names in the `.env` file beside the document, or null until a send has read it — a
   * document opened from anywhere doesn't have the file beside it read before the user sends. Names
   * only: the values are read at send time and kept no longer than the send.
   */
  private readonly dotenvNamesSignal: WritableSignal<readonly string[] | null> = signal<
    readonly string[] | null
  >(null);

  /**
   * Gets the global variables.
   */
  public readonly globalVariables: Signal<readonly HttpField[]> = this.globalsSignal.asReadonly();

  /**
   * Gets the runtime variables, by name.
   */
  public readonly runtimeVariables: Signal<ReadonlyMap<string, string>> =
    this.runtimeSignal.asReadonly();

  /**
   * Gets the names in the `.env` file beside the document, or null until a send has read it.
   */
  public readonly dotenvNames: Signal<readonly string[] | null> =
    this.dotenvNamesSignal.asReadonly();

  /**
   * Holds the document's own identifier, which its secrets are kept in the keychain under: minted for
   * a new document and read from the file of an opened one, so moving or renaming the file keeps them.
   */
  private documentIdValue: string = newId();

  /**
   * Holds the name this workspace's allows are remembered by while it is untitled.
   */
  private readonly untitledKey: string = `untitled:${newId()}`;

  /**
   * Holds the collections and folders.
   */
  private readonly foldersSignal: WritableSignal<readonly ApiFolder[]> = signal<
    readonly ApiFolder[]
  >([]);

  /**
   * Holds the saved requests.
   */
  private readonly requestsSignal: WritableSignal<readonly ApiRequest[]> = signal<
    readonly ApiRequest[]
  >([]);

  /**
   * Holds the environments.
   */
  private readonly environmentsSignal: WritableSignal<readonly ApiEnvironment[]> = signal<
    readonly ApiEnvironment[]
  >([]);

  /**
   * Holds the active environment's identifier, or null when none is active.
   */
  private readonly activeEnvironmentIdSignal: WritableSignal<string | null> = signal<string | null>(
    null,
  );

  /**
   * Holds the send history, most recent first.
   */
  private readonly historySignal: WritableSignal<readonly ApiHistoryEntry[]> = signal<
    readonly ApiHistoryEntry[]
  >([]);

  /**
   * Holds the latest outcome per request id, so a request tab still shows its last response after the
   * user switches away and back.
   */
  private readonly outcomesSignal: WritableSignal<ReadonlyMap<string, HttpOutcome>> = signal<
    ReadonlyMap<string, HttpOutcome>
  >(new Map<string, HttpOutcome>());

  /**
   * Holds the ids of requests whose send is still gathering what it needs — its questions answered,
   * its `.env` read — and has not yet gone out, so a cancel meanwhile can stop it going at all.
   */
  private readonly preparing: Set<string> = new Set<string>();

  /**
   * Holds whether the document came from a file — opened, not written in this tab — so what it says
   * may be anyone's rather than the user's.
   */
  private fromFile: boolean = false;

  /**
   * Holds what is known of the OAuth 2.0 tokens the main process keeps, by owner (see
   * {@link tokenOwner}): never a token, only whether one is kept, its last characters and expiry.
   */
  private readonly tokenStatusesSignal: WritableSignal<ReadonlyMap<string, ApiOAuth2Status>> =
    signal<ReadonlyMap<string, ApiOAuth2Status>>(new Map<string, ApiOAuth2Status>());

  /**
   * Holds the requests not written by the user in this tab: created or changed by the agent,
   * imported, or pasted.
   */
  private readonly distrusted: Set<string> = new Set<string>();

  /**
   * Holds the names of the variables the agent set this session, in whichever scope.
   */
  private readonly agentVariables: Set<string> = new Set<string>();

  /**
   * Holds the ids of requests currently in flight, so their tabs can show progress and offer a cancel.
   */
  private readonly inFlightSignal: WritableSignal<ReadonlySet<string>> = signal<
    ReadonlySet<string>
  >(new Set<string>());

  /**
   * Holds the absolute path this workspace is saved to, or null while it is untitled.
   */
  private readonly filePathSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds whether the workspace has edits that have not been written to a file — including an
   * untitled one, which has no file to be out of step with but is unsaved work all the same.
   */
  private readonly dirtySignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the collection or folder most recently added in this tab, or null before any is.
   */
  private readonly addedSignal: WritableSignal<ApiAddedFolder | null> =
    signal<ApiAddedFolder | null>(null);

  /**
   * Gets the collection or folder most recently added in this tab — by the user, from any surface, or
   * by the agent — or null before any is, and again once a document is loaded. A fresh object each
   * time, so adding is an event the tree can tell from what it has already seen; what a loaded file
   * holds was not added, and the tree leaves its folders as they are.
   */
  public readonly added: Signal<ApiAddedFolder | null> = this.addedSignal.asReadonly();

  /**
   * Gets the absolute path this workspace is saved to, or null while it is untitled.
   */
  public readonly filePath: Signal<string | null> = this.filePathSignal.asReadonly();

  /**
   * Gets whether the workspace has edits not yet written to a file. True for an edited untitled
   * workspace too: it has no file to be out of step with, but it is unsaved work, and since #417 there
   * is no session store quietly holding it.
   */
  public readonly dirty: Signal<boolean> = this.dirtySignal.asReadonly();

  /**
   * Gets the workspace's display name: its file name once saved, otherwise `Untitled`.
   */
  public readonly documentName: Signal<string> = computed((): string => {
    const path: string | null = this.filePathSignal();
    return path === null ? UNTITLED_NAME : displayNameOf(path);
  });

  /**
   * Gets the collections and folders.
   */
  public readonly folders: Signal<readonly ApiFolder[]> = this.foldersSignal.asReadonly();

  /**
   * Gets the saved requests.
   */
  public readonly requests: Signal<readonly ApiRequest[]> = this.requestsSignal.asReadonly();

  /**
   * Gets the environments.
   */
  public readonly environments: Signal<readonly ApiEnvironment[]> =
    this.environmentsSignal.asReadonly();

  /**
   * Gets the identifier of the active environment, or null when none is active.
   */
  public readonly activeEnvironmentId: Signal<string | null> =
    this.activeEnvironmentIdSignal.asReadonly();

  /**
   * Gets the send history, most recent first.
   */
  public readonly history: Signal<readonly ApiHistoryEntry[]> = this.historySignal.asReadonly();

  /**
   * Gets the ids of the requests currently in flight.
   */
  public readonly inFlight: Signal<ReadonlySet<string>> = this.inFlightSignal.asReadonly();

  /**
   * Gets the active environment, or null when none is active.
   */
  public readonly activeEnvironment: Signal<ApiEnvironment | null> = computed(
    (): ApiEnvironment | null => {
      const id: string | null = this.activeEnvironmentIdSignal();
      return (
        this.environmentsSignal().find(
          (environment: ApiEnvironment): boolean => environment.id === id,
        ) ?? null
      );
    },
  );

  /**
   * Starts an untitled workspace: the scratch left by an older build if there is one, otherwise empty,
   * or with a starter collection and environment while Start New Workspaces With Sample Content is on.
   *
   * Either way it starts clean. Neither a seed nor an adopted scratch is work the user has done in
   * this tab, and a workspace that arrived dirty would ask to be saved before it had been touched.
   */
  public constructor() {
    const legacy: ApiDocument | null = this.adoptLegacyScratch();
    if (legacy === null && this.settings.get('apiExplorer.sampleContent')) {
      this.seed();
    }
    this.dirtySignal.set(false);
    void this.secrets.refresh(this.secretKeys());
    // So a passphrase is not forgotten while one of this tab's collections still names its file.
    inject(DestroyRef).onDestroy(
      this.certificates.registerSecretPaths((): readonly string[] =>
        this.foldersSignal().flatMap((folder: ApiFolder): readonly string[] =>
          (folder.tls?.clientCertificates ?? []).map(secretPathOf),
        ),
      ),
    );
  }

  /**
   * Takes over the single scratch document older builds shared between every untitled tab, and removes
   * it so the next tab opened gets a workspace of its own.
   *
   * A one-time migration, and the whole of it: the first untitled tab opened after upgrading keeps
   * whatever was in the old shared scratch, and nobody loses work to the fix. There is nothing to do on
   * a profile that never had one.
   * @returns Returns the adopted document, or null when there was none.
   */
  private adoptLegacyScratch(): ApiDocument | null {
    const legacy: ApiDocument | null = this.store.get<ApiDocument | null>(LEGACY_SCRATCH_KEY, null);
    if (legacy === null) {
      return null;
    }
    this.store.remove(LEGACY_SCRATCH_KEY);
    this.foldersSignal.set(legacy.folders);
    this.requestsSignal.set(legacy.requests);
    this.environmentsSignal.set(legacy.environments);
    this.activeEnvironmentIdSignal.set(legacy.activeEnvironmentId);
    this.log.info(
      'api-explorer.workspace',
      'Adopted the shared scratch workspace from an older build',
      {
        collections: legacy.folders.length,
        requests: legacy.requests.length,
      },
    );
    return legacy;
  }

  /**
   * Loads a document read from disk, replacing everything this workspace holds and binding it to the
   * file it came from. From here on the file — not the session store — is where edits are saved, and
   * they are saved when the user says so.
   * @param document The document to load.
   * @param path The absolute path it was read from.
   */
  public load(document: ApiDocument, path: string): void {
    this.tls.forgetAuthored();
    this.documentIdValue = document.id ?? newId();
    this.foldersSignal.set(document.folders);
    this.requestsSignal.set(document.requests);
    this.environmentsSignal.set(document.environments);
    this.activeEnvironmentIdSignal.set(document.activeEnvironmentId);
    this.historySignal.set(
      this.settings.get('apiExplorer.keepHistory') ? this.keptHistory(path)() : [],
    );
    this.filePathSignal.set(path);
    this.addedSignal.set(null);
    this.dirtySignal.set(false);
    this.fromFile = true;
    // Its .env names are read at its first send, not on opening: a document opened from anywhere
    // shouldn't have the file beside it read before the user has sent anything.
    this.dotenvNamesSignal.set(null);
    // Every keychain call waits until main has said whether another file shares this id; so the
    // editors can say which secrets aren't kept on this computer once it has.
    const claimed: Promise<void> = this.claimOpened(path);
    this.secrets.hold(claimed);
    void claimed.then((): Promise<void> => this.secrets.refresh(this.secretKeys()));
    this.log.info('api-explorer.workspace', 'Loaded API document', {
      path,
      collections: document.folders.length,
      requests: document.requests.length,
    });
    // A document in one file is offered the folder format, once: it keeps saving to its file until
    // the user takes the offer up, so nothing changes in their repository unasked (#1675).
    if (!isCollectionRootName(path)) {
      this.formatOffer.offer(this.documentIdValue, (): void => {
        void this.saveAs();
      });
    }
  }

  /**
   * Saves the workspace to its file, asking for one first when it is still untitled. A document opened
   * from a `*.api.json` file is saved back to that file, so a teammate on an older build can still
   * open it; Save As is what moves it to a folder (#1675).
   * @returns Returns a promise resolving true when the document was written, or false when the save
   * was cancelled or failed.
   */
  public async save(): Promise<boolean> {
    const path: string | null = this.filePathSignal();
    if (path === null) {
      return this.saveAs();
    }
    return isCollectionRootName(path) ? this.writeCollection(path) : this.write(path);
  }

  /**
   * Saves the workspace to a newly chosen folder as an OpenCollection collection, one file per
   * request (#1675), binding it to that folder from then on. A document opened from a `*.api.json`
   * file is converted by this, and the file is left as it was.
   * @returns Returns a promise resolving true when the document was written, or false when the dialog
   * was cancelled or the write failed.
   */
  public async saveAs(): Promise<boolean> {
    const from: string | null = this.filePathSignal();
    const outcome: ApiCollectionSaveOutcome = await this.http.saveCollectionAs(
      this.toDocument(),
      suggestedFolderOf(from),
    );
    if (outcome.kind === 'cancelled') {
      return false;
    }
    const saved: boolean = this.collectionSaved(outcome);
    if (saved && from !== null && !isCollectionRootName(from)) {
      this.formatOffer.converted(fileNameOf(from) ?? from);
    }
    return saved;
  }

  /**
   * Saves the workspace to the OpenCollection folder it is bound to; main writes only the files that
   * changed.
   * @param path The folder's `opencollection.yml`.
   * @returns Returns a promise resolving true when the folder was written.
   */
  private async writeCollection(path: string): Promise<boolean> {
    let outcome: ApiCollectionSaveOutcome;
    try {
      outcome = await this.http.saveCollection(path, this.toDocument());
    } catch (error: unknown) {
      this.log.warn('api-explorer.workspace', 'Save failed', { path, error });
      return false;
    }
    return this.collectionSaved(outcome);
  }

  /**
   * Binds the workspace to the folder a save wrote, or reports why it didn't.
   * @param outcome How the save went.
   * @returns Returns true when it was saved.
   */
  private collectionSaved(outcome: ApiCollectionSaveOutcome): boolean {
    if (outcome.kind !== 'saved') {
      this.log.warn('api-explorer.workspace', 'Save failed', outcome);
      if (outcome.kind === 'occupied') {
        this.formatOffer.occupied();
      }
      return false;
    }
    this.bindSaved(outcome.path);
    this.log.info('api-explorer.workspace', 'Saved API collection folder', {
      path: outcome.path,
      written: outcome.written.length,
      removed: outcome.removed.length,
    });
    return true;
  }

  /**
   * Serialises the workspace as the document written to disk. History is excluded: it is a session's
   * working record, not part of what a user saves. So is every secret's value, whatever the editor
   * holds: the file records only which variables and auth fields are secrets.
   * @returns Returns the document.
   */
  public toDocument(): ApiDocument {
    return withoutSecretValues({
      kind: API_DOCUMENT_KIND,
      version: apiDocumentVersion(this.foldersSignal()),
      id: this.documentIdValue,
      folders: this.foldersSignal(),
      requests: this.requestsSignal(),
      environments: this.environmentsSignal(),
      activeEnvironmentId: this.activeEnvironmentIdSignal(),
    });
  }

  /**
   * Names the document files are chosen for: a file the user chose for one document is never sent by
   * another (#1672).
   * @returns Returns the scope.
   */
  public uploadScope(): string {
    return uploadScopeOf(this.filePathSignal(), this.documentId());
  }

  /**
   * Names the cookie jar of a request's collection: each collection has one of its own, kept by the
   * main process, never in the file (#1672).
   * @param request The request.
   * @returns Returns the jar's name, or null for a request outside a collection.
   */
  public cookieJarOf(request: ApiRequest): string | null {
    const collection: ApiFolder | undefined = this.collectionOf(request.parentId);
    return collection === undefined ? null : `${this.documentId()}:${collection.id}`;
  }

  /**
   * Gets the document's own identifier, which its secrets are kept under.
   * @returns Returns the identifier.
   */
  public documentId(): string {
    return this.documentIdValue;
  }

  /**
   * Names the keychain entry of a secret variable.
   * @param scope The scope it is in.
   * @param ownerId The environment, collection, folder or request holding it; ignored for a global.
   * @param rowId Its row's identifier.
   * @returns Returns the key.
   */
  public variableSecretKey(scope: ApiVariableScope, ownerId: string, rowId: string): string {
    if (scope === 'global' || scope === 'runtime') {
      return globalSecretKey(rowId);
    }
    // A collection is a folder with no parent: one scope for both, so the key never depends on where
    // a folder sits in the tree.
    const held: ApiSecretScope = scope === 'collection' ? 'folder' : scope;
    return documentSecretKey(this.documentIdValue, held, ownerId, rowId);
  }

  /**
   * Names the keychain entry of a secret auth field.
   * @param ownerId The collection, folder or request whose auth it is.
   * @param field The field.
   * @returns Returns the key.
   */
  public authSecretKey(ownerId: string, field: string): string {
    return documentSecretKey(this.documentIdValue, 'auth', ownerId, field);
  }

  /**
   * Lists the keys of every secret this tab can see: the document's variables and auth fields marked
   * secret, and the secret globals.
   * @returns Returns the keys.
   */
  private secretKeys(): readonly string[] {
    const rows: (
      scope: ApiVariableScope,
      ownerId: string,
      fields: readonly HttpField[] | undefined,
    ) => readonly string[] = (
      scope: ApiVariableScope,
      ownerId: string,
      fields: readonly HttpField[] | undefined,
    ): readonly string[] =>
      (fields ?? [])
        .filter((field: HttpField): boolean => field.secret === true)
        .map((field: HttpField): string => this.variableSecretKey(scope, ownerId, field.id));
    const auth: (ownerId: string, value: HttpAuth | undefined) => readonly string[] = (
      ownerId: string,
      value: HttpAuth | undefined,
    ): readonly string[] =>
      authSecretFields(value).map((field: string): string => this.authSecretKey(ownerId, field));
    return [
      ...this.environmentsSignal().flatMap((environment: ApiEnvironment): readonly string[] =>
        rows('environment', environment.id, environment.variables),
      ),
      ...this.foldersSignal().flatMap((folder: ApiFolder): readonly string[] => [
        ...rows(folder.parentId === null ? 'collection' : 'folder', folder.id, folder.variables),
        ...auth(folder.id, folder.auth),
      ]),
      ...this.requestsSignal().flatMap((request: ApiRequest): readonly string[] => [
        ...rows('request', request.id, request.variables),
        ...auth(request.id, request.auth),
      ]),
      ...rows('global', '', this.globalsSignal()),
    ];
  }

  /**
   * Finds the indentation a document is written with: EditorConfig's where it has a say, otherwise
   * what the JSON language is set to.
   * @param path The absolute path being written.
   * @returns Returns a promise resolving what `JSON.stringify` is told to indent with.
   */
  private async indentation(path: string): Promise<string | number> {
    const json: TextEditorSettings = this.settings.resolveSettingsForLanguage('json');
    const honoured: boolean = this.settings.get('textEditor.honourEditorConfig');
    const config: EditorConfigProperties | null = honoured
      ? (await this.editorConfigs.resolve(path)).properties
      : null;
    const tabs: boolean =
      config?.indentStyle === undefined ? !json.insertSpaces : config.indentStyle === 'tab';
    const size: number | 'tab' | undefined = config?.indentSize;
    return tabs ? '\t' : typeof size === 'number' ? size : (config?.tabWidth ?? json.tabSize);
  }

  /**
   * Writes the document to a path and binds the workspace to it.
   * @param path The absolute path to write to.
   * @returns Returns a promise resolving true when the write succeeded.
   */
  private async write(path: string): Promise<boolean> {
    const content: string = `${JSON.stringify(this.toDocument(), null, await this.indentation(path))}\n`;
    let result: FileWriteResult;
    try {
      result = await this.fileSystem.write(path, content);
    } catch (error: unknown) {
      // A bridge that fails outright is a failed save: the ribbon's save awaits nothing.
      this.log.warn('api-explorer.workspace', 'Save failed', { path, error });
      return false;
    }
    if (!result.success) {
      this.log.warn('api-explorer.workspace', 'Save failed', { path });
      return false;
    }
    this.bindSaved(path);
    this.log.info('api-explorer.workspace', 'Saved API document', { path });
    return true;
  }

  /**
   * Binds the workspace to where it was just saved: what the user allowed for the old file is carried
   * to the new one, the document is clean, and what follows a save is done.
   * @param path The absolute path saved to: a `*.api.json` file, or a folder's `opencollection.yml`.
   */
  private bindSaved(path: string): void {
    this.carryAllowedToFile(this.filePathSignal(), path);
    this.filePathSignal.set(path);
    this.dirtySignal.set(false);
    void this.afterSave(path);
  }

  /**
   * Does what follows a save: tells main the document's id now lives at this path too, and offers to
   * move credentials into secrets — only where the keychain keeps them across launches, since moving
   * them where it doesn't would lose them when Studio quits.
   * @param path Where the document was saved.
   * @returns Returns a promise resolving once done.
   */
  private async afterSave(path: string): Promise<void> {
    // The id as saved, recorded only once the open question is answered, and never one refused: a
    // save while the question is up — the user's, or the agent's — would otherwise record a file that
    // borrowed an id as one of its rightful places.
    const id: string = this.documentIdValue;
    await this.secrets.settled();
    try {
      if (!this.secrets.isRefused(documentSecretPrefix(id))) {
        await this.http.claimDocument(id, path, 'save');
      }
    } catch (error: unknown) {
      this.log.error(
        'api-explorer.workspace',
        'Could not record where the document was saved',
        error,
      );
    }
    if (await this.secrets.persistentNow()) {
      this.credentialOffer.offer(this.documentIdValue, this.toDocument(), (): void => {
        void this.moveCredentialsToSecrets();
      });
    }
  }

  /**
   * Asks main whether another file on disk shares the id of the document just opened, and if one does,
   * asks the user whether this one may use its secrets. A file's id is in the file for anyone to copy;
   * without this, a file that borrows another document's id would be sent with its secrets, could
   * overwrite them through a secret field, and could read one out by making a row plain. Refused, the
   * document gets an id of its own and is saved with it, and the borrowed id's secrets are never
   * touched from this tab. When main can't answer — the path is too long, the profile can't be
   * written — it fails closed, the same way: an id that can't be checked is never used.
   * @param path Where the document was opened.
   * @returns Returns a promise resolving once settled.
   */
  private async claimOpened(path: string): Promise<void> {
    const id: string = this.documentIdValue;
    let claim: ApiDocumentClaim;
    try {
      claim = await this.http.claimDocument(id, path, 'open');
    } catch (error: unknown) {
      this.log.error(
        'api-explorer.workspace',
        'Could not check where the document was opened',
        error,
      );
      await this.disownId(id, path);
      return;
    }
    if (claim.status !== 'shared') {
      return;
    }
    const share: boolean = await this.fileSystem.confirmDestructive({
      title: $localize`:Title of the question when an opened API document has the same id as another file, so would share its secrets:Shared Secrets`,
      message: $localize`:Question when an opened API document would share the secrets of another file; the placeholder is that file's name:This file shares secrets with ${claim.otherName}:file:. Use them?`,
      detail: $localize`:Detail of the question when an opened API document would share the secrets of another file:A copy of a document shares its secrets. A file from someone else can claim to be a copy, to send your secrets where it chooses. Only use them if you made this copy.`,
      confirmLabel: $localize`:Button that lets an opened API document use the secrets of the file it shares an id with:Use Them`,
    });
    this.log.info('api-explorer.workspace', 'Asked whether a document may share secrets', {
      share,
    });
    if (share) {
      try {
        await this.http.shareDocument(id, path);
        return;
      } catch (error: unknown) {
        this.log.error('api-explorer.workspace', 'Could not record a shared document', error);
      }
    }
    await this.disownId(id, path);
  }

  /**
   * Stops this tab using an id's secrets, and gives the document an id of its own, saved to its file.
   * @param id The id given up.
   * @param path Where the document was opened.
   * @returns Returns a promise resolving once done.
   */
  private async disownId(id: string, path: string): Promise<void> {
    this.secrets.refuse(documentSecretPrefix(id));
    if (this.documentIdValue === id && this.filePathSignal() === path) {
      this.documentIdValue = newId();
      this.persist();
      await this.write(path);
    }
  }

  /**
   * Moves every value that looks like a credential into the keychain and saves the document, so the
   * file says only that they are secrets: what the offer after a first save does. Each value is kept
   * before any is taken out of the document, so one the keychain refuses is never lost.
   * @returns Returns a promise resolving true once moved and saved; false when nothing was moved, or
   * a value couldn't be kept, or the save didn't happen.
   */
  public async moveCredentialsToSecrets(): Promise<boolean> {
    if (!(await this.secrets.persistentNow())) {
      return false;
    }
    const candidates: readonly ApiCredential[] = credentialCandidates(this.toDocument());
    for (const candidate of candidates) {
      const key: string =
        candidate.kind === 'auth'
          ? this.authSecretKey(candidate.ownerId, candidate.field)
          : this.variableSecretKey(candidate.scope, candidate.ownerId, candidate.rowId);
      if (!(await this.secrets.store(key, candidate.value))) {
        return false;
      }
    }
    if (candidates.length === 0) {
      return false;
    }
    // Only what is still as it was kept: a value edited while the keychain was written stays put.
    const still: ReadonlySet<string> = new Set<string>(
      credentialCandidates(this.toDocument()).map(credentialKey),
    );
    const marked: ApiDocument = markedSecret(
      this.toDocument(),
      candidates.filter((candidate: ApiCredential): boolean => still.has(credentialKey(candidate))),
    );
    this.foldersSignal.set(marked.folders);
    this.requestsSignal.set(marked.requests);
    this.environmentsSignal.set(marked.environments);
    this.persist();
    this.log.info('api-explorer.workspace', 'Moved credentials into secrets', {
      count: candidates.length,
    });
    return this.save();
  }

  /**
   * Forgets every secret this document keeps on this computer, once the user confirms: the values go
   * from the keychain, and the document still says which variables are secrets, so they are asked for
   * again at the next send.
   * @returns Returns a promise resolving how many were forgotten; none when the user said no.
   */
  public async forgetSecrets(): Promise<number> {
    const confirmed: boolean = await this.fileSystem.confirmDestructive({
      title: $localize`:Title of the question before the secrets an API document keeps are forgotten:Forget Secrets`,
      message: $localize`:Question before the secrets an API document keeps on this computer are forgotten:Forget the secrets this document keeps on this computer?`,
      detail: $localize`:Detail of the question before an API document's secrets are forgotten:The document still says which values are secret, and asks for them at the next send. Global variables are kept.`,
      confirmLabel: $localize`:Button that forgets an API document's secrets:Forget`,
    });
    if (!confirmed) {
      return 0;
    }
    const forgotten: number = await this.secrets.forgetDocument(this.documentIdValue);
    this.log.info('api-explorer.workspace', "Forgot the document's secrets", { forgotten });
    return forgotten;
  }

  /**
   * Gets one saved request by identifier.
   * @param id The request identifier.
   * @returns Returns the request, or undefined when no such request is saved.
   */
  public request(id: string): ApiRequest | undefined {
    return this.requestsSignal().find((request: ApiRequest): boolean => request.id === id);
  }

  /**
   * Gets the latest outcome recorded for a request, or null when it has not been sent this session.
   * @param id The request identifier.
   * @returns Returns the outcome, or null.
   */
  public outcome(id: string): HttpOutcome | null {
    return this.outcomesSignal().get(id) ?? null;
  }

  /**
   * Adds a collection (a root folder).
   * @param name The collection name.
   * @returns Returns the new collection.
   */
  public addCollection(name: string): ApiFolder {
    const folder: ApiFolder = { id: newId(), parentId: null, name };
    this.foldersSignal.update((folders: readonly ApiFolder[]): readonly ApiFolder[] => [
      ...folders,
      folder,
    ]);
    this.persist();
    this.addedSignal.set({ id: folder.id });
    return folder;
  }

  /**
   * Adds a folder inside a collection or another folder.
   * @param parentId The identifier of the collection or folder it goes in.
   * @param name The folder name.
   * @returns Returns the new folder, or null when there is no such parent.
   */
  public addFolder(parentId: string, name: string): ApiFolder | null {
    if (!this.hasFolder(parentId)) {
      return null;
    }
    const folder: ApiFolder = { id: newId(), parentId, name };
    this.foldersSignal.update((folders: readonly ApiFolder[]): readonly ApiFolder[] => [
      ...folders,
      folder,
    ]);
    this.persist();
    this.addedSignal.set({ id: folder.id });
    this.log.info('api-explorer.workspace', 'Added folder', { id: folder.id, parentId });
    return folder;
  }

  /**
   * Gets the collections and folders directly inside a collection or folder, in the order they were
   * added.
   * @param parentId The identifier of the collection or folder, or null for the collections.
   * @returns Returns the folders.
   */
  public foldersIn(parentId: string | null): readonly ApiFolder[] {
    return this.foldersSignal().filter(
      (folder: ApiFolder): boolean => folder.parentId === parentId,
    );
  }

  /**
   * Gets the requests directly inside a collection or folder, in the order they were added.
   * @param parentId The identifier of the collection or folder.
   * @returns Returns the requests.
   */
  public requestsIn(parentId: string): readonly ApiRequest[] {
    return this.requestsSignal().filter(
      (request: ApiRequest): boolean => request.parentId === parentId,
    );
  }

  /**
   * Gets a collection or folder and every folder beneath it, however deep.
   *
   * A file that names a folder its own ancestor would loop for ever if walked naively; each folder is
   * visited once, so such a file yields the folders it reaches and stops.
   * @param id The identifier of the collection or folder.
   * @returns Returns the identifiers, the folder's own included.
   */
  public folderAndDescendants(id: string): ReadonlySet<string> {
    const found: Set<string> = new Set<string>([id]);
    const pending: string[] = [id];
    while (pending.length > 0) {
      const parent: string = pending.pop()!;
      for (const folder of this.foldersIn(parent)) {
        if (!found.has(folder.id)) {
          found.add(folder.id);
          pending.push(folder.id);
        }
      }
    }
    return found;
  }

  /**
   * Gets the chain of folders from a request's or folder's collection down to the folder itself, so
   * it can be named as a path (`My API / Users / Admin`).
   * @param id The identifier of the collection or folder.
   * @returns Returns the folders, collection first, or an empty list when the chain is broken.
   */
  public folderPath(id: string): readonly ApiFolder[] {
    const folders: readonly ApiFolder[] = this.foldersSignal();
    const path: ApiFolder[] = [];
    const seen: Set<string> = new Set<string>();
    let current: ApiFolder | undefined = folders.find(
      (folder: ApiFolder): boolean => folder.id === id,
    );
    while (current !== undefined) {
      if (seen.has(current.id)) {
        return [];
      }
      seen.add(current.id);
      path.unshift(current);
      const parent: string | null = current.parentId;
      current =
        parent === null
          ? undefined
          : folders.find((folder: ApiFolder): boolean => folder.id === parent);
    }
    return path[0]?.parentId === null ? path : [];
  }

  /**
   * Moves a request into another collection or folder, placing it last there.
   *
   * The request takes on the TLS and proxy of the collection it lands in, since those belong to the
   * collection rather than to the request: that is the point of moving it between collections.
   * @param id The identifier of the request.
   * @param parentId The identifier of the collection or folder it moves into.
   * @returns Returns true when the request moved.
   */
  public moveRequest(id: string, parentId: string): boolean {
    const request: ApiRequest | undefined = this.request(id);
    if (request === undefined || request.parentId === parentId || !this.hasFolder(parentId)) {
      return false;
    }
    this.requestsSignal.update((requests: readonly ApiRequest[]): readonly ApiRequest[] => [
      ...requests.filter((candidate: ApiRequest): boolean => candidate.id !== id),
      { ...request, parentId },
    ]);
    this.persist();
    this.log.info('api-explorer.workspace', 'Moved request', { id, parentId });
    return true;
  }

  /**
   * Moves a folder, with everything in it, into another collection or folder, placing it last there.
   *
   * A collection is not moved: it carries the TLS and proxy its requests are sent with, which a
   * folder has no place for, so demoting one would silently drop them. Nor is a folder moved into
   * itself or anything beneath it, which would cut it off from its collection.
   * @param id The identifier of the folder.
   * @param parentId The identifier of the collection or folder it moves into.
   * @returns Returns true when the folder moved.
   */
  public moveFolder(id: string, parentId: string): boolean {
    const folder: ApiFolder | undefined = this.foldersSignal().find(
      (candidate: ApiFolder): boolean => candidate.id === id,
    );
    if (
      folder === undefined ||
      folder.parentId === null ||
      folder.parentId === parentId ||
      !this.hasFolder(parentId) ||
      this.folderAndDescendants(id).has(parentId)
    ) {
      return false;
    }
    this.foldersSignal.update((folders: readonly ApiFolder[]): readonly ApiFolder[] => [
      ...folders.filter((candidate: ApiFolder): boolean => candidate.id !== id),
      { ...folder, parentId },
    ]);
    this.persist();
    this.log.info('api-explorer.workspace', 'Moved folder', { id, parentId });
    return true;
  }

  /**
   * Determines whether a collection or folder exists.
   * @param id The identifier.
   * @returns Returns true when it does.
   */
  private hasFolder(id: string): boolean {
    return this.foldersSignal().some((folder: ApiFolder): boolean => folder.id === id);
  }

  /**
   * Adds a request to a collection or folder.
   * @param parentId The identifier of the parent collection or folder.
   * @param values The request's initial values; anything omitted takes an empty default.
   * @returns Returns the new request.
   */
  public addRequest(parentId: string, values: Partial<ApiRequest> = {}): ApiRequest {
    const request: ApiRequest = {
      id: newId(),
      parentId,
      name: values.name ?? 'New request',
      method: values.method ?? 'GET',
      url: values.url ?? '',
      params: values.params ?? [],
      headers: values.headers ?? [],
      body: values.body ?? { kind: 'none', text: '', fields: [] },
      // A new request takes its collection's or folder's auth, so a token set once there reaches it.
      auth: values.auth ?? { kind: 'inherit' },
      description: values.description ?? '',
      ...(values.kind === undefined || values.kind === 'http' ? {} : { kind: values.kind }),
      ...(values.graphql === undefined ? {} : { graphql: values.graphql }),
      ...(values.messages === undefined ? {} : { messages: values.messages }),
      ...(values.grpc === undefined ? {} : { grpc: values.grpc }),
      ...(values.soap === undefined ? {} : { soap: values.soap }),
      ...(values.variables === undefined || values.variables.length === 0
        ? {}
        : { variables: values.variables }),
      ...(values.assertions === undefined || values.assertions.length === 0
        ? {}
        : { assertions: values.assertions }),
      ...(values.preRequestScript === undefined || values.preRequestScript === ''
        ? {}
        : { preRequestScript: values.preRequestScript }),
      ...(values.postResponseScript === undefined || values.postResponseScript === ''
        ? {}
        : { postResponseScript: values.postResponseScript }),
    };
    this.requestsSignal.update((requests: readonly ApiRequest[]): readonly ApiRequest[] => [
      ...requests,
      request,
    ]);
    this.persist();
    this.log.info('api-explorer.workspace', 'Added request', {
      id: request.id,
      method: request.method,
    });
    return request;
  }

  /**
   * Saves what a history entry sent as a request of its own: the method, the address, the headers and
   * the body as they went out, with every variable already substituted. It goes directly beneath the
   * request it came from, so the two can be compared, or into the first collection when that request
   * has gone.
   *
   * The credentials are the exception. What the auth put on the wire — an `Authorization` header, an
   * API key's header or query value — was left out of the entry when it was sent, and the copy takes
   * the original request's auth back as it was written, `{{variables}}` and all. Otherwise saving the
   * document would write a live token into a file that is likely to be committed.
   *
   * An entry kept from an earlier session has only its method and address: its headers and body are
   * not kept (see {@link withoutBody}), so that is all it can give back.
   * @param entry The history entry.
   * @returns Returns the new request.
   */
  public addRequestAsSent(entry: ApiHistoryEntry): ApiRequest {
    const origin: ApiRequest | undefined =
      entry.requestId === null ? undefined : this.request(entry.requestId);
    const parentId: string =
      origin?.parentId ?? this.foldersIn(null)[0]?.id ?? this.addCollection('My API').id;
    const headers: Readonly<Record<string, string>> = entry.sent?.headers ?? {};
    const body: string | null = entry.sent?.body ?? null;
    const copy: ApiRequest = this.addRequest(parentId, {
      name: $localize`:Name of a request made from what a history entry sent; the placeholder is the original request's name:${entry.name}:name: as sent`,
      method: entry.method,
      url: entry.url,
      headers: Object.entries(headers).map(([name, value]: [string, string]): HttpField =>
        newField(name, value),
      ),
      body: { kind: sentBodyKind(headers, body), text: body ?? '', fields: [] },
      auth: entry.sent?.auth ?? { kind: 'none' },
    });
    if (origin !== undefined) {
      this.placeAfter(copy.id, origin.id);
    }
    return copy;
  }

  /**
   * Moves a request to directly beneath another, so a copy sits beside what it was made from.
   * @param id The identifier of the request to move.
   * @param afterId The identifier of the request it goes beneath.
   */
  private placeAfter(id: string, afterId: string): void {
    this.requestsSignal.update((requests: readonly ApiRequest[]): readonly ApiRequest[] => {
      const moved: ApiRequest | undefined = requests.find(
        (request: ApiRequest): boolean => request.id === id,
      );
      const rest: readonly ApiRequest[] = requests.filter(
        (request: ApiRequest): boolean => request.id !== id,
      );
      const at: number = rest.findIndex((request: ApiRequest): boolean => request.id === afterId);
      return moved === undefined || at < 0
        ? requests
        : [...rest.slice(0, at + 1), moved, ...rest.slice(at + 1)];
    });
  }

  /**
   * Applies a partial update to a saved request.
   * @param id The request identifier.
   * @param changes The fields to change.
   */
  public updateRequest(id: string, changes: Partial<ApiRequest>): void {
    const before: ApiRequest | undefined = this.request(id);
    const adopted: Partial<ApiRequest> =
      before === undefined ? changes : this.adoptRequestSecrets(before, changes);
    this.requestsSignal.update((requests: readonly ApiRequest[]): readonly ApiRequest[] =>
      requests.map((request: ApiRequest): ApiRequest =>
        request.id === id ? { ...request, ...adopted } : request,
      ),
    );
    this.persist();
  }

  /**
   * Moves the values of a request's variables and auth fields marked secret into the keychain, and
   * back out of it for those made plain again.
   * @param before The request before the change.
   * @param changes The change.
   * @returns Returns the change, secret values emptied.
   */
  private adoptRequestSecrets(
    before: ApiRequest,
    changes: Partial<ApiRequest>,
  ): Partial<ApiRequest> {
    const id: string = before.id;
    return {
      ...changes,
      ...(changes.variables === undefined
        ? {}
        : {
            variables: this.secrets.adoptRows({
              before: before.variables ?? [],
              after: changes.variables,
              keyOf: (rowId: string): string => this.variableSecretKey('request', id, rowId),
              restore: (rowId: string, value: string): void => {
                const now: ApiRequest | undefined = this.request(id);
                if (now !== undefined) {
                  this.updateRequest(id, { variables: withRowValue(now.variables, rowId, value) });
                }
              },
            }),
          }),
      ...(changes.auth === undefined
        ? {}
        : {
            auth: this.secrets.adoptAuth({
              before: before.auth,
              after: changes.auth,
              keyOf: (field: string): string => this.authSecretKey(id, field),
              restore: (field: string, value: string): void => {
                const now: ApiRequest | undefined = this.request(id);
                if (now !== undefined) {
                  this.updateRequest(id, { auth: withAuthValue(now.auth, field, value) });
                }
              },
            }),
          }),
    };
  }

  /**
   * Sets one of a request's scripts as the user typed it in its editor: a script the user wrote runs
   * without asking.
   * @param id The request identifier.
   * @param phase When the script runs.
   * @param script The script.
   */
  public setScript(id: string, phase: ApiScriptPhase, script: string): void {
    this.scripts.authored(id, phase, script);
    this.updateRequest(
      id,
      phase === 'pre' ? { preRequestScript: script } : { postResponseScript: script },
    );
  }

  /**
   * Gets the results of a request's latest send's assertions and tests.
   * @param id The request identifier.
   * @returns Returns the results, or undefined when its latest send had none to run.
   */
  public testReport(id: string): ApiTestReport | undefined {
    return this.scripts.reports().get(id);
  }

  /**
   * Duplicates a request, placing the copy directly beneath its original.
   *
   * Beneath rather than appended to the end of the collection, because a duplicate is made in order to
   * vary something about the original: sending the copy to the bottom of a long collection separates
   * the two things the user is about to compare. The copy takes a disambiguated name for the same
   * reason — two rows reading `Get user` teach nothing about which is which.
   * @param id The identifier of the request to duplicate.
   * @returns Returns the copy, or null when there is no such request.
   */
  public duplicateRequest(id: string): ApiRequest | null {
    const original: ApiRequest | undefined = this.requestsSignal().find(
      (request: ApiRequest): boolean => request.id === id,
    );
    if (original === undefined) {
      return null;
    }
    const copy: ApiRequest = {
      ...original,
      id: newId(),
      name: this.copyName(
        original.name,
        this.requestsSignal()
          .filter((request: ApiRequest): boolean => request.parentId === original.parentId)
          .map((request: ApiRequest): string => request.name),
      ),
    };
    this.requestsSignal.update((requests: readonly ApiRequest[]): readonly ApiRequest[] => {
      const at: number = requests.findIndex((request: ApiRequest): boolean => request.id === id);
      return [...requests.slice(0, at + 1), copy, ...requests.slice(at + 1)];
    });
    this.persist();
    void this.secrets.copy([
      ...(original.variables ?? [])
        .filter((field: HttpField): boolean => field.secret === true)
        .map((field: HttpField): readonly [string, string] => [
          this.variableSecretKey('request', original.id, field.id),
          this.variableSecretKey('request', copy.id, field.id),
        ]),
      ...authSecretFields(original.auth).map((field: string): readonly [string, string] => [
        this.authSecretKey(original.id, field),
        this.authSecretKey(copy.id, field),
      ]),
    ]);
    // A copy of a request whose skipped check the user made or allowed is the user's too.
    if (
      original.verifyTls === false &&
      (this.tls.isAuthoredUnverified(original.id) ||
        this.allowedUnverified()().includes(this.unverifiedKey(original)))
    ) {
      this.tls.authorUnverified(copy.id);
    }
    this.log.info('api-explorer.workspace', 'Duplicated request', { id, copy: copy.id });
    return copy;
  }

  /**
   * Renames a collection or folder.
   * @param id The folder identifier.
   * @param name The new name.
   */
  public renameFolder(id: string, name: string): void {
    this.foldersSignal.update((folders: readonly ApiFolder[]): readonly ApiFolder[] =>
      folders.map((folder: ApiFolder): ApiFolder =>
        folder.id === id ? { ...folder, name } : folder,
      ),
    );
    this.persist();
  }

  /**
   * Sets a collection's own TLS.
   * @param id The collection identifier.
   * @param tls Its client certificates and authorities; with neither, the collection has none.
   */
  public setCollectionTls(id: string, tls: ApiCollectionTls): void {
    const empty: boolean = tls.clientCertificates.length === 0 && tls.caPaths.length === 0;
    this.foldersSignal.update((folders: readonly ApiFolder[]): readonly ApiFolder[] =>
      folders.map((folder: ApiFolder): ApiFolder => {
        if (folder.id !== id) {
          return folder;
        }
        if (!empty) {
          return { ...folder, tls };
        }
        const { tls: previous, ...rest } = folder;
        return previous === undefined ? folder : rest;
      }),
    );
    this.persist();
  }

  /**
   * Sets how a collection's requests reach their servers.
   * @param id The collection identifier.
   * @param proxy Its own proxy, or undefined for what Settings says.
   */
  public setCollectionProxy(id: string, proxy: ApiCollectionProxy | undefined): void {
    this.foldersSignal.update((folders: readonly ApiFolder[]): readonly ApiFolder[] =>
      folders.map((folder: ApiFolder): ApiFolder => {
        if (folder.id !== id) {
          return folder;
        }
        if (proxy !== undefined) {
          return { ...folder, proxy };
        }
        const { proxy: previous, ...rest } = folder;
        return previous === undefined ? folder : rest;
      }),
    );
    this.persist();
  }

  /**
   * Finds the collection a request or folder is in, walking up from its parent.
   * @param parentId The identifier of the request's or folder's parent.
   * @returns Returns the collection, or undefined when the chain is broken.
   */
  public collectionOf(parentId: string): ApiFolder | undefined {
    const folders: readonly ApiFolder[] = this.foldersSignal();
    const seen: Set<string> = new Set<string>();
    let current: ApiFolder | undefined = folders.find(
      (folder: ApiFolder): boolean => folder.id === parentId,
    );
    while (current !== undefined) {
      if (current.parentId === null) {
        return current;
      }
      // A file that names a folder its own ancestor has no collection, rather than no end.
      if (seen.has(current.id)) {
        return undefined;
      }
      seen.add(current.id);
      const parent: string = current.parentId;
      current = folders.find((folder: ApiFolder): boolean => folder.id === parent);
    }
    return undefined;
  }

  /**
   * Removes a request.
   * @param id The request identifier.
   */
  public removeRequest(id: string): void {
    this.requestsSignal.update((requests: readonly ApiRequest[]): readonly ApiRequest[] =>
      requests.filter((request: ApiRequest): boolean => request.id !== id),
    );
    this.persist();
  }

  /**
   * Removes a collection or folder and everything inside it.
   * @param id The folder identifier.
   */
  public removeFolder(id: string): void {
    const doomed: ReadonlySet<string> = this.folderAndDescendants(id);
    this.foldersSignal.update((folders: readonly ApiFolder[]): readonly ApiFolder[] =>
      folders.filter((folder: ApiFolder): boolean => !doomed.has(folder.id)),
    );
    this.requestsSignal.update((requests: readonly ApiRequest[]): readonly ApiRequest[] =>
      requests.filter((request: ApiRequest): boolean => !doomed.has(request.parentId)),
    );
    this.persist();
  }

  /**
   * Adds what an import made — its collections, folders, requests and environments — after what the
   * workspace already holds. Nothing already here is replaced, even where a name is the same: an
   * import adds, and the user tidies.
   *
   * An imported environment becomes the active one only when none is, as one added by hand does, so
   * importing doesn't change where requests the user already has are sent.
   * @param imported What the import made, with identifiers of its own.
   * @returns Returns the first collection added, or null when the import made none (an environment
   * file).
   */
  public addImported(
    imported: Pick<ApiDocument, 'folders' | 'requests' | 'environments'>,
  ): ApiFolder | null {
    this.foldersSignal.update((folders: readonly ApiFolder[]): readonly ApiFolder[] => [
      ...folders,
      ...imported.folders,
    ]);
    this.requestsSignal.update((requests: readonly ApiRequest[]): readonly ApiRequest[] => [
      ...requests,
      ...imported.requests,
    ]);
    this.environmentsSignal.update(
      (environments: readonly ApiEnvironment[]): readonly ApiEnvironment[] => [
        ...environments,
        ...imported.environments,
      ],
    );
    // Another tool's file chose these, not the user: sending .env values or globals with an imported
    // request, or through an imported variable, asks first (#1667).
    for (const request of imported.requests) {
      this.distrust(request.id);
    }
    for (const environment of imported.environments) {
      for (const variable of environment.variables) {
        this.distrustVariable(variable.name);
      }
    }
    const first: ApiEnvironment | undefined = imported.environments[0];
    if (first !== undefined) {
      this.activeEnvironmentIdSignal.update(
        (active: string | null): string | null => active ?? first.id,
      );
    }
    const collection: ApiFolder | null =
      imported.folders.find((folder: ApiFolder): boolean => folder.parentId === null) ?? null;
    if (collection !== null) {
      this.addedSignal.set({ id: collection.id });
    }
    this.persist();
    this.log.info('api-explorer.workspace', 'Added an import', {
      folders: imported.folders.length,
      requests: imported.requests.length,
      environments: imported.environments.length,
    });
    return collection;
  }

  /**
   * Adds an environment.
   * @param name The environment name.
   * @param variables The environment's initial variables.
   * @returns Returns the new environment.
   */
  public addEnvironment(name: string, variables: readonly HttpField[] = []): ApiEnvironment {
    const environment: ApiEnvironment = { id: newId(), name, variables };
    this.environmentsSignal.update(
      (environments: readonly ApiEnvironment[]): readonly ApiEnvironment[] => [
        ...environments,
        environment,
      ],
    );
    this.activeEnvironmentIdSignal.update(
      (active: string | null): string | null => active ?? environment.id,
    );
    this.persist();
    return environment;
  }

  /**
   * Replaces an environment's variables.
   * @param id The environment identifier.
   * @param variables The variables to store.
   */
  public setVariables(id: string, variables: readonly HttpField[]): void {
    const before: readonly HttpField[] =
      this.environmentsSignal().find(
        (environment: ApiEnvironment): boolean => environment.id === id,
      )?.variables ?? [];
    const adopted: readonly HttpField[] = this.secrets.adoptRows({
      before,
      after: variables,
      keyOf: (rowId: string): string => this.variableSecretKey('environment', id, rowId),
      restore: (rowId: string, value: string): void => {
        const now: ApiEnvironment | undefined = this.environmentsSignal().find(
          (environment: ApiEnvironment): boolean => environment.id === id,
        );
        if (now !== undefined) {
          this.setVariables(id, withRowValue(now.variables, rowId, value));
        }
      },
    });
    this.environmentsSignal.update(
      (environments: readonly ApiEnvironment[]): readonly ApiEnvironment[] =>
        environments.map((environment: ApiEnvironment): ApiEnvironment =>
          environment.id === id ? { ...environment, variables: adopted } : environment,
        ),
    );
    this.persist();
  }

  /**
   * Renames an environment.
   * @param id The environment identifier.
   * @param name The new name.
   */
  public renameEnvironment(id: string, name: string): void {
    this.environmentsSignal.update(
      (environments: readonly ApiEnvironment[]): readonly ApiEnvironment[] =>
        environments.map((environment: ApiEnvironment): ApiEnvironment =>
          environment.id === id ? { ...environment, name } : environment,
        ),
    );
    this.persist();
  }

  /**
   * Duplicates an environment, placing the copy directly beneath its original.
   *
   * The copy is never made active: activating it would silently redirect every subsequent send to a
   * set of variables the user has not yet edited, which is the opposite of why a duplicate is made.
   * @param id The identifier of the environment to duplicate.
   * @returns Returns the copy, or null when there is no such environment.
   */
  public duplicateEnvironment(id: string): ApiEnvironment | null {
    const environments: readonly ApiEnvironment[] = this.environmentsSignal();
    const original: ApiEnvironment | undefined = environments.find(
      (environment: ApiEnvironment): boolean => environment.id === id,
    );
    if (original === undefined) {
      return null;
    }
    const copy: ApiEnvironment = {
      ...original,
      id: newId(),
      name: this.copyName(
        original.name,
        environments.map((environment: ApiEnvironment): string => environment.name),
      ),
    };
    this.environmentsSignal.update(
      (current: readonly ApiEnvironment[]): readonly ApiEnvironment[] => {
        const at: number = current.findIndex(
          (environment: ApiEnvironment): boolean => environment.id === id,
        );
        return [...current.slice(0, at + 1), copy, ...current.slice(at + 1)];
      },
    );
    this.persist();
    void this.secrets.copy(
      original.variables
        .filter((field: HttpField): boolean => field.secret === true)
        .map((field: HttpField): readonly [string, string] => [
          this.variableSecretKey('environment', original.id, field.id),
          this.variableSecretKey('environment', copy.id, field.id),
        ]),
    );
    return copy;
  }

  /**
   * Names a duplicate so it is distinguishable from its original and from any earlier copy.
   *
   * `Get user` becomes `Get user copy`, then `Get user copy 2`, and so on — a suffix the user can read
   * rather than an id fragment. Only names in the same container are considered, since that is where
   * the ambiguity would actually be seen.
   * @param name The original's name.
   * @param taken The names already in use alongside it.
   * @returns Returns a name not already in use.
   */
  private copyName(name: string, taken: readonly string[]): string {
    const used: ReadonlySet<string> = new Set<string>(taken);
    const base: string = `${name} copy`;
    if (!used.has(base)) {
      return base;
    }
    for (let index: number = 2; ; index++) {
      const candidate: string = `${base} ${index}`;
      if (!used.has(candidate)) {
        return candidate;
      }
    }
  }

  /**
   * Removes an environment, clearing the active selection when it was the active one.
   * @param id The environment identifier.
   */
  public removeEnvironment(id: string): void {
    this.environmentsSignal.update(
      (environments: readonly ApiEnvironment[]): readonly ApiEnvironment[] =>
        environments.filter((environment: ApiEnvironment): boolean => environment.id !== id),
    );
    this.activeEnvironmentIdSignal.update((active: string | null): string | null =>
      active === id ? null : active,
    );
    this.persist();
  }

  /**
   * Activates an environment, so subsequent sends resolve their variables from it.
   * @param id The environment identifier, or null to run without one.
   */
  public activateEnvironment(id: string | null): void {
    this.activeEnvironmentIdSignal.set(id);
    this.persist();
    this.log.info('api-explorer.workspace', 'Activated environment', { id });
  }

  /**
   * Makes an environment build on another, or on none. Refused when it would make a loop.
   * @param id The environment.
   * @param baseId The environment it builds on, or null for none.
   * @returns Returns true when the change was made.
   */
  public setEnvironmentBase(id: string, baseId: string | null): boolean {
    const environments: readonly ApiEnvironment[] = this.environmentsSignal();
    if (baseId !== null && !canBuildOn(environments, id, baseId)) {
      return false;
    }
    this.environmentsSignal.set(
      environments.map((environment: ApiEnvironment): ApiEnvironment => {
        if (environment.id !== id) {
          return environment;
        }
        const rest: ApiEnvironment = { ...environment };
        delete (rest as { baseId?: string }).baseId;
        return baseId === null ? rest : { ...rest, baseId };
      }),
    );
    this.persist();
    return true;
  }

  /**
   * Replaces a collection's or folder's variables.
   * @param id The collection or folder.
   * @param variables The variables; none removes the list from the file.
   */
  public setFolderVariables(id: string, variables: readonly HttpField[]): void {
    const adopted: readonly HttpField[] = this.secrets.adoptRows({
      before: this.folder(id)?.variables ?? [],
      after: variables,
      keyOf: (rowId: string): string => this.variableSecretKey('folder', id, rowId),
      restore: (rowId: string, value: string): void => {
        const now: ApiFolder | undefined = this.folder(id);
        if (now !== undefined) {
          this.setFolderVariables(id, withRowValue(now.variables, rowId, value));
        }
      },
    });
    this.updateFolder(id, 'variables', adopted.length === 0 ? undefined : adopted);
  }

  /**
   * Finds a collection or folder.
   * @param id Its identifier.
   * @returns Returns it, or undefined when there is none.
   */
  private folder(id: string): ApiFolder | undefined {
    return this.foldersSignal().find((folder: ApiFolder): boolean => folder.id === id);
  }

  /**
   * Replaces the headers a collection or folder sends with every request beneath it.
   * @param id The collection or folder.
   * @param headers The headers; none removes the list from the file.
   */
  public setFolderHeaders(id: string, headers: readonly HttpField[]): void {
    this.updateFolder(id, 'headers', headers.length === 0 ? undefined : headers);
  }

  /**
   * Sets the auth a collection or folder gives the requests beneath it that inherit theirs.
   * @param id The collection or folder.
   * @param auth The auth, or undefined (or `inherit`) to pass the question up.
   */
  public setFolderAuth(id: string, auth: HttpAuth | undefined): void {
    const adopted: HttpAuth | undefined =
      auth === undefined
        ? undefined
        : this.secrets.adoptAuth({
            before: this.folder(id)?.auth,
            after: auth,
            keyOf: (field: string): string => this.authSecretKey(id, field),
            restore: (field: string, value: string): void => {
              const now: HttpAuth | undefined = this.folder(id)?.auth;
              if (now !== undefined) {
                this.setFolderAuth(id, withAuthValue(now, field, value));
              }
            },
          });
    this.updateFolder(
      id,
      'auth',
      adopted === undefined || adopted.kind === 'inherit' ? undefined : adopted,
    );
  }

  /**
   * Sets or removes one optional field of a collection or folder.
   * @param id The collection or folder.
   * @param key The field.
   * @param value Its value, or undefined to remove it.
   */
  private updateFolder<K extends 'variables' | 'headers' | 'auth'>(
    id: string,
    key: K,
    value: ApiFolder[K] | undefined,
  ): void {
    this.foldersSignal.update((folders: readonly ApiFolder[]): readonly ApiFolder[] =>
      folders.map((folder: ApiFolder): ApiFolder => {
        if (folder.id !== id) {
          return folder;
        }
        const rest: Partial<ApiFolder> = { ...folder };
        delete rest[key];
        return (value === undefined ? rest : { ...rest, [key]: value }) as ApiFolder;
      }),
    );
    this.persist();
  }

  /**
   * Replaces the global variables, which every API document sees.
   * @param variables The variables.
   */
  public setGlobalVariables(variables: readonly HttpField[]): void {
    this.globalsSignal.set(
      this.secrets.adoptRows({
        before: this.globalsSignal(),
        after: variables,
        keyOf: (rowId: string): string => globalSecretKey(rowId),
        restore: (rowId: string, value: string): void => {
          this.setGlobalVariables(withRowValue(this.globalsSignal(), rowId, value));
        },
      }),
    );
  }

  /**
   * Sets a runtime variable: it wins over every other scope, and is gone when the tab closes.
   * @param name The variable's name.
   * @param value Its value.
   */
  public setRuntimeVariable(name: string, value: string): void {
    this.runtimeSignal.update(
      (runtime: ReadonlyMap<string, string>): ReadonlyMap<string, string> =>
        new Map<string, string>([...runtime, [name, value]]),
    );
  }

  /**
   * Forgets every runtime variable.
   */
  public clearRuntimeVariables(): void {
    this.runtimeSignal.set(new Map<string, string>());
  }

  /**
   * Sets a variable in one scope, creating it there or changing its value, as Set as Variable and the
   * agent do.
   * @param scope The scope.
   * @param targetId What holds the scope: the request, the collection or folder, or the environment;
   * ignored for the runtime and global scopes.
   * @param variable The variable's name and value.
   * @returns Returns true when it was set; false when there is no such request, folder or environment.
   */
  public defineVariable(
    scope: ApiVariableScope,
    targetId: string | null,
    variable: { readonly name: string; readonly value: string },
  ): boolean {
    const { name, value } = variable;
    switch (scope) {
      case 'runtime':
        this.setRuntimeVariable(name, value);
        return true;
      case 'global':
        this.setGlobalVariables(upsertField(this.globalsSignal(), name, value, newId));
        return true;
      case 'request': {
        const request: ApiRequest | undefined =
          targetId === null ? undefined : this.request(targetId);
        if (request !== undefined) {
          this.updateRequest(request.id, {
            variables: upsertField(request.variables ?? [], name, value, newId),
          });
        }
        return request !== undefined;
      }
      case 'folder':
      case 'collection': {
        const folder: ApiFolder | undefined = this.foldersSignal().find(
          (candidate: ApiFolder): boolean => candidate.id === targetId,
        );
        if (folder !== undefined) {
          this.setFolderVariables(
            folder.id,
            upsertField(folder.variables ?? [], name, value, newId),
          );
        }
        return folder !== undefined;
      }
      case 'environment': {
        const environment: ApiEnvironment | undefined = this.environmentsSignal().find(
          (candidate: ApiEnvironment): boolean => candidate.id === targetId,
        );
        if (environment !== undefined) {
          this.setVariables(environment.id, upsertField(environment.variables, name, value, newId));
        }
        return environment !== undefined;
      }
    }
  }

  /**
   * Gets the auth a request is sent with — its own, or what it inherits — and where it came from.
   * @param request The request.
   * @returns Returns the auth and its source.
   */
  public effectiveAuth(request: ApiRequest): ApiEffectiveAuth {
    return effectiveAuth(request, this.folderPath(request.parentId));
  }

  /**
   * Gets the headers a request is sent with: its collection's and folders', then its own.
   * @param request The request.
   * @returns Returns the headers, unsubstituted.
   */
  public effectiveHeaders(request: ApiRequest): readonly HttpField[] {
    return effectiveHeaders(request, this.folderPath(request.parentId));
  }

  /**
   * Gathers everything a reference can resolve against: the scopes a request sees (or, with no
   * request, the runtime, environment and global ones), and the `.env` file, prompt answers and
   * secrets when given. A secret variable without a value given is seen with an empty one.
   * @param request The request, or undefined.
   * @param values The answers to prompts, the `.env` values and the secrets, for a send; omitted
   * otherwise.
   * @returns Returns the sources.
   */
  public variableSources(request?: ApiRequest, values: ApiSendValues = {}): ApiVariableSources {
    return {
      layers: variableLayers({
        request,
        path: request === undefined ? [] : this.folderPath(request.parentId),
        environments: environmentChain(this.environmentsSignal(), this.activeEnvironmentIdSignal()),
        runtime: this.runtimeSignal(),
        globals: this.globalsSignal(),
        secrets: {
          keyOf: (scope: ApiVariableScope, ownerId: string, rowId: string): string =>
            this.variableSecretKey(scope, ownerId, rowId),
          values: values.secrets ?? new Map<string, string>(),
        },
      }),
      ...(values.dotenv === undefined ? {} : { dotenv: values.dotenv }),
      ...(values.prompts === undefined ? {} : { prompts: values.prompts }),
    };
  }

  /**
   * Gathers what a preview resolves against: the scopes, and the `.env` file's names, whose values
   * are masked wherever they would show.
   * @param request The request, or undefined.
   * @returns Returns the sources.
   */
  private previewSources(request?: ApiRequest): ApiVariableSources {
    const names: readonly string[] | null = this.dotenvNamesSignal();
    return this.variableSources(
      request,
      names === null
        ? {}
        : {
            dotenv: new Map<string, string>(
              names.map((name: string): [string, string] => [name, '']),
            ),
          },
    );
  }

  /**
   * Substitutes the references in a text from the scopes a request sees. An unknown variable is left
   * exactly as written rather than blanked, so a missing value shows up in the URL bar and in the
   * response as the literal `{{token}}` instead of silently sending a malformed request. A prompt and
   * a `.env` reference are left as written too: they have values only at send time.
   * @param text The text to substitute into.
   * @param request The request the text belongs to, or undefined for the scopes every request sees.
   * @returns Returns the substituted text.
   */
  public substitute(text: string, request?: ApiRequest): string {
    return substituteVariables(text, this.variableSources(request));
  }

  /**
   * Substitutes a text for showing: secrets masked, and dynamic and prompt references left as written.
   * @param text The text.
   * @param request The request the text belongs to, or undefined.
   * @returns Returns the text as it may be shown.
   */
  public preview(text: string, request?: ApiRequest): string {
    return substituteVariables(text, this.previewSources(request), { preview: true });
  }

  /**
   * Gets every text of a request that can hold a reference, as it is sent: the address, the live
   * parameters, the headers it inherits and its own, the body, and the auth it is sent with.
   * @param request The request.
   * @returns Returns the texts.
   */
  public requestTexts(request: ApiRequest): readonly string[] {
    const fields: (list: readonly HttpField[]) => readonly string[] = (
      list: readonly HttpField[],
    ): readonly string[] =>
      this.live(list).flatMap((field: HttpField): readonly string[] => [field.name, field.value]);
    const kind: string = requestKindOf(request);
    // A GraphQL request sends its operation, not its HTTP body. A WebSocket's handshake has none,
    // but its saved messages go over the socket, so the approvals and refusals name what they carry.
    const body: readonly string[] =
      kind === 'graphql'
        ? [
            request.graphql?.query ?? '',
            request.graphql?.variables ?? '',
            request.graphql?.operationName ?? '',
          ]
        : kind === 'websocket'
          ? (request.messages ?? []).map((message: ApiSavedMessage): string => message.text)
          : kind === 'grpc'
            ? [request.grpc?.message ?? '']
            : kind === 'soap'
              ? [request.body.text, request.soap?.action ?? '']
              : request.body.kind === 'none'
                ? []
                : request.body.kind === 'form' || request.body.kind === 'urlencoded'
                  ? fields(request.body.fields)
                  : [request.body.text];
    return [
      request.url,
      ...fields(request.params),
      ...fields(this.effectiveHeaders(request)),
      ...body,
      ...authTexts(this.effectiveAuth(request).auth),
    ];
  }

  /**
   * Gets the references a request makes that have no value, so they can be warned about before it is
   * sent. A prompt never counts: it is asked for at send time.
   * @param request The request.
   * @returns Returns each undefined reference's name once.
   */
  public undefinedVariables(request: ApiRequest): readonly string[] {
    return undefinedReferences(this.requestTexts(request), this.previewSources(request));
  }

  /**
   * Gets the references in some texts, each with what it resolves to now and where that came from,
   * for the Variables tab and the hover that say so. A `.env` value comes back masked by the caller;
   * a dynamic or prompt one has no value until the send.
   * @param texts The texts.
   * @param request The request they belong to, or undefined.
   * @returns Returns the references in order, once each.
   */
  public variableUses(texts: readonly string[], request?: ApiRequest): readonly ApiVariableUse[] {
    const sources: ApiVariableSources = this.previewSources(request);
    const seen: Set<string> = new Set<string>();
    return texts
      .flatMap((text: string): readonly ApiVariableReference[] => referencesIn(text))
      .filter((reference: ApiVariableReference): boolean => {
        const fresh: boolean = !seen.has(reference.name);
        seen.add(reference.name);
        return fresh;
      })
      .map((reference: ApiVariableReference): ApiVariableUse => ({
        reference,
        resolved:
          reference.kind === 'dynamic' || reference.kind === 'prompt'
            ? undefined
            : resolveReference(sources, reference),
      }));
  }

  /**
   * Gets the names autocomplete offers after `{{`: every variable the request can see, the dynamic
   * variables, and the `.env` file's names. No value comes with them, so none can show.
   * @param request The request, or undefined.
   * @returns Returns the names, each with where it comes from; a dynamic variable's value holds what
   * it makes.
   */
  public variableNames(request?: ApiRequest): readonly ApiResolvedVariable[] {
    const seen: Set<string> = new Set<string>();
    const scoped: ApiResolvedVariable[] = [];
    for (const layer of this.variableSources(request).layers) {
      for (const variable of layer.variables) {
        if (!seen.has(variable.name)) {
          seen.add(variable.name);
          scoped.push({
            name: variable.name,
            value: '',
            origin: layer.scope,
            label: layer.label,
            secret: variable.secret === true,
          });
        }
      }
    }
    return [
      ...scoped,
      ...DYNAMIC_VARIABLES.map((variable: ApiDynamicVariable): ApiResolvedVariable => ({
        name: variable.name,
        value: variable.description,
        origin: 'dynamic',
        label: '',
        secret: false,
      })),
      ...(this.dotenvNamesSignal() ?? []).map((name: string): ApiResolvedVariable => ({
        name: `${DOTENV_PREFIX}${name}`,
        value: '',
        origin: 'dotenv',
        label: '',
        secret: true,
      })),
    ];
  }

  /**
   * Resolves a saved request into the finished form the engine performs: variables substituted from
   * every scope it sees, disabled rows dropped, query parameters applied to the URL, the headers and
   * auth it inherits from its collection and folders folded in, and the body reduced to text with a
   * matching content type.
   * @param request The saved request to resolve.
   * @param values The answers to its prompts and the `.env` values, which only a send has.
   * @returns Returns the resolved request.
   */
  public resolve(request: ApiRequest, values: ApiSendValues = {}): ResolvedHttpRequest {
    const sources: ApiVariableSources = this.variableSources(request, values);
    return this.build(request, (text: string): string => substituteVariables(text, sources), {
      boundary: newId(),
      auth: this.sendAuth(request, values.secrets),
    });
  }

  /**
   * Resolves a request for a send three times over: as it goes out, as it is kept in the history, and
   * as its post-response script sees it. The
   * kept copy leaves every text that takes a prompt's answer, a `.env` value or a secret as
   * written — those
   * exist for the send alone, and the history is shown, kept across launches and opened as a request
   * that may be saved to a file — and is otherwise exactly what went out, dynamic values included.
   * @param request The saved request.
   * @param values The answers to its prompts, the `.env` values and the secrets.
   * @returns Returns the request as sent, as kept, and as a script sees it.
   */
  private resolveForSend(
    request: ApiRequest,
    values: ApiSendValues,
  ): {
    readonly sent: ResolvedHttpRequest;
    readonly kept: ResolvedHttpRequest;
    readonly scripted: ResolvedHttpRequest;
  } {
    const sources: ApiVariableSources = this.variableSources(request, values);
    const plain: ApiVariableSources = this.variableSources(request);
    const made: Map<string, string> = new Map<string, string>();
    // One boundary for both, so a form body kept is the form body sent.
    const boundary: string = newId();
    const sent: ResolvedHttpRequest = this.build(
      request,
      (text: string): string => {
        const value: string = made.get(text) ?? substituteVariables(text, sources);
        made.set(text, value);
        return value;
      },
      { boundary, auth: this.sendAuth(request, values.secrets) },
    );
    const kept: ResolvedHttpRequest = this.build(
      request,
      (text: string): string =>
        holdsSendTimeSecret(text, plain) || reachesSecret([text], plain)
          ? substituteVariables(text, plain, { keepSecrets: true })
          : (made.get(text) ?? substituteVariables(text, sources)),
      // The auth's secrets stay empty: what the auth put on the wire is left out of History anyway.
      { boundary, auth: this.sendAuth(request) },
    );
    // What a post-response script sees: every value from this computer — a global, a .env value, a
    // prompt's answer, a secret — left as written, so a script can't copy one into a runtime variable
    // and have the next request carry it anywhere without the question #1667 asks.
    const own: ApiVariableSources = documentSources(plain);
    const scripted: ResolvedHttpRequest = this.build(
      request,
      (text: string): string =>
        this.reachesThisComputer(text, sources, plain)
          ? substituteVariables(text, own, { keepSecrets: true })
          : (made.get(text) ?? substituteVariables(text, sources)),
      { boundary, auth: this.sendAuth(request) },
    );
    return { sent: { ...sent, shownUrl: kept.url }, kept, scripted };
  }

  /**
   * Determines whether a text takes a value from this computer rather than from the document: a
   * global variable, a `.env` value, a prompt's answer or a secret, directly or through a variable's
   * value.
   * @param text The text.
   * @param sources The send's sources.
   * @param plain The sources without the send's prompt answers, `.env` values and secrets.
   * @returns Returns true when it does.
   */
  private reachesThisComputer(
    text: string,
    sources: ApiVariableSources,
    plain: ApiVariableSources,
  ): boolean {
    return (
      holdsSendTimeSecret(text, plain) ||
      reachesSecret([text], plain) ||
      reachedVariables([text], sources).some(
        (variable: ApiResolvedVariable): boolean =>
          variable.secret ||
          variable.origin === 'global' ||
          variable.origin === 'dotenv' ||
          variable.origin === 'prompt',
      )
    );
  }

  /**
   * Gets the auth a request is sent with, its secret fields filled from the values a send read, or
   * empty without them.
   * @param request The request.
   * @param secrets The secrets' values, by key, or undefined.
   * @returns Returns the auth.
   */
  private sendAuth(request: ApiRequest, secrets?: ReadonlyMap<string, string>): HttpAuth {
    const { auth, from }: ApiEffectiveAuth = this.effectiveAuth(request);
    const ownerId: string = from?.id ?? request.id;
    return fillAuthSecrets(auth, (field: string): string | undefined =>
      secrets?.get(this.authSecretKey(ownerId, field)),
    );
  }

  /**
   * Builds the finished form of a request with a given way of substituting its texts.
   * @param request The saved request.
   * @param sub Substitutes one text.
   * @param shape The boundary a multipart body is written with, and the auth it is sent with.
   * @returns Returns the resolved request.
   */
  private build(
    request: ApiRequest,
    sub: (text: string) => string,
    shape: { readonly boundary: string; readonly auth: HttpAuth },
  ): ResolvedHttpRequest {
    const boundary: string = shape.boundary;
    const headers: Record<string, string> = {};
    for (const field of this.effectiveHeaders(request)) {
      headers[sub(field.name)] = sub(field.value);
    }

    const query: [string, string][] = this.live(request.params).map(
      (field: HttpField): [string, string] => [sub(field.name), sub(field.value)],
    );

    this.applyAuth(shape.auth, { headers, query }, sub);
    // The auth the main process applies goes as its signing, its secret fields as the send read them.
    const signing: ResolvedSigning | undefined = signingOf(
      shape.auth,
      sub,
      this.tokenOwner(this.effectiveAuth(request).from?.id ?? request.id),
    );
    // A GraphQL operation goes as a POST of the JSON GraphQL over HTTP expects (#1673), and a SOAP
    // operation as a POST of its envelope, its action in a header. A gRPC call's message is carried as
    // the body to the engine, which makes the call.
    const graphql: boolean = request.kind === 'graphql';
    const soap: boolean = request.kind === 'soap';
    if (soap) {
      addSoapHeaders(headers, request.soap ?? { version: '1.1', action: '' }, sub);
    }
    const body: string | null = graphql
      ? this.buildGraphqlBody(request, headers, sub)
      : soap
        ? sub(request.body.text)
        : request.kind === 'grpc'
          ? sub(request.grpc?.message ?? '')
          : this.buildBody(request.body, { headers, boundary }, sub);
    // A body of files goes as their paths, for the main process to read (#1672): a request of
    // another kind carries its own body.
    const upload: ResolvedUpload | undefined =
      graphql || soap || request.kind === 'grpc'
        ? undefined
        : uploadOf(request.body, { headers, boundary, scope: this.uploadScope() }, sub);
    const cookieJar: string | null = this.cookieJarOf(request);

    return {
      id: request.id,
      method: graphql || soap ? 'POST' : request.method,
      url: this.buildUrl(sub(request.url).trim(), query),
      headers,
      body,
      ...(signing === undefined ? {} : { signing }),
      timeoutMs:
        (request.timeoutSeconds ?? this.settings.get('apiExplorer.requestTimeoutSeconds')) *
        MS_PER_SECOND,
      followRedirects: request.followRedirects ?? this.settings.get('apiExplorer.followRedirects'),
      maxRedirects: request.maxRedirects ?? this.settings.get('apiExplorer.maxRedirects'),
      maxBodyBytes: this.settings.get('apiExplorer.maxResponseMib') * BYTES_PER_MIB,
      acceptSelfSigned: this.settings.get('apiExplorer.acceptSelfSigned'),
      ...(request.verifyTls === undefined ? {} : { verifyTls: request.verifyTls }),
      allowHttp2: request.allowHttp2 ?? this.settings.get('apiExplorer.allowHttp2'),
      tls: this.resolveTls(request),
      proxy: this.resolveProxy(request),
      ...(upload === undefined ? {} : { upload }),
      ...(cookieJar === null ? {} : { cookieJar }),
    };
  }

  /**
   * Gets the proxy Settings says requests go through.
   * @returns Returns the proxy.
   */
  private settingsProxy(): ApiProxy {
    const username: string = this.settings.get('apiExplorer.proxyUsername').trim();
    return {
      mode: this.settings.get('apiExplorer.proxyMode'),
      address: this.settings.get('apiExplorer.proxyAddress'),
      bypass: this.settings.get('apiExplorer.proxyBypass'),
      ...(username === '' ? {} : { username }),
    };
  }

  /**
   * Works out how a request reaches its server: as its collection says, else as Settings says.
   * @param request The request.
   * @returns Returns the proxy.
   */
  private resolveProxy(request: ApiRequest): ApiProxy {
    const own: ApiCollectionProxy | undefined = this.collectionOf(request.parentId)?.proxy;
    if (own === undefined) {
      return this.settingsProxy();
    }
    if (own.mode === 'none') {
      return { mode: 'none', address: '', bypass: '' };
    }
    return {
      mode: 'custom',
      address: own.address,
      bypass: own.bypass,
      ...(own.username === undefined || own.username === '' ? {} : { username: own.username }),
    };
  }

  /**
   * Works out the client certificates and extra authorities a request is sent with: its collection's
   * certificates tried before the ones in Settings, and the authorities of both trusted.
   * @param request The request.
   * @returns Returns the TLS.
   */
  private resolveTls(request: ApiRequest): ResolvedTls {
    const own: ApiCollectionTls | undefined = this.collectionOf(request.parentId)?.tls;
    const certificates: readonly ApiClientCertificate[] = sanitizeClientCertificates(
      this.settings.get('apiExplorer.clientCertificates'),
    );
    const authorities: readonly string[] = sanitizeCertificatePaths(
      this.settings.get('apiExplorer.caCertificates'),
    );
    return {
      clientCertificates: [...(own?.clientCertificates ?? []), ...certificates],
      caPaths: [...new Set<string>([...authorities, ...(own?.caPaths ?? [])])],
      proxyCaPaths: authorities,
    };
  }

  /**
   * Sends a saved request and records the outcome against the request and in the history.
   *
   * A send the *agent* asked for is checked against the allowed network locations first. The user's
   * own sends are not: the whole point of this view is pointing it at any endpoint you like, and the
   * setting names what the **agent** may reach. This is a guard on the agent's tool, not a sandbox —
   * the shell is confined by the OS sandbox instead — so it stops the tool being used to reach a host
   * the user has ruled out, which is the accident and prompt-injection case, not a determined
   * process working around it.
   * @param id The identifier of the request to send.
   * @param origin Who asked for the send; defaults to the user.
   * @returns Returns a promise resolving the outcome, or null when no such request is saved.
   */
  public async send(id: string, origin: SendOrigin = 'user'): Promise<HttpOutcome | null> {
    const request: ApiRequest | undefined = this.request(id);
    if (request === undefined) {
      return null;
    }
    const kind: string = requestKindOf(request);
    if (kind !== 'http' && kind !== 'graphql' && kind !== 'soap') {
      // An event stream, a WebSocket or a gRPC call is opened from its tab, and a kind from a newer
      // build isn't sent as something it isn't.
      const refused: HttpOutcome = {
        kind: 'failure',
        id: request.id,
        message: isApiRequestKind(kind)
          ? $localize`:Shown when a send is asked of an event-stream or WebSocket request, which is opened from its own tab instead:This request is opened from its tab, not sent.`
          : $localize`:Shown when a request is of a kind made by a newer Studio:This request is of a kind this version of Studio can't send.`,
        cancelled: false,
        durationMs: 0,
      };
      return this.settle(id, refused);
    }
    if (origin === 'agent' && this.onlyTheUserMaySend(request)) {
      this.log.warn('api-explorer.workspace', 'Agent send refused: it asks or reads .env', { id });
      return this.settle(id, {
        kind: 'failure',
        id,
        message: AGENT_MAY_NOT_SEND,
        cancelled: false,
        durationMs: 0,
      });
    }
    // In flight from the first moment, so the tab shows it and Cancel works while its questions are
    // asked and its .env read.
    this.inFlightSignal.update(
      (ids: ReadonlySet<string>): ReadonlySet<string> => new Set<string>([...ids, id]),
    );
    this.preparing.add(id);
    try {
      const gate: ApiScriptGate = await this.scripts.gate(
        request,
        this.scriptDocument(request),
        origin,
      );
      if (gate === 'refused') {
        return this.settle(id, {
          kind: 'failure',
          id,
          message: AGENT_SCRIPTS_NOT_ALLOWED,
          cancelled: false,
          durationMs: 0,
        });
      }
      if (!this.preparing.has(id)) {
        return this.settle(id, this.cancelledOutcome(id));
      }
      const prepared: { readonly request: ApiRequest; readonly pre: ApiScriptOutcome | null } =
        await this.runPreRequest(request, gate);
      if (prepared.pre?.error !== undefined) {
        this.scripts.setReport(
          id,
          testReport({ pre: prepared.pre, post: null, notAllowed: false }),
        );
        const reason: string = prepared.pre.error;
        return this.settle(id, {
          kind: 'failure',
          id,
          message: $localize`:Shown when a request is not sent because its pre-request script stopped; the placeholder says why:Not sent: the pre-request script stopped. ${reason}:reason:`,
          cancelled: false,
          durationMs: 0,
        });
      }
      return await this.sendPrepared(prepared.request, {
        origin,
        scripts: { gate, pre: prepared.pre, steered: prepared.request !== request },
      });
    } finally {
      this.preparing.delete(id);
      this.inFlightSignal.update((ids: ReadonlySet<string>): ReadonlySet<string> => {
        const next: Set<string> = new Set<string>(ids);
        next.delete(id);
        return next;
      });
    }
  }

  /**
   * Builds the failure a send cancelled before it went out ends with.
   * @param id The request's identifier.
   * @returns Returns the outcome.
   */
  private cancelledOutcome(id: string): HttpOutcome {
    return { kind: 'failure', id, message: 'Cancelled', cancelled: true, durationMs: 0 };
  }

  /**
   * Says what a send knows of this document, for deciding whether a request's scripts may run.
   * @param request The request.
   * @returns Returns the document's key, whether it came from a file, whether the request was
   * written by someone other than the user, and the requests that came with the file.
   */
  private scriptDocument(request: ApiRequest): ApiScriptDocument {
    return {
      key: this.documentKey(),
      fromFile: this.fromFile,
      distrusted: this.distrusted.has(request.id),
      fileRequests: (): readonly ApiRequest[] =>
        this.requestsSignal().filter(
          (candidate: ApiRequest): boolean => !this.distrusted.has(candidate.id),
        ),
    };
  }

  /**
   * Runs a request's pre-request script, when it has one and may, and applies what it did: the
   * runtime variables it set, and its changes to a copy of the request, which is what is sent.
   * @param request The request.
   * @param gate Whether its scripts may run.
   * @returns Returns a promise resolving the request to send, and the script's outcome, or null when
   * none ran.
   */
  private async runPreRequest(
    request: ApiRequest,
    gate: ApiScriptGate,
  ): Promise<{ readonly request: ApiRequest; readonly pre: ApiScriptOutcome | null }> {
    if (gate !== 'run' || !hasScript(request, 'pre')) {
      return { request, pre: null };
    }
    const pre: ApiScriptOutcome = await this.scripts.run({
      phase: 'pre',
      script: request.preRequestScript ?? '',
      request: preRequestView(request),
      variables: scriptVariables(documentSources(this.variableSources(request))),
      assertions: [],
    });
    this.applyRuntime(pre.runtime);
    return {
      request: pre.edits.length === 0 ? request : applyEdits(request, pre.edits, newId),
      pre,
    };
  }

  /**
   * Runs a request's post-response script, when it has one and may, and checks its assertions.
   * @param request The request as it was sent.
   * @param outcome What came back.
   * @param entry The send as a script sees it: a history entry built with every value from this
   * computer left as written.
   * @param gate Whether its scripts may run.
   * @returns Returns a promise resolving the outcome, or null when there was nothing to run.
   */
  private async runPostResponse(
    request: ApiRequest,
    outcome: HttpOutcome,
    entry: ApiHistoryEntry,
    gate: ApiScriptGate,
  ): Promise<ApiScriptOutcome | null> {
    const script: boolean = gate === 'run' && hasScript(request, 'post');
    if (outcome.kind !== 'response' || (!script && !hasAssertions(request))) {
      return null;
    }
    const sources: ApiVariableSources = documentSources(this.variableSources(request));
    const post: ApiScriptOutcome = await this.scripts.run({
      phase: 'post',
      script: script ? (request.postResponseScript ?? '') : '',
      request: sentView(entry),
      response: responseView(outcome),
      variables: scriptVariables(sources),
      assertions: substitutedAssertions(request.assertions ?? [], sources),
    });
    this.applyRuntime(post.runtime);
    return post;
  }

  /**
   * Sets the runtime variables a script set, for the next request to use.
   * @param runtime The variables, by name.
   */
  private applyRuntime(runtime: Readonly<Record<string, string>>): void {
    for (const [name, value] of Object.entries(runtime)) {
      this.setRuntimeVariable(name, value);
    }
  }

  /**
   * Sends a request once its pre-request script has run: asks its questions, reads its `.env` values,
   * checks what may be sent where, sends it, and runs its post-response script and assertions.
   * @param request The request to send, as its pre-request script left it.
   * @param how Who asked, and how its scripts went: whether they may run, the pre-request script's
   * outcome, and whether that script changed the request.
   * @returns Returns a promise resolving the outcome.
   */
  private async sendPrepared(
    request: ApiRequest,
    how: {
      readonly origin: SendOrigin;
      readonly scripts: {
        readonly gate: ApiScriptGate;
        readonly pre: ApiScriptOutcome | null;
        readonly steered: boolean;
      };
    },
  ): Promise<HttpOutcome> {
    const { origin, scripts } = how;
    const id: string = request.id;
    // A script can write a question or a .env reference into the request; the agent still can't
    // send one.
    if (origin === 'agent' && scripts.steered && this.onlyTheUserMaySend(request)) {
      return this.settle(id, {
        kind: 'failure',
        id,
        message: AGENT_MAY_NOT_SEND,
        cancelled: false,
        durationMs: 0,
      });
    }
    const asked: ApiSendValues | null = await this.sendValues(request);
    // The secrets the request reaches, as its pre-request script left it: read now, never before a
    // script runs, so no script ever sees one.
    const secretValues: ReadonlyMap<string, string> | 'cancelled' | 'missing' =
      asked === null ? 'cancelled' : await this.sendSecrets(request, asked, origin);
    if (secretValues === 'missing') {
      return this.settle(id, {
        kind: 'failure',
        id,
        message: AGENT_SECRET_MISSING,
        cancelled: false,
        durationMs: 0,
      });
    }
    if (asked === null || secretValues === 'cancelled' || !this.preparing.has(id)) {
      return this.settle(id, {
        kind: 'failure',
        id,
        message:
          asked === null || secretValues === 'cancelled'
            ? $localize`:Shown when a request is not sent because the questions its prompt variables ask were not answered:Not sent: the questions weren't answered.`
            : 'Cancelled',
        cancelled: true,
        durationMs: 0,
      });
    }
    const values: ApiSendValues = { ...asked, secrets: secretValues };
    const { sent, kept, scripted } = this.resolveForSend(request, values);
    const secrets: {
      readonly allowed: boolean;
      readonly carried: readonly string[];
      readonly steered: boolean;
    } = await this.allowSecrets(request, values, {
      url: sent.url,
      origin,
      token: sent.signing?.kind === 'oauth2',
      steered: scripts.steered && !this.scripts.isOwn(request, 'pre'),
      files: sent.upload === undefined ? [] : uploadPaths(sent.upload),
      cookies: (): Promise<readonly string[]> => this.jarCookieNames(sent),
    });
    if (!secrets.allowed || !(await this.allowTokenEndpoint(request, values, sent, origin))) {
      return this.settle(id, {
        kind: 'failure',
        id,
        message: $localize`:Shown when a request is not sent because sending its .env values, global variables or secrets to its host was not allowed:Not sent: sending values from this computer there wasn't allowed.`,
        cancelled: false,
        durationMs: 0,
      });
    }
    if (!this.preparing.has(id)) {
      return this.settle(id, this.cancelledOutcome(id));
    }
    this.preparing.delete(id);
    // Values allowed for this host alone don't follow a redirect to another. Nor does a steered send
    // whose jar holds cookies (#1672): the question was asked of the first host's cookies, and a
    // redirect to another would have the jar add that host's, unasked.
    const holdRedirects: boolean =
      secrets.carried.length > 0 || (secrets.steered && (await this.jarHoldsCookies(sent)));
    const going: ResolvedHttpRequest = withTokenAcquisition(
      holdRedirects ? { ...sent, sameOriginRedirects: true } : sent,
      origin,
    );
    // Every form the secrets went out in — read from what was sent, not from the document, so an
    // Authorization header built from variables is known by the bytes that went.
    const forms: readonly string[] = secretForms(secretValues, going, kept);
    const outcome: HttpOutcome = await this.sendResolved({
      request,
      sent: going,
      kept,
      scripted,
      origin,
      forms,
      scripts: { gate: scripts.gate, pre: scripts.pre },
    });
    if (going.signing?.kind === 'oauth2') {
      // A send may have got, or refreshed, a token: the Auth tab says so.
      await this.noteTokenStatus(going.signing);
    }
    // The agent sees what came back, not the secrets that went: a server that echoes a request
    // (an Authorization header, a token in the address) would otherwise hand them to it. An OAuth
    // 2.0 token, which never reaches this side, is masked by the main process.
    return origin === 'agent' ? maskSecretValues(outcome, forms) : outcome;
  }

  /**
   * Determines whether only the user may send a request: one that asks a question when it is sent, or
   * reads the `.env` file, directly or through a variable's value. An agent that could send one could
   * put a question of its choosing in front of the user — phishing in Studio's own dialog — or have a
   * `.env` value echoed back to it by a server of its choosing.
   * @param request The request.
   * @returns Returns true when the agent may not send it.
   */
  public onlyTheUserMaySend(request: ApiRequest): boolean {
    const texts: readonly string[] = this.requestTexts(request);
    const sources: ApiVariableSources = this.variableSources(request);
    return texts.some((text: string): boolean => holdsSendTimeSecret(text, sources));
  }

  /**
   * Makes sure the user allows a send to carry `.env` values, global variables or secrets to its host.
   * Those live outside the document, and a document can come from anyone: a shared collection that
   * names `{{process.env.STRIPE_KEY}}` in a query string to a host of its own would otherwise have it
   * the first time Send is pressed, masked in the URL bar. A secret is kept under the document's id,
   * which is in the file for anyone to copy, so a file that borrows another's id is asked about too.
   * Asked once per document and host, and remembered across launches, as a collection's proxy is.
   *
   * Not asked of the user's own sends from a document that didn't come from a file — everything in
   * it was written in this tab — but always of the agent's, which a document's text can steer.
   *
   * An OAuth 2.0 token counts the same way (#1668): it was got with the user's own sign-in or
   * secret, and the document chose where it goes.
   * @param request The request.
   * @param values The send's `.env` values.
   * @param target Where it goes, who asked, whether a script someone else wrote changed it, and
   * whether it carries an OAuth 2.0 token.
   * @param scope The texts that go out — the request's unless only a WebSocket message is being
   * sent, or the auth's for its token endpoint — and whether its auth goes with them.
   * @returns Returns a promise resolving whether the send may go ahead, and the names it carries.
   */
  private async allowSecrets(
    request: ApiRequest,
    values: ApiSendValues,
    target: SecretsTarget,
    scope: ApiSendScope = { texts: this.requestTexts(request), auth: true },
  ): Promise<{
    readonly allowed: boolean;
    readonly carried: readonly string[];
    readonly steered: boolean;
  }> {
    const reached: readonly ApiResolvedVariable[] = reachedVariables(
      scope.texts,
      this.variableSources(request, values),
    );
    const steered: boolean =
      target.steered === true || this.mayHaveBeenSteered(request, reached, target.origin);
    // Asked of main only when the answer matters: a send nobody could have steered isn't asked about.
    const cookies: readonly string[] =
      steered && target.cookies !== undefined ? await target.cookies() : [];
    const groups: ApiCarriedValues = carriedValues(
      reached,
      // A secret auth field is a value from this computer's keychain like any other: a file that
      // shares a document's id would otherwise send its token wherever the file says.
      scope.auth ? authSecretFields(this.effectiveAuth(request).auth) : [],
      {
        // A token got through the user's own sign-in is theirs, as a keychain secret is (#1668).
        tokens: target.token === true ? [OAUTH2_TOKEN_NAME] : [],
        // So is a file on this computer, and a cookie from the user's own session (#1672): a document
        // or the agent could otherwise point a send that carries them anywhere.
        files: target.files ?? [],
        cookies,
      },
    );
    const carried: readonly string[] = carriedNames(groups);
    if (carried.length === 0 || !steered) {
      return { allowed: true, carried, steered };
    }
    const where: string = originOf(target.url);
    const remembered: WritableSignal<readonly string[]> = this.allowedSecretHosts();
    if (this.secretsAllowed(remembered(), where, carried)) {
      return { allowed: true, carried, steered };
    }
    const allowed: boolean = await this.fileSystem.confirmDestructive({
      title: $localize`:Title of the question before a request sends .env values or global variables:Send Values from This Computer`,
      message: $localize`:Question before a request sends .env values or global variables to a host for the first time:Send these values to ${where}:host:?`,
      detail: carriedDetail(groups),
      confirmLabel: $localize`:Button that lets a request send .env values or global variables to its host:Send`,
    });
    this.log.info('api-explorer.workspace', 'Asked to send values from this computer', {
      where,
      names: carried.length,
      allowed,
    });
    if (allowed) {
      remembered.set(
        [...remembered(), this.secretKey(where, carried)].slice(-MAX_ALLOWED_SECRET_HOSTS),
      );
    }
    return { allowed, carried, steered };
  }

  /**
   * Determines whether a send's cookie jar holds any cookie at all, for any host: one a redirect could
   * have the jar add.
   * @param sent The request as it goes.
   * @returns Returns a promise resolving true when it does; false without a jar.
   */
  private async jarHoldsCookies(sent: ResolvedHttpRequest): Promise<boolean> {
    return sent.cookieJar !== undefined && (await this.http.cookies(sent.cookieJar)).length > 0;
  }

  /**
   * Lists the cookies the collection's jar would add to a send, by name, for the question asked before
   * a steered send carries them: a session cookie is the user's sign-in, as a token is.
   * @param sent The request as it goes.
   * @returns Returns a promise resolving the names; none without a jar or outside Electron.
   */
  private async jarCookieNames(sent: ResolvedHttpRequest): Promise<readonly string[]> {
    if (sent.cookieJar === undefined) {
      return [];
    }
    let url: URL;
    try {
      url = new URL(sent.url);
    } catch {
      return [];
    }
    const now: number = Date.now();
    return (await this.http.cookies(sent.cookieJar))
      .filter((cookie: ApiCookie): boolean => cookieApplies(cookie, url, now))
      .map((cookie: ApiCookie): string => cookie.name);
  }

  /**
   * Determines whether a send that carries values from this computer could have been steered by
   * someone other than the user: the agent asked for it; the document came from a file; the request
   * was written by the agent, imported or pasted; or it reaches a value the agent set. Only a send of
   * the user's own request, in a document written in this tab, through values the user set, isn't.
   * @param request The request.
   * @param reached Every value its texts take, nested ones included.
   * @param origin Who asked for the send.
   * @returns Returns true when the user is asked first.
   */
  private mayHaveBeenSteered(
    request: ApiRequest,
    reached: readonly ApiResolvedVariable[],
    origin: SendOrigin,
  ): boolean {
    return (
      origin === 'agent' ||
      this.fromFile ||
      this.distrusted.has(request.id) ||
      reached.some(
        (variable: ApiResolvedVariable): boolean =>
          variable.origin === 'runtime' || this.agentVariables.has(variable.name),
      )
    );
  }

  /**
   * Determines whether sending some values to an origin from this document was allowed before: an
   * answer for the same origin that covered every one of the names. A new name, or another scheme or
   * port, is asked about again.
   * @param remembered The answers remembered.
   * @param where The scheme, host and port.
   * @param names The names of the values sent.
   * @returns Returns true when it was.
   */
  private secretsAllowed(
    remembered: readonly string[],
    where: string,
    names: readonly string[],
  ): boolean {
    const prefix: string = `${this.documentKey()}#${where}#`;
    return remembered.some((key: string): boolean => {
      if (!key.startsWith(prefix)) {
        return false;
      }
      const allowed: ReadonlySet<string> = new Set<string>(key.slice(prefix.length).split('\n'));
      return names.every((name: string): boolean => allowed.has(name));
    });
  }

  /**
   * Names an answer for remembering: the document, the origin, and the names of the values sent.
   * @param where The scheme, host and port.
   * @param names The names, sorted.
   * @returns Returns the key.
   */
  private secretKey(where: string, names: readonly string[]): string {
    return `${this.documentKey()}#${where}#${names.join('\n')}`;
  }

  /**
   * Marks a request as not written by the user: created or changed by the agent, imported, or pasted.
   * Sending `.env` values or global variables with it asks first, whoever presses Send, for as long as
   * the tab is open.
   * @param id The request's identifier.
   */
  public distrust(id: string): void {
    this.distrusted.add(id);
  }

  /**
   * Marks a variable name as set by the agent or brought by an import, in whichever scope: a send that
   * reaches it and carries `.env` values or global variables asks first, since someone other than the
   * user chose where it leads.
   * @param name The variable's name.
   */
  public distrustVariable(name: string): void {
    this.agentVariables.add(name);
  }

  /**
   * Makes sure the user allows an OAuth 2.0 send to carry `.env` values or global variables in its
   * auth — a client secret, say — to its token endpoint, which may be another host than the request's.
   * Only a user's send can reach the token endpoint; the agent's uses a kept token or none.
   * @param request The request.
   * @param values The send's `.env` values.
   * @param sent The request as it goes.
   * @param origin Who asked for the send.
   * @returns Returns a promise resolving true when the send may go ahead.
   */
  private async allowTokenEndpoint(
    request: ApiRequest,
    values: ApiSendValues,
    sent: ResolvedHttpRequest,
    origin: SendOrigin,
  ): Promise<boolean> {
    if (sent.signing?.kind !== 'oauth2' || origin !== 'user') {
      return true;
    }
    const allowed: { readonly allowed: boolean } = await this.allowSecrets(
      request,
      values,
      { url: sent.signing.tokenUrl, origin },
      { texts: authTexts(this.effectiveAuth(request).auth), auth: true },
    );
    return allowed.allowed;
  }

  /**
   * Gets what is known of the OAuth 2.0 token a request or folder is sent with, or null when nothing
   * has been asked yet or its auth isn't OAuth 2.0. Reads a signal, so a view showing it follows it.
   * @param target The request or folder.
   * @returns Returns the status, or null.
   */
  public tokenStatus(target: ApiTokenTarget): ApiOAuth2Status | null {
    const statuses: ReadonlyMap<string, ApiOAuth2Status> = this.tokenStatusesSignal();
    const resolved: ResolvedHttpRequest | null = this.tokenRequest(target);
    return resolved?.signing?.kind === 'oauth2'
      ? (statuses.get(resolved.signing.owner) ?? null)
      : null;
  }

  /**
   * Asks the main process what it keeps for a request's or folder's OAuth 2.0 auth. Not asked when
   * the auth takes a `.env` value or a prompt's answer: those exist only at send time, and the
   * status the last send or Get New Token noted stands.
   * @param target The request or folder.
   * @returns Returns a promise resolving once the status is noted.
   */
  public async refreshTokenStatus(target: ApiTokenTarget): Promise<void> {
    const request: ApiRequest | undefined = this.tokenSubject(target);
    const resolved: ResolvedHttpRequest | null = this.tokenRequest(target);
    if (request === undefined || resolved?.signing?.kind !== 'oauth2') {
      return;
    }
    const sources: ApiVariableSources = this.variableSources(request);
    if (
      authTexts(this.effectiveAuth(request).auth).some((text: string): boolean =>
        holdsSendTimeSecret(text, sources),
      )
    ) {
      return;
    }
    await this.noteTokenStatus(resolved.signing);
  }

  /**
   * Gets a new OAuth 2.0 token for a request or folder: the Get New Token button. It is the user's
   * alone — the agent has no way to it — and asks what a send would ask first: the questions of its
   * prompts, sending values from this computer to the token endpoint, and the collection's files.
   * @param target The request or folder.
   * @returns Returns a promise resolving the token's status, or why there is none.
   */
  public async getToken(target: ApiTokenTarget): Promise<ApiOAuth2Outcome> {
    const request: ApiRequest | undefined = this.tokenSubject(target);
    if (request === undefined || this.effectiveAuth(request).auth.kind !== 'oauth2') {
      return { ok: false, message: 'Not an OAuth 2.0 auth.' };
    }
    const values: ApiSendValues | null = await this.sendValues(request);
    const sent: ResolvedHttpRequest | null =
      values === null ? null : withTokenAcquisition(this.resolve(request, values), 'user');
    if (
      values === null ||
      sent?.signing?.kind !== 'oauth2' ||
      !(await this.allowTokenEndpoint(request, values, sent, 'user')) ||
      !(await this.allowCollection(request))
    ) {
      return {
        ok: false,
        message: $localize`:Shown when Get New Token stops because a question before it was not answered or allowed:No token: what it needed wasn't allowed.`,
      };
    }
    const outcome: ApiOAuth2Outcome = await this.http.oauth2Token(sent);
    this.log.info('api-explorer.workspace', 'Asked for an OAuth 2.0 token', {
      grant: sent.signing.grant,
      ok: outcome.ok,
    });
    if (outcome.ok) {
      this.setTokenStatus(sent.signing.owner, outcome.status);
    }
    return outcome;
  }

  /**
   * Forgets the OAuth 2.0 token kept for a request or folder.
   * @param target The request or folder.
   * @returns Returns a promise resolving once it is forgotten.
   */
  public async forgetToken(target: ApiTokenTarget): Promise<void> {
    const resolved: ResolvedHttpRequest | null = this.tokenRequest(target);
    if (resolved?.signing?.kind !== 'oauth2') {
      return;
    }
    await this.http.oauth2Forget(resolved.signing);
    this.setTokenStatus(resolved.signing.owner, { state: 'none', masked: '', refreshable: false });
  }

  /**
   * Asks the main process what it keeps for an OAuth 2.0 auth exactly as it was sent, and notes it.
   * @param signing The auth.
   * @returns Returns a promise resolving once it is noted.
   */
  private async noteTokenStatus(signing: ResolvedOAuth2): Promise<void> {
    this.setTokenStatus(signing.owner, await this.http.oauth2Status(signing));
  }

  /**
   * Notes the status of the token an owner's auth is sent with.
   * @param owner The owner, from {@link tokenOwner}.
   * @param status The status.
   */
  private setTokenStatus(owner: string, status: ApiOAuth2Status): void {
    this.tokenStatusesSignal.update(
      (statuses: ReadonlyMap<string, ApiOAuth2Status>): ReadonlyMap<string, ApiOAuth2Status> =>
        new Map<string, ApiOAuth2Status>([...statuses, [owner, status]]),
    );
  }

  /**
   * Finds the request whose auth a target is sent with: the request itself, or for a collection or
   * folder a request that would inherit from it, so its variables are the ones that request sees.
   * @param target The request or folder.
   * @returns Returns the request, or undefined when there is no such request or folder.
   */
  private tokenSubject(target: ApiTokenTarget): ApiRequest | undefined {
    if ('requestId' in target) {
      return this.request(target.requestId);
    }
    const folder: ApiFolder | undefined = this.foldersSignal().find(
      (candidate: ApiFolder): boolean => candidate.id === target.folderId,
    );
    return folder === undefined
      ? undefined
      : {
          id: folder.id,
          parentId: folder.id,
          name: folder.name,
          method: 'GET',
          url: '',
          params: [],
          headers: [],
          body: { kind: 'none', text: '', fields: [] },
          auth: { kind: 'inherit' },
          description: '',
        };
  }

  /**
   * Resolves a target's request with the values a preview has, for naming its token.
   * @param target The request or folder.
   * @returns Returns the resolved request, or null when there is no such request or folder.
   */
  private tokenRequest(target: ApiTokenTarget): ResolvedHttpRequest | null {
    const request: ApiRequest | undefined = this.tokenSubject(target);
    return request === undefined ? null : this.resolve(request);
  }

  /**
   * Names whose OAuth 2.0 token a request's auth is sent with: this document's, and the request's or
   * folder's that sets the auth, so a token got for one collection is never sent with another's.
   * @param id The identifier of the request or folder the auth is set on.
   * @returns Returns the owner.
   */
  private tokenOwner(id: string): string {
    return `${this.documentKey()}#${id}`;
  }

  /**
   * Gets the answers allowing `.env` values and global variables to be sent, remembered across
   * launches.
   * @returns Returns their keys, from {@link secretKey}.
   */
  private allowedSecretHosts(): WritableSignal<readonly string[]> {
    return this.remembered.acrossLaunches<readonly string[]>('apiExplorer.allowedSecretHosts', []);
  }

  /**
   * Sends a request once it is resolved, unless the agent asked for it and may not reach its address,
   * runs its post-response script and assertions, and records the outcome and the results against
   * the request, and in the history as it is kept.
   * @param send The request as saved, as it goes out, as it is kept, and as a script sees it; who
   * asked; and whether its
   * scripts may run, with the pre-request script's outcome; and the forms its secrets went out in,
   * masked in what History keeps of the response and in what its post-response script sees.
   * @returns Returns a promise resolving the outcome.
   */
  private async sendResolved(send: {
    readonly request: ApiRequest;
    readonly sent: ResolvedHttpRequest;
    readonly kept: ResolvedHttpRequest;
    readonly scripted: ResolvedHttpRequest;
    readonly origin: SendOrigin;
    readonly forms: readonly string[];
    readonly scripts: { readonly gate: ApiScriptGate; readonly pre: ApiScriptOutcome | null };
  }): Promise<HttpOutcome> {
    const { request, sent: resolved, kept, scripted, origin, scripts } = send;
    if (origin === 'agent' && !this.mayAgentReach(resolved.url)) {
      this.log.warn('api-explorer.workspace', 'Agent send blocked by network locations', {
        id: request.id,
        url: kept.url,
      });
      return this.settle(request.id, {
        kind: 'failure',
        id: request.id,
        message: networkLocationRefusal(resolved.url),
        cancelled: false,
        durationMs: 0,
      });
    }
    const at: number = Date.now();
    const outcome: HttpOutcome = (await this.allowCollection(request))
      ? await this.attemptUnlocking(resolved, at)
      : {
          kind: 'failure',
          id: request.id,
          message: $localize`:Shown when a request is not sent because its collection's certificate files were not allowed:Not sent: the collection's certificate files weren't allowed.`,
          cancelled: false,
          durationMs: 0,
        };
    this.settle(request.id, outcome);
    // History is shown, kept across launches and copied as cURL, and a script's output goes there:
    // a secret a server echoed back stays out of both, as the one that went out does.
    const masked: HttpOutcome = maskSecretValues(outcome, send.forms);
    const entry: ApiHistoryEntry = this.historyEntry(request, kept, at, masked);
    const post: ApiScriptOutcome | null = await this.runPostResponse(
      request,
      masked,
      this.historyEntry(request, scripted, at, masked),
      scripts.gate,
    );
    const report: ApiTestReport | undefined = testReport({
      pre: scripts.pre,
      post,
      notAllowed: scripts.gate === 'declined',
      unread: scripts.gate === 'unread',
    });
    this.scripts.setReport(request.id, report);
    this.record(report === undefined ? entry : { ...entry, tests: report });
    return outcome;
  }

  /**
   * Records a request's latest outcome, which its tab shows.
   * @param id The request's identifier.
   * @param outcome The outcome.
   * @returns Returns the outcome.
   */
  private settle(id: string, outcome: HttpOutcome): HttpOutcome {
    this.outcomesSignal.update(
      (outcomes: ReadonlyMap<string, HttpOutcome>): ReadonlyMap<string, HttpOutcome> =>
        new Map<string, HttpOutcome>([...outcomes, [id, outcome]]),
    );
    return outcome;
  }

  /**
   * Gathers what only a send knows: the answers to the request's `{{?Question}}` prompts, asked now,
   * and the values of the `.env` file beside the document, read now. Neither is kept beyond the send.
   * @param request The request.
   * @param texts The texts that go out; the request's unless only its handshake or one WebSocket
   * message is.
   * @returns Returns a promise resolving them, or null when the user cancelled the questions.
   */
  private async sendValues(
    request: ApiRequest,
    texts: readonly string[] = this.requestTexts(request),
  ): Promise<ApiSendValues | null> {
    const sources: ApiVariableSources = this.variableSources(request);
    const path: string | null = this.filePathSignal();
    const dotenv: ReadonlyMap<string, string> | undefined =
      path !== null && referencesDotenv(texts, sources)
        ? new Map<string, string>(Object.entries((await this.http.dotenv(path, true)).entries))
        : undefined;
    if (dotenv !== undefined && this.filePathSignal() === path) {
      // Names only, for autocomplete and the warnings; the values go no further than this send.
      this.dotenvNamesSignal.set([...dotenv.keys()]);
    }
    const questions: readonly string[] = promptQuestions(texts, sources);
    if (questions.length === 0) {
      return dotenv === undefined ? {} : { dotenv };
    }
    const prompts: ReadonlyMap<string, string> | null = await this.prompter.ask(questions);
    if (prompts === null) {
      this.log.info('api-explorer.workspace', 'Send cancelled at its questions', {
        id: request.id,
      });
      return null;
    }
    return { prompts, ...(dotenv === undefined ? {} : { dotenv }) };
  }

  /**
   * Reads from the keychain the secrets a send reaches, and no others: the secret auth fields it is
   * sent with, and the secret variables its texts take, following values into the secrets they
   * reference in turn. A secret this computer doesn't have is asked for, kept for next time, and used;
   * the agent can't be asked, so its send stops instead.
   * @param request The request.
   * @param values The answers to its prompts and the `.env` values.
   * @param origin Who asked for the send.
   * @returns Returns a promise resolving the values by key; `cancelled` when the user didn't give a
   * missing one, or `missing` when the agent asked and one is missing.
   */
  private async sendSecrets(
    request: ApiRequest,
    values: ApiSendValues,
    origin: SendOrigin,
    scope: ApiSendScope = { texts: this.requestTexts(request), auth: true },
  ): Promise<ReadonlyMap<string, string> | 'cancelled' | 'missing'> {
    const found: Map<string, string> = new Map<string, string>();
    const { auth, from }: ApiEffectiveAuth = this.effectiveAuth(request);
    const authOwner: string = from?.id ?? request.id;
    let wanted: ReadonlyMap<string, string> = new Map<string, string>(
      (scope.auth ? authSecretFields(auth) : []).map((field: string): [string, string] => [
        this.authSecretKey(authOwner, field),
        `auth.${field}`,
      ]),
    );
    for (let round: number = 0; round < SECRET_ROUNDS; round += 1) {
      const sources: ApiVariableSources = this.variableSources(request, {
        ...values,
        secrets: found,
      });
      const texts: readonly string[] = [
        ...scope.texts,
        ...(scope.auth ? authTexts(this.sendAuth(request, found)) : []),
      ];
      wanted = new Map<string, string>([
        ...wanted,
        ...reachedVariables(texts, sources)
          .filter((variable: ApiResolvedVariable): boolean => variable.secret)
          .flatMap((variable: ApiResolvedVariable): [string, string][] =>
            variable.ref === undefined ? [] : [[variable.ref, variable.name]],
          ),
      ]);
      const unread: readonly string[] = [...wanted.keys()].filter(
        (key: string): boolean => !found.has(key),
      );
      if (unread.length === 0) {
        break;
      }
      const read: ReadonlyMap<string, string> = await this.secrets.read(unread);
      const missing: readonly string[] = unread.filter((key: string): boolean => !read.has(key));
      if (missing.length > 0 && origin === 'agent') {
        this.log.warn('api-explorer.workspace', 'Agent send refused: a secret is missing', {
          id: request.id,
          missing: missing.length,
        });
        return 'missing';
      }
      const given: ReadonlyMap<string, string> | null = await this.askForSecrets(missing, wanted);
      if (given === null) {
        return 'cancelled';
      }
      for (const [key, value] of [...read, ...given]) {
        found.set(key, value);
      }
    }
    return found;
  }

  /**
   * Asks the user for secrets this computer doesn't have, and keeps what they give for next time.
   * @param missing The secrets' keys.
   * @param names The name each key is asked for by.
   * @returns Returns a promise resolving the values by key, or null when the user cancelled.
   */
  private async askForSecrets(
    missing: readonly string[],
    names: ReadonlyMap<string, string>,
  ): Promise<ReadonlyMap<string, string> | null> {
    if (missing.length === 0) {
      return new Map<string, string>();
    }
    const question: (key: string) => string = (key: string): string => names.get(key) ?? key;
    const answers: ReadonlyMap<string, string> | null = await this.prompter.ask(
      [...new Set<string>(missing.map(question))],
      'secrets',
    );
    if (answers === null) {
      this.log.info('api-explorer.workspace', 'Send cancelled at its missing secrets', {
        missing: missing.length,
      });
      return null;
    }
    const given: Map<string, string> = new Map<string, string>();
    for (const key of missing) {
      const value: string = answers.get(question(key)) ?? '';
      given.set(key, value);
      if (value !== '') {
        await this.secrets.store(key, value);
      }
    }
    return given;
  }

  /**
   * Prepares a request that is sent outside {@link send} — an event stream or a WebSocket opened from
   * its tab, or a GraphQL schema's introspection — exactly as a send prepares one: its questions are
   * asked and its `.env` read, its values from this computer are allowed for its host (always asked of
   * a request the agent, an import or a file wrote, as a send asks), its collection's files and proxy
   * are allowed, and values allowed for its host alone don't follow a redirect to another. Nothing is
   * recorded against the request or in the history: these aren't sends of it. An event stream's
   * pre-request script runs first, if it may.
   * @param original The request, which needn't be saved; its collection is its parent's.
   * @returns Returns a promise resolving the request to perform, under an id of its own, or why not.
   */
  public async prepareConnection(
    original: ApiRequest,
  ): Promise<
    | { readonly resolved: ResolvedHttpRequest }
    | { readonly failure: string; readonly cancelled: boolean }
  > {
    // A WebSocket's saved messages ask their questions when each is sent, not when it connects; the
    // approval below still names the values they carry, so one answer covers the connection.
    // An event stream runs its pre-request script as it opens, as a send does; a WebSocket runs none
    // (#1669): there is no one request and response for a script to see.
    const scripted: { readonly request: ApiRequest } | { readonly failure: string } =
      requestKindOf(original) === 'sse'
        ? await this.preparedByScript(original)
        : { request: original };
    if ('failure' in scripted) {
      return { failure: scripted.failure, cancelled: false };
    }
    const request: ApiRequest = scripted.request;
    const handshake: readonly string[] =
      requestKindOf(request) === 'websocket'
        ? this.requestTexts({ ...request, messages: [] })
        : this.requestTexts(request);
    const asked: ApiSendValues | null = await this.sendValues(request, handshake);
    // Read as a send reads them: only those the handshake reaches, a missing one asked for.
    const found: ReadonlyMap<string, string> | 'cancelled' | 'missing' =
      asked === null
        ? 'cancelled'
        : await this.sendSecrets(request, asked, 'user', { texts: handshake, auth: true });
    if (asked === null || found === 'cancelled' || found === 'missing') {
      return {
        failure: $localize`:Shown when a request is not sent because the questions its prompt variables ask were not answered:Not sent: the questions weren't answered.`,
        cancelled: true,
      };
    }
    const values: ApiSendValues = { ...asked, secrets: found };
    const { sent } = this.resolveForSend(request, values);
    const secrets: { readonly allowed: boolean; readonly carried: readonly string[] } =
      await this.allowSecrets(request, values, {
        url: sent.url,
        origin: 'user',
        token: sent.signing?.kind === 'oauth2',
        steered: request !== original && !this.scripts.isOwn(original, 'pre'),
      });
    if (!secrets.allowed || !(await this.allowTokenEndpoint(request, values, sent, 'user'))) {
      return {
        failure: $localize`:Shown when a request is not sent because sending its .env values, global variables or secrets to its host was not allowed:Not sent: sending values from this computer there wasn't allowed.`,
        cancelled: false,
      };
    }
    if (!(await this.allowCollection(request))) {
      return {
        failure: $localize`:Shown when a request is not sent because its collection's certificate files were not allowed:Not sent: the collection's certificate files weren't allowed.`,
        cancelled: false,
      };
    }
    return {
      resolved: withTokenAcquisition(
        {
          ...sent,
          id: newId(),
          // Values allowed for this host alone don't follow a redirect to another.
          ...(secrets.carried.length === 0 ? {} : { sameOriginRedirects: true }),
        },
        'user',
      ),
    };
  }

  /**
   * Runs a request's pre-request script outside a send — as an event stream opens — once the user
   * may run it, and records what it came to against the request.
   * @param request The request.
   * @returns Returns a promise resolving the request as the script left it, or why it may not go.
   */
  private async preparedByScript(
    request: ApiRequest,
  ): Promise<{ readonly request: ApiRequest } | { readonly failure: string }> {
    const gate: ApiScriptGate = await this.scripts.gate(
      request,
      this.scriptDocument(request),
      'user',
    );
    const prepared: { readonly request: ApiRequest; readonly pre: ApiScriptOutcome | null } =
      await this.runPreRequest(request, gate);
    const report: ApiTestReport | undefined = testReport({
      pre: prepared.pre,
      post: null,
      notAllowed: gate === 'declined',
      unread: gate === 'unread',
    });
    if (report !== undefined) {
      this.scripts.setReport(request.id, report);
    }
    if (prepared.pre?.error !== undefined) {
      const reason: string = prepared.pre.error;
      return {
        failure: $localize`:Shown when a request is not sent because its pre-request script stopped; the placeholder says why:Not sent: the pre-request script stopped. ${reason}:reason:`,
      };
    }
    return { request: prepared.request };
  }

  /**
   * Prepares one message to go out on a request's open WebSocket, as a send is prepared: its questions
   * asked, the `.env` read, and the `.env` values or global variables it carries allowed for the
   * socket's host — asked of a document, request or variable someone other than the user wrote,
   * whether the message was saved or typed. An answer given when the socket connected, or for an
   * earlier message, covers the same names again.
   * @param request The WebSocket request.
   * @param text The message, as written.
   * @param url The socket's address, after variables.
   * @returns Returns a promise resolving the message's text to send, or why it may not go.
   */
  public async prepareMessage(
    request: ApiRequest,
    text: string,
    url: string,
  ): Promise<{ readonly text: string } | { readonly failure: string }> {
    const scope: ApiSendScope = { texts: [text], auth: false };
    const asked: ApiSendValues | null = await this.sendValues(request, [text]);
    // A saved or typed message reaches secrets as a send does, and reads only those.
    const found: ReadonlyMap<string, string> | 'cancelled' | 'missing' =
      asked === null ? 'cancelled' : await this.sendSecrets(request, asked, 'user', scope);
    if (asked === null || found === 'cancelled' || found === 'missing') {
      return {
        failure: $localize`:Shown when a request is not sent because the questions its prompt variables ask were not answered:Not sent: the questions weren't answered.`,
      };
    }
    const values: ApiSendValues = { ...asked, secrets: found };
    const secrets: { readonly allowed: boolean } = await this.allowSecrets(
      request,
      values,
      { url, origin: 'user' },
      { texts: [text], auth: false },
    );
    if (!secrets.allowed) {
      return {
        failure: $localize`:Shown when a request is not sent because sending its .env values, global variables or secrets to its host was not allowed:Not sent: sending values from this computer there wasn't allowed.`,
      };
    }
    return { text: substituteVariables(text, this.variableSources(request, values)) };
  }

  /**
   * Sends a request that isn't saved as it is — a GraphQL schema's introspection, made from the
   * request it is for — prepared as {@link prepareConnection} prepares one, with the passphrase
   * prompts of a send, but leaving no outcome on any request and nothing in the history.
   * @param request The request, which needn't be saved; its collection is its parent's.
   * @returns Returns a promise resolving the outcome.
   */
  public async fetch(request: ApiRequest): Promise<HttpOutcome> {
    const at: number = Date.now();
    const prepared:
      | { readonly resolved: ResolvedHttpRequest }
      | { readonly failure: string; readonly cancelled: boolean } =
      await this.prepareConnection(request);
    if ('failure' in prepared) {
      return {
        kind: 'failure',
        id: request.id,
        message: prepared.failure,
        cancelled: prepared.cancelled,
        durationMs: 0,
      };
    }
    return this.attemptUnlocking(prepared.resolved, at);
  }

  /**
   * Makes sure the user allows what a request's collection asks of this machine, asking once about all
   * of it: files shown to hosts they were not allowed for, and requests that skip the server's
   * certificate check. What the user set up in this tab themselves is allowed without asking.
   * @param request The request.
   * @returns Returns a promise resolving true when the send may go ahead.
   */
  private async allowCollection(request: ApiRequest): Promise<boolean> {
    const collection: ApiFolder | undefined = this.collectionOf(request.parentId);
    if (collection === undefined) {
      return true;
    }
    const certificates: readonly ApiClientCertificate[] = collection.tls?.clientCertificates ?? [];
    const authored: readonly ApiClientCertificate[] = certificates.filter(
      (entry: ApiClientCertificate): boolean => this.tls.isAuthoredCertificate(entry.id),
    );
    this.certificates.approve(authored.flatMap(usesOf));
    const uses: readonly ApiFileUse[] = collectionUses(
      collection.tls === undefined
        ? undefined
        : {
            ...collection.tls,
            clientCertificates: certificates.filter(
              (entry: ApiClientCertificate): boolean => !authored.includes(entry),
            ),
          },
    );
    const remembered: WritableSignal<readonly string[]> = this.allowedUnverified();
    const unverified: readonly ApiRequest[] = this.requestsSignal().filter(
      (candidate: ApiRequest): boolean =>
        candidate.verifyTls === false && this.collectionOf(candidate.parentId) === collection,
    );
    const asked: readonly ApiRequest[] = unverified.filter(
      (candidate: ApiRequest): boolean =>
        !this.tls.isAuthoredUnverified(candidate.id) &&
        !remembered().includes(this.unverifiedKey(candidate)),
    );
    const route: ApiCollectionRoute | null = this.unallowedRoute(collection);
    if (!(await this.certificates.allow(collection.name, uses, asked.length, route))) {
      return false;
    }
    if (route !== null) {
      const proxies: WritableSignal<readonly string[]> = this.allowedProxies();
      proxies.set([...proxies(), this.proxyKey(route)].slice(-MAX_ALLOWED_PROXIES));
    }
    const keys: readonly string[] = unverified.map((candidate: ApiRequest): string =>
      this.unverifiedKey(candidate),
    );
    const added: readonly string[] = keys.filter(
      (key: string): boolean => !remembered().includes(key),
    );
    if (added.length > 0) {
      remembered.set([...remembered(), ...added].slice(-MAX_ALLOWED_UNVERIFIED));
    }
    return true;
  }

  /**
   * Finds how a collection's own proxy would change the way its requests go that the user has yet to
   * allow: a proxy of the file's choosing, going directly where Settings sends through a proxy, or a
   * bypass list of the file's. What the user set in this tab is theirs and isn't asked about; what a
   * file brought is asked about once for that file.
   * @param collection The collection.
   * @returns Returns the change, or null when there is nothing to ask.
   */
  private unallowedRoute(collection: ApiFolder): ApiCollectionRoute | null {
    const proxy: ApiCollectionProxy | undefined = collection.proxy;
    const route: ApiCollectionRoute | null =
      proxy === undefined ? null : collectionRoute(proxy, this.settingsProxy());
    if (
      route === null ||
      this.tls.isAuthoredProxy(collection.id, collectionRouteKey(route)) ||
      this.allowedProxies()().includes(this.proxyKey(route))
    ) {
      return null;
    }
    return route;
  }

  /**
   * Gets the collection proxies allowed, remembered across launches.
   * @returns Returns their keys, from {@link proxyKey}.
   */
  private allowedProxies(): WritableSignal<readonly string[]> {
    return this.remembered.acrossLaunches<readonly string[]>('apiExplorer.allowedProxies', []);
  }

  /**
   * Names a collection route for remembering that it is allowed: by the document the collection is
   * in, and the proxy's address, username and bypass list.
   * @param route The route.
   * @returns Returns the key.
   */
  private proxyKey(route: ApiCollectionRoute): string {
    return `${this.documentKey()}#${collectionRouteKey(route)}`;
  }

  /**
   * Names this document for remembering what was allowed in it: its path, or while it is untitled a
   * name of its own, so one untitled workspace's allows are never another's, nor carried into the file
   * another is first saved as.
   * @returns Returns the name.
   */
  private documentKey(): string {
    return this.filePathSignal() ?? this.untitledKey;
  }

  /**
   * Gets the requests allowed to skip certificate checks, remembered across launches.
   * @returns Returns their keys, from {@link unverifiedKey}.
   */
  private allowedUnverified(): WritableSignal<readonly string[]> {
    return this.remembered.acrossLaunches<readonly string[]>('apiExplorer.allowedUnverified', []);
  }

  /**
   * Names a request for remembering that it may skip certificate checks: by the file it is saved in
   * as well as its id, because the id is the file's to choose and another file could reuse it, and by
   * the server it reaches — scheme, host and port, after variables — so a request whose address is
   * changed, by a file saved over this one, the agent, or a variable, is asked about again.
   * @param request The request.
   * @returns Returns the key.
   */
  private unverifiedKey(request: ApiRequest): string {
    return `${this.documentKey()}#${request.id}#${this.serverOf(request)}`;
  }

  /**
   * Finds the server a request reaches, after variables.
   * @param request The request.
   * @returns Returns its scheme, host and port, or the whole address when it doesn't parse.
   */
  private serverOf(request: ApiRequest): string {
    const address: string = this.substitute(request.url, request).trim();
    try {
      const url: URL = new URL(address);
      return `${url.protocol}//${url.hostname}:${effectivePort(url)}`;
    } catch {
      return address;
    }
  }

  /**
   * Carries what was allowed for the document's requests and collection proxies to the file it is now
   * saved as, so a first save or a Save As doesn't ask again about the user's own.
   * @param from The path it was saved at, or null while untitled.
   * @param to The path it is saved at now.
   */
  private carryAllowedToFile(from: string | null, to: string): void {
    if (from === to) {
      return;
    }
    this.carryAllowed(this.allowedUnverified(), from, to, MAX_ALLOWED_UNVERIFIED);
    this.carryAllowed(this.allowedProxies(), from, to, MAX_ALLOWED_PROXIES);
    this.carryAllowed(this.allowedSecretHosts(), from, to, MAX_ALLOWED_SECRET_HOSTS);
    this.carryAllowed(this.scripts.allowedScripts(), from, to, MAX_ALLOWED_SECRET_HOSTS);
  }

  /**
   * Carries one list of what was allowed for the document to the file it is now saved as.
   * @param remembered The list, of keys that start with the file's path and `#`.
   * @param from The path it was saved at, or null while untitled.
   * @param to The path it is saved at now.
   * @param limit The most kept.
   */
  private carryAllowed(
    remembered: WritableSignal<readonly string[]>,
    from: string | null,
    to: string,
    limit: number,
  ): void {
    const before: string = `${from ?? this.untitledKey}#`;
    const carried: readonly string[] = remembered()
      .filter((key: string): boolean => key.startsWith(before))
      .map((key: string): string => `${to}#${key.slice(before.length)}`)
      .filter((key: string): boolean => !remembered().includes(key));
    if (carried.length > 0) {
      remembered.set([...remembered(), ...carried].slice(-limit));
    }
  }

  /**
   * Sends a resolved request, and when a key or PFX file turns out to be locked, asks for its
   * passphrase, hands it to the main process to keep, and sends again.
   * @param resolved The request.
   * @param at When the send began, in epoch milliseconds.
   * @returns Returns a promise resolving to the outcome.
   */
  private async attemptUnlocking(resolved: ResolvedHttpRequest, at: number): Promise<HttpOutcome> {
    let outcome: HttpOutcome = await this.attempt(resolved, at);
    const tried: Set<string> = new Set<string>();
    for (let asked: number = 0; asked < PASSPHRASE_ATTEMPTS; asked += 1) {
      if (outcome.kind !== 'failure' || outcome.passphraseFor === undefined) {
        return outcome;
      }
      const path: string = outcome.passphraseFor;
      const passphrase: string | null = await this.tls.ask(path, tried.has(path));
      if (
        passphrase === null ||
        (await this.certificates.setPassphrase(path, passphrase)) === null
      ) {
        return outcome;
      }
      tried.add(path);
      outcome = await this.attempt(resolved, at);
    }
    return outcome;
  }

  /**
   * Sends a resolved request, a bridge that fails outright being an outcome like any other: the user
   * sees why it failed, and the ribbon's send, which awaits nothing, has nothing to go unhandled.
   * @param resolved The request.
   * @param at When the send began, in epoch milliseconds.
   * @returns Returns a promise resolving to the outcome.
   */
  private async attempt(resolved: ResolvedHttpRequest, at: number): Promise<HttpOutcome> {
    try {
      return await this.http.send(resolved);
    } catch (error: unknown) {
      this.log.warn('api-explorer.workspace', 'Send failed', { id: resolved.id, error });
      return {
        kind: 'failure',
        id: resolved.id,
        message: error instanceof Error ? error.message : 'The request could not be sent.',
        cancelled: false,
        durationMs: Date.now() - at,
      };
    }
  }

  /**
   * Determines whether the agent may reach a URL, by the configured network locations.
   * @param url The resolved URL the send is addressed to.
   * @returns Returns true when the send may proceed.
   */
  private mayAgentReach(url: string): boolean {
    return isNetworkLocationAllowed(
      url,
      sanitizeNetworkLocations(this.settings.aiAllowedNetworkLocations()),
      sanitizeNetworkLocations(this.settings.aiDeniedNetworkLocations()),
    );
  }

  /**
   * Aborts an in-flight request.
   * @param id The identifier of the request to abort.
   */
  public cancel(id: string): void {
    // A send still asking its questions or reading its .env never goes out.
    this.preparing.delete(id);
    this.http.cancel(id);
  }

  /**
   * Drops the whole send history.
   */
  public clearHistory(): void {
    this.historySignal.set([]);
    const path: string | null = this.filePathSignal();
    if (path !== null) {
      this.keptHistory(path).set([]);
    }
  }

  /**
   * Keeps only the rows a send should carry: enabled, and with a name.
   * @param fields The rows to filter.
   * @returns Returns the live rows.
   */
  private live(fields: readonly HttpField[]): readonly HttpField[] {
    return fields.filter((field: HttpField): boolean => field.enabled && field.name.trim() !== '');
  }

  /**
   * Folds an auth scheme into the outgoing headers or query.
   * @param auth The scheme to apply; never `inherit`, which the caller has already followed up.
   * @param into The headers and query pairs being built, mutated in place.
   * @param sub Substitutes the references in one of the scheme's values.
   */
  private applyAuth(
    auth: HttpAuth,
    into: { readonly headers: Record<string, string>; readonly query: [string, string][] },
    sub: (text: string) => string,
  ): void {
    const { headers, query } = into;
    switch (auth.kind) {
      case 'bearer':
        headers['Authorization'] = `Bearer ${sub(auth.token)}`;
        break;
      case 'basic': {
        const pair: string = `${sub(auth.username)}:${sub(auth.password)}`;
        headers['Authorization'] = `Basic ${btoa(pair)}`;
        break;
      }
      case 'api-key': {
        const key: string = sub(auth.key);
        const value: string = sub(auth.value);
        if (key === '') {
          break;
        }
        if (auth.in === 'header') {
          headers[key] = value;
        } else {
          query.push([key, value]);
        }
        break;
      }
      case 'none':
      case 'inherit':
        break;
    }
  }

  /**
   * Applies query pairs to a URL, preserving any query string the user typed into the URL itself.
   * @param url The base URL, already substituted.
   * @param query The query pairs to apply.
   * @returns Returns the URL to send.
   */
  private buildUrl(url: string, query: readonly [string, string][]): string {
    if (query.length === 0) {
      return url;
    }
    const encoded: string = query
      .map(
        ([name, value]: readonly [string, string]): string =>
          `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
      )
      .join('&');
    return url.includes('?') ? `${url}&${encoded}` : `${url}?${encoded}`;
  }

  /**
   * Reduces a body to the text that goes on the wire, setting the content type when the user has not
   * set one explicitly — an explicit header always wins, because overriding it is a legitimate thing
   * to be testing.
   * @param body The body to build.
   * @param into The headers being built, mutated in place, and the boundary a multipart body uses.
   * @param sub Substitutes the references in a piece of the body.
   * @returns Returns the body text, or null when the request carries no body.
   */
  private buildBody(
    body: HttpBody,
    into: { readonly headers: Record<string, string>; readonly boundary: string },
    sub: (text: string) => string,
  ): string | null {
    const headers: Record<string, string> = into.headers;
    const has: boolean = Object.keys(headers).some(
      (name: string): boolean => name.toLowerCase() === 'content-type',
    );
    const setType: (value: string) => void = (value: string): void => {
      if (!has) {
        headers['Content-Type'] = value;
      }
    };

    switch (body.kind) {
      case 'none':
      case 'binary':
        // A file body is read by the main process (see `uploadOf`).
        return null;
      case 'json':
        setType('application/json');
        return sub(body.text);
      case 'xml':
        setType('application/xml');
        return sub(body.text);
      case 'text':
        setType('text/plain');
        return sub(body.text);
      case 'urlencoded':
        setType('application/x-www-form-urlencoded');
        return this.live(body.fields)
          .map(
            (field: HttpField): string =>
              `${encodeURIComponent(sub(field.name))}=${encodeURIComponent(sub(field.value))}`,
          )
          .join('&');
      case 'form': {
        if (isUploadBody(body)) {
          // A form with files is built by the main process, which reads them (see `uploadOf`).
          return null;
        }
        // A form of text fields alone is assembled here, as text.
        const boundary: string = `----StudioFormBoundary${into.boundary.replace(/-/g, '')}`;
        setType(`multipart/form-data; boundary=${boundary}`);
        const parts: string = this.live(body.fields)
          .map(
            (field: HttpField): string =>
              `--${boundary}\r\nContent-Disposition: form-data; name="${sub(
                field.name,
              )}"\r\n\r\n${sub(field.value)}\r\n`,
          )
          .join('');
        return `${parts}--${boundary}--\r\n`;
      }
    }
  }

  /**
   * Builds a GraphQL request's body, setting a JSON content type when the user has not set one.
   * @param request The request.
   * @param headers The headers being built, mutated in place.
   * @param sub Substitutes one text, as the rest of the request is substituted.
   * @returns Returns the body text.
   */
  private buildGraphqlBody(
    request: ApiRequest,
    headers: Record<string, string>,
    sub: (text: string) => string,
  ): string {
    if (
      !Object.keys(headers).some((name: string): boolean => name.toLowerCase() === 'content-type')
    ) {
      headers['Content-Type'] = 'application/json';
    }
    return graphqlBody(request.graphql ?? EMPTY_OPERATION, sub);
  }

  /**
   * Builds the history entry for a send, leaving out what the request's auth put on the wire — its
   * own or what it inherits: its header, and an API key's query value in the address. Those are the
   * credentials, and an entry is shown in the History panel, kept across launches, and opened as a
   * request that may be saved to a file; none of them is a place for a token. The entry carries the
   * request's auth as written instead, so Open as Sent can put it back.
   * @param request The request as saved.
   * @param resolved The request as sent.
   * @param at When the send began, in epoch milliseconds.
   * @param outcome What came back.
   * @returns Returns the entry.
   */
  private historyEntry(
    request: ApiRequest,
    resolved: ResolvedHttpRequest,
    at: number,
    outcome: HttpOutcome,
  ): ApiHistoryEntry {
    const authHeaders: Record<string, string> = {};
    const authQuery: [string, string][] = [];
    // Only the names matter here, and they're the ones the send used.
    this.applyAuth(
      this.effectiveAuth(request).auth,
      { headers: authHeaders, query: authQuery },
      (text: string): string => this.substitute(text, request),
    );

    const dropped: ReadonlySet<string> = new Set<string>(
      Object.keys(authHeaders).map((name: string): string => name.toLowerCase()),
    );
    const headers: Record<string, string> = Object.fromEntries(
      Object.entries(resolved.headers).filter(
        ([name]: [string, string]): boolean => !dropped.has(name.toLowerCase()),
      ),
    );
    return {
      id: newId(),
      requestId: request.id,
      name: request.name,
      // As sent: a GraphQL request goes as a POST whatever its saved method.
      method: resolved.method,
      url: withoutQueryNames(
        resolved.url,
        authQuery.map(([name]: [string, string]): string => name),
      ),
      at,
      outcome,
      sent: { headers, body: resolved.body, auth: request.auth },
    };
  }

  /**
   * Pushes a history entry, trimming the oldest beyond the limit.
   * @param entry The entry to record.
   */
  private record(entry: ApiHistoryEntry): void {
    this.historySignal.update((history: readonly ApiHistoryEntry[]): readonly ApiHistoryEntry[] =>
      withBytesOnlyRecent(
        [entry, ...history].slice(0, this.settings.get('apiExplorer.historySize')),
      ),
    );
    const path: string | null = this.filePathSignal();
    if (path !== null && this.settings.get('apiExplorer.keepHistory')) {
      this.keptHistory(path).set(this.historySignal().map(withoutBody));
    }
  }

  /**
   * Gets a saved workspace's history as kept across sessions.
   * @param path The workspace's path.
   * @returns Returns the kept history.
   */
  private keptHistory(path: string): WritableSignal<readonly ApiHistoryEntry[]> {
    return this.remembered.acrossLaunches<readonly ApiHistoryEntry[]>(
      `apiExplorer.history.${path}`,
      [],
    );
  }

  /**
   * Records an edit: the workspace becomes dirty and waits to be saved. The file is the user's, and
   * writing to it behind their back is not this view's decision.
   *
   * Untitled workspaces used to auto-save to a session store instead, which is what made every one of
   * them the *same* workspace (#417). They are now ordinary unsaved documents — the tab shows a dirty
   * mark, closing it offers to save, and `save()` falls through to Save As because there is no file
   * yet. That is how every other untitled document in Studio behaves, and it is the only model that
   * lets two of them exist at once.
   */
  private persist(): void {
    this.dirtySignal.set(true);
  }

  /**
   * Seeds a first-run workspace: one collection with a request that returns something, and a local
   * environment with the `base_url` the request is written against. The point is that the view opens
   * with something a user can press Send on and see work, rather than an empty tree and a blank tab.
   */
  private seed(): void {
    const collection: ApiFolder = this.addCollection('My API');
    this.addEnvironment('Localhost', [newField('base_url', 'http://localhost:8080')]);
    this.addRequest(collection.id, {
      name: 'Example request',
      method: 'GET' as HttpMethod,
      url: 'https://api.github.com/repos/onix-labs/onixlabs-studio',
      headers: [newField('Accept', 'application/vnd.github+json')],
      description: 'A request that works out of the box, so Send does something on first open.',
    });
    this.log.info('api-explorer.workspace', 'Seeded a starter API workspace');
  }
}
