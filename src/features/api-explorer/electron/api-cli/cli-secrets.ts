// Where the command-line runner (#1670) finds a document's secrets: not in a keychain, which a CI
// machine has none of and Studio's is locked to Studio, but in environment variables the CI system
// sets from its own secret store. A secret with no variable set is reported missing, never sent empty.

import type { ApiDocument, ApiFolder, HttpField } from '@shared/api/api-client-types';
import type { ApiVariableScope } from '@shared/api/api-variables';

/**
 * The prefix every secret's environment variable starts with.
 */
export const SECRET_ENV_PREFIX: string = 'STUDIO_SECRET_';

/**
 * Defines the environment variables the runner reads, by name.
 */
export type EnvironmentVariables = Readonly<Record<string, string | undefined>>;

/**
 * Writes a name as an environment variable's part: upper-cased, with anything but a letter or a digit
 * an underscore.
 * @param name The name.
 * @returns Returns the part.
 */
function envPart(name: string): string {
  return [...name.trim().toUpperCase()]
    .map((char: string): string => (/^[A-Z0-9]$/.test(char) ? char : '_'))
    .join('');
}

/**
 * Names the environment variable a secret variable is read from.
 * @param name The variable's name.
 * @returns Returns `STUDIO_SECRET_<NAME>`.
 */
export function secretEnvName(name: string): string {
  return `${SECRET_ENV_PREFIX}${envPart(name)}`;
}

/**
 * Names the environment variable a secret auth field is read from.
 * @param owner The name of the request, folder or collection the auth is on.
 * @param field The field.
 * @returns Returns `STUDIO_SECRET_<OWNER>_<FIELD>`.
 */
export function authSecretEnvName(owner: string, field: string): string {
  return `${SECRET_ENV_PREFIX}${envPart(owner)}_${envPart(field)}`;
}

/**
 * Names a secret variable for the run's own lookup, as the keychain key does in Studio.
 * @param scope The scope it is in.
 * @param ownerId What holds it.
 * @param rowId Its row.
 * @returns Returns the key.
 */
export function secretKey(scope: ApiVariableScope, ownerId: string, rowId: string): string {
  return `${scope}|${ownerId}|${rowId}`;
}

/**
 * Reads the value of every secret variable a document has whose environment variable is set, by
 * {@link secretKey}; the rest are left out, and so show up as missing.
 * @param document The document.
 * @param env The environment variables.
 * @returns Returns the values.
 */
export function secretValues(
  document: ApiDocument,
  env: EnvironmentVariables,
): ReadonlyMap<string, string> {
  const values: Map<string, string> = new Map<string, string>();
  const read: (scope: ApiVariableScope, ownerId: string, rows?: readonly HttpField[]) => void = (
    scope: ApiVariableScope,
    ownerId: string,
    rows: readonly HttpField[] = [],
  ): void => {
    for (const row of rows) {
      const value: string | undefined =
        row.secret === true ? env[secretEnvName(row.name)] : undefined;
      if (value !== undefined) {
        values.set(secretKey(scope, ownerId, row.id), value);
      }
    }
  };
  for (const environment of document.environments) {
    read('environment', environment.id, environment.variables);
  }
  for (const folder of document.folders) {
    read(scopeOf(folder), folder.id, folder.variables);
  }
  for (const request of document.requests) {
    read('request', request.id, request.variables);
  }
  return values;
}

/**
 * Says which scope a folder's variables are: a collection's or a folder's.
 * @param folder The folder.
 * @returns Returns the scope.
 */
function scopeOf(folder: ApiFolder): ApiVariableScope {
  return folder.parentId === null ? 'collection' : 'folder';
}
