// The command-line runner (#1670): runs an API document's collections the way Studio's run dialog
// does, prints a summary, writes the reports asked for, and exits non-zero when a request failed, so
// a CI step fails with it. It needs no Electron: secrets come from environment variables.

import { stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  API_DOCUMENT_KIND,
  API_DOCUMENT_VERSION,
  type ApiDocument,
  type ApiEnvironment,
  type ApiFolder,
  type ApiRequest,
} from '@shared/api/api-client-types';
import {
  ApiCollectionReadOutcome,
  isCollectionRootName,
  OPENCOLLECTION_ROOT_FILE,
} from '@shared/api/api-collections';
import { migrateApiDocument } from '@shared/api/api-document-migration';
import { ApiCollectionChannels } from '@shared/electron/contributions/api-client/collection/collection-store';
import { DOTENV_FILE_NAME, MAX_DOTENV_BYTES, parseDotenv } from '@shared/api/api-dotenv';
import type { ApiScriptOutcome, ApiScriptRun } from '@shared/api/api-scripts';
import type { ApiTransport } from '@shared/electron/contributions/api-client/api-client-transport';
import {
  runCollection,
  waitFor,
  type ApiRunIteration,
} from '../../angular/api-runner/collection-run';
import {
  dataFormatOf,
  MAX_RUN_DATA_CHARS,
  parseRunData,
  RunDataError,
} from '../../angular/api-runner/run-data';
import { planRun } from '../../angular/api-runner/run-plan';
import { runSummary, writeRunReport } from '../../angular/api-runner/run-reports';
import type { WireSettings } from '../../angular/api-runner/request-wire';
import type {
  ApiRunEntry,
  ApiRunPlan,
  ApiRunReport,
  ApiRunRow,
  ApiRunSent,
} from '../../angular/api-runner/run-types';
import { parseCliArgs, USAGE, type CliCommand, type CliOptions } from './cli-args';
import { secretValues, type EnvironmentVariables } from './cli-secrets';
import { CliSender } from './cli-send';

/**
 * The exit code of a run in which every request passed.
 */
export const EXIT_PASSED: number = 0;

/**
 * The exit code of a run in which a request failed.
 */
export const EXIT_FAILED: number = 1;

/**
 * The exit code of a run that couldn't start: a mistake on the command line, or a file that can't be
 * read.
 */
export const EXIT_UNUSABLE: number = 2;

/**
 * The longest a response body may be, in bytes.
 */
const MAX_BODY_BYTES: number = 32 * 1024 * 1024;

/**
 * Defines what the runner reaches outside itself, so a spec can stand in for each.
 */
export interface CliHost {
  /**
   * Reads a text file.
   * @param path The path.
   * @returns Returns a promise resolving its text; rejects when it can't be read.
   */
  readText(path: string): Promise<string>;

  /**
   * Says what is at a path without following a link there: its kind, its size, and the real path it
   * resolves to.
   * @param path The path.
   * @returns Returns a promise resolving the facts; rejects when there is nothing there.
   */
  facts(path: string): Promise<CliFileFacts>;

  /**
   * Resolves a path through every link in it.
   * @param path The path.
   * @returns Returns a promise resolving the real path.
   */
  realPath(path: string): Promise<string>;

  /**
   * Measures a file.
   * @param path The path.
   * @returns Returns a promise resolving its size in bytes; rejects when it can't be measured.
   */
  sizeOf(path: string): Promise<number>;

  /**
   * Writes a text file.
   * @param path The path.
   * @param text The text.
   * @returns Returns a promise resolving once it is written; rejects when it can't be.
   */
  writeText(path: string, text: string): Promise<void>;

  /**
   * Prints a line of output.
   * @param line The line.
   */
  print(line: string): void;

  /**
   * Prints a line of error output.
   * @param line The line.
   */
  printError(line: string): void;

  /**
   * Gets the environment variables.
   */
  readonly env: EnvironmentVariables;

