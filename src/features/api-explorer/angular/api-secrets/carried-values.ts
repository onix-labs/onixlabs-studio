import type { ApiResolvedVariable } from '@shared/api/api-variables';

/**
 * Defines what a send takes from outside the document, by where it comes from, named for the
 * question asked before it goes to a host.
 */
export interface ApiCarriedValues {
  /**
   * Gets the `.env` references, as `process.env.NAME`.
   */
  readonly dotenv: readonly string[];

  /**
   * Gets the global variables that aren't secrets.
   */
  readonly globals: readonly string[];

  /**
   * Gets the secrets from this computer's keychain: variables by name, auth fields as `auth.field`.
   */
  readonly keychain: readonly string[];

  /**
   * Gets the OAuth 2.0 tokens it carries (#1668), which the main process keeps in memory, by name;
   * none for most sends.
   */
  readonly tokens?: readonly string[];

  /**
   * Gets the files on this computer it uploads (#1672), by path; none for most sends.
   */
  readonly files?: readonly string[];

  /**
   * Gets the cookies the collection's jar adds to it (#1672), by name; none for most sends.
   */
  readonly cookies?: readonly string[];
}

/**
 * Defines what a send carries besides its texts' values: OAuth 2.0 tokens, files and cookies.
 */
export interface ApiCarriedExtras {
  /**
   * Gets the OAuth 2.0 tokens, by name.
   */
  readonly tokens?: readonly string[];

  /**
   * Gets the files it uploads, by path.
   */
  readonly files?: readonly string[];

  /**
   * Gets the cookies the jar adds, by name.
   */
  readonly cookies?: readonly string[];
}

/**
 * Defines which of a request's texts a send carries, and whether its auth goes with them.
 */
export interface ApiSendScope {
  /**
   * Gets the texts that go out.
   */
  readonly texts: readonly string[];

  /**
   * Gets a value indicating whether the request's auth goes with them: not for one WebSocket message.
   */
  readonly auth: boolean;
}

/**
 * Sorts the values a send takes from outside the document by where they come from.
 * @param reached Every value the send's texts take.
 * @param authSecrets The secret fields of the auth it is sent with.
 * @param extras The OAuth 2.0 tokens, files and cookies it is sent with; none by default.
 * @returns Returns the names, each group sorted, each name once.
 */
export function carriedValues(
  reached: readonly ApiResolvedVariable[],
  authSecrets: readonly string[],
  extras: ApiCarriedExtras = {},
): ApiCarriedValues {
  const tokens: readonly string[] = extras.tokens ?? [];
  const files: readonly string[] = [...new Set<string>(extras.files ?? [])].sort();
  const cookies: readonly string[] = [...new Set<string>(extras.cookies ?? [])].sort();
  const names: (keep: (variable: ApiResolvedVariable) => boolean) => readonly string[] = (
    keep: (variable: ApiResolvedVariable) => boolean,
  ): readonly string[] =>
    [
      ...new Set<string>(
        reached.filter(keep).map((variable: ApiResolvedVariable): string => variable.name),
      ),
    ].sort();
  return {
    dotenv: names((variable: ApiResolvedVariable): boolean => variable.origin === 'dotenv'),
    globals: names(
      (variable: ApiResolvedVariable): boolean => variable.origin === 'global' && !variable.secret,
    ),
    keychain: [
      ...names(
        (variable: ApiResolvedVariable): boolean => variable.secret && variable.origin !== 'dotenv',
      ),
      ...authSecrets.map((field: string): string => `auth.${field}`),
    ],
    ...(tokens.length === 0 ? {} : { tokens }),
    ...(files.length === 0 ? {} : { files }),
    ...(cookies.length === 0 ? {} : { cookies }),
  };
}

/**
 * Lists every name a send carries, each prefixed by where it comes from where that could clash: a
 * file's path and a cookie's name aren't variables, and an answer remembered for a variable mustn't
 * cover a file of the same name.
 * @param groups The names, by where they come from.
 * @returns Returns the names, sorted, each once.
 */
export function carriedNames(groups: ApiCarriedValues): readonly string[] {
  return [
    ...new Set<string>([
      ...groups.dotenv,
      ...groups.globals,
      ...groups.keychain,
      ...(groups.tokens ?? []),
      ...(groups.files ?? []).map((path: string): string => `file:${path}`),
      ...(groups.cookies ?? []).map((name: string): string => `cookie:${name}`),
    ]),
  ].sort();
}

/**
 * Writes the detail of the question asked before a send carries values from this computer to a host:
 * where they come from, then their names under where each came from. Never a value.
 * @param groups The names, by where they come from.
 * @returns Returns the detail.
 */
export function carriedDetail(groups: ApiCarriedValues): string {
  const sections: readonly (readonly [string, readonly string[]])[] = [
    [
      $localize`:Heading over the secrets a request would send, in the question asked before it does:Secrets from this computer's keychain:`,
      groups.keychain,
    ],
    [
      $localize`:Heading over the OAuth 2.0 tokens a request would send, in the question asked before it does:Tokens you signed in for, kept until Studio quits:`,
      groups.tokens ?? [],
    ],
    [
      $localize`:Heading over the global variables a request would send, in the question asked before it does:Global variables:`,
      groups.globals,
    ],
    [
      $localize`:Heading over the .env values a request would send, in the question asked before it does:Values from the .env file beside the document:`,
      groups.dotenv,
    ],
    [
      $localize`:Heading over the files a request would upload, in the question asked before it does:Files from this computer:`,
      groups.files ?? [],
    ],
    [
      $localize`:Heading over the cookies a request would send, in the question asked before it does:Cookies this collection keeps:`,
      groups.cookies ?? [],
    ],
  ];
  return [
    $localize`:Detail of the question before a request sends secrets, global variables or .env values, shown above their names:None of these are part of the document, and the document chose where they go, so only allow a host you expect.`,
    ...sections
      .filter(([, names]: readonly [string, readonly string[]]): boolean => names.length > 0)
      .map(
        ([heading, names]: readonly [string, readonly string[]]): string =>
          `${heading}\n${names.join('\n')}`,
      ),
  ].join('\n\n');
}
