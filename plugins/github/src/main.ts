// The GitHub plugin's entry point: serves the hosting protocol over standard streams (#820).
//
// Studio spawns this once per session and keeps it running. Each line on stdin is a request or an
// answer to a credential request this plugin made; each line on stdout is a response, carrying the
// request's `id`, or a credential request. Requests are handled as they arrive rather than one at a
// time — a slow listing must not hold up another panel's — and Studio correlates answers by `id`.
import { createInterface, Interface } from 'node:readline';
import { GitHubAuth, readGhToken } from './auth';
import { GitHubHosting, Http, HttpResponse, listOptions, Outcome } from './github';
import { note } from './log';
import {
  HOSTING_PROTOCOL_VERSION,
  HostedRepositoryRef,
  HostingAuthMode,
  HostingCapability,
  HostingCredentialRequest,
  HostingDescription,
  HostedIssueEdit,
  HostedProjectFieldValue,
  HostedProjectRef,
  HostedPullRequestEdit,
} from './protocol';

/**
 * The capabilities this plugin offers. Agent tools are not among them yet: how GitHub's tools reach
 * agents is decided with #836.
 *
 * `projects` (#1681) is offered from 0.9.0, declared here, in plugin.json and in the curated index
 * together, with plugin API 1.36.0: an older build would refuse a manifest naming it, and keeps 0.8.0
 * through the index's `releases`. The host offers only what both the manifest and this list name.
 */
const CAPABILITIES: readonly HostingCapability[] = [
  'accounts',
  'listRepositories',
  'createRepository',
  'pullRequests',
  'createPullRequest',
  'issues',
  'createIssue',
  'commentOnIssue',
  'setIssueState',
  'editIssue',
  'subIssues',
  'editSubIssues',
  'editPullRequest',
  'issueTypes',
  'ciRuns',
  'ciRerun',
  'ciCancel',
  'projects',
];

/**
 * Holds the credential requests awaiting Studio's answer, keyed by call id.
 */
const waiting: Map<number, (token: string | null) => void> = new Map<
  number,
  (token: string | null) => void
>();

/**
 * Holds the next credential call id.
 */
let nextCallId: number = 1;

/**
 * Writes one message to stdout.
 * @param message The message.
 */
