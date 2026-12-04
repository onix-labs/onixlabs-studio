import type {
  ApiDocument,
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpAuth,
  HttpField,
} from './api-client-types';
import { type ApiAuthField, AUTH_FIELDS } from './api-auth-types';

/**
 * The API Explorer's secrets (#1665): which values are secrets, and the names they are kept under in
 * this computer's keychain.
 *
 * A secret's value is never in the `*.api.json` file. The file records only that a variable, or an
 * auth's field, is a secret; the value is kept by the main process in the system's secure storage,
 * under a key made of the document's own id (which lives in the file, so moving or renaming the file
 * keeps its secrets), the scope, what holds the variable, and the variable's row. The main process
 * checks every key the renderer names against {@link isApiSecretKey}.
 */

/**
 * Specifies what holds a secret kept for a document: a variable of an environment, a folder (a
 * collection is a folder with no parent, and shares the scope so moving one never changes its keys) or
 * a request, or a field of the auth a collection, folder or request sets.
 */
export type ApiSecretScope = 'environment' | 'folder' | 'request' | 'auth';

/**
 * The longest key accepted.
 */
export const MAX_SECRET_KEY_LENGTH: number = 600;

/**
 * The longest secret value accepted: room for any token, a long JWT included, and a bound on what the
 * renderer can hand the main process.
 */
export const MAX_SECRET_VALUE_LENGTH: number = 16_384;

/**
 * The most keys one question about secrets may name.
 */
export const MAX_SECRET_KEYS: number = 1000;

/**
 * What a key looks like: `doc/<document>/<scope>/<owner>/<item>` or `global/<row>`, each part
 * URI-encoded so it holds no slash and no space. Each part is a run of characters that can't be the
 * separator, so the pattern can't backtrack.
 */
const SECRET_KEY: RegExp =
  /^(?:doc\/[^/\s]+\/(?:environment|folder|request|auth)\/[^/\s]+\/[^/\s]+|global\/[^/\s]+)$/;

/**
 * The fields of each auth scheme that may be secrets: those {@link AUTH_FIELDS} marks `secret` —
 * bearer's token, Basic's password, an API key's value, and (#1668) OAuth 2.0's client secret and
 * password, Digest's password, AWS's secret access key and session token, and OAuth 1.0a's consumer
 * secret, token and token secret. The keychain, the masking, History, the exports and the generated
 * code all follow. An OAuth 2.0 access or refresh token is never one: it isn't a field of the auth,
 * and the main process keeps it in memory alone.
 */
export const AUTH_SECRET_FIELDS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.entries(AUTH_FIELDS).map(
    ([kind, fields]: [string, readonly ApiAuthField[]]): [string, readonly string[]] => [
      kind,
      fields
        .filter((field: ApiAuthField): boolean => field.secret)
        .map((field: ApiAuthField): string => field.key),
    ],
  ),
);

/**
 * The placeholder written in place of each secret auth field where a value can't go: generated code
 * and exports. A field's own placeholder from {@link AUTH_FIELDS}, else its name in snake case
 * (`clientSecret` as `client_secret`).
 */
export const AUTH_SECRET_PLACEHOLDERS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(AUTH_FIELDS)
    .flat()
    .filter((field: ApiAuthField): boolean => field.secret)
    .map((field: ApiAuthField): [string, string] => [
      field.key,
      field.placeholder ??
        field.key.replace(/[A-Z]/g, (letter: string): string => `_${letter.toLowerCase()}`),
    ]),
);

/**
 * Names that look like they hold a credential: `token`, `secret`, `password`, `key`, `apikey`,
 * `api_key` anywhere in the name.
 */
const CREDENTIAL_NAME: RegExp = /token|secret|passw|key/i;

/**
 * Finds a reference, to see whether a value holds anything besides references. Anything but braces
 * between the pairs, so it can't backtrack.
 */
const REFERENCE: RegExp = /\{\{[^{}]*\}\}/g;

