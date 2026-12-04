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
  needsTypeHeader,
} from './import-builder';
import {
  asArray,
  asObject,
  ImportError,
  keysOf,
  prop,
  textOf,
  Untrusted,
  valueText,
} from './untrusted';

/**
 * Reads an Insomnia export (format 4, and 3, which has the same resources).
 *
 * Insomnia writes a variable as `{{ _.name }}`; it becomes the API Explorer's `{{name}}`, a nested
 * one (`{{ _.api.url }}`) a dotted name (`{{api.url}}`). Its template tags (`{% uuid %}`,
 * `{% response … %}`) are kept as written and listed in the report. A sub-environment is the base
 * environment with its own values over the top, so each becomes one environment holding both; a
 * folder's own variables are added to every environment, since there is nowhere narrower to put
 * them.
 */

/**
 * The resource types that are not requests and are listed in the report as left out.
 */
const OTHER_RESOURCES: ReadonlySet<string> = new Set<string>([
  'grpc_request',
  'websocket_request',
  'websocket_payload',
  'unit_test_suite',
  'unit_test',
  'proto_file',
  'proto_directory',
  'api_spec',
  'mock_server',
  'mock_route',
]);

/**
 * Determines whether a parsed file is an Insomnia export.
 * @param root The file.
 * @returns Returns true when it is one.
 */
export function isInsomniaExport(root: Untrusted): boolean {
  return textOf(root, '_type') === 'export' && Array.isArray(prop(root, 'resources'));
}

/**
 * Determines whether a parsed file is an Insomnia 5 export, which is not read.
 * @param root The file.
 * @returns Returns true when it is one.
 */
export function isInsomnia5(root: Untrusted): boolean {
  return (textOf(root, 'type') ?? '').startsWith('collection.insomnia.rest/');
}

/**
 * Turns Insomnia's variables (`{{ _.name }}`, `{{ name }}`) into the API Explorer's (`{{name}}`).
 * @param text The text.
 * @returns Returns the text.
 */
export function insomniaText(text: string): string {
  return text.replace(/\{\{\s*(?:_\.)?([\w.-]+)\s*\}\}/g, '{{$1}}');
}

/**
 * Lists the template tags in a text, by the name that opens each. Only the opening is matched:
 * looking for each tag's close would read on to the end of the text at every unclosed `{%`.
 * @param text The text.
 * @returns Returns each tag's name, once.
 */
