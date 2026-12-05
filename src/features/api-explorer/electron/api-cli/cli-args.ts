// The command line the API runner (#1670) is called with:
//
//   studio-api run <file.api.json> [--env <name>] [--folder <name>] [--iterations <n>]
//     [--data <file.csv|file.json>] [--delay <ms>] [--bail] [--tag <tag>]…
//     [--junit <path>] [--json <path>] [--html <path>] [--insecure] [--cacert <path>]…
//     [--timeout <seconds>]
//
// Read by hand rather than by a library: it is small, and the bundle stays one file.

/**
 * The text the runner prints for `--help`, and after a mistake on the command line.
 */
export const USAGE: string = `Runs an ONIXLabs Studio API collection and reports how its requests and checks went.

Usage: studio-api run <file.api.json> [options]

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
  --help               Show this.

Secrets are not stored in the file. A secret variable is read from the environment variable
STUDIO_SECRET_<NAME>, and a secret auth field from STUDIO_SECRET_<OWNER>_<FIELD>, both upper-cased
with anything but letters and digits made an underscore. A {{process.env.NAME}} reference reads the
environment variable NAME, or the .env file beside the document.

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
    } else if (arg === '--bail' || arg === '--insecure') {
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
      iterations: iterations as number,
      delayMs: delay as number,
      timeoutSeconds: timeout as number,
      bail: flags.has('--bail'),
      insecure: flags.has('--insecure'),
      tags: values.get('--tag') ?? [],
      caPaths: values.get('--cacert') ?? [],
      reports,
    },
  };
}