function write(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/**
 * Asks Studio for the token it keeps for a host.
 * @param host The host.
 * @returns Returns the token, or null when Studio has none or will not hand it over.
 */
function askStudio(host: string): Promise<string | null> {
  const callId: number = nextCallId;
  nextCallId += 1;
  return new Promise<string | null>((resolve): void => {
    waiting.set(callId, resolve);
    const request: HostingCredentialRequest = { request: 'credential', callId, host };
    write(request);
  });
}

/**
 * Adapts the platform fetch to the client's seam.
 */
const http: Http = async (url, init): Promise<HttpResponse> => {
  const response: Response = await fetch(url, init);
  return {
    ok: response.ok,
    status: response.status,
    json: (): Promise<unknown> => response.json(),
    header: (name: string): string | null => response.headers.get(name),
  };
};

const auth: GitHubAuth = new GitHubAuth(readGhToken, askStudio);
const github: GitHubHosting = new GitHubHosting(http, auth);

/**
 * Reads a property of an untrusted record.
 * @param value The record.
 * @param key The property.
 * @returns Returns the property's value, or undefined.
 */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * Reads a repository out of an untrusted request's parameters.
 * @param params The parameters.
 * @returns Returns the repository, or null when there is none.
 */
function repositoryOf(params: unknown): HostedRepositoryRef | null {
  const repository: unknown = field(params, 'repository');
  const host: unknown = field(repository, 'host');
  const owner: unknown = field(repository, 'owner');
  const name: unknown = field(repository, 'name');
  return typeof host === 'string' && typeof owner === 'string' && typeof name === 'string'
    ? { host: host.toLowerCase(), owner, name }
    : null;
}

/**
 * Reads the sign-in choices out of an untrusted initialize request.
 * @param params The parameters.
 * @returns Returns the choices by host.
 */
function choicesOf(params: unknown): Readonly<Record<string, HostingAuthMode>> {
  const raw: unknown = field(params, 'auth');
  const choices: Record<string, HostingAuthMode> = {};
  if (typeof raw === 'object' && raw !== null) {
    for (const [host, mode] of Object.entries(raw as Record<string, unknown>)) {
      if (mode === 'cli' || mode === 'studio') {
        choices[host.toLowerCase()] = mode;
      }
    }
  }
  return choices;
}

/**
 * Answers one operation.
 * @param op The operation.
 * @param params Its untrusted parameters.
 * @returns Returns the outcome.
 */
async function answer(op: string, params: unknown): Promise<Outcome<unknown>> {
  if (op === 'initialize') {
    auth.configure(choicesOf(params));
    const description: HostingDescription = {
      protocol: HOSTING_PROTOCOL_VERSION,
      capabilities: CAPABILITIES,
    };
    return { ok: true, result: description };
  }
  const host: unknown = field(params, 'host');
  const repository: HostedRepositoryRef | null = repositoryOf(params);
  const account: unknown = field(params, 'account');
  switch (op) {
    case 'authStatus':
      return typeof host === 'string' ? github.authStatus(host.toLowerCase()) : malformed(op);
    case 'listAccounts':
      return typeof host === 'string' ? github.listAccounts(host.toLowerCase()) : malformed(op);
    case 'listRepositories':
      return typeof host === 'string' && typeof account === 'string'
        ? github.listRepositories(host.toLowerCase(), account)
        : malformed(op);
    case 'listStarredRepositories':
      return typeof host === 'string'
        ? github.listStarredRepositories(host.toLowerCase())
        : malformed(op);
    case 'createRepository': {
      const name: unknown = field(params, 'name');
      const description: unknown = field(params, 'description');
      return typeof host === 'string' && typeof account === 'string' && typeof name === 'string'
        ? github.createRepository(
            host.toLowerCase(),
            account,
            name,
            field(params, 'private') === true,
            typeof description === 'string' ? description : undefined,
          )
        : malformed(op);
    }
    case 'listAgentTools':
      return { ok: true, result: [] };
    case 'invokeAgentTool':
      return { ok: false, error: 'GitHub offers no agent tools yet.', code: 'unsupported' };
    default:
      break;
  }
  if (repository === null) {
    return malformed(op);
  }
  const issue: unknown = field(params, 'issue');
  const runId: unknown = field(params, 'runId');
  switch (op) {
    case 'describeRepository':
      return github.describeRepository(repository);
    case 'listPullRequests':
      return github.listPullRequests(repository, listOptions(params));
    case 'listIssues':
      return github.listIssues(repository, listOptions(params));
    case 'listIssueComments':
      return typeof issue === 'number'
        ? github.listIssueComments(repository, issue)
        : malformed(op);
    case 'listSubIssues':
      return typeof issue === 'number' ? github.listSubIssues(repository, issue) : malformed(op);
    case 'listCiRuns':
      return github.listCiRuns(repository, listOptions(params));
    case 'listLabels':
      return github.listLabels(repository);
    case 'listIssueTypes':
      return github.listIssueTypes(repository);
    case 'rerunCiRun':
      return typeof runId === 'string'
        ? github.runCommand(repository, runId, 'rerun')
        : malformed(op);
    case 'cancelCiRun':
      return typeof runId === 'string'
        ? github.runCommand(repository, runId, 'cancel')
        : malformed(op);
    case 'createIssue': {
      const title: unknown = field(params, 'title');
      const body: unknown = field(params, 'body');
      const type: unknown = field(params, 'type');
      return typeof title === 'string' &&
        (body === undefined || typeof body === 'string') &&
        (type === undefined || typeof type === 'string')
        ? github.createIssue(repository, title, body, type)
        : malformed(op);
    }
    case 'commentOnIssue': {
      const body: unknown = field(params, 'body');
      return typeof issue === 'number' && typeof body === 'string'
        ? github.commentOnIssue(repository, issue, body)
        : malformed(op);
    }
    case 'setIssueState': {
      const state: unknown = field(params, 'state');
      const reason: unknown = field(params, 'reason');
      const duplicateOf: unknown = field(params, 'duplicateOf');
      return typeof issue === 'number' &&
        (state === 'open' || state === 'closed') &&
        (reason === undefined ||
          reason === 'completed' ||
          reason === 'notPlanned' ||
          reason === 'duplicate') &&
        (duplicateOf === undefined || typeof duplicateOf === 'number')
        ? github.setIssueState(repository, issue, state, reason, duplicateOf)
        : malformed(op);
    }
    case 'updateIssue': {
      const edit: HostedIssueEdit | null = issueEditOf(params);
      return typeof issue === 'number' && edit !== null
        ? github.updateIssue(repository, issue, edit)
        : malformed(op);
    }
    case 'addSubIssue':
    case 'removeSubIssue': {
      const subIssue: unknown = field(params, 'subIssue');
      if (typeof issue !== 'number' || typeof subIssue !== 'number') {
        return malformed(op);
      }
      return op === 'addSubIssue'
        ? github.addSubIssue(repository, issue, subIssue)
        : github.removeSubIssue(repository, issue, subIssue);
    }
    case 'updatePullRequest': {
      const pullRequest: unknown = field(params, 'pullRequest');
      const edit: HostedPullRequestEdit | null = pullRequestEditOf(params);
      return typeof pullRequest === 'number' && edit !== null
        ? github.updatePullRequest(repository, pullRequest, edit)
        : malformed(op);
    }
    case 'createPullRequest': {
      const title: unknown = field(params, 'title');
      const head: unknown = field(params, 'head');
      const base: unknown = field(params, 'base');
      const body: unknown = field(params, 'body');
      const draft: unknown = field(params, 'draft');
      return typeof title === 'string' &&
        typeof head === 'string' &&
        typeof base === 'string' &&
        (body === undefined || typeof body === 'string')
        ? github.createPullRequest(repository, {
            title,
            head,
            base,
            ...(typeof body === 'string' ? { body } : {}),
            draft: draft === true,
          })
        : malformed(op);
    }
    default:
      return answerProject(op, repository, params);
  }
}

/**
 * Answers one of the project requests (#1681).
 * @param op The operation.
 * @param repository The repository it names.
 * @param params Its untrusted parameters.
 * @returns Returns the outcome.
 */
function answerProject(
  op: string,
  repository: HostedRepositoryRef,
  params: unknown,
): Promise<Outcome<unknown>> | Outcome<unknown> {
  const projectId: unknown = field(params, 'projectId');
  switch (op) {
    case 'listProjects':
      return github.projects.list(repository);
    case 'readProject': {
      const project: HostedProjectRef | null = projectRefOf(field(params, 'project'));
      return project === null ? malformed(op) : github.projects.read(repository, project);
    }
    case 'createProject': {
      const title: unknown = field(params, 'title');
      const statuses: readonly string[] | undefined | null = namesOf(params, 'statuses');
      return typeof title === 'string' && Array.isArray(statuses)
        ? github.projects.create(repository, title, statuses)
        : malformed(op);
    }
    case 'addProjectFields': {
      const names: readonly string[] | undefined | null = namesOf(params, 'names');
      return typeof projectId === 'string' && Array.isArray(names)
        ? github.projects.addFields(repository.host, projectId, names)
        : malformed(op);
    }
    case 'addProjectItem': {
      const issue: unknown = field(params, 'issue');
      return typeof projectId === 'string' && typeof issue === 'number'
        ? github.projects.addItem(repository, projectId, issue)
        : malformed(op);
    }
    case 'setProjectItemFields': {
      const item: unknown = field(params, 'item');
      const values: readonly HostedProjectFieldValue[] | null = fieldValuesOf(
        field(params, 'values'),
      );
      return typeof projectId === 'string' && typeof item === 'string' && values !== null
        ? github.projects.setFields(repository.host, projectId, item, values)
        : malformed(op);
    }
    default:
      return { ok: false, error: `GitHub does not answer ${op}.`, code: 'unsupported' };
  }
}

/**
 * Reads a project's owner and number out of untrusted parameters.
 * @param value The parameter.
 * @returns Returns the project, or null when it is not one.
 */
function projectRefOf(value: unknown): HostedProjectRef | null {
  const owner: unknown = field(value, 'owner');
  const number: unknown = field(value, 'number');
  return typeof owner === 'string' &&
    owner.length > 0 &&
    typeof number === 'number' &&
    Number.isInteger(number) &&
    number > 0
    ? { owner, number }
    : null;
}

/**
 * Reads the values to set on a project item out of untrusted parameters: each a field with an option,
 * or a field with a text or null.
 * @param value The parameter.
 * @returns Returns the values, or null when any is not one.
 */
function fieldValuesOf(value: unknown): readonly HostedProjectFieldValue[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const values: HostedProjectFieldValue[] = [];
  for (const entry of value as readonly unknown[]) {
    const fieldId: unknown = field(entry, 'field');
    const option: unknown = field(entry, 'option');
    const text: unknown = field(entry, 'text');
    if (typeof fieldId !== 'string') {
      return null;
    }
    if (typeof option === 'string') {
      values.push({ field: fieldId, option });
    } else if (typeof text === 'string' || text === null) {
      values.push({ field: fieldId, text });
    } else {
      return null;
    }
  }
  return values;
}

/**
 * Reads an optional list of names out of untrusted parameters.
 * @param params The parameters.
 * @param key The list's property.
 * @returns Returns the names, undefined when absent, or null when it is not a list of strings.
 */
function namesOf(params: unknown, key: string): readonly string[] | undefined | null {
  const value: unknown = field(params, key);
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) && value.every((name: unknown): boolean => typeof name === 'string')
    ? (value as readonly string[])
    : null;
}

