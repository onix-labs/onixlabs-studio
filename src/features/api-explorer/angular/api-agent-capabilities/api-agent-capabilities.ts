import { DestroyRef, inject, Service } from '@angular/core';
import { AiRuntime } from '@shared/angular/services/ai-runtime/ai-runtime';
import { Log } from '@shared/angular/services/log/log';
import {
  CREATE_API_REQUEST,
  IMPORT_API_CURL,
  LIST_API_REQUESTS,
  SCRIPT_API_REQUEST,
  SEND_API_REQUEST,
  SET_API_VARIABLE,
  UPDATE_API_REQUEST,
} from '@shared/api/ai-types';
import {
  ApiEnvironment,
  ApiFolder,
  ApiGraphql,
  ApiRequest,
  ApiRequestKind,
  isApiRequestKind,
  requestKindOf,
  HttpBody,
  HttpBodyKind,
  HttpField,
  HttpMethod,
  HttpOutcome,
} from '@shared/api/api-client-types';
import {
  ApiAssertion,
  ApiAssertionResult,
  ApiTestReport,
  ApiTestResult,
  sanitizeAssertions,
  sanitizeScript,
} from '@shared/api/api-scripts';
import { ApiConversions, ImportedRequest } from '../api-conversions/api-conversions';
import { withCookieValuesMasked } from './agent-cookies';
import { reportCounts } from '../api-scripts/api-script-runs';
import { ApiRequestOpener } from '../api-request-opener/api-request-opener';
import { ApiWorkspace, newField } from '../api-workspace/api-workspace';

/**
 * How much of a response body is handed back to the agent. A large payload would otherwise consume
 * the context window the model needs in order to reason about it; the user has the whole thing in the
 * response pane either way.
 */
const MAX_AGENT_BODY_CHARS: number = 8_000;

/**
 * Finds a `.env` reference, to hide its name from the agent.
 */
const DOTENV_REFERENCE: RegExp = /\{\{[ \t]*process\.env\.[A-Za-z0-9_]*[ \t]*\}\}/g;

/**
 * Hides the names of the `.env` values a text references, which can say what the file holds
 * (`STRIPE_LIVE_KEY`), leaving that it references one.
 * @param text The text.
 * @returns Returns the text with each reference written `{{process.env.…}}`.
 */
export function maskDotenvNames(text: string): string {
  return text.replace(DOTENV_REFERENCE, '{{process.env.…}}');
}

/**
 * The result of the list capability.
 */
interface ListResult {
  /**
   * Gets whether an API Explorer tab was open to read from.
   */
  readonly available: boolean;

  /**
   * Gets the collections, each with its requests.
   */
  readonly collections: readonly unknown[];

  /**
   * Gets the environments and the names of their variables, with the active one marked.
   */
  readonly environments: readonly unknown[];

  /**
   * Gets the names of the global variables, which every API document sees.
   */
  readonly globals: readonly string[];

  /**
   * Gets the names of the runtime variables set this session.
   */
  readonly runtime: readonly string[];
}

/**
 * The result of a mutating capability.
 */
interface WriteResult {
  /**
   * Gets whether the write was applied.
   */
  readonly ok: boolean;

  /**
   * Gets the reason the write was refused, when it was.
   */
  readonly error?: string;

  /**
   * Gets the id of the affected request.
   */
  readonly id?: string;

  /**
   * Gets the name of the affected request or environment.
   */
  readonly name?: string;

  /**
   * Gets the name of the environment a variable was set in.
   */
  readonly environment?: string;

  /**
   * Gets the scope a variable was set in.
   */
  readonly scope?: string;

  /**
   * Gets what an imported cURL command had that was not used, as written.
   */
  readonly ignored?: readonly string[];
}

/**
 * The result of the code capability.
 */
interface ScriptResult {
  /**
   * Gets whether code was written.
   */
  readonly ok: boolean;

  /**
   * Gets why no code was written, when none was.
   */
  readonly error?: string;

  /**
   * Gets the code.
   */
  readonly code?: string;
}

/**
 * The result of the send capability.
 */
interface SendResult {
  /**
   * Gets whether a response was obtained.
   */
  readonly ok: boolean;

  /**
   * Gets why no response was obtained, when none was.
   */
  readonly error?: string;

  /**
   * Gets the HTTP status code.
   */
  readonly status?: number;

  /**
   * Gets the HTTP status text.
   */
  readonly statusText?: string;

