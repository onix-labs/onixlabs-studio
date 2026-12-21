import type { HttpAuth, HttpBody, HttpField } from '@shared/api/api-client-types';
import type { ApiImportResult } from '@shared/api/api-import-types';
import {
  DraftVariable,
  draft,
  field,
  ImportBuilder,
  methodOf,
  NO_BODY,
  rawKindOf,
  redirectLimitOf,
  splitQuery,
} from './import-builder';
import {
  asArray,
  asObject,
  asText,
  ImportError,
  keysOf,
  prop,
  textOf,
  Untrusted,
  valueText,
} from './untrusted';

/**
 * Reads Postman's files: a collection (format 2.1, or 2.0, which differs only in how auth is
 * written), and an environment or the globals.
 *
 * Postman's `{{variable}}` is the API Explorer's own, so values are taken as written. A sign-in a
 * folder or the collection sets is pushed down into each request that inherits it, since only a
 * request has auth here. Scripts are never run: each is listed in the report.
 */

/**
 * A sign-in as it is passed down the tree: what a request that inherits it gets.
 */
interface InheritedAuth {
  /**
   * Gets the scheme.
   */
  readonly auth: HttpAuth;
}

/**
 * The `protocolProfileBehavior` keys read into a request's settings.
 */
const READ_BEHAVIOURS: ReadonlySet<string> = new Set<string>([
  'followRedirects',
  'maxRedirects',
  'disableBodyPruning',
]);

/**
 * Determines whether a parsed file is a Postman collection.
 * @param root The file.
 * @returns Returns true when it is one.
 */
export function isPostmanCollection(root: Untrusted): boolean {
  const schema: string = textOf(prop(root, 'info'), 'schema') ?? '';
  return (
    /postman\.com|getpostman\.com/.test(schema) ||
    (asObject(prop(root, 'info')) !== undefined && Array.isArray(prop(root, 'item')))
  );
}

/**
 * Determines whether a parsed file is a Postman environment or the globals.
 * @param root The file.
 * @returns Returns true when it is one.
 */
export function isPostmanEnvironment(root: Untrusted): boolean {
  return (
    textOf(root, '_postman_variable_scope') !== undefined ||
    (Array.isArray(prop(root, 'values')) &&
      textOf(root, 'name') !== undefined &&
      prop(root, 'info') === undefined)
  );
}

/**
 * Reads a Postman collection.
 * @param root The file.
 * @returns Returns the import.
 * @throws {@link ImportError} With `unsupported-version` for a collection older than 2.0.
 */
export function importPostmanCollection(root: Untrusted): ApiImportResult {
  const schema: string = textOf(prop(root, 'info'), 'schema') ?? '';
  const version: RegExpExecArray | null = /collection\/v(\d+)\./.exec(schema);
  if (version !== null && Number.parseInt(version[1], 10) < 2) {
    throw new ImportError('unsupported-version', `Postman collection ${version[1]}`);
  }
  const builder: ImportBuilder = new ImportBuilder();
  const name: string = textOf(prop(root, 'info'), 'name') ?? 'Postman collection';
  const collectionId: string | undefined = builder.addCollection(name);
  const where: readonly string[] = [name];
  const variables: readonly DraftVariable[] = asArray(prop(root, 'variable')).flatMap(
    (variable: Untrusted): DraftVariable[] => {
      const key: string | undefined = textOf(variable, 'key') ?? textOf(variable, 'id');
      return key === undefined
        ? []
        : [
            {
              name: key,
              value: valueText(prop(variable, 'value')),
              enabled: prop(variable, 'disabled') !== true,
            },
          ];
    },
  );
  if (variables.length > 0) {
    builder.addEnvironment(`${name} variables`, variables);
    builder.note('variables', where, 'collection');
  }
  noteEvents(builder, prop(root, 'event'), where);
  const inherited: InheritedAuth = readAuth(builder, prop(root, 'auth'), where, {
    auth: { kind: 'none' },
  });
  if (collectionId !== undefined) {
    readItems(builder, asArray(prop(root, 'item')), collectionId, where, inherited);
  }
  return builder.result('postman', name);
}

/**
 * Reads a Postman environment or the globals.
 * @param root The file.
 * @returns Returns the import.
 */
