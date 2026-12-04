import type {
  ApiDocument,
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpAuth,
  HttpField,
} from '@shared/api/api-client-types';
import {
  AUTH_SECRET_FIELDS,
  authField,
  holdsOwnValue,
  looksLikeCredential,
  withAuthSecret,
} from '@shared/api/api-secrets';
import type { ApiVariableScope } from '@shared/api/api-variables';

/**
 * Defines a value in a document that looks like a credential and isn't a secret yet: a variable
 * named like one, or an auth field that holds a value of its own.
 */
export type ApiCredential =
  | {
      /**
       * Discriminates a variable.
       */
      readonly kind: 'variable';

      /**
       * Gets the scope the variable is in.
       */
      readonly scope: ApiVariableScope;

      /**
       * Gets the environment, collection, folder or request holding it.
       */
      readonly ownerId: string;

      /**
       * Gets the variable's row identifier.
       */
      readonly rowId: string;

      /**
       * Gets the value.
       */
      readonly value: string;
    }
  | {
      /**
       * Discriminates an auth field.
       */
      readonly kind: 'auth';

      /**
       * Gets the collection, folder or request whose auth it is.
       */
      readonly ownerId: string;

      /**
       * Gets the field.
       */
      readonly field: string;

      /**
       * Gets the value.
       */
      readonly value: string;
    };

/**
 * Finds the rows of a list that look like credentials.
 * @param scope The scope they are in.
 * @param ownerId What holds them.
 * @param fields The rows, or undefined.
 * @returns Returns the candidates.
 */
function rowCandidates(
  scope: ApiVariableScope,
  ownerId: string,
  fields: readonly HttpField[] | undefined,
): readonly ApiCredential[] {
  return (fields ?? [])
    .filter(
      (field: HttpField): boolean =>
        field.secret !== true && looksLikeCredential(field.name, field.value),
    )
    .map((field: HttpField): ApiCredential => ({
      kind: 'variable',
      scope,
      ownerId,
      rowId: field.id,
      value: field.value,
    }));
}

/**
 * Finds the fields of an auth that may be secrets, aren't, and hold a value of their own.
 * @param ownerId What the auth belongs to.
 * @param auth The auth, or undefined.
 * @returns Returns the candidates.
 */
function authCandidates(ownerId: string, auth: HttpAuth | undefined): readonly ApiCredential[] {
  if (auth === undefined) {
    return [];
  }
  return (AUTH_SECRET_FIELDS[auth.kind] ?? [])
    .filter(
      (field: string): boolean =>
        auth.secrets?.includes(field) !== true && holdsOwnValue(authField(auth, field)),
    )
    .map((field: string): ApiCredential => ({
      kind: 'auth',
      ownerId,
      field,
      value: authField(auth, field),
    }));
}

/**
 * Finds the values in a document that look like credentials and aren't secrets yet: every auth
 * field that may be a secret and holds a value of its own (not only `{{references}}`), and every
 * variable named like a credential (`token`, `secret`, `password`, `key`) that does.
 * @param document The document.
 * @returns Returns the candidates.
 */
export function credentialCandidates(document: ApiDocument): readonly ApiCredential[] {
  return [
    ...document.environments.flatMap((environment: ApiEnvironment): readonly ApiCredential[] =>
      rowCandidates('environment', environment.id, environment.variables),
    ),
    ...document.folders.flatMap((folder: ApiFolder): readonly ApiCredential[] => [
      ...rowCandidates(
        folder.parentId === null ? 'collection' : 'folder',
        folder.id,
        folder.variables,
      ),
      ...authCandidates(folder.id, folder.auth),
    ]),
    ...document.requests.flatMap((request: ApiRequest): readonly ApiCredential[] => [
      ...rowCandidates('request', request.id, request.variables),
      ...authCandidates(request.id, request.auth),
    ]),
  ];
}

/**
 * Marks rows as secrets, their values emptied.
 * @param fields The rows, or undefined.
 * @param rows The identifiers of the rows to mark.
 * @returns Returns the rows, or undefined when there were none.
 */
function markRows(
  fields: readonly HttpField[] | undefined,
  rows: ReadonlySet<string>,
): readonly HttpField[] | undefined {
  return fields?.map((field: HttpField): HttpField =>
    rows.has(field.id) ? { ...field, secret: true, value: '' } : field,
  );
}

/**
 * Marks an auth's fields as secrets, their values emptied.
 * @param auth The auth.
 * @param fields The fields to mark.
 * @returns Returns the auth.
 */
function markAuth(auth: HttpAuth, fields: readonly string[]): HttpAuth {
  return fields.reduce(
    (marked: HttpAuth, field: string): HttpAuth => ({
      ...withAuthSecret(marked, field, true),
      [field]: '',
    }),
    auth,
  );
}

/**
 * Copies a document with some candidates marked as secrets and their values emptied, once the values
 * are kept in the keychain.
 * @param document The document.
 * @param candidates The candidates to mark.
 * @returns Returns the copy.
 */
export function markedSecret(
  document: ApiDocument,
  candidates: readonly ApiCredential[],
): ApiDocument {
  const rows: ReadonlySet<string> = new Set<string>(
    candidates.flatMap((candidate: ApiCredential): readonly string[] =>
      candidate.kind === 'variable' ? [`${candidate.ownerId}\n${candidate.rowId}`] : [],
    ),
  );
  const rowsOf: (ownerId: string) => ReadonlySet<string> = (ownerId: string): ReadonlySet<string> =>
    new Set<string>(
      [...rows]
        .filter((key: string): boolean => key.startsWith(`${ownerId}\n`))
        .map((key: string): string => key.slice(ownerId.length + 1)),
    );
  const fieldsOf: (ownerId: string) => readonly string[] = (ownerId: string): readonly string[] =>
    candidates.flatMap((candidate: ApiCredential): readonly string[] =>
      candidate.kind === 'auth' && candidate.ownerId === ownerId ? [candidate.field] : [],
    );
  return {
    ...document,
    environments: document.environments.map((environment: ApiEnvironment): ApiEnvironment => ({
      ...environment,
      variables: markRows(environment.variables, rowsOf(environment.id)) ?? [],
    })),
    folders: document.folders.map((folder: ApiFolder): ApiFolder => ({
      ...folder,
      ...(folder.variables === undefined
        ? {}
        : { variables: markRows(folder.variables, rowsOf(folder.id)) }),
      ...(folder.auth === undefined ? {} : { auth: markAuth(folder.auth, fieldsOf(folder.id)) }),
    })),
    requests: document.requests.map((request: ApiRequest): ApiRequest => ({
      ...request,
      auth: markAuth(request.auth, fieldsOf(request.id)),
      ...(request.variables === undefined
        ? {}
        : { variables: markRows(request.variables, rowsOf(request.id)) }),
    })),
  };
}

/**
 * Names a candidate by where it is and what it holds, so one found again after the keychain was
 * written can be told from one edited meanwhile.
 * @param candidate The candidate.
 * @returns Returns the name.
 */
export function credentialKey(candidate: ApiCredential): string {
  const where: string =
    candidate.kind === 'auth'
      ? `auth\n${candidate.ownerId}\n${candidate.field}`
      : `${candidate.scope}\n${candidate.ownerId}\n${candidate.rowId}`;
  return `${where}\n${candidate.value}`;
}