  /**
   * Gets the directory relative paths are read from.
   */
  readonly cwd: string;

  /**
   * Gets the transport requests go through.
   */
  readonly transport: ApiTransport;

  /**
   * Runs a script, or a response's assertions, in the sandbox.
   */
  readonly runScript: (run: ApiScriptRun) => Promise<ApiScriptOutcome>;
}

/**
 * Defines what is at a path, as `lstat` and `realpath` say.
 */
export interface CliFileFacts {
  /**
   * Gets what it is: a plain file, a link, or anything else.
   */
  readonly kind: 'file' | 'link' | 'other';

  /**
   * Gets its size in bytes.
   */
  readonly size: number;

  /**
   * Gets the real path it resolves to.
   */
  readonly realPath: string;
}

/**
 * Represents a reason the run can't start, said to the user as it is.
 */
class UnusableError extends Error {
  /**
   * Initializes a new instance of the {@link UnusableError} class.
   * @param message Why the run can't start.
   */
  public constructor(message: string) {
    super(message);
    this.name = 'UnusableError';
  }
}

/**
 * Runs the command line.
 * @param argv The arguments after the program's name.
 * @param host What the runner reaches outside itself.
 * @returns Returns a promise resolving the exit code.
 */
export async function main(argv: readonly string[], host: CliHost): Promise<number> {
  const command: CliCommand = parseCliArgs(argv);
  switch (command.kind) {
    case 'help':
      host.print(USAGE);
      return EXIT_PASSED;
    case 'error':
      host.printError(`${command.message}\n\n${USAGE}`);
      return EXIT_UNUSABLE;
    case 'run':
      try {
        return await run(command.options, host);
      } catch (error: unknown) {
        if (error instanceof UnusableError) {
          host.printError(error.message);
          return EXIT_UNUSABLE;
        }
        throw error;
      }
  }
}

/**
 * Runs a document's collections as the command line asks.
 * @param options What the command line asks for.
 * @param host What the runner reaches outside itself.
 * @returns Returns a promise resolving the exit code.
 * @throws {@link UnusableError} When the run can't start.
 */
async function run(options: CliOptions, host: CliHost): Promise<number> {
  const file: string = await documentPathOf(resolve(host.cwd, options.file));
  const document: ApiDocument = isCollectionRootName(file)
    ? await readCollectionOrFail(file)
    : parseDocument(await readOrFail(host, file, 'API document'), file);
  const environment: ApiEnvironment | null = chooseEnvironment(document, options.env);
  const plan: ApiRunPlan = choosePlan(document, options);
  const data: readonly ApiRunRow[] | undefined =
    options.data === undefined ? undefined : await readData(host, resolve(host.cwd, options.data));
  const sender: CliSender = new CliSender(document, environment?.id ?? null, {
    transport: host.transport,
    runScript: host.runScript,
    env: host.env,
    dotenv: dotenvOf(await readDotenv(host, file, options.dotenv), options.envVars, host.env),
    secrets: secretValues(document, host.env),
    settings: settingsOf(options, host.cwd),
    insecure: options.insecure,
    warn: (line: string): void => {
      host.printError(line);
    },
  });
  const report: ApiRunReport = await runCollection(
    {
      plan,
      options: {
        iterations: options.iterations,
        delayMs: options.delayMs,
        bail: options.bail,
        tags: options.tags,
        ...(data === undefined ? {} : { data }),
      },
      environment: environment?.name ?? null,
    },
    {
      send: (request: ApiRequest, iteration: ApiRunIteration): Promise<ApiRunSent> =>
        sender.send(request, iteration),
      wait: waitFor,
    },
    new AbortController().signal,
  );
  host.print(runSummary(report));
  for (const [format, path] of Object.entries(options.reports)) {
    const target: string = resolve(host.cwd, path);
    try {
      await host.writeText(target, writeRunReport(report, format as 'junit' | 'json' | 'html'));
    } catch (error: unknown) {
      throw new UnusableError(
        `The ${format} report couldn't be written to ${target}: ${String(error)}`,
      );
    }
  }
  return report.totals.failedRequests === 0 && report.end !== 'cancelled'
    ? EXIT_PASSED
    : EXIT_FAILED;
}