  /**
   * Gets how long the send took, in milliseconds.
   */
  readonly durationMs?: number;

  /**
   * Gets the response headers.
   */
  readonly headers?: Readonly<Record<string, string>>;

  /**
   * Gets the response body, truncated to {@link MAX_AGENT_BODY_CHARS}.
   */
  readonly body?: string;

  /**
   * Gets whether the body was truncated.
   */
  readonly truncated?: boolean;

  /**
   * Gets what a body that isn't text was — its type and size — in place of the bytes, which the agent
   * isn't given; absent for a text body.
   */
  readonly binaryBody?: string;

  /**
   * Gets true when the server's certificate was not verified on the way, so the agent knows the
   * response may not be from who it claims; absent when it was verified or the send was plain HTTP.
   */
  readonly unverified?: boolean;

  /**
   * Gets the protocol the response came by: `HTTP/2` or `HTTP/1.1` (`HTTP/1.0` from an old server).
   */
  readonly protocol?: string;

  /**
   * Gets how the request's assertions and tests came out, when it has any.
   */
  readonly tests?: {
    readonly passed: number;
    readonly total: number;
    readonly failures: readonly string[];
  };
}

/**
 * Registers the API Explorer's agent capabilities with the {@link AiRuntime} registry: listing the
 * collections, creating and changing saved requests, sending one, and setting an environment
 * variable. The main-process providers invoke these by name over the renderer bridge, which is what
 * turns "explain this endpoint" into a request the user can actually press Send on.
 *
 * They are registered *here*, in the renderer, rather than performed in the main process, for the same
 * reason the run-configuration capabilities are: a write goes through the same {@link ApiWorkspace}
 * the panels read, so the tree, the well and the status strip update the moment the agent acts, with
 * no reload and no race. The agent creates a request through exactly the API a user's click does.
 *
 * Provided by the API Explorer view, so the capabilities exist only while such a tab is open and are
 * released with it.
 */
@Service()
export class ApiAgentCapabilities {
  /**
   * Holds the agent runtime the capabilities are registered with.
   */
  private readonly runtime: AiRuntime = inject(AiRuntime);

  /**
   * Holds the API workspace the capabilities read and write.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the opener, so a created request is shown rather than merely saved.
   */
  private readonly opener: ApiRequestOpener = inject(ApiRequestOpener);

  /**
   * Holds the conversions between requests and code, the same ones the user's paste and menus use.
   */
  private readonly conversions: ApiConversions = inject(ApiConversions);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Registers the capabilities and releases them when the owning view is destroyed. Releasing matters:
   * the registry is application-wide, and a stale handler would write into the workspace of a closed
   * tab.
   */
  public constructor() {
    const releases: readonly (() => void)[] = [
      this.runtime.registerCapability(LIST_API_REQUESTS, (): ListResult => this.list()),
      this.runtime.registerCapability(CREATE_API_REQUEST, (input: unknown): WriteResult =>
        this.create(input),
      ),
      this.runtime.registerCapability(UPDATE_API_REQUEST, (input: unknown): WriteResult =>
        this.update(input),
      ),
      this.runtime.registerCapability(SEND_API_REQUEST, (input: unknown): Promise<SendResult> =>
        this.send(input),
      ),
      this.runtime.registerCapability(SET_API_VARIABLE, (input: unknown): WriteResult =>
        this.setVariable(input),
      ),
      this.runtime.registerCapability(IMPORT_API_CURL, (input: unknown): WriteResult =>
        this.importCurl(input),
      ),
      this.runtime.registerCapability(SCRIPT_API_REQUEST, (input: unknown): ScriptResult =>
        this.script(input),
      ),
    ];
    inject(DestroyRef).onDestroy((): void => {
      for (const release of releases) {
        release();
      }
    });
    this.log.info('api-explorer.agent', 'API agent capabilities registered');
  }

  /**
   * Lists the collections — each with its folders, as deep as they go, and its requests — the
   * environments, and the global and runtime variables.
   *
   * Variables are listed by name and scope, never by value (#1667): any of them may hold a token, and
   * a value handed to the agent is a value in the conversation, in its logs and with its provider.
   * The agent references a variable as `{{name}}` and the send substitutes it; it never needs to see
   * what it is. Nor does it learn of the `.env` file at all.
   * @returns Returns the {@link ListResult}.
   */
  private list(): ListResult {
    const activeId: string | null = this.workspace.activeEnvironmentId();
    const seen: Set<string> = new Set<string>();
    return {
      available: true,
      collections: this.workspace
        .foldersIn(null)
        .map((folder: ApiFolder): unknown => this.listFolder(folder, seen)),
      environments: this.workspace.environments().map((environment: ApiEnvironment): unknown => ({
        id: environment.id,
        name: environment.name,
        active: environment.id === activeId,
        ...(environment.baseId === undefined ? {} : { buildsOn: environment.baseId }),
        variables: this.names(environment.variables),
      })),
      globals: this.names(this.workspace.globalVariables()),
      runtime: [...this.workspace.runtimeVariables().keys()],
    };
  }