/**
 * Reads an issue edit out of untrusted parameters, keeping only the fields it names.
 * @param params The parameters.
 * @returns Returns the edit, or null when a field is the wrong type.
 */
function issueEditOf(params: unknown): HostedIssueEdit | null {
  const title: unknown = field(params, 'title');
  const body: unknown = field(params, 'body');
  const milestone: unknown = field(params, 'milestone');
  const type: unknown = field(params, 'type');
  const lists: Record<string, readonly string[] | undefined | null> = {
    addLabels: namesOf(params, 'addLabels'),
    removeLabels: namesOf(params, 'removeLabels'),
    addAssignees: namesOf(params, 'addAssignees'),
    removeAssignees: namesOf(params, 'removeAssignees'),
  };
  if (
    (title !== undefined && typeof title !== 'string') ||
    (body !== undefined && typeof body !== 'string') ||
    (milestone !== undefined && milestone !== null && typeof milestone !== 'string') ||
    (type !== undefined && type !== null && typeof type !== 'string') ||
    Object.values(lists).some(
      (list: readonly string[] | undefined | null): boolean => list === null,
    )
  ) {
    return null;
  }
  const edit: Record<string, unknown> = {
    ...(title === undefined ? {} : { title }),
    ...(body === undefined ? {} : { body }),
    ...(milestone === undefined ? {} : { milestone }),
    ...(type === undefined ? {} : { type }),
  };
  for (const [key, list] of Object.entries(lists)) {
    if (list !== undefined) {
      edit[key] = list;
    }
  }
  return edit;
}

