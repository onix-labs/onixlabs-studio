import type { HttpAuth, HttpBody, HttpField, HttpMethod } from '@shared/api/api-client-types';
import type { ApiImportResult } from '@shared/api/api-import-types';
import {
  DraftVariable,
  draft,
  field,
  ImportBuilder,
  methodOf,
  NO_BODY,
  redirectLimitOf,
  splitQuery,
} from './import-builder';
import { asArray, asObject, asText, prop, textOf, Untrusted, valueText } from './untrusted';

/**
 * Reads an OpenCollection file (https://spec.opencollection.com): a bundled collection, with its
 * items written in it, or a single request's file.
 *
 * The collection's and each folder's request defaults — headers and auth — are pushed down into the
 * requests beneath them, since only a request has them here. The collection's variables, and each
 * folder's, go into an environment of their own. Scripts, assertions and actions are never run; each
 * is listed in the report. A collection whose requests are in files of their own beside it is listed
 * as such, since one file is read and nothing beside it.
 */

/**
 * What a folder passes down to the requests beneath it.
 */
interface Defaults {
  /**
   * Gets the headers every request beneath it sends.
   */
  readonly headers: readonly HttpField[];

  /**
   * Gets the auth a request that inherits gets.
   */
  readonly auth: HttpAuth;
}

/**
 * Determines whether a parsed file is an OpenCollection collection.
 * @param root The file.
 * @returns Returns true when it is one.
 */
export function isOpenCollection(root: Untrusted): boolean {
  return textOf(root, 'opencollection') !== undefined;
}

/**
 * Determines whether a parsed file is one OpenCollection request.
 * @param root The file.
 * @returns Returns true when it is one.
 */
export function isOpenCollectionRequest(root: Untrusted): boolean {
  const type: string | undefined = textOf(prop(root, 'info'), 'type');
  return (type === 'http' || type === 'graphql') && asObject(prop(root, type)) !== undefined;
}

/**
 * Reads a description, which may be text or `{ content, type }`.
 * @param value The description.
 * @returns Returns the text.
 */
function descriptionOf(value: Untrusted | undefined): string {
  return asText(value) ?? textOf(value, 'content') ?? '';
}

/**
 * Reads a variable's value: text, `{ type, data }`, or a list of variants of which the selected (or
 * the first) is used.
 * @param value The value.
 * @returns Returns the text.
 */
function variableValue(value: Untrusted | undefined): string {
  if (Array.isArray(value)) {
    const variants: readonly Untrusted[] = asArray(value);
    const chosen: Untrusted | undefined =
      variants.find((variant: Untrusted): boolean => prop(variant, 'selected') === true) ??
      variants[0];
    return variableValue(prop(chosen, 'value'));
  }
  const data: string | undefined = textOf(value, 'data');
  return data ?? valueText(value);
}

/**
 * Reads a list of variables, listing in the report each secret one whose value the file doesn't
 * hold.
 * @param builder The import.
 * @param variables The list.
 * @param where Where it is.
 * @returns Returns the variables.
 */
function readVariables(
  builder: ImportBuilder,
  variables: Untrusted | undefined,
  where: readonly string[],
): DraftVariable[] {
  return asArray(variables).flatMap((variable: Untrusted): DraftVariable[] => {
    const name: string | undefined = textOf(variable, 'name');
    if (name === undefined) {
      return [];
    }
    if (prop(variable, 'secret') === true) {
      builder.note('secret', where, name);
    }
    return [
      {
        name,
        value: variableValue(prop(variable, 'value')),
        enabled: prop(variable, 'disabled') !== true,
      },
    ];
  });
}

/**
 * Reads an OpenCollection collection.
 * @param root The file.
 * @returns Returns the import.
 */
export function importOpenCollection(root: Untrusted): ApiImportResult {
  const builder: ImportBuilder = new ImportBuilder();
  const name: string = textOf(prop(root, 'info'), 'name') ?? 'OpenCollection';
  const where: readonly string[] = [name];
  readEnvironments(builder, prop(prop(root, 'config'), 'environments'), where);
  const collectionId: string | undefined = builder.addCollection(name);
  const defaults: Defaults = readDefaults(builder, prop(root, 'request'), where, {
    headers: [],
    auth: { kind: 'none' },
  });
  const items: Untrusted | undefined = prop(root, 'items');
  if (items === undefined && prop(root, 'bundled') !== true) {
    builder.note('separate-files', where);
  }
  for (const key of ['proxy', 'clientCertificates', 'protobuf']) {
    if (prop(prop(root, 'config'), key) !== undefined) {
      builder.note('setting', where, key);
    }
  }
  if (collectionId !== undefined) {
    readItems(builder, asArray(items), collectionId, where, defaults);
  }
  return builder.result('opencollection', name);
}