  /**
   * Names the variables in use in a list, for the agent: names only, never values.
   * @param fields The rows.
   * @returns Returns the names of the enabled, named rows.
   */
  private names(fields: readonly HttpField[] | undefined): readonly string[] {
    return (fields ?? [])
      .filter((field: HttpField): boolean => field.enabled && field.name.trim() !== '')
      .map((field: HttpField): string => field.name);
  }

  /**
   * Lists a collection or folder: its requests, and the folders inside it listed the same way.
   *
   * Without walking the folders, a request filed in one was invisible to the agent, which would then
   * create a duplicate of it in the collection's root (#1664).
   * @param folder The collection or folder.
   * @param seen The folders already listed, so a file that names a folder its own ancestor ends.
   * @returns Returns the listing.
   */
  private listFolder(folder: ApiFolder, seen: Set<string>): unknown {
    seen.add(folder.id);
    return {
      id: folder.id,
      name: folder.name,
      variables: this.names(folder.variables),
      headers: this.names(folder.headers),
      auth: folder.auth?.kind ?? 'inherit',
      folders: this.workspace
        .foldersIn(folder.id)
        .filter((child: ApiFolder): boolean => !seen.has(child.id))
        .map((child: ApiFolder): unknown => this.listFolder(child, seen)),
      requests: this.workspace.requestsIn(folder.id).map((request: ApiRequest): unknown => ({
        id: request.id,
        name: request.name,
        kind: requestKindOf(request),
        method: request.method,
        url: maskDotenvNames(request.url),
        description: request.description,
        auth: request.auth.kind,
        variables: this.names(request.variables),
        assertions: (request.assertions ?? []).length,
        scripts: [
          ...(request.preRequestScript ? ['pre-request'] : []),
          ...(request.postResponseScript ? ['post-response'] : []),
        ],
        ...(request.graphql === undefined
          ? {}
          : {
              query: request.graphql.query,
              graphql_variables: request.graphql.variables,
              operation_name: request.graphql.operationName,
            }),
      })),
    };
  }

  /**
   * Creates a saved request and opens it in the well.
   * @param input The tool's arguments.
   * @returns Returns the {@link WriteResult}.
   */
  private create(input: unknown): WriteResult {
    const args: Record<string, unknown> = (input ?? {}) as Record<string, unknown>;
    const name: string = this.text(args['name']).trim();
    const url: string = this.text(args['url']).trim();
    if (name === '' || url === '') {
      return { ok: false, error: 'A request needs both a name and a URL.' };
    }
    const parent: ApiFolder = this.resolveCollection(args['collection']);
    const request: ApiRequest = this.workspace.addRequest(parent.id, {
      name,
      url,
      method: (args['method'] as HttpMethod | undefined) ?? 'GET',
      description: this.text(args['description']),
      headers: this.toFields(args['headers']),
      params: this.toFields(args['params']),
      body: this.toBody(args['body'], args['body_kind']),
      ...this.toTests(args),
      ...this.toKind(args, undefined),
    });
    // The agent wrote it: sending .env values or globals with it asks first, whoever presses Send.
    this.workspace.distrust(request.id);
    this.opener.open(request.id);
    this.log.info('api-explorer.agent', 'Agent created a request', {
      id: request.id,
      method: request.method,
    });
    return { ok: true, id: request.id, name: request.name };
  }

