// How the command-line runner (#1670) sends one request: the same steps a send in Studio takes —
// pre-request script, variables from every scope, the auth, the transport, assertions and the
// post-response script — without the questions Studio asks, which nobody is there to answer in CI.
// The trust decision was the one to run this file on this machine.

import type {
  ApiClientCertificate,
  ApiCollectionProxy,
  ApiDocument,
  ApiEnvironment,
  ApiFolder,
  ApiHistoryEntry,
  ApiRequest,
  HttpAuth,
  HttpField,
  HttpOutcome,
  HttpResponse,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import type { ResolvedSigning } from '@shared/api/api-auth-types';
import type { ApiScriptOutcome, ApiScriptRun } from '@shared/api/api-scripts';
import { authField, authSecretFields, fillAuthSecrets } from '@shared/api/api-secrets';
import {
  DOTENV_PREFIX,
  environmentChain,
  promptQuestions,
  reachedVariables,
  reachesSecret,
  substituteVariables,
  undefinedReferences,
  type ApiResolvedVariable,
  type ApiVariableSources,
} from '@shared/api/api-variables';
import type {
  ApiTransport,
  TransportRequest,
  TransportResponse,
} from '@shared/electron/contributions/api-client/api-client-transport';
import { ApiOAuth2Tokens } from '@shared/electron/contributions/api-client/auth/oauth2-tokens';
import {
  connectionOf,
  sendSigned,
} from '@shared/electron/contributions/api-client/auth/signed-send';
import type { ApiRunIteration } from '../../angular/api-runner/collection-run';
import { liveFields, wireRequest, type WireSettings } from '../../angular/api-runner/request-wire';
import type { ApiRunSent } from '../../angular/api-runner/run-types';
import { maskSecretValues, secretForms } from '../../angular/api-secrets/secret-masking';
import {
  applyEdits,
  documentSources,
  hasAssertions,
  hasScript,
  preRequestView,
  responseView,
  scriptVariables,
  sentView,
  substitutedAssertions,
  testReport,
} from '../../angular/api-scripts/api-script-runs';
import {
  authTexts,
  effectiveAuth,
  effectiveHeaders,
  variableLayers,
  type ApiEffectiveAuth,
} from '../../angular/api-workspace/api-request-scopes';
import {
  authSecretEnvName,
  secretEnvName,
  secretKey,
  type EnvironmentVariables,
} from './cli-secrets';

/**
 * Defines what a command-line send needs from outside.
 */
export interface CliSendServices {
  /**
   * Gets the transport requests go through.
   */
  readonly transport: ApiTransport;

  /**
   * Runs a script, or a response's assertions, in the sandbox.
   */
  readonly runScript: (run: ApiScriptRun) => Promise<ApiScriptOutcome>;

  /**
   * Gets the environment variables secrets are read from, as `STUDIO_SECRET_…` names only.
   */
  readonly env: EnvironmentVariables;

  /**
   * Gets what `{{process.env.…}}` references read: the `.env` file beside the document and the
   * environment variables the command line named with `--env-var`, and nothing else, so a document
   * can't read a CI system's other variables.
   */
  readonly dotenv: ReadonlyMap<string, string>;

  /**
   * Gets a value indicating whether `--insecure` was given: only then does a document's own
   * certificate-check switch turn checking off.
   */
  readonly insecure: boolean;

  /**
   * Says something on the error stream: what the document chose that the command line didn't.
   */
  readonly warn: (line: string) => void;

  /**
   * Gets the secret variables' values, by key.
   */
  readonly secrets: ReadonlyMap<string, string>;

  /**
   * Gets the engine's settings.
   */
  readonly settings: WireSettings;
}

/**
 * Represents the command-line runner's sender: one document, one environment, and the runtime
 * variables its scripts and data rows set, carried from one request to the next as they are in
 * Studio.
 */
export class CliSender {
  /**
   * Holds the runtime variables.
   */
  private readonly runtime: Map<string, string> = new Map<string, string>();

  /**
   * Holds the OAuth 2.0 tokens got in this run, so each is got once.
   */
  private readonly tokens: ApiOAuth2Tokens;

  /**
   * Holds the environments a request resolves against: the chosen one and those it builds on.
   */
  private readonly environments: readonly ApiEnvironment[];

  /**
   * Holds the collections whose own certificate files have been named on the error stream.
   */
  private readonly announced: Set<string> = new Set<string>();

  /**
   * Holds the document whose requests are sent.
   */
  private readonly document: ApiDocument;

  /**
   * Holds the transport, the sandbox, the environment variables and the settings.
   */
  private readonly services: CliSendServices;

  /**
   * Initializes a new instance of the {@link CliSender} class.
   * @param document The document.
   * @param environmentId The environment to run against, or null for none.
   * @param services The transport, the sandbox, the environment variables and the settings.
   */
  public constructor(
    document: ApiDocument,
    environmentId: string | null,
    services: CliSendServices,
  ) {
    this.document = document;
    this.services = services;
    this.environments = environmentChain(document.environments, environmentId);
    this.tokens = new ApiOAuth2Tokens({
      transport: services.transport,
      openBrowser: (): Promise<void> =>
        Promise.reject(
          new Error(
            'A browser sign-in can’t be done on the command line; use a grant that needs none.',
          ),
        ),
    });
  }

  /**
   * Sends one request of a run, for {@link runCollection}.
   * @param request The request.
   * @param iteration The iteration, with its data row.
   * @returns Returns a promise resolving what it came to; it never rejects.
   */
  public async send(request: ApiRequest, iteration: ApiRunIteration): Promise<ApiRunSent> {
    for (const [name, value] of Object.entries(iteration.row ?? {})) {
      this.runtime.set(name, value);
    }
    const shown: string = substituteVariables(request.url, this.sources(request), {
      preview: true,
    });
    const method: string = request.kind === 'graphql' ? 'POST' : request.method;
    const refused: string | undefined = this.refusal(request);
    if (refused !== undefined) {
      return { outcome: failure(request.id, refused), url: shown, method };
    }
    let pre: ApiScriptOutcome | null = null;
    let sending: ApiRequest = request;
    if (hasScript(request, 'pre')) {
      pre = await this.services.runScript({
        phase: 'pre',
        script: request.preRequestScript ?? '',
        request: preRequestView(request),
        variables: scriptVariables(documentSources(this.sources(request))),
        assertions: [],
      });
      this.keep(pre.runtime);
      if (pre.error !== undefined) {
        return {
          outcome: failure(request.id, `Not sent: the pre-request script stopped. ${pre.error}`),
          report: testReport({ pre, post: null, notAllowed: false }),
          url: shown,
          method,
        };
      }
      sending = pre.edits.length === 0 ? request : applyEdits(request, pre.edits, newId);
      // A script can write a reference the check above never saw: it is held to the same rules.
      const steered: string | undefined = sending === request ? undefined : this.refusal(sending);
      if (steered !== undefined) {
        return {
          outcome: failure(request.id, steered),
          report: testReport({ pre, post: null, notAllowed: false }),
          url: shown,
          method,
        };
      }
    }
    return this.sendPrepared(sending, { pre, shown });
  }

  /**
   * Sends a request once its pre-request script has run, and checks what came back.
   * @param request The request, as its pre-request script left it.
   * @param before The pre-request script's outcome, and the address as it may be shown.
   * @returns Returns a promise resolving what it came to.
   */
  private async sendPrepared(
    request: ApiRequest,
    before: { readonly pre: ApiScriptOutcome | null; readonly shown: string },
  ): Promise<ApiRunSent> {
    const { sent, kept, forms } = this.resolve(request);
    // What came back is masked before a script or an assertion sees it, and before it reaches a
    // report or the console: a server that echoes the request would otherwise put a secret there.
    const transmitted: { readonly outcome: HttpOutcome; readonly token?: string } =
      await this.transmit(sent);
    const outcome: HttpOutcome = maskSecretValues(transmitted.outcome, [
      ...forms,
      // An OAuth 2.0 token is added as the request goes, so it is masked by what was got.
      ...(transmitted.token === undefined ? [] : [transmitted.token]),
    ]);
    const sources: ApiVariableSources = documentSources(this.sources(request));
    let post: ApiScriptOutcome | null = null;
    const script: boolean = hasScript(request, 'post');
    if (outcome.kind === 'response' && (script || hasAssertions(request))) {
      post = await this.services.runScript({
        phase: 'post',
        script: script ? (request.postResponseScript ?? '') : '',
        request: sentView(asEntry(request, kept, outcome)),
        response: responseView(outcome),
        variables: scriptVariables(sources),
        assertions: substitutedAssertions(request.assertions ?? [], sources),
      });
      this.keep(post.runtime);
    }
    const report: ApiRunSent['report'] = testReport({ pre: before.pre, post, notAllowed: false });
    return {
      outcome,
      ...(report === undefined ? {} : { report }),
      url: before.shown,
      method: sent.method,
    };
  }

  /**
   * Says why a request can't be sent from the command line: it asks a question, or reaches a secret
   * or a `.env` value that isn't set.
   * @param request The request.
   * @returns Returns why, or undefined when it can be sent.
   */
  private refusal(request: ApiRequest): string | undefined {
    const sources: ApiVariableSources = this.sources(request);
    const texts: readonly string[] = this.requestTexts(request);
    if (promptQuestions(texts, sources).length > 0) {
      return 'Not sent: it asks a question when it is sent ({{?…}}), which can’t be answered here.';
    }
    const missing: readonly string[] = [
      ...reachedVariables(texts, sources)
        .filter(
          (variable: ApiResolvedVariable): boolean =>
            variable.secret &&
            variable.ref !== undefined &&
            !this.services.secrets.has(variable.ref),
        )
        .map((variable: ApiResolvedVariable): string => secretEnvName(variable.name)),
      ...this.missingAuthSecrets(request),
    ];
    const unset: readonly string[] = undefinedReferences(texts, sources)
      .filter((name: string): boolean => name.startsWith(DOTENV_PREFIX))
      .map((name: string): string => name.slice(DOTENV_PREFIX.length));
    if (missing.length > 0) {
      return `Not sent: set ${[...new Set<string>(missing)].join(', ')} in the environment.`;
    }
    return unset.length === 0
      ? undefined
      : `Not sent: ${unset.join(', ')} ${unset.length === 1 ? 'is' : 'are'} in neither the .env file nor an --env-var.`;
  }

  /**
   * Lists the environment variables a request's auth needs that aren't set.
   * @param request The request.
   * @returns Returns their names.
   */
  private missingAuthSecrets(request: ApiRequest): readonly string[] {
    const { auth, from }: ApiEffectiveAuth = effectiveAuth(request, this.pathOf(request));
    const owner: string = from?.name ?? request.name;
    return authSecretFields(auth)
      .map((field: string): string => authSecretEnvName(owner, field))
      .filter((name: string): boolean => this.services.env[name] === undefined);
  }

  /**
   * Turns a request into what goes, and what a post-response script sees of it: the same, less what
   * the auth added and with each secret left as written.
   * @param request The request.
   * @returns Returns both.
   */
  private resolve(request: ApiRequest): {
    readonly sent: ResolvedHttpRequest;
    readonly kept: ResolvedHttpRequest;
    readonly forms: readonly string[];
  } {
    const sources: ApiVariableSources = this.sources(request);
    const path: readonly ApiFolder[] = this.pathOf(request);
    request = this.checked(request);
    const { auth, from }: ApiEffectiveAuth = effectiveAuth(request, path);
    const owner: string = from?.name ?? request.name;
    const made: Map<string, string> = new Map<string, string>();
    const sub: (text: string) => string = (text: string): string => {
      const value: string = made.get(text) ?? substituteVariables(text, sources);
      made.set(text, value);
      return value;
    };
    const boundary: string = newId();
    const filled: HttpAuth = fillAuthSecrets(
      auth,
      (field: string): string | undefined => this.services.env[authSecretEnvName(owner, field)],
    );
    const settings: WireSettings = this.settingsFor(path[0]);
    const wired: ResolvedHttpRequest = wireRequest(request, {
      path,
      sub,
      auth: filled,
      owner: `${this.document.id ?? ''}#${from?.id ?? request.id}`,
      boundary,
      settings,
    });
    const kept: ResolvedHttpRequest = wireRequest(request, {
      path,
      sub: (text: string): string =>
        reachesSecret([text], sources)
          ? substituteVariables(text, sources, { keepSecrets: true })
          : sub(text),
      auth: { kind: 'none' },
      owner: '',
      boundary,
      settings,
    });
    const carried: ReadonlyMap<string, string> = this.carriedValues(request, sources, filled);
    // Values from this computer were meant for this host alone: a redirect elsewhere isn't followed.
    const sent: ResolvedHttpRequest =
      carried.size === 0 ? wired : { ...wired, sameOriginRedirects: true };
    return { sent, kept, forms: secretForms(carried, sent, kept) };
  }

  /**
   * Gathers the values a send carries from outside the document — secrets, `.env` values and the
   * environment variables named on the command line, and the auth's secret fields — so every form
   * they went out in can be masked in what comes back.
   * @param request The request.
   * @param sources What its references resolve against.
   * @param auth Its auth, secret fields filled.
   * @returns Returns the values, by a name for each.
   */
  private carriedValues(
    request: ApiRequest,
    sources: ApiVariableSources,
    auth: HttpAuth,
  ): ReadonlyMap<string, string> {
    const carried: Map<string, string> = new Map<string, string>();
    for (const variable of reachedVariables(this.requestTexts(request), sources)) {
      if (variable.secret || variable.origin === 'dotenv') {
        carried.set(variable.name, variable.value);
      }
    }
    for (const field of authSecretFields(auth)) {
      carried.set(`auth.${field}`, authField(auth, field));
    }
    return carried;
  }

  /**
   * Holds a request to what the command line allows: its own switch that turns certificate checks
   * off counts only with `--insecure`, as a file's word alone doesn't turn them off in Studio.
   * @param request The request.
   * @returns Returns the request as it is sent.
   */
  private checked(request: ApiRequest): ApiRequest {
    if (request.verifyTls !== false || this.services.insecure) {
      return request;
    }
    this.services.warn(
      `${request.name}: the document turns certificate checks off; they stay on without --insecure.`,
    );
    return { ...request, verifyTls: undefined };
  }

  /**
   * Works out the settings a collection's requests go with: its own certificates tried first and
   * its authorities trusted as well, and its own proxy when it names one, as in Studio.
   * @param collection The collection, or undefined.
   * @returns Returns the settings.
   */
  private settingsFor(collection: ApiFolder | undefined): WireSettings {
    const base: WireSettings = this.services.settings;
    this.announceFiles(collection);
    const proxy: ApiCollectionProxy | undefined = collection?.proxy;
    return {
      ...base,
      tls: {
        clientCertificates: [
          ...(collection?.tls?.clientCertificates ?? []),
          ...base.tls.clientCertificates,
        ],
        caPaths: [...new Set<string>([...base.tls.caPaths, ...(collection?.tls?.caPaths ?? [])])],
        ...(base.tls.proxyCaPaths === undefined ? {} : { proxyCaPaths: base.tls.proxyCaPaths }),
      },
      proxy:
        proxy === undefined
          ? base.proxy
          : proxy.mode === 'none'
            ? { mode: 'none', address: '', bypass: '' }
            : {
                mode: 'custom',
                address: proxy.address,
                bypass: proxy.bypass,
                ...(proxy.username === undefined || proxy.username === ''
                  ? {}
                  : { username: proxy.username }),
              },
    };
  }

  /**
   * Says on the error stream, once a collection, which certificate files on this machine the
   * document has it trust or present, so a CI author sees what a document reached for.
   * @param collection The collection, or undefined.
   */
  private announceFiles(collection: ApiFolder | undefined): void {
    if (collection === undefined || this.announced.has(collection.id)) {
      return;
    }
    this.announced.add(collection.id);
    const authorities: readonly string[] = collection.tls?.caPaths ?? [];
    const certificates: readonly string[] = (collection.tls?.clientCertificates ?? []).map(
      (certificate: ApiClientCertificate): string =>
        `${certificate.certPath}${certificate.keyPath === '' ? '' : ` with key ${certificate.keyPath}`} (${certificate.host})`,
    );
    if (authorities.length > 0) {
      this.services.warn(`${collection.name} trusts the authorities in: ${authorities.join(', ')}`);
    }
    if (certificates.length > 0) {
      this.services.warn(
        `${collection.name} presents the client certificates: ${certificates.join(', ')}`,
      );
    }
  }

  /**
   * Sends a resolved request through the transport, with its signing, within its timeout.
   * @param request The resolved request.
   * @returns Returns a promise resolving the outcome; it never rejects.
   */
  private async transmit(
    request: ResolvedHttpRequest,
  ): Promise<{ readonly outcome: HttpOutcome; readonly token?: string }> {
    const controller: AbortController = new AbortController();
    const started: number = performance.now();
    const timer: ReturnType<typeof setTimeout> | undefined =
      request.timeoutMs > 0
        ? setTimeout((): void => {
            controller.abort(new Error(`Timed out after ${request.timeoutMs} ms`));
          }, request.timeoutMs)
        : undefined;
    let token: string | undefined;
    try {
      const signing: ResolvedSigning | undefined =
        request.signing?.kind === 'oauth2'
          ? { ...request.signing, acquire: true }
          : request.signing;
      const going: TransportRequest = transportRequest(request, controller.signal);
      // Got here rather than inside the send, so what was got is known and can be masked.
      token =
        signing?.kind === 'oauth2'
          ? await this.tokens.accessToken(
              signing,
              connectionOf(going, request.timeoutMs),
              controller.signal,
            )
          : undefined;
      const response: TransportResponse = await sendSigned(
        this.services.transport,
        going,
        signing,
        {
          tokens: this.tokens,
          timeoutMs: request.timeoutMs,
          ...(token === undefined ? {} : { token }),
        },
      );
      return {
        outcome: responseOf(request.id, response, performance.now() - started),
        ...(token === undefined ? {} : { token }),
      };
    } catch (error: unknown) {
      return {
        outcome: failure(request.id, describe(error), performance.now() - started),
        ...(token === undefined ? {} : { token }),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Gathers what a request's references resolve against.
   * @param request The request.
   * @returns Returns the sources.
   */
  private sources(request: ApiRequest): ApiVariableSources {
    return {
      layers: variableLayers({
        request,
        path: this.pathOf(request),
        environments: this.environments,
        runtime: this.runtime,
        globals: [],
        secrets: { keyOf: secretKey, values: this.services.secrets },
      }),
      dotenv: this.services.dotenv,
    };
  }

  /**
   * Gets every text of a request that can hold a reference, as it is sent.
   * @param request The request.
   * @returns Returns the texts.
   */
  private requestTexts(request: ApiRequest): readonly string[] {
    const fields: (list: readonly HttpField[]) => readonly string[] = (
      list: readonly HttpField[],
    ): readonly string[] =>
      liveFields(list).flatMap((field: HttpField): readonly string[] => [field.name, field.value]);
    const path: readonly ApiFolder[] = this.pathOf(request);
    const body: readonly string[] =
      request.kind === 'graphql'
        ? [
            request.graphql?.query ?? '',
            request.graphql?.variables ?? '',
            request.graphql?.operationName ?? '',
          ]
        : request.body.kind === 'form' || request.body.kind === 'urlencoded'
          ? fields(request.body.fields)
          : [request.body.text];
    return [
      request.url,
      ...fields(request.params),
      ...fields(effectiveHeaders(request, path)),
      ...body,
      ...authTexts(effectiveAuth(request, path).auth),
    ];
  }

  /**
   * Finds the folders from a request's collection down to its folder, collection first.
   * @param request The request.
   * @returns Returns the folders.
   */
  private pathOf(request: ApiRequest): readonly ApiFolder[] {
    const path: ApiFolder[] = [];
    const seen: Set<string> = new Set<string>();
    let id: string | null = request.parentId;
    while (id !== null && !seen.has(id)) {
      seen.add(id);
      const current: string = id;
      const folder: ApiFolder | undefined = this.document.folders.find(
        (candidate: ApiFolder): boolean => candidate.id === current,
      );
      if (folder === undefined) {
        break;
      }
      path.unshift(folder);
      id = folder.parentId;
    }
    return path;
  }

  /**
   * Keeps the runtime variables a script set, for the next request.
   * @param runtime The variables, by name.
   */
  private keep(runtime: Readonly<Record<string, string>>): void {
    for (const [name, value] of Object.entries(runtime)) {
      this.runtime.set(name, value);
    }
  }
}

/**
 * Mints an identifier.
 * @returns Returns it.
 */
function newId(): string {
  return crypto.randomUUID();
}

/**
 * Builds a send's failure.
 * @param id The request's identifier.
 * @param message Why.
 * @param durationMs How long it took.
 * @returns Returns the failure.
 */
function failure(id: string, message: string, durationMs: number = 0): HttpOutcome {
  return { kind: 'failure', id, message, cancelled: false, durationMs };
}

/**
 * Says what a thrown error was, the cause's message first: Node puts the useful detail
 * (`ECONNREFUSED`) there.
 * @param error The error.
 * @returns Returns the message.
 */
function describe(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const cause: unknown = (error as { cause?: unknown }).cause;
  return cause instanceof Error && cause.message !== '' ? cause.message : error.message;
}

/**
 * The methods that never carry a body.
 */
const BODYLESS: ReadonlySet<string> = new Set<string>(['GET', 'HEAD']);

/**
 * Builds what the transport is given for a resolved request.
 * @param request The resolved request.
 * @param signal Abandons it.
 * @returns Returns the transport's request.
 */
function transportRequest(request: ResolvedHttpRequest, signal: AbortSignal): TransportRequest {
  return {
    method: request.method,
    url: request.url,
    headers: { ...request.headers },
    body: BODYLESS.has(request.method) ? null : request.body,
    followRedirects: request.followRedirects,
    maxBodyBytes: request.maxBodyBytes ?? 32 * 1024 * 1024,
    acceptSelfSigned: request.acceptSelfSigned ?? 'never',
    ...(request.verifyTls === undefined ? {} : { verifyTls: request.verifyTls }),
    ...(request.maxRedirects === undefined ? {} : { maxRedirects: request.maxRedirects }),
    ...(request.tls === undefined ? {} : { tls: request.tls }),
    allowHttp2: request.allowHttp2 !== false,
    proxy: request.proxy ?? { mode: 'none', address: '', bypass: '' },
    ...(request.sameOriginRedirects === true ? { sameOriginRedirects: true } : {}),
    signal,
  };
}

/**
 * Describes what the transport read as a response.
 * @param id The request's identifier.
 * @param response What the transport read.
 * @param totalMs How long it took.
 * @returns Returns the response.
 */
function responseOf(id: string, response: TransportResponse, totalMs: number): HttpResponse {
  return {
    kind: 'response',
    id,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    body: new TextDecoder().decode(response.body),
    sizeBytes: response.sizeBytes,
    truncated: response.truncated,
    finalUrl: response.finalUrl,
    redirected: response.redirected,
    timings: { firstByteMs: response.firstByteMs, totalMs },
    protocol: response.protocol,
  };
}

/**
 * Builds the history entry a post-response script's view of the request is read from.
 * @param request The request.
 * @param kept The request as a script sees it.
 * @param outcome What came back.
 * @returns Returns the entry.
 */
function asEntry(
  request: ApiRequest,
  kept: ResolvedHttpRequest,
  outcome: HttpOutcome,
): ApiHistoryEntry {
  return {
    id: newId(),
    requestId: request.id,
    name: request.name,
    method: kept.method,
    url: kept.url,
    at: Date.now(),
    outcome,
    sent: { headers: kept.headers, body: kept.body, auth: request.auth },
  };
}