/**
 * Reads one OpenCollection request file into a collection of its own.
 * @param root The file.
 * @param fileName The file's name, which names the collection.
 * @returns Returns the import.
 */
export function importOpenCollectionRequest(root: Untrusted, fileName: string): ApiImportResult {
  const builder: ImportBuilder = new ImportBuilder();
  const name: string = fileName.replace(/\.ya?ml$/i, '') || 'OpenCollection';
  const collectionId: string | undefined = builder.addCollection(name);
  if (collectionId !== undefined) {
    readItems(builder, [root], collectionId, [name], { headers: [], auth: { kind: 'none' } });
  }
  return builder.result('opencollection', name);
}

/**
 * Reads the environments, each over the one it extends.
 * @param builder The import.
 * @param environments The `config.environments` list.
 * @param where Where they are.
 */
function readEnvironments(
  builder: ImportBuilder,
  environments: Untrusted | undefined,
  where: readonly string[],
): void {
  const list: readonly Untrusted[] = asArray(environments);
  const byName: Map<string, Untrusted> = new Map<string, Untrusted>();
  for (const environment of list) {
    byName.set(textOf(environment, 'name') ?? '', environment);
  }
  const variablesOf: (environment: Untrusted, seen: Set<string>) => DraftVariable[] = (
    environment: Untrusted,
    seen: Set<string>,
  ): DraftVariable[] => {
    const parent: string | undefined = textOf(environment, 'extends');
    const inherited: DraftVariable[] =
      parent !== undefined && !seen.has(parent) && byName.has(parent)
        ? variablesOf(byName.get(parent) ?? null, seen.add(parent))
        : [];
    const name: string = textOf(environment, 'name') ?? 'Environment';
    if (prop(environment, 'externalSecrets') !== undefined) {
      builder.note('setting', [...where, name], 'externalSecrets');
    }
    if (textOf(environment, 'dotEnvFilePath') !== undefined) {
      builder.note('setting', [...where, name], 'dotEnvFilePath');
    }
    return [
      ...inherited,
      ...readVariables(builder, prop(environment, 'variables'), [...where, name]),
    ];
  };
  for (const environment of list) {
    const name: string = textOf(environment, 'name') ?? 'Environment';
    builder.addEnvironment(name, variablesOf(environment, new Set<string>([name])));
  }
}

/**
 * Reads a collection's or folder's request defaults over what it inherits, putting its variables
 * into an environment of their own.
 * @param builder The import.
 * @param request The `request` object.
 * @param where Where it is.
 * @param inherited What it inherits.
 * @returns Returns what the requests beneath it get.
 */
function readDefaults(
  builder: ImportBuilder,
  request: Untrusted | undefined,
  where: readonly string[],
  inherited: Defaults,
): Defaults {
  noteRuntime(builder, request, where);
  const variables: DraftVariable[] = readVariables(builder, prop(request, 'variables'), where);
  if (variables.length > 0) {
    if (builder.environmentCount() === 0) {
      builder.addEnvironment(`${where[0]} variables`, []);
    }
    builder.addToEnvironments(variables);
    builder.note('variables', where, where.length === 1 ? 'collection' : 'folder');
  }
  return {
    headers: [...inherited.headers, ...readHeaders(prop(request, 'headers'))],
    auth: readAuth(builder, prop(request, 'auth'), where) ?? inherited.auth,
  };
}

/**
 * Lists in the report the scripts, assertions and actions of an item or of request defaults.
 * @param builder The import.
 * @param runtime The object holding them.
 * @param where Where it is.
 */
function noteRuntime(
  builder: ImportBuilder,
  runtime: Untrusted | undefined,
  where: readonly string[],
): void {
  for (const script of asArray(prop(runtime, 'scripts'))) {
    if ((textOf(script, 'code') ?? '').trim() !== '') {
      builder.note('script', where, textOf(script, 'type') ?? 'script');
    }
  }
  if (asArray(prop(runtime, 'assertions')).length > 0) {
    builder.note('script', where, 'assertions');
  }
  if (asArray(prop(runtime, 'actions')).length > 0) {
    builder.note('script', where, 'actions');
  }
}

/**
 * Reads a list of headers.
 * @param headers The list.
 * @returns Returns the rows.
 */