  /**
   * Applies changes to a saved request.
   * @param input The tool's arguments.
   * @returns Returns the {@link WriteResult}.
   */
  private update(input: unknown): WriteResult {
    const args: Record<string, unknown> = (input ?? {}) as Record<string, unknown>;
    const id: string = this.text(args['id']);
    const existing: ApiRequest | undefined = this.workspace.request(id);
    if (existing === undefined) {
      return { ok: false, error: `No saved request has the id ${id}.` };
    }
    const changes: Partial<ApiRequest> = {
      ...(args['name'] === undefined ? {} : { name: this.text(args['name']) }),
      ...(args['url'] === undefined ? {} : { url: this.text(args['url']) }),
      ...(args['method'] === undefined ? {} : { method: args['method'] as HttpMethod }),
      ...(args['description'] === undefined ? {} : { description: this.text(args['description']) }),
      ...(args['headers'] === undefined ? {} : { headers: this.toFields(args['headers']) }),
      ...(args['params'] === undefined ? {} : { params: this.toFields(args['params']) }),
      ...(args['body'] === undefined && args['body_kind'] === undefined
        ? {}
        : { body: this.toBody(args['body'] ?? existing.body.text, args['body_kind']) }),
      ...this.toTests(args),
      ...this.toKind(args, existing),
    };
    this.workspace.updateRequest(id, changes);
    this.workspace.distrust(id);
    if (changes.name !== undefined) {
      this.opener.retitle(id, changes.name);
    }
    this.log.info('api-explorer.agent', 'Agent updated a request', { id });
    return { ok: true, id, name: changes.name ?? existing.name };
  }

  /**
   * Sends a saved request and renders its outcome for the agent.
   * @param input The tool's arguments.
   * @returns Returns the {@link SendResult}.
   */
  private async send(input: unknown): Promise<SendResult> {
    const args: Record<string, unknown> = (input ?? {}) as Record<string, unknown>;
    const id: string = this.text(args['id']);
    const request: ApiRequest | undefined = this.workspace.request(id);
    if (request === undefined) {
      return { ok: false, error: `No saved request has the id ${id}.` };
    }
    const kind: string = requestKindOf(request);
    if (kind !== 'http' && kind !== 'graphql' && kind !== 'soap') {
      // An event stream or a socket stays open and keeps talking, and a gRPC call may stream; that
      // isn't a call the agent makes.
      return {
        ok: false,
        error: `This is a ${kind} request. Event streams, WebSockets and gRPC calls are opened by the user from the request's tab; the agent can create and change them but not open them.`,
      };
    }
    // A request that asks the user something, or reads the .env file, is the user's to send: an agent
    // that could would choose the question put to them, or have a .env value echoed back (#1667).
    if (this.workspace.onlyTheUserMaySend(request)) {
      return {
        ok: false,
        error:
          'This request asks the user for a value ({{?…}}) or reads the .env file ({{process.env.…}}), so only the user can send it. Ask them to press Send; do not try to work around this.',
      };
    }
    // The send goes through the workspace, so the agent's call lands in the response pane, the
    // history and the status strip exactly as the user's own would.
    this.opener.open(id);
    const outcome: HttpOutcome | null = await this.workspace.send(id, 'agent');
    if (outcome === null) {
      return { ok: false, error: 'The request could not be sent.' };
    }
    if (outcome.kind === 'failure') {
      return {
        ok: false,
        error: outcome.cancelled
          ? 'The send was cancelled.'
          : `The request produced no response: ${outcome.message}`,
      };
    }
    const body: string = outcome.body.slice(0, MAX_AGENT_BODY_CHARS);
    return {
      ok: true,
      status: outcome.status,
      statusText: outcome.statusText,
      durationMs: outcome.timings.totalMs,
      // A cookie the server set is the user's session: the agent is told its name, never its value.
      headers: withCookieValuesMasked(outcome),
      body,
      truncated: body.length < outcome.body.length,
      ...(outcome.bodyBase64 === undefined
        ? {}
        : {
            binaryBody: `${outcome.headers['content-type'] ?? 'unknown type'}, ${outcome.sizeBytes} bytes, not shown`,
          }),
      ...(outcome.unverified === true ? { unverified: true } : {}),
      ...(outcome.protocol === undefined ? {} : { protocol: outcome.protocol }),
      ...this.testsFor(id),
    };
  }