function templateTags(text: string): readonly string[] {
  return [
    ...new Set(
      [...text.matchAll(/\{%[ \t]*([\w-]+)/g)].map(
        (match: RegExpMatchArray): string => `{% ${match[1]} %}`,
      ),
    ),
  ];
}

/**
 * Flattens an environment's data into variables, a nested object's names joined with dots.
 * @param data The data.
 * @param prefix The names leading to it.
 * @param out The variables, added to.
 */
function flatten(data: Untrusted | undefined, prefix: string, out: DraftVariable[]): void {
  for (const key of keysOf(data)) {
    const value: Untrusted | undefined = prop(data, key);
    const name: string = prefix === '' ? key : `${prefix}.${key}`;
    if (asObject(value) !== undefined) {
      flatten(value, name, out);
    } else {
      out.push({ name, value: insomniaText(valueText(value)) });
    }
  }
}

/**
 * Reads an Insomnia export.
 * @param root The file.
 * @returns Returns the import.
 * @throws {@link ImportError} With `unsupported-version` for a format older than 3.
 */
export function importInsomnia(root: Untrusted): ApiImportResult {
  const format: number = Number(prop(root, '__export_format') ?? 4);
  if (format < 3) {
    throw new ImportError('unsupported-version', `Insomnia export format ${format}`);
  }
  const builder: ImportBuilder = new ImportBuilder();
  const resources: readonly Untrusted[] = asArray(prop(root, 'resources'));
  const children: Map<string, Untrusted[]> = new Map<string, Untrusted[]>();
  for (const resource of resources) {
    const parent: string = textOf(resource, 'parentId') ?? '';
    children.set(parent, [...(children.get(parent) ?? []), resource]);
  }
  const ofType: (type: string) => readonly Untrusted[] = (type: string): readonly Untrusted[] =>
    resources.filter((resource: Untrusted): boolean => textOf(resource, '_type') === type);
  let workspaces: readonly Untrusted[] = ofType('workspace');
  if (workspaces.length === 0) {
    // An export of some requests alone: what has no parent in the file is the top.
    workspaces = [{ _id: '', name: 'Insomnia' }];
    const parents: ReadonlySet<string> = new Set<string>(
      resources.map((resource: Untrusted): string => textOf(resource, '_id') ?? ''),
    );
    const orphans: Untrusted[] = resources.filter(
      (resource: Untrusted): boolean => !parents.has(textOf(resource, 'parentId') ?? ''),
    );
    children.set('', orphans);
  }
  for (const resource of resources) {
    const type: string = textOf(resource, '_type') ?? '';
    if (OTHER_RESOURCES.has(type)) {
      builder.note('request-type', [textOf(resource, 'name') ?? type], type.replace(/_/g, ' '));
    }
    if (type === 'cookie_jar') {
      for (const cookie of asArray(prop(resource, 'cookies'))) {
        builder.note(
          'cookie',
          [],
          `${textOf(cookie, 'key') ?? ''} (${textOf(cookie, 'domain') ?? ''})`,
        );
      }
    }
  }
  let name: string = 'Insomnia';
  for (const workspace of workspaces) {
    const id: string = textOf(workspace, '_id') ?? '';
    name = textOf(workspace, 'name') ?? 'Insomnia';
    if (textOf(workspace, 'scope') === 'design' && (children.get(id) ?? []).length === 0) {
      continue;
    }
    readEnvironments(builder, children, id, name);
    const collectionId: string | undefined = builder.addCollection(name);
    if (collectionId !== undefined) {
      readChildren(builder, children, id, collectionId, [name], { kind: 'none' });
    }
  }
  return builder.result('insomnia', workspaces.length === 1 ? name : 'Insomnia');
}

/**
 * Reads a workspace's environments: the base on its own when it has no sub-environments, and
 * otherwise each sub-environment with the base's values beneath its own.
 * @param builder The import.
 * @param children The resources, by parent.
 * @param workspaceId The workspace's identifier.
 * @param workspaceName The workspace's name.
 */
function readEnvironments(
  builder: ImportBuilder,
  children: ReadonlyMap<string, readonly Untrusted[]>,
  workspaceId: string,
  workspaceName: string,
): void {
  const environmentsOf: (parent: string) => readonly Untrusted[] = (
    parent: string,
  ): readonly Untrusted[] =>
    (children.get(parent) ?? []).filter(
      (resource: Untrusted): boolean => textOf(resource, '_type') === 'environment',
    );
  for (const base of environmentsOf(workspaceId)) {
    const baseVariables: DraftVariable[] = [];
    flatten(prop(base, 'data'), '', baseVariables);
    const subs: readonly Untrusted[] = environmentsOf(textOf(base, '_id') ?? '');
    if (subs.length === 0) {
      if (baseVariables.length > 0) {
        builder.addEnvironment(
          textOf(base, 'name') ?? `${workspaceName} environment`,
          baseVariables,
        );
      }
      continue;
    }
    for (const sub of subs) {
      const own: DraftVariable[] = [];
      flatten(prop(sub, 'data'), '', own);
      builder.addEnvironment(textOf(sub, 'name') ?? 'Environment', [...baseVariables, ...own]);
    }
  }
}

/**
 * Reads the folders and requests inside a workspace or folder, in Insomnia's order.
 * @param builder The import.
 * @param children The resources, by parent.
 * @param parentResourceId The workspace's or folder's identifier in the file.
 * @param parentId The identifier of the collection or folder they go in.
 * @param where The names leading to it.
 * @param inherited The auth they inherit.
 */
function readChildren(
  builder: ImportBuilder,
  children: ReadonlyMap<string, readonly Untrusted[]>,
  parentResourceId: string,
  parentId: string,
  where: readonly string[],
  inherited: HttpAuth,
): void {
  const sorted: readonly Untrusted[] = [...(children.get(parentResourceId) ?? [])].sort(
    (a: Untrusted, b: Untrusted): number =>
      Number(prop(a, 'metaSortKey') ?? 0) - Number(prop(b, 'metaSortKey') ?? 0),
  );
  for (const resource of sorted) {
    const type: string | undefined = textOf(resource, '_type');
    const name: string = textOf(resource, 'name') ?? 'Untitled';
    const path: readonly string[] = [...where, name];
    if (type === 'request_group') {
      const folderId: string | undefined = builder.addFolder(parentId, name);
      noteScripts(builder, resource, path);
      const variables: DraftVariable[] = [];
      flatten(prop(resource, 'environment'), '', variables);
      if (variables.length > 0) {
        if (builder.environmentCount() === 0) {
          builder.addEnvironment(`${where[0]} variables`, []);
        }
        builder.addToEnvironments(variables);
        builder.note('variables', path, 'folder');
      }
      if (folderId !== undefined) {
        const auth: HttpAuth | undefined = readAuth(
          builder,
          prop(resource, 'authentication'),
          path,
        );
        readChildren(
          builder,
          children,
          textOf(resource, '_id') ?? '',
          folderId,
          path,
          auth ?? inherited,
        );
      }
    } else if (type === 'request') {
      readRequest(builder, resource, parentId, path, inherited);
    }
  }
}

/**
 * Lists a request's or folder's scripts in the report.
 * @param builder The import.
 * @param resource The request or folder.
 * @param where Where it is.
 */
function noteScripts(builder: ImportBuilder, resource: Untrusted, where: readonly string[]): void {
  for (const [key, kind] of [
    ['preRequestScript', 'pre-request'],
    ['afterResponseScript', 'after-response'],
  ] as const) {
    if ((textOf(resource, key) ?? '').trim() !== '') {
      builder.note('script', where, kind);
    }
  }
}

/**
 * Reads a request's or folder's auth.
 * @param builder The import.
 * @param auth The `authentication` object.
 * @param where Where it is.
 * @returns Returns the scheme, or undefined when it says nothing and so inherits.
 */
function readAuth(
  builder: ImportBuilder,
  auth: Untrusted | undefined,
  where: readonly string[],
): HttpAuth | undefined {
  const type: string | undefined = textOf(auth, 'type');
  if (type === undefined || type === 'inherit') {
    return undefined;
  }
  if (prop(auth, 'disabled') === true || type === 'none') {
    return { kind: 'none' };
  }
  const text: (key: string) => string = (key: string): string =>
    insomniaText(textOf(auth, key) ?? '');
  switch (type) {
    case 'bearer': {
      const prefix: string = text('prefix');
      if (prefix !== '' && prefix.toLowerCase() !== 'bearer') {
        return {
          kind: 'api-key',
          key: 'Authorization',
          value: `${prefix} ${text('token')}`,
          in: 'header',
        };
      }
      return { kind: 'bearer', token: text('token') };
    }
    case 'basic':
      return { kind: 'basic', username: text('username'), password: text('password') };
    case 'apikey': {
      const addTo: string = text('addTo');
      if (addTo === 'cookie') {
        builder.note('cookie', where, text('key'));
        return { kind: 'none' };
      }
      return {
        kind: 'api-key',
        key: text('key'),
        value: text('value'),
        in: addTo === 'queryParams' ? 'query' : 'header',
      };
    }
    default:
      builder.note('auth', where, type);
      return { kind: 'none' };
  }
}

/**
 * Reads a request.
 * @param builder The import.
 * @param resource The request.
 * @param parentId The identifier of the collection or folder it goes in.
 * @param where The names leading to it, its own included.
 * @param inherited The auth it inherits.
 */
function readRequest(
  builder: ImportBuilder,
  resource: Untrusted,
  parentId: string,
  where: readonly string[],
  inherited: HttpAuth,
): void {
  const method: string = textOf(resource, 'method') ?? 'GET';
  const known: ReturnType<typeof methodOf> = methodOf(method);
  if (known === undefined) {
    builder.note('method', where, method.toUpperCase());
    return;
  }
  noteScripts(builder, resource, where);
  const rows: (list: Untrusted | undefined) => HttpField[] = (
    list: Untrusted | undefined,
  ): HttpField[] =>
    asArray(list).flatMap((row: Untrusted): HttpField[] => {
      const name: string | undefined = textOf(row, 'name');
      return name === undefined || name === ''
        ? []
        : [
            field(
              insomniaText(name),
              insomniaText(valueText(prop(row, 'value'))),
              prop(row, 'disabled') !== true,
            ),
          ];
    });
  const headers: HttpField[] = rows(prop(resource, 'headers'));
  const body: HttpBody = readBody(builder, prop(resource, 'body'), headers, where);
  const url: string = insomniaText(textOf(resource, 'url') ?? '');
  const texts: string = JSON.stringify(resource);
  for (const tag of templateTags(texts)) {
    builder.note('template', where, tag);
  }
  const follow: string | undefined = textOf(resource, 'settingFollowRedirects');
  builder.addRequest(
    parentId,
    draft({
      name: where[where.length - 1],
      method: known,
      url,
      params: rows(prop(resource, 'parameters')),
      headers,
      body,
      auth: readAuth(builder, prop(resource, 'authentication'), where) ?? inherited,
      description: textOf(resource, 'description') ?? '',
      ...(follow === 'on' || follow === 'off' ? { followRedirects: follow === 'on' } : {}),
    }),
    where,
  );
}

/**
 * Reads a request's body.
 * @param builder The import.
 * @param body The `body` object.
 * @param headers The request's headers; a content type the body's kind doesn't set by itself is
 * added to them.
 * @param where Where the request is.
 * @returns Returns the body.
 */
function readBody(
  builder: ImportBuilder,
  body: Untrusted | undefined,
  headers: HttpField[],
  where: readonly string[],
): HttpBody {
  const mimeType: string = textOf(body, 'mimeType') ?? '';
  const params: readonly Untrusted[] = asArray(prop(body, 'params'));
  if (textOf(body, 'fileName') !== undefined) {
    builder.note('file', where, textOf(body, 'fileName') ?? '');
    return NO_BODY;
  }
  if (mimeType === 'application/x-www-form-urlencoded' || mimeType === 'multipart/form-data') {
    const fields: HttpField[] = params.flatMap((param: Untrusted): HttpField[] => {
      const name: string = insomniaText(textOf(param, 'name') ?? '');
      if (textOf(param, 'type') === 'file') {
        builder.note('file', where, name);
        return [];
      }
      return [
        field(
          name,
          insomniaText(valueText(prop(param, 'value'))),
          prop(param, 'disabled') !== true,
        ),
      ];
    });
    return {
      kind: mimeType === 'multipart/form-data' ? 'form' : 'urlencoded',
      text: '',
      fields,
    };
  }
  const text: string | undefined = textOf(body, 'text');
  if (text === undefined) {
    return NO_BODY;
  }
  // A GraphQL body is already the JSON a GraphQL server is sent.
  const kind: HttpBody['kind'] = mimeType === 'application/graphql' ? 'json' : rawKindOf(mimeType);
  const hasType: boolean = headers.some(
    (header: HttpField): boolean => header.name.toLowerCase() === 'content-type',
  );
  if (!hasType && mimeType !== 'application/graphql' && needsTypeHeader(kind, mimeType)) {
    headers.push(field('Content-Type', mimeType));
  }
  return { kind, text: insomniaText(text), fields: [] };
}