function readHeaders(headers: Untrusted | undefined): HttpField[] {
  return asArray(headers).flatMap((header: Untrusted): HttpField[] => {
    const name: string | undefined = textOf(header, 'name');
    return name === undefined
      ? []
      : [field(name, valueText(prop(header, 'value')), prop(header, 'disabled') !== true)];
  });
}

/**
 * Reads an auth.
 * @param builder The import.
 * @param auth The `auth` value.
 * @param where Where it is.
 * @returns Returns the auth, or undefined when it is absent or `inherit`.
 */
function readAuth(
  builder: ImportBuilder,
  auth: Untrusted | undefined,
  where: readonly string[],
): HttpAuth | undefined {
  if (auth === undefined || asText(auth) === 'inherit') {
    return undefined;
  }
  const type: string = textOf(auth, 'type') ?? asText(auth) ?? '';
  const text: (key: string) => string = (key: string): string => textOf(auth, key) ?? '';
  switch (type) {
    case 'none':
      return { kind: 'none' };
    case 'bearer':
      return { kind: 'bearer', token: text('token') };
    case 'basic':
      return { kind: 'basic', username: text('username'), password: text('password') };
    case 'apikey':
      return {
        kind: 'api-key',
        key: text('key'),
        value: text('value'),
        in: text('placement') === 'query' ? 'query' : 'header',
      };
    default:
      builder.note('auth', where, type);
      return { kind: 'none' };
  }
}

/**
 * Reads a list of items into a collection or folder, in their `seq` order.
 * @param builder The import.
 * @param items The items.
 * @param parentId The identifier of the collection or folder they go in.
 * @param where The names leading to it.
 * @param defaults What the requests in it inherit.
 */
function readItems(
  builder: ImportBuilder,
  items: readonly Untrusted[],
  parentId: string,
  where: readonly string[],
  defaults: Defaults,
): void {
  const ordered: readonly Untrusted[] = [...items].sort(
    (a: Untrusted, b: Untrusted): number =>
      Number(prop(prop(a, 'info'), 'seq') ?? 0) - Number(prop(prop(b, 'info'), 'seq') ?? 0),
  );
  for (const item of ordered) {
    const info: Untrusted | undefined = prop(item, 'info');
    const type: string =
      textOf(info, 'type') ??
      textOf(item, 'type') ??
      (prop(item, 'items') !== undefined
        ? 'folder'
        : prop(item, 'http') !== undefined
          ? 'http'
          : '');
    const name: string = textOf(info, 'name') ?? 'Untitled';
    const path: readonly string[] = [...where, name];
    if (type === 'folder') {
      const folderId: string | undefined = builder.addFolder(parentId, name);
      const inner: Defaults = readDefaults(builder, prop(item, 'request'), path, defaults);
      if (folderId !== undefined) {
        readItems(builder, asArray(prop(item, 'items')), folderId, path, inner);
      }
    } else if (type === 'http' || type === 'graphql') {
      readRequest(builder, item, type, parentId, path, defaults);
    } else {
      builder.note('request-type', path, type || 'unknown');
    }
  }
}

/**
 * Reads an HTTP or GraphQL request.
 * @param builder The import.
 * @param item The item.
 * @param type `http` or `graphql`.
 * @param parentId The identifier of the collection or folder it goes in.
 * @param where The names leading to it, its own included.
 * @param defaults What it inherits.
 */