/**
 * Reads a file the run needs, or says it can't.
 * @param host What the runner reaches outside itself.
 * @param path The file.
 * @param what What the file is, in words.
 * @returns Returns a promise resolving its text.
 * @throws {@link UnusableError} When it can't be read.
 */
async function readOrFail(host: CliHost, path: string, what: string): Promise<string> {
  try {
    return await host.readText(path);
  } catch {
    throw new UnusableError(`The ${what} ${path} couldn't be read.`);
  }
}

/**
 * Finds the file that names a document: the path given, or, for a collection folder (#1675), the
 * `opencollection.yml` in it, which is where its `.env` is looked for beside, as Studio does.
 * @param path The path given, absolute.
 * @returns Returns a promise resolving the document's file.
 */
async function documentPathOf(path: string): Promise<string> {
  try {
    return (await stat(path)).isDirectory() ? join(path, OPENCOLLECTION_ROOT_FILE) : path;
  } catch {
    return path;
  }
}

/**
 * Reads a document saved as an OpenCollection folder (#1675), as Studio opens one.
 * @param rootFile The folder's `opencollection.yml`.
 * @returns Returns a promise resolving the document.
 * @throws {@link UnusableError} When the folder isn't one this build can run.
 */
export async function readCollectionOrFail(rootFile: string): Promise<ApiDocument> {
  const outcome: ApiCollectionReadOutcome = await new ApiCollectionChannels().read(rootFile);
  switch (outcome.kind) {
    case 'read':
      return outcome.document;
    case 'not-studio':
      throw new UnusableError(`${dirname(rootFile)} is not an ONIXLabs Studio collection folder.`);
    case 'newer':
      throw new UnusableError(`${dirname(rootFile)} was saved by a newer Studio than this runner.`);
    default:
      throw new UnusableError(`The collection folder ${dirname(rootFile)} couldn't be read.`);
  }
}

/**
 * Reads an API document, as Studio opens one: its moniker checked, and migrated up to this build.
 * @param text The file's text.
 * @param path The file, to name it in a mistake.
 * @returns Returns the document.
 * @throws {@link UnusableError} When it isn't one this build can run.
 */
export function parseDocument(text: string, path: string): ApiDocument {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new UnusableError(`${path} is not JSON.`);
  }
  const candidate: Partial<ApiDocument> = typeof raw === 'object' && raw !== null ? raw : {};
  if (candidate.kind !== API_DOCUMENT_KIND) {
    throw new UnusableError(`${path} is not an ONIXLabs Studio API document.`);
  }
  if (typeof candidate.version !== 'number' || candidate.version > API_DOCUMENT_VERSION) {
    throw new UnusableError(`${path} was saved by a newer Studio than this runner.`);
  }
  if (
    !Array.isArray(candidate.folders) ||
    !Array.isArray(candidate.requests) ||
    !Array.isArray(candidate.environments)
  ) {
    throw new UnusableError(`${path} is not a whole API document.`);
  }
  return migrateApiDocument({
    kind: API_DOCUMENT_KIND,
    version: candidate.version,
    id: candidate.id,
    folders: candidate.folders,
    requests: candidate.requests,
    environments: candidate.environments,
    activeEnvironmentId: candidate.activeEnvironmentId ?? null,
  });
}

/**
 * Finds the environment the run is against: the one named, or the document's active one.
 * @param document The document.
 * @param wanted The environment's name or id, or undefined for the active one.
 * @returns Returns the environment, or null for none.
 * @throws {@link UnusableError} When there is no environment of that name.
 */