  /**
   * Sums up a request's latest results for the agent: the counts, and what failed and why.
   * @param id The request's identifier.
   * @returns Returns an object holding the summary, or an empty one when nothing was checked.
   */
  private testsFor(id: string): Pick<SendResult, 'tests'> {
    const report: ApiTestReport | undefined = this.workspace.testReport(id);
    if (report === undefined) {
      return {};
    }
    const { passed, total } = reportCounts(report);
    const failures: readonly string[] = [
      ...report.assertions
        .filter((result: ApiAssertionResult): boolean => !result.passed)
        .map(
          (result: ApiAssertionResult): string =>
            `${result.subject} ${result.operator} ${result.expected}${result.message === undefined ? '' : `: ${result.message}`}`,
        ),
      ...report.tests
        .filter((result: ApiTestResult): boolean => !result.passed)
        .map((result: ApiTestResult): string => `${result.name}: ${result.message ?? 'failed'}`),
      ...Object.entries(report.errors ?? {}).map(
        ([phase, error]: [string, string]): string => `the ${phase} script stopped: ${error}`,
      ),
      ...(report.notAllowed === true ? ["the scripts didn't run: the user didn't allow them"] : []),
      ...(report.unread === true
        ? ["the scripts didn't run: they are too long to ask about until the user reads them"]
        : []),
    ];
    return { tests: { passed, total, failures } };
  }

  /**
   * Sets a variable: in the active environment (creating one when none is active), or — when the
   * agent says `runtime` — for this session only, winning over every other scope and never saved,
   * which is where a token the agent obtained belongs.
   * @param input The tool's arguments.
   * @returns Returns the {@link WriteResult}.
   */
  private setVariable(input: unknown): WriteResult {
    const args: Record<string, unknown> = (input ?? {}) as Record<string, unknown>;
    const name: string = this.text(args['name']).trim();
    if (name === '') {
      return { ok: false, error: 'A variable needs a name.' };
    }
    const value: string = this.text(args['value']);
    // Wherever it goes, the agent chose where a request through it leads.
    this.workspace.distrustVariable(name);
    if (args['scope'] === 'runtime') {
      this.workspace.setRuntimeVariable(name, value);
      this.log.info('api-explorer.agent', 'Agent set a runtime variable', { name });
      return { ok: true, scope: 'runtime' };
    }

    const current: ApiEnvironment | null = this.workspace.activeEnvironment();
    // A secret is the user's to set (#1665): the agent may neither see one nor replace it.
    if (
      current?.variables.some(
        (variable: HttpField): boolean => variable.name === name && variable.secret === true,
      ) === true
    ) {
      return {
        ok: false,
        error: `${name} is a secret, which only the user can set. Use scope "runtime" for a value you obtained, or ask the user.`,
      };
    }
    const active: ApiEnvironment = current ?? this.workspace.addEnvironment('Default');
    const existing: readonly HttpField[] = active.variables;
    const has: boolean = existing.some((variable: HttpField): boolean => variable.name === name);
    const variables: readonly HttpField[] = has
      ? existing.map((variable: HttpField): HttpField =>
          variable.name === name ? { ...variable, value } : variable,
        )
      : [...existing, newField(name, value)];
    this.workspace.setVariables(active.id, variables);
    this.log.info('api-explorer.agent', 'Agent set an environment variable', { name });
    return { ok: true, environment: active.name, scope: 'environment' };
  }

