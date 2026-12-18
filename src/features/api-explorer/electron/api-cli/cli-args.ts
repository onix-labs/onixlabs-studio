// The command line the API runner (#1670) is called with:
//
//   studio-api run <file.api.json | folder> [--env <name>] [--folder <name>] [--iterations <n>]
//     [--data <file.csv|file.json>] [--delay <ms>] [--bail] [--tag <tag>]…
//     [--junit <path>] [--json <path>] [--html <path>] [--insecure] [--cacert <path>]…
//     [--timeout <seconds>] [--env-var <NAME>]… [--dotenv | --dotenv-file <path>]
//
// Read by hand rather than by a library: it is small, and the bundle stays one file.

/**
 * The text the runner prints for `--help`, and after a mistake on the command line.
 */
export const USAGE: string = `Runs an ONIXLabs Studio API collection and reports how its requests and checks went.

Usage: studio-api run <file.api.json | collection folder> [options]

Options:
  --env <name>         Run against the environment with this name (or id). By default, the
                       environment the document has active.
  --folder <name>      Run only this collection or folder (name or id). By default, every
                       collection in the document.
  --iterations <n>     Send the requests n times (1 to 1000). Default 1.
  --data <file>        A CSV or JSON data file: one iteration a row, its columns variables.
  --delay <ms>         Wait this long between requests (0 to 60000). Default 0.
  --bail               Stop at the first request that fails.
  --tag <tag>          Run only requests with this tag. Repeat for more than one.
  --junit <path>       Write a JUnit XML report.
  --json <path>        Write a JSON report.
  --html <path>        Write an HTML report.
  --insecure           Accept any server certificate without verifying it.
  --cacert <path>      Also trust the certificate authority in this PEM file. Repeatable.
  --timeout <seconds>  How long a request may take when it says nothing. Default 30.
  --env-var <NAME>     Let {{process.env.NAME}} read the environment variable NAME. Repeatable.
  --dotenv             Read the .env file beside the document.
  --dotenv-file <path> Read this .env file instead. Either must be a plain file (not a link) in
                       the document's folder, at most 64 KB.
  --help               Show this.

Secrets are not stored in the file. A secret variable is read from the environment variable
STUDIO_SECRET_<NAME>, and a secret auth field from STUDIO_SECRET_<OWNER>_<FIELD>, where OWNER is the
request, folder or collection the auth is set on. Each name is folded: upper-cased, with anything
but a letter or a number made an underscore, so "api.token" is STUDIO_SECRET_API_TOKEN and the "My
Shop" collection's bearer token is STUDIO_SECRET_MY_SHOP_TOKEN. Two names that fold alike share one
variable.

Every STUDIO_SECRET_ variable the job can see is reachable by the document being run: a document
that names a secret of that name sends its value wherever the document says. Give each job only the
secrets its own collection needs, and don't run documents from people you wouldn't give them to.

A {{process.env.NAME}} reference reads the .env file --dotenv or --dotenv-file asks for, and the environment
variable NAME only when it is named with --env-var: a document can't read the CI system's other
variables, nor choose a file to read. A STUDIO_SECRET_ variable can't be named with --env-var; it
is a secret's alone.

Every value from outside the document is masked in the reports and the output, and a redirect to
another origin isn't followed by a request that carries one. A document's own switch that turns
certificate checks off counts only with --insecure; the certificate files a collection trusts or
presents are named on the error stream.

Exit codes: 0 when every request passed, 1 when one failed, 2 when the run couldn't start.`;

/**
 * Defines what the command line asks for.
 */
export interface CliOptions {
  /**
   * Gets the path of the API document.
   */
  readonly file: string;

  /**
   * Gets the environment's name or id, or undefined for the document's active one.
   */
  readonly env?: string;

  /**
   * Gets the collection's or folder's name or id, or undefined for every collection.
   */
  readonly folder?: string;

  /**
   * Gets how many iterations to make.
   */
  readonly iterations: number;

  /**
   * Gets the path of a data file, or undefined for none.
   */
  readonly data?: string;

  /**
   * Gets how long to wait between requests, in milliseconds.
   */
  readonly delayMs: number;

  /**
   * Gets a value indicating whether to stop at the first failure.
   */
  readonly bail: boolean;

  /**
   * Gets the tags a request needs one of.
   */
  readonly tags: readonly string[];

  /**
   * Gets where to write each report, by format.
   */
  readonly reports: Readonly<Partial<Record<'junit' | 'json' | 'html', string>>>;

  /**
   * Gets a value indicating whether any certificate is accepted.
   */
  readonly insecure: boolean;

  /**
   * Gets the paths of extra certificate authorities.
   */
  readonly caPaths: readonly string[];

  /**
   * Gets the environment variables `{{process.env.…}}` references may read, by name.
   */
  readonly envVars: readonly string[];

  /**
   * Gets the `.env` file to read: a path, an empty string for the one beside the document, or
   * undefined for none.
   */
  readonly dotenv?: string;

  /**
   * Gets how long a request may take when it says nothing, in seconds.
   */
  readonly timeoutSeconds: number;
}