export function chooseEnvironment(
  document: ApiDocument,
  wanted: string | undefined,
): ApiEnvironment | null {
  if (wanted === undefined) {
    return (
      document.environments.find(
        (environment: ApiEnvironment): boolean => environment.id === document.activeEnvironmentId,
      ) ?? null
    );
  }
  const found: ApiEnvironment | undefined =
    document.environments.find(
      (environment: ApiEnvironment): boolean => environment.id === wanted,
    ) ??
    document.environments.find(
      (environment: ApiEnvironment): boolean => environment.name === wanted,
    );
  if (found === undefined) {
    const names: string = document.environments
      .map((environment: ApiEnvironment): string => environment.name)
      .join(', ');
    throw new UnusableError(
      `No environment is called "${wanted}".${names === '' ? '' : ` There are: ${names}.`}`,
    );
  }
  return found;
}

/**
 * Works out what the run sends: one collection or folder, or every collection in the document, each
 * request named with the collection it is in.
 * @param document The document.
 * @param options What the command line asks for.
 * @returns Returns the plan.
 * @throws {@link UnusableError} When there is no collection or folder of that name, or nothing to
 * run.
 */
export function choosePlan(document: ApiDocument, options: CliOptions): ApiRunPlan {
  const source: { folders: readonly ApiFolder[]; requests: readonly ApiRequest[] } = {
    folders: document.folders,
    requests: document.requests,
  };
  let plan: ApiRunPlan;
  if (options.folder !== undefined) {
    const wanted: string = options.folder;
    const folder: ApiFolder | undefined =
      document.folders.find((candidate: ApiFolder): boolean => candidate.id === wanted) ??
      document.folders.find((candidate: ApiFolder): boolean => candidate.name === wanted);
    if (folder === undefined) {
      throw new UnusableError(`No collection or folder is called "${wanted}".`);
    }
    plan = planRun(source, folder.id, options.tags) ?? {
      name: folder.name,
      entries: [],
      skipped: [],
    };
  } else {
    const plans: readonly ApiRunPlan[] = document.folders
      .filter((folder: ApiFolder): boolean => folder.parentId === null)
      .map((collection: ApiFolder): ApiRunPlan => {
        const own: ApiRunPlan = planRun(source, collection.id, options.tags) ?? {
          name: collection.name,
          entries: [],
          skipped: [],
        };
        return {
          ...own,
          entries: own.entries.map((entry: ApiRunEntry): ApiRunEntry => ({
            ...entry,
            folders: [collection.name, ...entry.folders],
          })),
        };
      });
    plan = {
      name: plans.length === 1 ? plans[0].name : 'All collections',
      entries: plans.flatMap((each: ApiRunPlan): readonly ApiRunEntry[] => each.entries),
      skipped: plans.flatMap((each: ApiRunPlan): readonly string[] => each.skipped),
    };
  }
  if (plan.entries.length === 0) {
    throw new UnusableError(
      options.tags.length === 0
        ? 'There are no requests to run.'
        : `No request has the tag ${options.tags.join(' or ')}.`,
    );
  }
  return plan;
}

/**
 * Reads a data file.
 * @param host What the runner reaches outside itself.
 * @param path The file.
 * @returns Returns a promise resolving its rows.
 * @throws {@link UnusableError} When it can't be read or used.
 */
async function readData(host: CliHost, path: string): Promise<readonly ApiRunRow[]> {
  // Measured before it is read, so a huge file is refused without being held in memory.
  const size: number | undefined = await host.sizeOf(path).catch((): undefined => undefined);
  if (size !== undefined && size > MAX_RUN_DATA_CHARS * 4) {
    throw new UnusableError(`${path}: The data file is larger than 10 MB.`);
  }
  const text: string = await readOrFail(host, path, 'data file');
  try {
    return parseRunData(text, dataFormatOf(path));
  } catch (error: unknown) {
    if (error instanceof RunDataError) {
      throw new UnusableError(`${path}: ${error.message}`);
    }
    throw error;
  }
}