/**
 * Names the keychain entry of a secret kept for a document.
 * @param documentId The document's own identifier.
 * @param scope What holds the secret.
 * @param ownerId The environment, collection, folder or request that holds it.
 * @param item The variable's row identifier, or the auth's field.
 * @returns Returns the key.
 */
export function documentSecretKey(
  documentId: string,
  scope: ApiSecretScope,
  ownerId: string,
  item: string,
): string {
  return `doc/${part(documentId)}/${scope}/${part(ownerId)}/${part(item)}`;
}

/**
 * Gets what every key of a document's secrets starts with, so they can be counted or forgotten
 * together.
 * @param documentId The document's own identifier.
 * @returns Returns the prefix.
 */
export function documentSecretPrefix(documentId: string): string {
  return `doc/${part(documentId)}/`;
}

/**
 * Gets the prefix of the document a key belongs to.
 * @param key A key from {@link documentSecretKey} or {@link globalSecretKey}.
 * @returns Returns the document's prefix, or undefined for a global's key.
 */
export function documentPrefixOf(key: string): string | undefined {
  const parts: readonly string[] = key.split('/');
  return parts[0] === 'doc' && parts.length > 2 ? `doc/${parts[1]}/` : undefined;
}

/**
 * The most secrets one document may keep: far more than any real collection has, and a bound on
 * what a file, or a renderer, can make the keychain hold.
 */
export const MAX_SECRETS_PER_DOCUMENT: number = 500;

/**
 * The longest document identifier accepted, as the migration keeps them.
 */
export const MAX_DOCUMENT_ID_LENGTH: number = 200;

/**
 * Determines whether a value is a document's own identifier: text of a sensible length.
 * @param value The value.
 * @returns Returns true when it is one.
 */
export function isDocumentId(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_DOCUMENT_ID_LENGTH;
}

/**
 * Names the keychain entry of a secret global variable, which belongs to no document.
 * @param rowId The variable's row identifier.
 * @returns Returns the key.
 */
export function globalSecretKey(rowId: string): string {
  return `global/${part(rowId)}`;
}

/**
 * Encodes one part of a key, so it can hold neither the separator nor a space.
 * @param text The part.
 * @returns Returns it encoded; `-` for an empty part, which would otherwise make no key at all.
 */
function part(text: string): string {
  return text === '' ? '-' : encodeURIComponent(text);
}

/**
 * Determines whether a value is a secret's key as {@link documentSecretKey} and
 * {@link globalSecretKey} make them. The main process asks this of every key the renderer names.
 * @param value The value.
 * @returns Returns true when it is one.
 */
export function isApiSecretKey(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_SECRET_KEY_LENGTH && SECRET_KEY.test(value)
  );
}

/**
 * Gets the fields of an auth that are secrets: those it marks that its scheme allows.
 * @param auth The auth, or undefined.
 * @returns Returns the field names.
 */
export function authSecretFields(auth: HttpAuth | undefined): readonly string[] {
  if (auth === undefined) {
    return [];
  }
  const allowed: readonly string[] = AUTH_SECRET_FIELDS[auth.kind] ?? [];
  return allowed.filter((field: string): boolean => auth.secrets?.includes(field) === true);
}

/**
 * Marks an auth's field as a secret, or as plain again.
 * @param auth The auth.
 * @param field The field.
 * @param secret Whether it is a secret.
 * @returns Returns the auth; unchanged when its scheme doesn't allow the field to be a secret.
 */
export function withAuthSecret(auth: HttpAuth, field: string, secret: boolean): HttpAuth {
  if (!(AUTH_SECRET_FIELDS[auth.kind] ?? []).includes(field)) {
    return auth;
  }
  const others: readonly string[] = (auth.secrets ?? []).filter(
    (name: string): boolean => name !== field,
  );
  const secrets: readonly string[] = secret ? [...others, field] : others;
  const rest: HttpAuth = { ...auth };
  delete (rest as { secrets?: readonly string[] }).secrets;
  return secrets.length === 0 ? rest : { ...rest, secrets };
}

/**
 * Gets one of an auth's text fields.
 * @param auth The auth.
 * @param field The field.
 * @returns Returns its value, or an empty string when the scheme has no such text field.
 */