/**
 * Specifies what the command line came to: a run, a request for help, or a mistake.
 */
export type CliCommand =
  | { readonly kind: 'run'; readonly options: CliOptions }
  | { readonly kind: 'help' }
  | { readonly kind: 'error'; readonly message: string };

/**
 * The options that take a value.
 */
const VALUED: ReadonlySet<string> = new Set<string>([
  '--env',
  '--folder',
  '--iterations',
  '--data',
  '--delay',
  '--tag',
  '--junit',
  '--json',
  '--html',
  '--cacert',
  '--env-var',
  '--dotenv-file',
  '--timeout',
]);

/**
 * Reads a whole number an option was given.
 * @param name The option.
 * @param text What it was given.
 * @param range The lowest and highest it may be.
 * @returns Returns the number, or why it isn't one.
 */
function wholeNumber(
  name: string,
  text: string,
  range: readonly [number, number],
): number | { readonly error: string } {
  const value: number = Number(text);
  return Number.isInteger(value) && value >= range[0] && value <= range[1]
    ? value
    : { error: `${name} takes a whole number from ${range[0]} to ${range[1]}, not "${text}".` };
}

/**
 * Reads the command line.
 * @param argv The arguments after the program's name.
 * @returns Returns what it asks for.
 */
export function parseCliArgs(argv: readonly string[]): CliCommand {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    return { kind: 'help' };
  }
  if (argv[0] !== 'run') {
    return { kind: 'error', message: `Unknown command "${argv[0]}". Did you mean "run"?` };
  }
  const values: Map<string, string[]> = new Map<string, string[]>();
  const flags: Set<string> = new Set<string>();
  const files: string[] = [];
  for (let index: number = 1; index < argv.length; index += 1) {
    const arg: string = argv[index];
    if (VALUED.has(arg)) {
      const value: string | undefined = argv[index + 1];
      if (value === undefined) {
        return { kind: 'error', message: `${arg} needs a value.` };
      }
      values.set(arg, [...(values.get(arg) ?? []), value]);
      index += 1;
    } else if (arg === '--bail' || arg === '--insecure' || arg === '--dotenv') {
      flags.add(arg);
    } else if (arg.startsWith('-')) {
      return { kind: 'error', message: `Unknown option "${arg}".` };
    } else {
      files.push(arg);
    }
  }
  if (files.length !== 1) {
    return { kind: 'error', message: 'Name one API document to run.' };
  }
  return optionsOf(files[0], values, flags);
}

/**
 * Puts the options read together, checking the numbers.
 * @param file The document's path.
 * @param values The options given values, each value in order.
 * @param flags The switches given.
 * @returns Returns the run, or the first mistake.
 */
function optionsOf(
  file: string,
  values: ReadonlyMap<string, readonly string[]>,
  flags: ReadonlySet<string>,
): CliCommand {
  const last: (name: string) => string | undefined = (name: string): string | undefined =>
    values.get(name)?.at(-1);
  const iterations: number | { readonly error: string } = wholeNumber(
    '--iterations',
    last('--iterations') ?? '1',
    [1, 1000],
  );
  const delay: number | { readonly error: string } = wholeNumber(
    '--delay',
    last('--delay') ?? '0',
    [0, 60_000],
  );
  const timeout: number | { readonly error: string } = wholeNumber(
    '--timeout',
    last('--timeout') ?? '30',
    [0, 86_400],
  );
  for (const checked of [iterations, delay, timeout]) {
    if (typeof checked !== 'number') {
      return { kind: 'error', message: checked.error };
    }
  }
  const envVars: readonly string[] = values.get('--env-var') ?? [];
  const secretVar: string | undefined = envVars.find((name: string): boolean =>
    name.toUpperCase().startsWith('STUDIO_SECRET_'),
  );
  if (secretVar !== undefined) {
    return {
      kind: 'error',
      message: `--env-var can't name ${secretVar}: a STUDIO_SECRET_ variable is read only as a secret.`,
    };
  }
  const dotenv: string | undefined =
    last('--dotenv-file') ?? (flags.has('--dotenv') ? '' : undefined);
  const env: string | undefined = last('--env');
  const folder: string | undefined = last('--folder');
  const data: string | undefined = last('--data');
  const reports: Partial<Record<'junit' | 'json' | 'html', string>> = {};
  for (const format of ['junit', 'json', 'html'] as const) {
    const path: string | undefined = last(`--${format}`);
    if (path !== undefined) {
      reports[format] = path;
    }
  }
  return {
    kind: 'run',
    options: {
      file,
      ...(env === undefined ? {} : { env }),
      ...(folder === undefined ? {} : { folder }),
      ...(data === undefined ? {} : { data }),
      ...(dotenv === undefined ? {} : { dotenv }),
      iterations: iterations as number,
      delayMs: delay as number,
      timeoutSeconds: timeout as number,
      bail: flags.has('--bail'),
      insecure: flags.has('--insecure'),
      tags: values.get('--tag') ?? [],
      caPaths: values.get('--cacert') ?? [],
      envVars,
      reports,
    },
  };
}
