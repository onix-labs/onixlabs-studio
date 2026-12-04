import {
  ApiHistoryEntry,
  ApiRequest,
  HTTP_METHODS,
  HttpField,
  HttpMethod,
  HttpResponse,
  requestKindOf,
} from '@shared/api/api-client-types';
import { asHttpRequest } from '../api-graphql/as-http-request';
import {
  ApiAssertion,
  ApiAssertionResult,
  ApiRequestEdit,
  ApiScriptOutcome,
  ApiScriptPhase,
  ApiScriptRequest,
  ApiScriptResponse,
  ApiTestReport,
  ApiTestResult,
  MAX_SCRIPT_BODY_CHARS,
} from '@shared/api/api-scripts';
import {
  type ApiScopeVariable,
  type ApiVariableLayer,
  type ApiVariableSources,
  substituteVariables,
} from '@shared/api/api-variables';

/**
 * Gets a request's script for a phase.
 * @param request The request.
 * @param phase The phase.
 * @returns Returns the script, or an empty string for none.
 */
export function scriptOf(request: ApiRequest, phase: ApiScriptPhase): string {
  return (phase === 'pre' ? request.preRequestScript : request.postResponseScript) ?? '';
}

/**
 * Determines whether a request has a script to run in a phase.
 * @param request The request.
 * @param phase The phase.
 * @returns Returns true when it does.
 */
export function hasScript(request: ApiRequest, phase: ApiScriptPhase): boolean {
  return scriptOf(request, phase).trim() !== '';
}

/**
 * Determines whether a request has anything to check after a send: an enabled assertion.
 * @param request The request.
 * @returns Returns true when it does.
 */
export function hasAssertions(request: ApiRequest): boolean {
  return (request.assertions ?? []).some((assertion: ApiAssertion): boolean => assertion.enabled);
}

/**
 * Narrows a request's variable sources to the document's own scopes and the runtime: no globals, no
 * `.env` file, no prompt answers, and no secrets (#1665), whose values are in this computer's
 * keychain. A script sees only these, so a script from a file can't read a value from this computer
 * and carry it elsewhere; a `{{reference}}` to one stays as written.
 * @param sources The request's sources.
 * @returns Returns the narrowed sources.
 */
export function documentSources(sources: ApiVariableSources): ApiVariableSources {
  return {
    layers: sources.layers
      .filter((layer: ApiVariableLayer): boolean => layer.scope !== 'global')
      .map((layer: ApiVariableLayer): ApiVariableLayer => ({
        ...layer,
        variables: layer.variables.filter(
          (variable: ApiScopeVariable): boolean => variable.secret !== true,
        ),
      })),
  };
}

/**
 * Resolves every variable a script may read, by name.
 * @param sources The request's sources, already narrowed by {@link documentSources}.
 * @returns Returns the values, by name; a variable with no value is left out.
 */
export function scriptVariables(sources: ApiVariableSources): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const layer of sources.layers) {
    for (const variable of layer.variables) {
      if (Object.prototype.hasOwnProperty.call(values, variable.name)) {
        continue;
      }
      const reference: string = `{{${variable.name}}}`;
      const value: string = substituteVariables(reference, sources);
      if (value !== reference) {
        values[variable.name] = value;
      }
    }
  }
  return values;
}

/**
 * Lists a request's enabled, named rows as a record, a later row winning over an earlier one.
 * @param fields The rows.
 * @returns Returns the record.
 */
function liveRecord(fields: readonly HttpField[]): Readonly<Record<string, string>> {
  return Object.fromEntries(
    fields
      .filter((field: HttpField): boolean => field.enabled && field.name.trim() !== '')
      .map((field: HttpField): [string, string] => [field.name, field.value]),
  );
}

/**
 * Builds the request a pre-request script sees: as written, its `{{variables}}` unsubstituted.
 * @param request The request.
 * @returns Returns the script's view of it.
 */