  /**
   * Saves a cURL command as a request and opens it.
   * @param input The tool's arguments.
   * @returns Returns the {@link WriteResult}, with what the command had that was not used.
   */
  private importCurl(input: unknown): WriteResult {
    const args: Record<string, unknown> = (input ?? {}) as Record<string, unknown>;
    const named: string = this.text(args['collection']).trim();
    try {
      const imported: ImportedRequest = this.conversions.importCommand(
        this.text(args['command']),
        named === '' ? undefined : this.resolveCollection(named).id,
      );
      this.opener.open(imported.request.id);
      this.log.info('api-explorer.agent', 'Agent imported a cURL command', {
        id: imported.request.id,
      });
      return {
        ok: true,
        id: imported.request.id,
        name: imported.request.name,
        ignored: imported.ignored,
      };
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Writes a saved request as code, its `{{variables}}` always kept as written and the credentials
   * in it written as placeholders: the result goes to the model's provider.
   * @param input The tool's arguments.
   * @returns Returns the {@link ScriptResult}.
   */
  private script(input: unknown): ScriptResult {
    const args: Record<string, unknown> = (input ?? {}) as Record<string, unknown>;
    const id: string = this.text(args['id']);
    if (this.workspace.request(id) === undefined) {
      return { ok: false, error: `No saved request has the id ${id}.` };
    }
    const code: string | undefined = this.conversions.codeForAgent(id, this.text(args['language']));
    return code === undefined
      ? { ok: false, error: `Code can't be written in ${this.text(args['language'])}.` }
      : { ok: true, code };
  }

  /**
   * Resolves the collection a created request belongs in: the one named, created when the name is
   * unknown, else the first collection (or a new one when the tree is empty).
   * @param named The collection name the agent gave, if any.
   * @returns Returns the collection to add to.
   */
  private resolveCollection(named: unknown): ApiFolder {
    const roots: readonly ApiFolder[] = this.workspace
      .folders()
      .filter((folder: ApiFolder): boolean => folder.parentId === null);
    const name: string = this.text(named).trim();
    if (name !== '') {
      return (
        roots.find((folder: ApiFolder): boolean => folder.name === name) ??
        this.workspace.addCollection(name)
      );
    }
    return roots[0] ?? this.workspace.addCollection('My API');
  }

  /**
   * Reads the request kind and GraphQL operation the agent gave (#1673). A GraphQL request's query,
   * variables and operation name are taken whichever are given, the rest kept from the request.
   * @param args The tool's arguments.
   * @param existing The request being changed, or undefined for a new one.
   * @returns Returns the changes: none when the agent gave neither a kind nor an operation.
   */
  private toKind(
    args: Record<string, unknown>,
    existing: ApiRequest | undefined,
  ): Partial<Pick<ApiRequest, 'kind' | 'graphql'>> {
    const kind: ApiRequestKind | undefined = isApiRequestKind(args['kind'])
      ? args['kind']
      : undefined;
    const named: boolean = kind !== undefined;
    const operation: boolean =
      args['query'] !== undefined ||
      args['graphql_variables'] !== undefined ||
      args['operation_name'] !== undefined;
    const graphql: boolean = kind === 'graphql' || (!named && operation);
    if (!named && !operation) {
      return {};
    }
    const before: ApiGraphql = existing?.graphql ?? { query: '', variables: '', operationName: '' };
    return {
      ...(named ? { kind: kind === 'http' ? undefined : kind } : {}),
      ...(graphql
        ? {
            graphql: {
              query: args['query'] === undefined ? before.query : this.text(args['query']),
              variables:
                args['graphql_variables'] === undefined
                  ? before.variables
                  : this.text(args['graphql_variables']),
              operationName:
                args['operation_name'] === undefined
                  ? before.operationName
                  : this.text(args['operation_name']),
            },
          }
        : {}),
    };
  }

  /**
   * Narrows one of the agent's arguments to a string. The tool schemas declare these as strings, but
   * the value arrives as JSON from a model: anything that is not a string is treated as absent rather
   * than stringified into `[object Object]`.
   * @param value The argument to narrow.
   * @returns Returns the string, or an empty string.
   */
  private text(value: unknown): string {
    return typeof value === 'string' ? value : '';
  }

  /**
   * Converts the agent's name/value object into editable rows.
   * @param value The object the agent supplied, if any.
   * @returns Returns the rows.
   */
  private toFields(value: unknown): readonly HttpField[] {
    if (value === null || typeof value !== 'object') {
      return [];
    }
    return Object.entries(value as Record<string, unknown>).map(
      ([name, entry]: [string, unknown]): HttpField => newField(name, this.text(entry)),
    );
  }

  /**
   * Reads the assertions and scripts the agent gave, keeping only the ones it named.
   * @param args The tool's arguments.
   * @returns Returns the request fields to set.
   */
  private toTests(
    args: Record<string, unknown>,
  ): Pick<Partial<ApiRequest>, 'assertions' | 'preRequestScript' | 'postResponseScript'> {
    const assertions: readonly ApiAssertion[] | undefined = sanitizeAssertions(
      args['assertions'],
      (): string => crypto.randomUUID(),
    );
    const pre: string | undefined = sanitizeScript(args['pre_request_script']);
    const post: string | undefined = sanitizeScript(args['post_response_script']);
    return {
      ...(assertions === undefined ? {} : { assertions }),
      ...(pre === undefined ? {} : { preRequestScript: pre }),
      ...(post === undefined ? {} : { postResponseScript: post }),
    };
  }

  /**
   * Builds a request body from the agent's text and kind. A body with no stated kind is treated as
   * JSON, which is what an agent describing a modern API almost always means.
   * @param text The body text the agent supplied, if any.
   * @param kind The body kind the agent supplied, if any.
   * @returns Returns the body.
   */
  private toBody(text: unknown, kind: unknown): HttpBody {
    const body: string = this.text(text);
    const stated: HttpBodyKind | undefined = kind as HttpBodyKind | undefined;
    return {
      kind: stated ?? (body === '' ? 'none' : 'json'),
      text: body,
      fields: [],
    };
  }
}