export function importPostmanEnvironment(root: Untrusted): ApiImportResult {
  const builder: ImportBuilder = new ImportBuilder();
  const globals: boolean = textOf(root, '_postman_variable_scope') === 'globals';
  const name: string = textOf(root, 'name') ?? (globals ? 'Globals' : 'Postman environment');
  builder.addEnvironment(
    name,
    asArray(prop(root, 'values')).flatMap((variable: Untrusted): DraftVariable[] => {
      const key: string | undefined = textOf(variable, 'key');
      if (key === undefined) {
        return [];
      }
      const value: string = valueText(prop(variable, 'value'));
      if (textOf(variable, 'type') === 'secret' && value === '') {
        builder.note('secret', [name], key);
      }
      return [{ name: key, value, enabled: prop(variable, 'enabled') !== false }];
    }),
  );
  return builder.result('postman-environment', name);
}

/**
 * Lists in the report the scripts an item, folder or collection has.
 * @param builder The import.
 * @param events The `event` list.
 * @param where Where it is.
 */
function noteEvents(
  builder: ImportBuilder,
  events: Untrusted | undefined,
  where: readonly string[],
): void {
  for (const event of asArray(events)) {
    const script: Untrusted | undefined = prop(event, 'script');
    const exec: Untrusted | undefined = prop(script, 'exec');
    const code: string = Array.isArray(exec)
      ? exec.map((line: Untrusted): string => asText(line) ?? '').join('\n')
      : (asText(exec) ?? '');
    if (code.trim() !== '' && prop(event, 'disabled') !== true) {
      builder.note('script', where, textOf(event, 'listen') ?? 'script');
    }
  }
}

/**
 * Reads one value of an auth scheme, written as a list of `{ key, value }` (2.1) or as an object
 * (2.0).
 * @param group The scheme's values.
 * @param key The value's name.
 * @returns Returns the value, or the empty string.
 */
function authValue(group: Untrusted | undefined, key: string): string {
  if (Array.isArray(group)) {
    const entry: Untrusted | undefined = asArray(group).find(
      (candidate: Untrusted): boolean => textOf(candidate, 'key') === key,
    );
    return valueText(prop(entry, 'value'));
  }
  return valueText(prop(group, key));
}

/**
 * Reads a collection's, folder's or request's auth, falling back on what it inherits.
 * @param builder The import.
 * @param auth The `auth` object, or undefined when it inherits.
 * @param where Where it is.
 * @param inherited What it inherits.
 * @returns Returns what it uses, and what its children inherit.
 */
function readAuth(
  builder: ImportBuilder,
  auth: Untrusted | undefined,
  where: readonly string[],
  inherited: InheritedAuth,
): InheritedAuth {
  const type: string | undefined = textOf(auth, 'type');
  if (type === undefined || type === 'inherit') {
    return inherited;
  }
  const group: Untrusted | undefined = prop(auth, type);
  switch (type) {
    case 'noauth':
      return { auth: { kind: 'none' } };
    case 'bearer':
      return { auth: { kind: 'bearer', token: authValue(group, 'token') } };
    case 'basic':
      return {
        auth: {
          kind: 'basic',
          username: authValue(group, 'username'),
          password: authValue(group, 'password'),
        },
      };
    case 'apikey':
      return {
        auth: {
          kind: 'api-key',
          key: authValue(group, 'key'),
          value: authValue(group, 'value'),
          in: authValue(group, 'in') === 'query' ? 'query' : 'header',
        },
      };
    default:
      builder.note('auth', where, type);
      return { auth: { kind: 'none' } };
  }
}

/**
 * Reads a list of items into a collection or folder.
 * @param builder The import.
 * @param items The items.
 * @param parentId The identifier of the collection or folder they go in.
 * @param where The names leading to it.
 * @param inherited The auth they inherit.
 */
function readItems(
  builder: ImportBuilder,
  items: readonly Untrusted[],
  parentId: string,
  where: readonly string[],
  inherited: InheritedAuth,
): void {
  for (const item of items) {
    const name: string = textOf(item, 'name') ?? 'Untitled';
    const path: readonly string[] = [...where, name];
    noteEvents(builder, prop(item, 'event'), path);
    if (Array.isArray(prop(item, 'item'))) {
      const folderId: string | undefined = builder.addFolder(parentId, name);
      if (folderId !== undefined) {
        readItems(
          builder,
          asArray(prop(item, 'item')),
          folderId,
          path,
          readAuth(builder, prop(item, 'auth'), path, inherited),
        );
      }
      continue;
    }
    readRequest(builder, item, parentId, path, inherited);
  }
}