export function preRequestView(request: ApiRequest): ApiScriptRequest {
  // A GraphQL request is seen as the JSON POST it goes out as, so a script can sign its operation.
  const http: ApiRequest = asHttpRequest(request) ?? request;
  const kind: string = http.body.kind;
  return {
    method: http.method,
    url: http.url,
    headers: liveRecord(http.headers),
    query: liveRecord(http.params),
    body: kind === 'none' || kind === 'form' || kind === 'urlencoded' ? null : http.body.text,
  };
}

/**
 * Builds the request a post-response script sees: as the history keeps it, so less the credentials
 * the auth added and with a prompt's answer or a `.env` value left as written.
 * @param entry The send's history entry.
 * @returns Returns the script's view of it.
 */
export function sentView(entry: ApiHistoryEntry): ApiScriptRequest {
  return {
    method: entry.method,
    url: entry.url,
    headers: entry.sent?.headers ?? {},
    query: {},
    body: entry.sent?.body ?? null,
  };
}

/**
 * Builds the response a post-response script sees.
 * @param response The response.
 * @returns Returns the script's view of it, its body cut to what a script is handed.
 */
export function responseView(response: HttpResponse): ApiScriptResponse {
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    body: response.body.slice(0, MAX_SCRIPT_BODY_CHARS),
    responseTime: response.timings.totalMs,
  };
}

/**
 * Substitutes the variables in each enabled assertion's value.
 * @param assertions The assertions.
 * @param sources The sources, already narrowed by {@link documentSources}.
 * @returns Returns the enabled assertions with their values substituted.
 */
export function substitutedAssertions(
  assertions: readonly ApiAssertion[],
  sources: ApiVariableSources,
): readonly ApiAssertion[] {
  return assertions
    .filter((assertion: ApiAssertion): boolean => assertion.enabled)
    .map((assertion: ApiAssertion): ApiAssertion => ({
      ...assertion,
      value: substituteVariables(assertion.value, sources),
    }));
}

/**
 * Sets a row by name in a list, adding it when there is none, or removes every row of that name.
 * @param fields The rows.
 * @param change The name, its value or null to remove it, and whether names match regardless of case.
 * @param newId Mints an identifier for an added row.
 * @returns Returns the rows.
 */
function setRow(
  fields: readonly HttpField[],
  change: { readonly name: string; readonly value: string | null; readonly anyCase: boolean },
  newId: () => string,
): readonly HttpField[] {
  const same: (field: HttpField) => boolean = (field: HttpField): boolean =>
    change.anyCase
      ? field.name.toLowerCase() === change.name.toLowerCase()
      : field.name === change.name;
  const rest: readonly HttpField[] = fields.filter((field: HttpField): boolean => !same(field));
  return change.value === null
    ? rest
    : [...rest, { id: newId(), name: change.name, value: change.value, enabled: true }];
}

/**
 * Applies the changes a pre-request script made to a copy of its request: the copy is what is sent,
 * and the saved request is left as it was. A GraphQL request's method and body are its operation's,
 * so changes to them are left out.
 * @param request The request.
 * @param edits The changes, in order.
 * @param newId Mints an identifier for an added row.
 * @returns Returns the changed copy.
 */
export function applyEdits(
  request: ApiRequest,
  edits: readonly ApiRequestEdit[],
  newId: () => string,
): ApiRequest {
  let changed: ApiRequest = request;
  const graphql: boolean = requestKindOf(request) === 'graphql';
  for (const edit of edits) {
    switch (edit.kind) {
      case 'url':
        changed = { ...changed, url: edit.value };
        break;
      case 'method': {
        const method: string = edit.value.toUpperCase();
        // A GraphQL request is always a POST of its operation; its method and body aren't a script's.
        if (!graphql && (HTTP_METHODS as readonly string[]).includes(method)) {
          changed = { ...changed, method: method as HttpMethod };
        }
        break;
      }
      case 'header':
        changed = {
          ...changed,
          headers: setRow(changed.headers, { ...edit, anyCase: true }, newId),
        };
        break;
      case 'query':
        changed = {
          ...changed,
          params: setRow(changed.params, { ...edit, anyCase: false }, newId),
        };
        break;
      case 'body': {
        if (graphql) {
          break;
        }
        const kind: ApiRequest['body']['kind'] = changed.body.kind;
        changed = {
          ...changed,
          body: {
            kind: kind === 'none' || kind === 'form' || kind === 'urlencoded' ? 'text' : kind,
            text: edit.value,
            fields: changed.body.fields,
          },
        };
        break;
      }
    }
  }
  return changed;
}

