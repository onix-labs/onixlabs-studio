import type { ApiEnvironment, ApiFolder, ApiRequest } from './api-client-types';

/**
 * The shapes an import into the API Explorer comes back in. A file from another tool is read and
 * converted by the main process — never by the renderer, which only ever sees the collections,
 * requests and environments it became, and a report of what could not come across.
 *
 * The report carries codes and details rather than sentences, so the renderer words it in the
 * interface's language.
 */

/**
 * The kinds of file the API Explorer imports.
 */
export type ApiImportFormat =
  'postman' | 'postman-environment' | 'insomnia' | 'openapi' | 'swagger' | 'har' | 'opencollection';

/**
 * Why something in an imported file did not come across, or came across differently.
 *
 * - `script`: a script (its kind in the detail) that was neither imported nor run.
 * - `auth`: a sign-in scheme (named in the detail) the API Explorer has no counterpart for.
 * - `oauth`: an OAuth 2 or OpenID Connect scheme, imported as a bearer token in the variable the
 *   detail names, since the sign-in flow itself is not supported.
 * - `file`: a file to upload (the field or path in the detail), which a request cannot carry yet.
 * - `method`: a request whose method (in the detail) the API Explorer cannot send; left out.
 * - `body`: a body of a kind (in the detail) the API Explorer cannot carry; left out.
 * - `request-type`: an item that is not an HTTP request (its kind in the detail); left out.
 * - `template`: a dynamic value or template tag (in the detail) that is kept as written and not
 *   worked out when the request is sent.
 * - `setting`: a setting (named in the detail) the API Explorer has no counterpart for.
 * - `cookie`: a cookie (named in the detail) that was not imported.
 * - `variables`: variables of a scope the API Explorer does not have (the scope in the detail), put
 *   into an environment instead.
 * - `secret`: a secret variable (named in the detail) whose value the file does not hold.
 * - `examples`: saved examples or responses (how many in the detail) that were not imported.
 * - `reference`: a `$ref` (in the detail) that could not be followed: one to another file, or one
 *   that points at nothing.
 * - `separate-files`: requests kept in files of their own beside this one, which were not read.
 * - `limit`: more of something (named in the detail) than one import takes; the rest was left out.
 * - `body-too-large`: a body over the size one request holds (in MB in the detail); left out.
 * - `request-too-large`: a request holding more text than one request may (in MB); left out.
 * - `import-too-large`: the import reached the most text it holds in all (in MB); the rest was
 *   left out.
 * - `duplicate-key`: a key (in the detail) written twice in one mapping; the later one was used.
 */
export type ApiImportNoteCode =
  | 'script'
  | 'auth'
  | 'oauth'
  | 'file'
  | 'method'
  | 'body'
  | 'request-type'
  | 'template'
  | 'setting'
  | 'cookie'
  | 'variables'
  | 'secret'
  | 'examples'
  | 'reference'
  | 'separate-files'
  | 'limit'
  | 'body-too-large'
  | 'request-too-large'
  | 'import-too-large'
  | 'duplicate-key';

/**
 * One thing the report says did not come across, or came across differently.
 */
export interface ApiImportNote {
  /**
   * Gets what happened.
   */
  readonly code: ApiImportNoteCode;

  /**
   * Gets where in the file it was, as the names leading to it (`Orders / Get order`), or the empty
   * string for the file as a whole.
   */
  readonly where: string;

  /**
   * Gets the particular thing: a script's kind, a scheme's name, a field, a setting.
   */
  readonly detail: string;
}

/**
 * How much of each thing came across.
 */
export interface ApiImportCounts {
  /**
   * Gets the collections made.
   */
  readonly collections: number;

  /**
   * Gets the folders made inside them.
   */
  readonly folders: number;

  /**
   * Gets the requests made.
   */
  readonly requests: number;

  /**
   * Gets the environments made.
   */
  readonly environments: number;

  /**
   * Gets the variables put into those environments.
   */
  readonly variables: number;
}

/**
 * A file converted for the API Explorer: what it became, and the report of how.
 */
export interface ApiImportResult {
  /**
   * Gets what kind of file it was.
   */
  readonly format: ApiImportFormat;

  /**
   * Gets the name of what was imported: the collection's, or the environment's for an environment
   * file.
   */
  readonly name: string;

  /**
   * Gets the collections and folders, each collection before what is inside it.
   */
  readonly folders: readonly ApiFolder[];

  /**
   * Gets the requests, each in the order it had in the file.
   */
  readonly requests: readonly ApiRequest[];

  /**
   * Gets the environments.
   */
  readonly environments: readonly ApiEnvironment[];

  /**
   * Gets how much came across.
   */
  readonly counts: ApiImportCounts;

  /**
   * Gets what did not come across, or came across differently.
   */
  readonly notes: readonly ApiImportNote[];

  /**
   * Gets how many notes there were beyond the ones kept.
   */
  readonly moreNotes: number;
}

/**
 * Why a file could not be imported at all.
 *
 * - `too-large`: it is bigger than an import reads (the limit in mebibytes in the detail).
 * - `unreadable`: it could not be read.
 * - `invalid`: it is not well-formed JSON or YAML (what is wrong, and where, in the detail).
 * - `too-complex`: it is nested too deeply or holds too much, as a hostile file would.
 * - `not-recognised`: it is well formed, but not a kind of file the API Explorer imports.
 * - `unsupported-version`: it is a known kind, in a version that is not supported (in the detail).
 */
export type ApiImportErrorCode =
  'too-large' | 'unreadable' | 'invalid' | 'too-complex' | 'not-recognised' | 'unsupported-version';

/**
 * How an import ended: with a result, with the user cancelling the file dialog, or with a file that
 * could not be imported.
 */
export type ApiImportOutcome =
  | { readonly kind: 'imported'; readonly result: ApiImportResult }
  | { readonly kind: 'cancelled' }
  | {
      readonly kind: 'failed';
      readonly code: ApiImportErrorCode;
      readonly detail: string;
    };
