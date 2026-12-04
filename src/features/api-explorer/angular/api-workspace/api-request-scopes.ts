import {
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpAuth,
  HttpField,
} from '@shared/api/api-client-types';
import type {
  ApiScopeVariable,
  ApiVariableLayer,
  ApiVariableScope,
} from '@shared/api/api-variables';

/**
 * Defines how the secret variables a request sees are named in the keychain, and the values a send
 * has read for them.
 */
export interface ApiScopeSecrets {
  /**
   * Names the keychain entry of a secret variable.
   * @param scope The scope it is in.
   * @param ownerId The environment, collection, folder or request holding it; empty for a global.
   * @param rowId Its row's identifier.
   * @returns Returns the key.
   */
  readonly keyOf: (scope: ApiVariableScope, ownerId: string, rowId: string) => string;

  /**
   * Gets the values read for a send, by key; empty when only the names are wanted.
   */
  readonly values: ReadonlyMap<string, string>;
}

/**
 * Defines how one scope's secret variables are named in the keychain, and their values.
 */
export interface ApiLayerSecrets {
  /**
   * Names the keychain entry of one of the scope's secret variables.
   * @param rowId Its row's identifier.
   * @returns Returns the key.
   */
  readonly keyOf: (rowId: string) => string;

  /**
   * Gets the values read for a send, by key.
   */
  readonly values: ReadonlyMap<string, string>;
}

/**
 * Defines everything a request can see variables in, gathered by the workspace for
 * {@link variableLayers}.
 */
export interface ApiScopeInputs {
  /**
   * Gets the request, or undefined when the text being resolved belongs to none (a preview of an
   * environment's own values, say).
   */
  readonly request?: ApiRequest;

  /**
   * Gets the folders from the request's collection down to the folder it is in, collection first;
   * empty for no request.
   */
  readonly path: readonly ApiFolder[];

  /**
   * Gets the active environment and the ones it builds on, the active one first.
   */
  readonly environments: readonly ApiEnvironment[];

  /**
   * Gets the runtime variables, set by the agent or a script and never saved.
   */
  readonly runtime: ReadonlyMap<string, string>;

  /**
   * Gets the global variables, kept in Studio rather than in any file.
   */
  readonly globals: readonly HttpField[];

  /**
   * Gets how secret variables are named in the keychain and the values a send read for them, or
   * undefined when nothing needs to know: each secret is then seen with an empty value.
   */
  readonly secrets?: ApiScopeSecrets;
}

/**
 * Defines the auth a request is sent with, and where it came from.
 */
export interface ApiEffectiveAuth {
  /**
   * Gets the auth. Never `inherit`: a request that inherits from nothing is sent with none.
   */
  readonly auth: HttpAuth;

  /**
   * Gets the collection or folder it came from, or null when it is the request's own (or the none it
   * fell back to).
   */
  readonly from: ApiFolder | null;
}

/**
 * The name the global scope is shown as.
 */
const GLOBAL_LABEL: string = $localize`:Name of the scope an API variable came from, the global variables kept in Studio rather than in a file:Globals`;

/**
 * The name the runtime scope is shown as.
 */
const RUNTIME_LABEL: string = $localize`:Name of the scope an API variable came from, set by the agent or a script for this session and never saved:Runtime`;

/**
 * Turns a scope's rows into what the resolver walks: only the enabled, named ones. A secret row is
 * marked secret, carries its keychain key as its `ref`, and takes the value a send read for it; with
 * none read, its value is empty.
 * @param fields The rows.
 * @param secrets How the scope's secrets are named, and their values; omitted for none.
 * @returns Returns the variables.
 */
export function scopeVariables(
  fields: readonly HttpField[] | undefined,
  secrets?: ApiLayerSecrets,
): readonly ApiScopeVariable[] {
  return (fields ?? [])
    .filter((field: HttpField): boolean => field.enabled && field.name.trim() !== '')
    .map((field: HttpField): ApiScopeVariable => {
      const name: string = field.name.trim();
      if (field.secret !== true) {
        return { name, value: field.value };
      }
      const ref: string | undefined = secrets?.keyOf(field.id);
      return {
        name,
        value: ref === undefined ? '' : (secrets?.values.get(ref) ?? ''),
        secret: true,
        ...(ref === undefined ? {} : { ref }),
      };
    });
}

/**
 * Narrows the secrets a request sees to one scope.
 * @param secrets How secret variables are named and their values, or undefined.
 * @param scope The scope.
 * @param ownerId What holds it; empty for the globals.
 * @returns Returns the scope's secrets, or undefined.
 */
function layerSecrets(
  secrets: ApiScopeSecrets | undefined,
  scope: ApiVariableScope,
  ownerId: string,
): ApiLayerSecrets | undefined {
  return secrets === undefined
    ? undefined
    : {
        keyOf: (rowId: string): string => secrets.keyOf(scope, ownerId, rowId),
        values: secrets.values,
      };
}

/**
 * Names a folder by its path from its collection, the way the tree and the New Folder dialog do.
 * @param path The folders from the collection down to the folder.
 * @returns Returns the path, such as `Shop / Orders`.
 */
export function pathLabel(path: readonly ApiFolder[]): string {
  return path.map((folder: ApiFolder): string => folder.name).join(' / ');
}

/**
 * Gathers the scopes a request sees, highest precedence first: runtime, the request's own, its
 * folders from the nearest outwards, the active environment and those it builds on, the collection,
 * then the globals.
 *
 * A folder's variables win over the environment's because they are about that part of the API in
 * particular; a collection's lose to it because they are the collection's defaults, which an
 * environment exists to override.
 * @param inputs What the request can see.
 * @returns Returns the layers.
 */