/**
 * Puts together what `{{process.env.…}}` references read: the `.env` file, and the environment
 * variables the command line named, which win. Nothing else of the environment is reachable.
 * @param file The `.env` file's values.
 * @param names The environment variables named with `--env-var`.
 * @param env The environment variables.
 * @returns Returns the values.
 */
export function dotenvOf(
  file: ReadonlyMap<string, string>,
  names: readonly string[],
  env: EnvironmentVariables,
): ReadonlyMap<string, string> {
  const values: Map<string, string> = new Map<string, string>(file);
  for (const name of names) {
    const value: string | undefined = env[name];
    if (value !== undefined) {
      values.set(name, value);
    }
  }
  return values;
}

/**
 * Reads the `.env` file beside the document, when there is one.
 * @param host What the runner reaches outside itself.
 * @param file The document.
 * @returns Returns a promise resolving its values; empty when there is none.
 */
async function readDotenv(
  host: CliHost,
  file: string,
  option: string | undefined,
): Promise<ReadonlyMap<string, string>> {
  if (option === undefined) {
    // Not read unless the command line asks: what a run may read is the CI author's to choose,
    // never the document's.
    return new Map<string, string>();
  }
  const folder: string = dirname(file);
  const path: string = resolve(
    host.cwd,
    option === '' ? resolve(folder, DOTENV_FILE_NAME) : option,
  );
  let found: CliFileFacts;
  try {
    found = await host.facts(path);
  } catch {
    throw new UnusableError(`The .env file ${path} couldn't be read.`);
  }
  // A link is refused outright: a committed `.env -> /proc/self/environ` or `-> ~/.aws/credentials`
  // would otherwise send what it points at.
  if (found.kind !== 'file') {
    throw new UnusableError(`The .env file ${path} is not a plain file, so it isn't read.`);
  }
  if (!isWithin(folder, found.realPath) && !isWithin(await host.realPath(folder), found.realPath)) {
    throw new UnusableError(
      `The .env file ${path} isn't in the document's folder, so it isn't read.`,
    );
  }
  if (found.size > MAX_DOTENV_BYTES) {
    throw new UnusableError(`The .env file ${path} is larger than ${MAX_DOTENV_BYTES} bytes.`);
  }
  const text: string = await readOrFail(host, path, '.env file');
  if (text.length > MAX_DOTENV_BYTES || text.includes(String.fromCharCode(0))) {
    throw new UnusableError(`The .env file ${path} is not a .env file.`);
  }
  return parseDotenv(text);
}

/**
 * Determines whether a path is a folder or inside it.
 * @param folder The folder.
 * @param path The path.
 * @returns Returns true when it is.
 */
function isWithin(folder: string, path: string): boolean {
  const from: string = relative(folder, path);
  return from !== '' && !from.startsWith('..') && !isAbsolute(from);
}

/**
 * Works out the engine's settings from the command line: Studio's defaults, and the switches that
 * change them.
 * @param options What the command line asks for.
 * @param cwd The directory relative paths are read from.
 * @returns Returns the settings.
 */
export function settingsOf(options: CliOptions, cwd: string): WireSettings {
  const caPaths: readonly string[] = options.caPaths.map((path: string): string =>
    resolve(cwd, path),
  );
  return {
    timeoutSeconds: options.timeoutSeconds,
    followRedirects: true,
    maxRedirects: 10,
    maxBodyBytes: MAX_BODY_BYTES,
    acceptSelfSigned: options.insecure ? 'always' : 'never',
    allowHttp2: true,
    ...(options.insecure ? { verifyTls: false } : {}),
    tls: { clientCertificates: [], caPaths, proxyCaPaths: caPaths },
    proxy: { mode: 'none', address: '', bypass: '' },
  };
}