/**
 * Reads a request item.
 * @param builder The import.
 * @param item The item.
 * @param parentId The identifier of the collection or folder it goes in.
 * @param where The names leading to it, its own included.
 * @param inherited The auth it inherits.
 */
function readRequest(
  builder: ImportBuilder,
  item: Untrusted,
  parentId: string,
  where: readonly string[],
  inherited: InheritedAuth,
): void {
  const request: Untrusted | undefined = prop(item, 'request');
  const asUrl: string | undefined = asText(request);
  const method: string = asUrl === undefined ? (textOf(request, 'method') ?? 'GET') : 'GET';
  const known: ReturnType<typeof methodOf> = methodOf(method);
  if (known === undefined) {
    builder.note('method', where, method.toUpperCase());
    return;
  }
  const examples: number = asArray(prop(item, 'response')).length;
  if (examples > 0) {
    builder.note('examples', where, String(examples));
  }
  const address: { readonly url: string; readonly params: HttpField[] } = readUrl(
    asUrl ?? prop(request, 'url'),
  );
  const headers: HttpField[] = readHeaders(prop(request, 'header'));
  const body: HttpBody = readBody(builder, prop(request, 'body'), headers, where);
  const description: Untrusted | undefined = prop(request, 'description');
  const behaviour: Untrusted | undefined = prop(item, 'protocolProfileBehavior');
  for (const key of keysOf(behaviour)) {
    if (!READ_BEHAVIOURS.has(key)) {
      builder.note('setting', where, key);
    }
  }
  const follow: Untrusted | undefined = prop(behaviour, 'followRedirects');
  const limit: Untrusted | undefined = prop(behaviour, 'maxRedirects');
  builder.addRequest(
    parentId,
    draft({
      name: where[where.length - 1],
      method: known,
      url: address.url,
      params: address.params,
      headers,
      body,
      auth: readAuth(builder, prop(request, 'auth'), where, inherited).auth,
      description: asText(description) ?? textOf(description, 'content') ?? '',
      ...(typeof follow === 'boolean' ? { followRedirects: follow } : {}),
      ...(redirectLimitOf(typeof limit === 'number' ? limit : undefined) === undefined
        ? {}
        : { maxRedirects: limit as number }),
    }),
    where,
  );
}

/**
 * Reads a request's address: a string, or an object with `raw`, its query as a list (disabled rows
 * included) and its path variables.
 * @param url The `url` value.
 * @returns Returns the address and its Params rows.
 */
function readUrl(url: Untrusted | undefined): {
  readonly url: string;
  readonly params: HttpField[];
} {
  const text: string | undefined = asText(url);
  if (text !== undefined) {
    return splitQuery(text);
  }
  let raw: string = textOf(url, 'raw') ?? builtUrl(url);
  // Path variables (`/users/:id`) become their values, or a `{{variable}}` when they have none.
  for (const variable of asArray(prop(url, 'variable'))) {
    const key: string | undefined = textOf(variable, 'key');
    if (key === undefined || key === '') {
      continue;
    }
    const value: string = valueText(prop(variable, 'value'));
    raw = raw.replace(
      new RegExp(`/:${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[/?#]|$)`, 'g'),
      `/${value === '' ? `{{${key}}}` : value}`,
    );
  }
  const query: readonly Untrusted[] = asArray(prop(url, 'query'));
  const split: { readonly url: string; readonly params: HttpField[] } = splitQuery(raw);
  // The disabled rows are not in `raw`; they come across as unticked rows.
  const disabled: HttpField[] = query
    .filter((row: Untrusted): boolean => prop(row, 'disabled') === true)
    .flatMap((row: Untrusted): HttpField[] => {
      const key: string | undefined = textOf(row, 'key');
      return key === undefined ? [] : [field(key, valueText(prop(row, 'value')), false)];
    });
  return { url: split.url, params: [...split.params, ...disabled] };
}

/**
 * Builds an address from its parts when a file has no `raw`.
 * @param url The `url` object.
 * @returns Returns the address.
 */