export function variableLayers(inputs: ApiScopeInputs): readonly ApiVariableLayer[] {
  const collection: ApiFolder | undefined = inputs.path[0];
  const folders: readonly ApiVariableLayer[] = inputs.path
    .slice(1)
    .map((_folder: ApiFolder, index: number): ApiVariableLayer => ({
      scope: 'folder',
      label: pathLabel(inputs.path.slice(0, index + 2)),
      variables: scopeVariables(
        inputs.path[index + 1].variables,
        layerSecrets(inputs.secrets, 'folder', inputs.path[index + 1].id),
      ),
    }))
    .reverse();
  return [
    {
      scope: 'runtime',
      label: RUNTIME_LABEL,
      variables: [...inputs.runtime].map(([name, value]: [string, string]): ApiScopeVariable => ({
        name,
        value,
      })),
    },
    ...(inputs.request === undefined
      ? []
      : [
          {
            scope: 'request' as const,
            label: inputs.request.name,
            variables: scopeVariables(
              inputs.request.variables,
              layerSecrets(inputs.secrets, 'request', inputs.request.id),
            ),
          },
        ]),
    ...folders,
    ...inputs.environments.map((environment: ApiEnvironment): ApiVariableLayer => ({
      scope: 'environment',
      label: environment.name,
      variables: scopeVariables(
        environment.variables,
        layerSecrets(inputs.secrets, 'environment', environment.id),
      ),
    })),
    ...(collection === undefined
      ? []
      : [
          {
            scope: 'collection' as const,
            label: collection.name,
            variables: scopeVariables(
              collection.variables,
              layerSecrets(inputs.secrets, 'collection', collection.id),
            ),
          },
        ]),
    {
      scope: 'global',
      label: GLOBAL_LABEL,
      variables: scopeVariables(inputs.globals, layerSecrets(inputs.secrets, 'global', '')),
    },
  ];
}

/**
 * Works out the auth a request is sent with: its own, or — when it inherits — that of the nearest
 * folder or collection above with one of its own. A folder that says nothing, or says to inherit,
 * passes the question up.
 * @param request The request.
 * @param path The folders from its collection down to the folder it is in, collection first.
 * @returns Returns the auth and where it came from.
 */
export function effectiveAuth(request: ApiRequest, path: readonly ApiFolder[]): ApiEffectiveAuth {
  return request.auth.kind === 'inherit' ? inheritedAuth(path) : { auth: request.auth, from: null };
}

/**
 * Works out the auth something beneath some folders inherits: that of the nearest with one of its
 * own, or none.
 * @param path The folders, collection first, the nearest last.
 * @returns Returns the auth and where it came from.
 */
export function inheritedAuth(path: readonly ApiFolder[]): ApiEffectiveAuth {
  for (let index: number = path.length - 1; index >= 0; index -= 1) {
    const auth: HttpAuth | undefined = path[index].auth;
    if (auth !== undefined && auth.kind !== 'inherit') {
      return { auth, from: path[index] };
    }
  }
  return { auth: { kind: 'none' }, from: null };
}

/**
 * Works out the headers a request is sent with: its collection's, then each folder's down to its own,
 * then the request's, a later header replacing an earlier one of the same name whatever its case.
 * Disabled and unnamed rows are left out.
 * @param request The request.
 * @param path The folders from its collection down to the folder it is in, collection first.
 * @returns Returns the headers, in the order they are sent.
 */
export function effectiveHeaders(
  request: ApiRequest,
  path: readonly ApiFolder[],
): readonly HttpField[] {
  const byName: Map<string, HttpField> = new Map<string, HttpField>();
  const lists: readonly (readonly HttpField[])[] = [
    ...path.map((folder: ApiFolder): readonly HttpField[] => folder.headers ?? []),
    request.headers,
  ];
  for (const list of lists) {
    for (const field of list) {
      if (field.enabled && field.name.trim() !== '') {
        const key: string = field.name.trim().toLowerCase();
        // Deleted first, so a header the request overrides goes out where the request puts it.
        byName.delete(key);

        byName.set(key, field);
      }
    }
  }
  return [...byName.values()];
}

/**
 * Builds an auth scheme's empty form, for a picker that has just been switched to it.
 * @param kind The scheme.
 * @returns Returns the auth; `none` for a scheme this build doesn't know.
 */
export function blankAuth(kind: string): HttpAuth {
  switch (kind) {
    case 'inherit':
      return { kind: 'inherit' };
    case 'bearer':
      return { kind: 'bearer', token: '' };
    case 'basic':
      return { kind: 'basic', username: '', password: '' };
    case 'api-key':
      return { kind: 'api-key', key: '', value: '', in: 'header' };
    default:
      return { kind: 'none' };
  }
}

/**
 * Gets the texts of an auth that can hold references.
 * @param auth The auth.
 * @returns Returns the texts.
 */
export function authTexts(auth: HttpAuth): readonly string[] {
  switch (auth.kind) {
    case 'bearer':
      return [auth.token];
    case 'basic':
      return [auth.username, auth.password];
    case 'api-key':
      return [auth.key, auth.value];
    default:
      return [];
  }
}

/**
 * Sets a variable in a list of rows: the value of the first row of that name, or a new row at the
 * end when there is none.
 * @param fields The rows.
 * @param name The variable's name.
 * @param value Its value.
 * @param newId Mints an identifier for a new row.
 * @returns Returns the rows.
 */
export function upsertField(
  fields: readonly HttpField[],
  name: string,
  value: string,
  newId: () => string,
): readonly HttpField[] {
  return fields.some((field: HttpField): boolean => field.name === name)
    ? fields.map((field: HttpField): HttpField =>
        field.name === name ? { ...field, value, enabled: true } : field,
      )
    : [...fields, { id: newId(), name, value, enabled: true }];
}