/**
 * Reads a pull request edit out of untrusted parameters, keeping only the fields it names.
 * @param params The parameters.
 * @returns Returns the edit, or null when a field is the wrong type.
 */
function pullRequestEditOf(params: unknown): HostedPullRequestEdit | null {
  const title: unknown = field(params, 'title');
  const body: unknown = field(params, 'body');
  const base: unknown = field(params, 'base');
  const draft: unknown = field(params, 'draft');
  if (
    (title !== undefined && typeof title !== 'string') ||
    (body !== undefined && typeof body !== 'string') ||
    (base !== undefined && typeof base !== 'string') ||
    (draft !== undefined && typeof draft !== 'boolean')
  ) {
    return null;
  }
  return {
    ...(title === undefined ? {} : { title }),
    ...(body === undefined ? {} : { body }),
    ...(base === undefined ? {} : { base }),
    ...(draft === undefined ? {} : { draft }),
  };
}

/**
 * Builds the failure for a request whose parameters are not what the operation needs.
 * @param op The operation.
 * @returns Returns the failure.
 */
function malformed(op: string): Outcome<never> {
  return { ok: false, error: `${op} was sent without the parameters it needs.`, code: 'refused' };
}

/**
 * Handles one line: an answer to a credential request, or a request to answer.
 * @param line The line.
 */
async function handle(line: string): Promise<void> {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    note('github', 'Ignored a line that is not JSON');
    return;
  }
  if (field(message, 'answer') === 'credential') {
    const callId: unknown = field(message, 'callId');
    const token: unknown = field(message, 'token');
    const resolve: ((token: string | null) => void) | undefined =
      typeof callId === 'number' ? waiting.get(callId) : undefined;
    if (resolve !== undefined) {
      waiting.delete(callId as number);
      resolve(typeof token === 'string' ? token : null);
    }
    return;
  }
  const id: unknown = field(message, 'id');
  const op: unknown = field(message, 'op');
  if (typeof id !== 'number' || typeof op !== 'string') {
    note('github', 'Ignored a request with no id or operation');
    return;
  }
  let outcome: Outcome<unknown>;
  try {
    outcome = await answer(op, field(message, 'params'));
  } catch (error: unknown) {
    note('github', `${op} failed`, error);
    outcome = { ok: false, error: error instanceof Error ? error.message : 'GitHub failed.' };
  }
  write({ id, ...outcome });
}

const lines: Interface = createInterface({ input: process.stdin });
lines.on('line', (line: string): void => {
  if (line.trim().length > 0) {
    void handle(line);
  }
});
// Studio closing stdin is how it says the session is over.
lines.on('close', (): void => {
  for (const resolve of waiting.values()) {
    resolve(null);
  }
  process.exit(0);
});