function builtUrl(url: Untrusted | undefined): string {
  const joined: (value: Untrusted | undefined, separator: string) => string = (
    value: Untrusted | undefined,
    separator: string,
  ): string =>
    Array.isArray(value)
      ? value.map((part: Untrusted): string => asText(part) ?? '').join(separator)
      : (asText(value) ?? '');
  const protocol: string | undefined = textOf(url, 'protocol');
  const host: string = joined(prop(url, 'host'), '.');
  const port: string | undefined = textOf(url, 'port');
  const path: string = joined(prop(url, 'path'), '/');
  const query: string = asArray(prop(url, 'query'))
    .filter((row: Untrusted): boolean => prop(row, 'disabled') !== true)
    .map((row: Untrusted): string => `${textOf(row, 'key') ?? ''}=${valueText(prop(row, 'value'))}`)
    .join('&');
  return `${protocol === undefined ? '' : `${protocol}://`}${host}${port === undefined ? '' : `:${port}`}${
    path === '' ? '' : `/${path.replace(/^\//, '')}`
  }${query === '' ? '' : `?${query}`}`;
}

/**
 * Reads a request's headers: a list of `{ key, value, disabled }`, or (2.0) one string of lines.
 * @param headers The `header` value.
 * @returns Returns the rows.
 */
function readHeaders(headers: Untrusted | undefined): HttpField[] {
  const text: string | undefined = asText(headers);
  if (text !== undefined) {
    return text.split(/\r?\n/).flatMap((line: string): HttpField[] => {
      const colon: number = line.indexOf(':');
      return colon <= 0 ? [] : [field(line.slice(0, colon).trim(), line.slice(colon + 1).trim())];
    });
  }
  return asArray(headers).flatMap((header: Untrusted): HttpField[] => {
    const key: string | undefined = textOf(header, 'key');
    return key === undefined
      ? []
      : [field(key, valueText(prop(header, 'value')), prop(header, 'disabled') !== true)];
  });
}

/**
 * Finds a header's value by name.
 * @param headers The headers.
 * @param name The name, in lower case.
 * @returns Returns the value, or the empty string.
 */
function headerValue(headers: readonly HttpField[], name: string): string {
  return (
    headers.find((header: HttpField): boolean => header.name.toLowerCase() === name)?.value ?? ''
  );
}

/**
 * Reads a request's body.
 * @param builder The import.
 * @param body The `body` value.
 * @param headers The request's headers, whose content type says what a raw body is when the file
 * doesn't.
 * @param where Where the request is.
 * @returns Returns the body.
 */
function readBody(
  builder: ImportBuilder,
  body: Untrusted | undefined,
  headers: HttpField[],
  where: readonly string[],
): HttpBody {
  const mode: string | undefined = textOf(body, 'mode');
  if (body === undefined || mode === undefined || prop(body, 'disabled') === true) {
    return NO_BODY;
  }
  switch (mode) {
    case 'raw': {
      const language: string | undefined = textOf(prop(prop(body, 'options'), 'raw'), 'language');
      const kind: HttpBody['kind'] =
        language === 'json'
          ? 'json'
          : language === 'xml'
            ? 'xml'
            : rawKindOf(headerValue(headers, 'content-type'));
      return { kind, text: textOf(body, 'raw') ?? '', fields: [] };
    }
    case 'urlencoded':
      return {
        kind: 'urlencoded',
        text: '',
        fields: formFields(builder, prop(body, 'urlencoded'), where),
      };
    case 'formdata':
      return { kind: 'form', text: '', fields: formFields(builder, prop(body, 'formdata'), where) };
    case 'graphql': {
      const graphql: Untrusted | undefined = prop(body, 'graphql');
      const variables: string = textOf(graphql, 'variables') ?? '';
      let parsed: unknown;
      try {
        parsed = variables.trim() === '' ? {} : (JSON.parse(variables) as unknown);
      } catch {
        parsed = variables;
      }
      return {
        kind: 'json',
        text: JSON.stringify({ query: textOf(graphql, 'query') ?? '', variables: parsed }, null, 2),
        fields: [],
      };
    }
    case 'file':
      builder.note('file', where, textOf(prop(body, 'file'), 'src') ?? 'file');
      return NO_BODY;
    default:
      builder.note('body', where, mode);
      return NO_BODY;
  }
}

/**
 * Reads a form's fields, listing the files it would upload in the report.
 * @param builder The import.
 * @param fields The form's list.
 * @param where Where the request is.
 * @returns Returns the text fields.
 */
function formFields(
  builder: ImportBuilder,
  fields: Untrusted | undefined,
  where: readonly string[],
): HttpField[] {
  return asArray(fields).flatMap((entry: Untrusted): HttpField[] => {
    const key: string | undefined = textOf(entry, 'key');
    if (key === undefined) {
      return [];
    }
    if (textOf(entry, 'type') === 'file') {
      builder.note('file', where, key);
      return [];
    }
    return [field(key, valueText(prop(entry, 'value')), prop(entry, 'disabled') !== true)];
  });
}