export function authField(auth: HttpAuth, field: string): string {
  const value: unknown = (auth as unknown as Readonly<Record<string, unknown>>)[field];
  return typeof value === 'string' ? value : '';
}

/**
 * Copies an auth with each of its secret fields set from a lookup, or blanked when the lookup has
 * none: how a send fills it in, and how the file is kept free of it.
 * @param auth The auth.
 * @param valueOf Gives a secret field's value, or undefined to leave it empty.
 * @returns Returns the copy.
 */
export function fillAuthSecrets(
  auth: HttpAuth,
  valueOf: (field: string) => string | undefined,
): HttpAuth {
  const fields: readonly string[] = authSecretFields(auth);
  if (fields.length === 0) {
    return auth;
  }
  const filled: Record<string, string> = {};
  for (const field of fields) {
    filled[field] = valueOf(field) ?? '';
  }
  return { ...auth, ...filled };
}

/**
 * Copies an auth with each secret field written as its placeholder (`{{token}}`, `{{password}}`,
 * `{{api_key}}`): what generated code and an export carry instead of a value that isn't in the
 * document.
 * @param auth The auth.
 * @returns Returns the copy.
 */
export function withSecretPlaceholders(auth: HttpAuth): HttpAuth {
  return fillAuthSecrets(
    auth,
    (field: string): string => `{{${AUTH_SECRET_PLACEHOLDERS[field] ?? field}}}`,
  );
}

/**
 * Determines whether a variable's name or a value looks like it holds a credential: a name containing
 * `token`, `secret`, `password` or `key`, and a value of its own rather than only references to other
 * variables (a `{{token}}` holds nothing itself).
 * @param name The variable's name.
 * @param value Its value.
 * @returns Returns true when it does.
 */
export function looksLikeCredential(name: string, value: string): boolean {
  return CREDENTIAL_NAME.test(name) && holdsOwnValue(value);
}

/**
 * Determines whether a value holds text of its own rather than nothing or only references.
 * @param value The value.
 * @returns Returns true when it does.
 */
export function holdsOwnValue(value: string): boolean {
  return value.replace(REFERENCE, '').trim() !== '';
}

/**
 * Empties the value of every secret row.
 * @param fields The rows, or undefined.
 * @returns Returns the rows, or undefined when there were none.
 */
function withoutSecretRows(
  fields: readonly HttpField[] | undefined,
): readonly HttpField[] | undefined {
  return fields?.map((field: HttpField): HttpField =>
    field.secret === true && field.value !== '' ? { ...field, value: '' } : field,
  );
}

/**
 * Empties the secret fields of an auth.
 * @param auth The auth, or undefined.
 * @returns Returns the auth, or undefined when there was none.
 */
function withoutAuthSecrets(auth: HttpAuth | undefined): HttpAuth | undefined {
  return auth === undefined ? undefined : fillAuthSecrets(auth, (): undefined => undefined);
}

/**
 * Copies a document with every secret value emptied, whatever the editor holds: the last word on what
 * is written to the file. Only the values go; the flags stay, so the file says what is a secret.
 * @param document The document.
 * @returns Returns the copy.
 */
export function withoutSecretValues(document: ApiDocument): ApiDocument {
  return {
    ...document,
    folders: document.folders.map((folder: ApiFolder): ApiFolder => ({
      ...folder,
      ...(folder.variables === undefined ? {} : { variables: withoutSecretRows(folder.variables) }),
      ...(folder.auth === undefined ? {} : { auth: withoutAuthSecrets(folder.auth) }),
    })),
    requests: document.requests.map((request: ApiRequest): ApiRequest => ({
      ...request,
      auth: fillAuthSecrets(request.auth, (): undefined => undefined),
      ...(request.variables === undefined
        ? {}
        : { variables: withoutSecretRows(request.variables) }),
    })),
    environments: document.environments.map((environment: ApiEnvironment): ApiEnvironment => ({
      ...environment,
      variables: withoutSecretRows(environment.variables) ?? [],
    })),
  };
}