/**
 * Puts a send's script runs together into what its tab and the history show.
 * @param runs The pre-request run, the post-response run (which carries the assertions), and whether
 * the scripts were held back because the user didn't allow them.
 * @returns Returns the report, or undefined when nothing ran and nothing was held back.
 */
export function testReport(runs: {
  readonly pre: ApiScriptOutcome | null;
  readonly post: ApiScriptOutcome | null;
  readonly notAllowed: boolean;
  readonly unread?: boolean;
}): ApiTestReport | undefined {
  const { pre, post, notAllowed } = runs;
  const unread: boolean = runs.unread === true;
  if (pre === null && post === null && !notAllowed && !unread) {
    return undefined;
  }
  const console: ApiTestReport['console'] = [...(pre?.console ?? []), ...(post?.console ?? [])];
  const errors: Partial<Record<ApiScriptPhase, string>> = {
    ...(pre?.error === undefined ? {} : { pre: pre.error }),
    ...(post?.error === undefined ? {} : { post: post.error }),
  };
  return {
    assertions: post?.assertions ?? [],
    tests: post?.tests ?? [],
    ...(console.length === 0 ? {} : { console }),
    ...(Object.keys(errors).length === 0 ? {} : { errors }),
    ...(notAllowed ? { notAllowed: true } : {}),
    ...(unread ? { unread: true } : {}),
  };
}

/**
 * Drops from a report what isn't kept across launches: the console, each assertion's value from the
 * response, a failed test's message and why a script stopped. Those can hold what a script read or
 * threw (`expected "eyJ…" to equal …`), so only the names and whether each passed are kept.
 * @param report The report.
 * @returns Returns the report as kept.
 */
export function keptReport(report: ApiTestReport): ApiTestReport {
  return {
    assertions: report.assertions.map((result: ApiAssertionResult): ApiAssertionResult => ({
      id: result.id,
      subject: result.subject,
      operator: result.operator,
      expected: result.expected,
      passed: result.passed,
      ...(result.message === undefined ? {} : { message: result.message }),
    })),
    tests: report.tests.map((result: ApiTestResult): ApiTestResult => ({
      name: result.name,
      passed: result.passed,
    })),
    ...(report.errors === undefined
      ? {}
      : {
          errors: Object.fromEntries(
            Object.keys(report.errors).map((phase: string): [string, string] => [phase, '']),
          ),
        }),
    ...(report.notAllowed === true ? { notAllowed: true } : {}),
    ...(report.unread === true ? { unread: true } : {}),
  };
}

/**
 * Counts a report's passes and failures.
 * @param report The report.
 * @returns Returns how many checks passed, and how many there were.
 */
export function reportCounts(report: ApiTestReport): {
  readonly passed: number;
  readonly total: number;
} {
  const all: readonly { readonly passed: boolean }[] = [...report.assertions, ...report.tests];
  return {
    passed: all.filter((result: { readonly passed: boolean }): boolean => result.passed).length,
    total: all.length,
  };
}

/**
 * Fingerprints a script, so an answer allowing it is remembered without keeping its text.
 * @param phase When it runs.
 * @param script The script.
 * @returns Returns a promise resolving its SHA-256, in hex.
 */
export async function scriptFingerprint(phase: ApiScriptPhase, script: string): Promise<string> {
  const bytes: ArrayBuffer = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${phase}\n${script}`),
  );
  return [...new Uint8Array(bytes)]
    .map((byte: number): string => byte.toString(16).padStart(2, '0'))
    .join('');
}