function readRequest(
  builder: ImportBuilder,
  item: Untrusted,
  type: string,
  parentId: string,
  where: readonly string[],
  defaults: Defaults,
): void {
  const details: Untrusted | undefined = prop(item, type);
  const written: string = textOf(details, 'method') ?? (type === 'graphql' ? 'POST' : 'GET');
  const method: HttpMethod | undefined = methodOf(written);
  if (method === undefined) {
    builder.note('method', where, written.toUpperCase());
    return;
  }
  noteRuntime(builder, prop(item, 'runtime'), where);
  if (asArray(prop(prop(item, 'runtime'), 'variables')).length > 0) {
    builder.note('variables', where, 'request');
  }
  const examples: number = asArray(prop(item, 'examples')).length;
  if (examples > 0) {
    builder.note('examples', where, String(examples));
  }
  let url: string = textOf(details, 'url') ?? '';
  const query: HttpField[] = [];
  for (const param of asArray(prop(details, 'params'))) {
    const name: string = textOf(param, 'name') ?? '';
    const value: string = valueText(prop(param, 'value'));
    if (textOf(param, 'type') === 'path') {
      url = url.replace(
        new RegExp(`/:${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[/?#]|$)`, 'g'),
        `/${value === '' ? `{{${name}}}` : value}`,
      );
    } else if (name !== '') {
      query.push(field(name, value, prop(param, 'disabled') !== true));
    }
  }
  // The query rows are the request's; the address carries the same query only as a copy of them.
  const address: string = query.length > 0 ? url.replace(/\?.*$/, '') : url;
  const split: { readonly url: string; readonly params: HttpField[] } =
    query.length > 0 ? { url: address, params: [] } : splitQuery(address);
  const headers: HttpField[] = [
    ...defaults.headers.map((header: HttpField): HttpField =>
      field(header.name, header.value, header.enabled),
    ),
    ...readHeaders(prop(details, 'headers')),
  ];
  const body: HttpBody =
    type === 'graphql'
      ? graphqlBody(prop(details, 'body'))
      : readBody(builder, prop(details, 'body'), where);
  const settings: Untrusted | undefined = prop(item, 'settings');
  const timeout: Untrusted | undefined = prop(settings, 'timeout');
  const follow: Untrusted | undefined = prop(settings, 'followRedirects');
  const limit: Untrusted | undefined = prop(settings, 'maxRedirects');
  const maxRedirects: number | undefined = redirectLimitOf(
    typeof limit === 'number' ? limit : undefined,
  );
  builder.addRequest(
    parentId,
    draft({
      name: where[where.length - 1],
      method,
      url: split.url,
      params: [...split.params, ...query],
      headers,
      body,
      auth: readAuth(builder, prop(details, 'auth'), where) ?? defaults.auth,
      description:
        asText(prop(item, 'docs')) ?? descriptionOf(prop(prop(item, 'info'), 'description')),
      ...(typeof timeout === 'number' && timeout >= 0
        ? { timeoutSeconds: Math.ceil(timeout / 1000) }
        : {}),
      ...(typeof follow === 'boolean' ? { followRedirects: follow } : {}),
      ...(maxRedirects === undefined ? {} : { maxRedirects }),
    }),
    where,
  );
}

/**
 * Picks a body, or the selected one (or the first) of a list of variants.
 * @param body The `body` value.
 * @returns Returns the body.
 */
function chosenBody(body: Untrusted | undefined): Untrusted | undefined {
  if (!Array.isArray(body)) {
    return body;
  }
  const variants: readonly Untrusted[] = asArray(body);
  const chosen: Untrusted | undefined =
    variants.find((variant: Untrusted): boolean => prop(variant, 'selected') === true) ??
    variants[0];
  return prop(chosen, 'body');
}

/**
 * Reads a GraphQL request's body as the JSON a GraphQL server is sent.
 * @param body The `body` value.
 * @returns Returns the body.
 */
function graphqlBody(body: Untrusted | undefined): HttpBody {
  const chosen: Untrusted | undefined = chosenBody(body);
  const variables: string = textOf(chosen, 'variables') ?? '';
  let parsed: unknown;
  try {
    parsed = variables.trim() === '' ? {} : (JSON.parse(variables) as unknown);
  } catch {
    parsed = variables;
  }
  return {
    kind: 'json',
    text: JSON.stringify({ query: textOf(chosen, 'query') ?? '', variables: parsed }, null, 2),
    fields: [],
  };
}

/**
 * Reads an HTTP request's body.
 * @param builder The import.
 * @param body The `body` value.
 * @param where Where the request is.
 * @returns Returns the body.
 */
function readBody(
  builder: ImportBuilder,
  body: Untrusted | undefined,
  where: readonly string[],
): HttpBody {
  const chosen: Untrusted | undefined = chosenBody(body);
  const type: string | undefined = textOf(chosen, 'type');
  const data: Untrusted | undefined = prop(chosen, 'data');
  switch (type) {
    case undefined:
      return NO_BODY;
    case 'json':
    case 'xml':
    case 'text':
      return { kind: type, text: valueText(data), fields: [] };
    case 'sparql':
      return { kind: 'text', text: valueText(data), fields: [] };
    case 'form-urlencoded':
    case 'multipart-form':
      return {
        kind: type === 'form-urlencoded' ? 'urlencoded' : 'form',
        text: '',
        fields: asArray(data).flatMap((entry: Untrusted): HttpField[] => {
          const name: string = textOf(entry, 'name') ?? '';
          if (textOf(entry, 'type') === 'file') {
            builder.note('file', where, name);
            return [];
          }
          return [field(name, valueText(prop(entry, 'value')), prop(entry, 'disabled') !== true)];
        }),
      };
    case 'file':
      for (const variant of asArray(data)) {
        builder.note('file', where, textOf(variant, 'filePath') ?? 'file');
      }
      return NO_BODY;
    default:
      builder.note('body', where, type);
      return NO_BODY;
  }
}
