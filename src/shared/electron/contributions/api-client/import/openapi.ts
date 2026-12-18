import { randomUUID } from 'node:crypto';
import type { ApiExample } from '@shared/api/api-client-bytes';
import type { HttpAuth, HttpBody, HttpField, HttpMethod } from '@shared/api/api-client-types';
import type { ApiImportResult } from '@shared/api/api-import-types';
import {
  DraftVariable,
  draft,
  field,
  ImportBuilder,
  methodOf,
  NO_BODY,
  needsTypeHeader,
  rawKindOf,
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
 * Reads an OpenAPI 3.x or Swagger 2.0 description into a collection.
 *
 * Each operation becomes a request, in a folder named after its first tag — or, without one, after
 * the first segment of its path. Its address is `{{baseUrl}}` and its path, a path parameter written
 * as its example or as a `{{variable}}`; its query and header parameters become rows, ticked when
 * required. Its body is the example the description gives, or one made from the schema.
 *
 * The servers become environments, each with its `baseUrl`. A security scheme becomes the
 * request's auth with its secret in a variable (`{{bearerAuth}}`, `{{username}}`), added empty to
 * every environment, so a token is typed once rather than into each request.
 *
 * `$ref`s are followed within the file only: one to another file or a web address is listed in the
 * report and never fetched. A schema that refers to itself is followed once, and a made example
 * stops at a fixed depth and size.
 */

/**
 * The operations of a path, in the order they are read.
 */
const OPERATIONS: readonly string[] = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
];

/**
 * The most `$ref`s one lookup follows before giving up, against a chain that goes round.
 */
const MAX_REF_HOPS: number = 32;

/**
 * How deep a made example goes.
 */
const MAX_SAMPLE_DEPTH: number = 10;

/**
 * How many values one made example may hold.
 */
const MAX_SAMPLE_NODES: number = 2_000;

/**
 * How many properties of one object a made example writes.
 */
const MAX_SAMPLE_PROPERTIES: number = 100;

/**
 * How many of an operation's responses are kept as its request's examples.
 */
const MAX_RESPONSE_EXAMPLES: number = 5;

/**
 * The longest name an example kept from a response is given.
 */
const MAX_EXAMPLE_NAME: number = 120;

/**
 * Determines whether a content type is one whose example is kept as text: JSON, XML or text.
 * @param type The content type.
 * @returns Returns true when it is.
 */
function isTextType(type: string): boolean {
  const lower: string = type.toLowerCase();
  return lower.includes('json') || lower.includes('xml') || lower.startsWith('text/');
}

/**
 * The header parameters OpenAPI says are ignored, being set by other means.
 */
const IGNORED_HEADERS: ReadonlySet<string> = new Set<string>([
  'accept',
  'content-type',
  'authorization',
]);

/**
 * Determines whether a parsed file is an OpenAPI description.
 * @param root The file.
 * @returns Returns true when it is one.
 */
export function isOpenApi(root: Untrusted): boolean {
  return textOf(root, 'openapi') !== undefined;
}

/**
 * Determines whether a parsed file is a Swagger 2.0 description.
 * @param root The file.
 * @returns Returns true when it is one.
 */
export function isSwagger(root: Untrusted): boolean {
  return textOf(root, 'swagger') !== undefined;
}

/**
 * Follows `$ref`s within one file, listing in the report each one it can't follow.
 */
class References {
  /**
   * Builds the references of a file.
   * @param root The file.
   * @param builder The import, for the report.
   */
  public constructor(
    private readonly root: Untrusted,
    private readonly builder: ImportBuilder,
  ) {}

  /**
   * Follows a value's `$ref`, and the `$ref` it lands on, to what they name.
   * @param value The value.
   * @param where Where it is, for the report.
   * @returns Returns what it names, the value itself when it is not a reference, or undefined when
   * it can't be followed.
   */
  public resolve(value: Untrusted | undefined, where: readonly string[]): Untrusted | undefined {
    let current: Untrusted | undefined = value;
    const seen: Set<string> = new Set<string>();
    for (let hop: number = 0; hop < MAX_REF_HOPS; hop += 1) {
      const ref: string | undefined = textOf(current, '$ref');
      if (ref === undefined) {
        return current;
      }
      if (!ref.startsWith('#') || seen.has(ref)) {
        this.builder.note('reference', where, ref);
        return undefined;
      }
      seen.add(ref);
      current = this.pointer(ref);
      if (current === undefined) {
        this.builder.note('reference', where, ref);
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * Finds what a local JSON pointer (`#/components/schemas/Pet`) names.
   * @param ref The pointer.
   * @returns Returns the value, or undefined when it names nothing.
   */
  private pointer(ref: string): Untrusted | undefined {
    let current: Untrusted | undefined = this.root;
    const path: string = ref.slice(1);
    if (path === '') {
      return current;
    }
    for (const raw of path.replace(/^\//, '').split('/')) {
      let part: string;
      try {
        part = decodeURIComponent(raw);
      } catch {
        return undefined;
      }
      part = part.replace(/~1/g, '/').replace(/~0/g, '~');
      current = Array.isArray(current) ? asArray(current)[Number(part)] : prop(current, part);
      if (current === undefined) {
        return undefined;
      }
    }
    return current;
  }
}

/**
 * Reads an OpenAPI 3.x or Swagger 2.0 description.
 * @param root The file.
 * @returns Returns the import.
 * @throws {@link ImportError} With `unsupported-version` for a version other than 3.x or 2.0.
 */
export function importOpenApi(root: Untrusted): ApiImportResult {
  const swagger: boolean = isSwagger(root) && !isOpenApi(root);
  const version: string = (swagger ? textOf(root, 'swagger') : textOf(root, 'openapi')) ?? '';
  if (swagger ? !/^2(\.0)?$/.test(version) : !/^3(\.|$)/.test(version)) {
    throw new ImportError('unsupported-version', `${swagger ? 'Swagger' : 'OpenAPI'} ${version}`);
  }
  return new OpenApiReader(root, swagger).read();
}

/**
 * Reads one description; used once, through {@link importOpenApi}.
 */
class OpenApiReader {
  /**
   * Holds the import being built.
   */
  private readonly builder: ImportBuilder = new ImportBuilder();

  /**
   * Holds the file's references.
   */
  private readonly refs: References;

  /**
   * Holds the collection's name.
   */
  private readonly title: string;

  /**
   * Holds the collection's identifier.
   */
  private collectionId: string | undefined;

  /**
   * Holds the folders made, by name.
   */
  private readonly folders: Map<string, string | undefined> = new Map<string, string | undefined>();

  /**
   * Holds each security scheme's auth, once worked out, by name.
   */
  private readonly schemes: Map<string, HttpAuth> = new Map<string, HttpAuth>();

  /**
   * Holds the variables the security schemes keep their secrets in.
   */
  private readonly secretVariables: Set<string> = new Set<string>();

  /**
   * Holds the JSON each example object has been written as.
   */
  private readonly written: WeakMap<object, string> = new WeakMap<object, string>();

  /**
   * Holds how many values the example being made may still hold.
   */
  private sampleBudget: number = 0;

  /**
   * Builds the reader.
   * @param root The file.
   * @param swagger Whether it is Swagger 2.0 rather than OpenAPI 3.
   */
  public constructor(
    private readonly root: Untrusted,
    private readonly swagger: boolean,
  ) {
    this.refs = new References(root, this.builder);
    this.title = textOf(prop(root, 'info'), 'title') ?? 'API';
  }

  /**
   * Reads the description.
   * @returns Returns the import.
   */
  public read(): ApiImportResult {
    this.collectionId = this.builder.addCollection(this.title);
    const paths: Untrusted | undefined = prop(this.root, 'paths');
    for (const path of keysOf(paths)) {
      const item: Untrusted | undefined = this.refs.resolve(prop(paths, path), [this.title, path]);
      for (const operation of OPERATIONS) {
        const value: Untrusted | undefined = prop(item, operation);
        if (value !== undefined && asObject(value) !== undefined) {
          this.readOperation(path, item, operation, value);
        }
      }
    }
    for (const webhook of keysOf(prop(this.root, 'webhooks'))) {
      this.builder.note('request-type', [this.title, webhook], 'webhook');
    }
    this.readServers();
    if (this.secretVariables.size > 0) {
      this.builder.addToEnvironments(
        [...this.secretVariables].map((name: string): DraftVariable => ({ name, value: '' })),
      );
    }
    return this.builder.result(this.swagger ? 'swagger' : 'openapi', this.title);
  }

  /**
   * Makes the environments: one for each server, with its `baseUrl`.
   */
  private readServers(): void {
    if (this.swagger) {
      const host: string = textOf(this.root, 'host') ?? '';
      const basePath: string = textOf(this.root, 'basePath') ?? '';
      const scheme: string = asText(asArray(prop(this.root, 'schemes'))[0]) ?? 'https';
      this.builder.addEnvironment(this.title, [
        { name: 'baseUrl', value: host === '' ? basePath : `${scheme}://${host}${basePath}` },
      ]);
      return;
    }
    const servers: readonly Untrusted[] = asArray(prop(this.root, 'servers'));
    if (servers.length === 0) {
      this.builder.addEnvironment(this.title, [{ name: 'baseUrl', value: '' }]);
      return;
    }
    for (const server of servers) {
      const url: string = this.serverUrl(server);
      const description: string | undefined = textOf(server, 'description');
      this.builder.addEnvironment(description ?? url, [{ name: 'baseUrl', value: url }]);
    }
  }

  /**
   * Writes a server's address with its variables' defaults in place.
   * @param server The server.
   * @returns Returns the address, without a trailing slash.
   */
  private serverUrl(server: Untrusted | undefined): string {
    const variables: Untrusted | undefined = prop(server, 'variables');
    return (textOf(server, 'url') ?? '')
      .replace(/\{([^{}]+)\}/g, (whole: string, name: string): string => {
        const value: string | undefined = textOf(prop(variables, name), 'default');
        return value ?? whole;
      })
      .replace(/\/+$/, '');
  }

  /**
   * Finds, or makes, the folder an operation goes in.
   * @param operation The operation.
   * @param path Its path.
   * @returns Returns the folder's identifier, or the collection's.
   */
  private folderFor(operation: Untrusted, path: string): string | undefined {
    const tag: string | undefined = asText(asArray(prop(operation, 'tags'))[0]);
    const segment: string = path.split('/').find((part: string): boolean => part !== '') ?? '';
    const name: string | undefined =
      tag ?? (segment === '' || segment.includes('{') ? undefined : segment);
    if (name === undefined || this.collectionId === undefined) {
      return this.collectionId;
    }
    if (!this.folders.has(name)) {
      this.folders.set(name, this.builder.addFolder(this.collectionId, name));
    }
    return this.folders.get(name);
  }

  /**
   * Reads one operation as a request.
   * @param path Its path.
   * @param item Its path item, whose parameters it shares.
   * @param operation Its method, in lower case.
   * @param value The operation.
   */
  private readOperation(
    path: string,
    item: Untrusted | undefined,
    operation: string,
    value: Untrusted,
  ): void {
    const method: HttpMethod | undefined = methodOf(operation);
    const label: string = `${operation.toUpperCase()} ${path}`;
    const name: string = textOf(value, 'summary') ?? textOf(value, 'operationId') ?? label;
    const where: readonly string[] = [this.title, name];
    if (method === undefined) {
      this.builder.note('method', where, operation.toUpperCase());
      return;
    }
    const parentId: string | undefined = this.folderFor(value, path);
    if (parentId === undefined) {
      return;
    }
    const parameters: readonly Untrusted[] = this.parameters(item, value, where);
    const params: HttpField[] = [];
    const headers: HttpField[] = [];
    for (const parameter of parameters) {
      const at: string | undefined = textOf(parameter, 'in');
      const parameterName: string = textOf(parameter, 'name') ?? '';
      const required: boolean = prop(parameter, 'required') === true;
      const example: Untrusted | undefined = this.parameterExample(parameter, where);
      if (at === 'query') {
        const values: readonly Untrusted[] = Array.isArray(example) ? example : [example ?? ''];
        for (const one of values) {
          params.push(field(parameterName, valueText(one), required));
        }
      } else if (at === 'header' && !IGNORED_HEADERS.has(parameterName.toLowerCase())) {
        headers.push(field(parameterName, valueText(example ?? ''), required));
      } else if (at === 'cookie') {
        this.builder.note('cookie', where, parameterName);
      }
    }
    const servers: readonly Untrusted[] =
      asArray(prop(value, 'servers')).length > 0
        ? asArray(prop(value, 'servers'))
        : asArray(prop(item, 'servers'));
    const base: string =
      servers.length > 0 && !this.swagger ? this.serverUrl(servers[0]) : '{{baseUrl}}';
    const url: string = `${base}${path.replace(
      /\{([^{}]+)\}/g,
      (_whole: string, key: string): string => {
        const parameter: Untrusted | undefined = parameters.find(
          (candidate: Untrusted): boolean =>
            textOf(candidate, 'in') === 'path' && textOf(candidate, 'name') === key,
        );
        const example: Untrusted | undefined =
          parameter === undefined ? undefined : this.parameterExample(parameter, where);
        return example === undefined || valueText(example) === ''
          ? `{{${key}}}`
          : valueText(example);
      },
    )}`;
    const body: HttpBody = this.swagger
      ? this.swaggerBody(value, parameters, headers, where)
      : this.openApiBody(prop(value, 'requestBody'), headers, where);
    this.builder.addRequest(
      parentId,
      draft({
        name,
        method,
        url,
        params,
        headers,
        body,
        auth: this.auth(value, where),
        description: textOf(value, 'description') ?? '',
        ...this.responseExamples(value, where),
      }),
      where,
    );
  }

  /**
   * Reads the responses an operation describes as the request's examples (#1675), so a mock server
   * can answer with them: for each status, the example its content gives, or one made from its
   * schema. The successful ones come first, since a mock answers with a request's first example.
   * @param operation The operation.
   * @param where Where it is.
   * @returns Returns `{ examples }`, or nothing when it describes no response with a body.
   */
  private responseExamples(
    operation: Untrusted,
    where: readonly string[],
  ): { readonly examples?: readonly ApiExample[] } {
    const responses: Untrusted | undefined = prop(operation, 'responses');
    const statuses: readonly string[] = keysOf(responses)
      .filter((key: string): boolean => /^[1-5]\d\d$/.test(key))
      .sort(
        (a: string, b: string): number =>
          Number(!a.startsWith('2')) - Number(!b.startsWith('2')) || Number(a) - Number(b),
      )
      .slice(0, MAX_RESPONSE_EXAMPLES);
    const examples: ApiExample[] = [];
    for (const status of statuses) {
      const response: Untrusted | undefined = this.refs.resolve(prop(responses, status), where);
      const made: { readonly type: string; readonly example: Untrusted } | undefined = this.swagger
        ? this.swaggerResponse(operation, response, where)
        : this.openApiResponse(response, where);
      if (made === undefined) {
        continue;
      }
      const body: string =
        typeof made.example === 'string' ? made.example : this.jsonOf(made.example);
      const said: string = textOf(response, 'description') ?? '';
      examples.push({
        id: randomUUID(),
        name: said === '' ? status : `${status} ${said}`.slice(0, MAX_EXAMPLE_NAME),
        savedAt: 0,
        status: Number(status),
        statusText: '',
        headers: { 'content-type': made.type },
        body,
      });
    }
    return examples.length === 0 ? {} : { examples };
  }

  /**
   * Reads an OpenAPI 3 response's example: of the content type a client most likely asks for.
   * @param response The response.
   * @param where Where it is.
   * @returns Returns the content type and example, or undefined for a response without one.
   */
  private openApiResponse(
    response: Untrusted | undefined,
    where: readonly string[],
  ): { readonly type: string; readonly example: Untrusted } | undefined {
    const content: Untrusted | undefined = prop(response, 'content');
    const types: readonly string[] = keysOf(content).filter(isTextType);
    if (types.length === 0) {
      return undefined;
    }
    const type: string = pickMediaType(types);
    const media: Untrusted | undefined = prop(content, type);
    const example: Untrusted | undefined =
      prop(media, 'example') ??
      this.firstExample(prop(media, 'examples'), where) ??
      this.sample(prop(media, 'schema'), where);
    return example === undefined ? undefined : { type, example };
  }

  /**
   * Reads a Swagger 2.0 response's example: the one it gives for a type the operation produces, or
   * one made from its schema, as JSON.
   * @param operation The operation, which says what it produces.
   * @param response The response.
   * @param where Where it is.
   * @returns Returns the content type and example, or undefined for a response without one.
   */
  private swaggerResponse(
    operation: Untrusted,
    response: Untrusted | undefined,
    where: readonly string[],
  ): { readonly type: string; readonly example: Untrusted } | undefined {
    const given: Untrusted | undefined = prop(response, 'examples');
    const type: string | undefined = keysOf(given).find(isTextType);
    if (type !== undefined) {
      return { type, example: prop(given, type) ?? null };
    }
    const produces: readonly string[] = asArray(
      prop(operation, 'produces') ?? prop(this.root, 'produces'),
    ).flatMap((value: Untrusted): string[] => {
      const text: string | undefined = asText(value);
      return text === undefined || !isTextType(text) ? [] : [text];
    });
    const example: Untrusted | undefined = this.sample(prop(response, 'schema'), where);
    return example === undefined
      ? undefined
      : { type: produces.length > 0 ? pickMediaType(produces) : 'application/json', example };
  }

  /**
   * Gathers an operation's parameters: its path item's, with its own in place of any of the same
   * name and location.
   * @param item The path item.
   * @param operation The operation.
   * @param where Where it is.
   * @returns Returns the parameters, each followed through its `$ref`.
   */
  private parameters(
    item: Untrusted | undefined,
    operation: Untrusted,
    where: readonly string[],
  ): readonly Untrusted[] {
    const resolved: (list: Untrusted | undefined) => Untrusted[] = (
      list: Untrusted | undefined,
    ): Untrusted[] =>
      asArray(list).flatMap((parameter: Untrusted): Untrusted[] => {
        const value: Untrusted | undefined = this.refs.resolve(parameter, where);
        return value === undefined ? [] : [value];
      });
    const own: readonly Untrusted[] = resolved(prop(operation, 'parameters'));
    const key: (parameter: Untrusted) => string = (parameter: Untrusted): string =>
      `${textOf(parameter, 'in') ?? ''}:${textOf(parameter, 'name') ?? ''}`;
    const owned: ReadonlySet<string> = new Set<string>(own.map(key));
    return [
      ...resolved(prop(item, 'parameters')).filter(
        (parameter: Untrusted): boolean => !owned.has(key(parameter)),
      ),
      ...own,
    ];
  }

  /**
   * Finds the example a parameter gives: its own, its first named example's, or its schema's
   * example, default or first allowed value. Never a made-up value: a parameter with no example is
   * left for the user to fill in.
   * @param parameter The parameter.
   * @param where Where it is.
   * @returns Returns the example, or undefined.
   */
  private parameterExample(parameter: Untrusted, where: readonly string[]): Untrusted | undefined {
    const direct: Untrusted | undefined =
      prop(parameter, 'example') ?? prop(parameter, 'x-example');
    if (direct !== undefined) {
      return direct;
    }
    const named: Untrusted | undefined = this.firstExample(prop(parameter, 'examples'), where);
    if (named !== undefined) {
      return named;
    }
    const schema: Untrusted | undefined = this.swagger
      ? parameter
      : this.refs.resolve(prop(parameter, 'schema'), where);
    return (
      prop(schema, 'example') ??
      asArray(prop(schema, 'examples'))[0] ??
      prop(schema, 'default') ??
      asArray(prop(schema, 'enum'))[0]
    );
  }

  /**
   * Finds the value of the first of a set of named examples.
   * @param examples The `examples` map.
   * @param where Where it is.
   * @returns Returns the value, or undefined.
   */
  private firstExample(
    examples: Untrusted | undefined,
    where: readonly string[],
  ): Untrusted | undefined {
    const first: string | undefined = keysOf(examples)[0];
    if (first === undefined) {
      return undefined;
    }
    const example: Untrusted | undefined = this.refs.resolve(prop(examples, first), where);
    const external: string | undefined = textOf(example, 'externalValue');
    if (external !== undefined && prop(example, 'value') === undefined) {
      this.builder.note('reference', where, external);
      return undefined;
    }
    return prop(example, 'value');
  }

  /**
   * Reads an OpenAPI 3 request body: the content type a request is most likely sent with, and its
   * example.
   * @param requestBody The `requestBody`.
   * @param headers The request's headers; a content type the body's kind doesn't set by itself is
   * added to them.
   * @param where Where it is.
   * @returns Returns the body.
   */
  private openApiBody(
    requestBody: Untrusted | undefined,
    headers: HttpField[],
    where: readonly string[],
  ): HttpBody {
    const body: Untrusted | undefined = this.refs.resolve(requestBody, where);
    const content: Untrusted | undefined = prop(body, 'content');
    const types: readonly string[] = keysOf(content);
    if (types.length === 0) {
      return NO_BODY;
    }
    const type: string = pickMediaType(types);
    const media: Untrusted | undefined = prop(content, type);
    const example: Untrusted | undefined =
      prop(media, 'example') ??
      this.firstExample(prop(media, 'examples'), where) ??
      this.sample(prop(media, 'schema'), where);
    return this.body(
      type,
      example,
      this.refs.resolve(prop(media, 'schema'), where),
      headers,
      where,
    );
  }

  /**
   * Reads a Swagger 2.0 body: an `in: body` parameter's schema, or the `in: formData` parameters.
   * @param operation The operation.
   * @param parameters Its parameters.
   * @param headers The request's headers, as for {@link openApiBody}.
   * @param where Where it is.
   * @returns Returns the body.
   */
  private swaggerBody(
    operation: Untrusted,
    parameters: readonly Untrusted[],
    headers: HttpField[],
    where: readonly string[],
  ): HttpBody {
    const consumes: readonly string[] = asArray(
      prop(operation, 'consumes') ?? prop(this.root, 'consumes'),
    ).flatMap((type: Untrusted): string[] => {
      const text: string | undefined = asText(type);
      return text === undefined ? [] : [text];
    });
    const bodyParameter: Untrusted | undefined = parameters.find(
      (parameter: Untrusted): boolean => textOf(parameter, 'in') === 'body',
    );
    if (bodyParameter !== undefined) {
      const type: string = consumes.length === 0 ? 'application/json' : pickMediaType(consumes);
      const schema: Untrusted | undefined = prop(bodyParameter, 'schema');
      return this.body(
        type,
        this.sample(schema, where),
        this.refs.resolve(schema, where),
        headers,
        where,
      );
    }
    const form: readonly Untrusted[] = parameters.filter(
      (parameter: Untrusted): boolean => textOf(parameter, 'in') === 'formData',
    );
    if (form.length === 0) {
      return NO_BODY;
    }
    const multipart: boolean =
      consumes.includes('multipart/form-data') ||
      form.some((parameter: Untrusted): boolean => textOf(parameter, 'type') === 'file');
    const fields: HttpField[] = form.flatMap((parameter: Untrusted): HttpField[] => {
      const name: string = textOf(parameter, 'name') ?? '';
      if (textOf(parameter, 'type') === 'file') {
        this.builder.note('file', where, name);
        return [];
      }
      return [
        field(
          name,
          valueText(this.parameterExample(parameter, where) ?? ''),
          prop(parameter, 'required') === true,
        ),
      ];
    });
    return { kind: multipart ? 'form' : 'urlencoded', text: '', fields };
  }

  /**
   * Writes an example as a body of a content type.
   * @param type The content type.
   * @param example The example, or undefined.
   * @param schema The body's schema, which says which form fields are files.
   * @param headers The request's headers, as for {@link openApiBody}.
   * @param where Where it is.
   * @returns Returns the body.
   */
  private body(
    type: string,
    example: Untrusted | undefined,
    schema: Untrusted | undefined,
    headers: HttpField[],
    where: readonly string[],
  ): HttpBody {
    const lower: string = type.toLowerCase();
    if (lower === 'application/x-www-form-urlencoded' || lower === 'multipart/form-data') {
      const properties: Untrusted | undefined = prop(schema, 'properties');
      const fields: HttpField[] = keysOf(example).flatMap((key: string): HttpField[] => {
        const property: Untrusted | undefined = this.refs.resolve(prop(properties, key), where);
        if (
          textOf(property, 'format') === 'binary' ||
          prop(property, 'contentMediaType') !== undefined
        ) {
          this.builder.note('file', where, key);
          return [];
        }
        return [field(key, valueText(prop(example, key)))];
      });
      return { kind: lower === 'multipart/form-data' ? 'form' : 'urlencoded', text: '', fields };
    }
    if (!lower.includes('json') && !lower.includes('xml') && !lower.startsWith('text/')) {
      this.builder.note('body', where, type);
      return NO_BODY;
    }
    const kind: HttpBody['kind'] = rawKindOf(lower);
    if (needsTypeHeader(kind, type)) {
      headers.push(field('Content-Type', type));
    }
    const text: string =
      example === undefined || example === null
        ? ''
        : typeof example === 'string'
          ? example
          : kind === 'json'
            ? this.jsonOf(example)
            : '';
    return { kind, text, fields: [] };
  }

  /**
   * Writes an example as indented JSON, once per example: one example named by many operations is
   * written once rather than once for each, and the builder's limits decide what of it is kept.
   * @param example The example.
   * @returns Returns the JSON.
   */
  private jsonOf(example: Untrusted): string {
    if (example === null || typeof example !== 'object') {
      return JSON.stringify(example, null, 2);
    }
    const known: string | undefined = this.written.get(example);
    if (known !== undefined) {
      return known;
    }
    const text: string = JSON.stringify(example, null, 2);
    this.written.set(example, text);
    return text;
  }

  /**
   * Makes an example from a schema: its own example, default or first allowed value where it has
   * one, and otherwise a value of its type, an object's properties filled in turn.
   * @param schema The schema.
   * @param where Where it is.
   * @returns Returns the example, or undefined when there is no schema.
   */
  private sample(schema: Untrusted | undefined, where: readonly string[]): Untrusted | undefined {
    if (schema === undefined) {
      return undefined;
    }
    this.sampleBudget = MAX_SAMPLE_NODES;
    return this.sampleOf(schema, where, 0, new Set<Untrusted>());
  }

  /**
   * Makes one value of an example, for {@link sample}.
   * @param value The schema.
   * @param where Where it is.
   * @param depth How deep the value sits.
   * @param open The schemas being made further up, so one that contains itself stops.
   * @returns Returns the value.
   */
  private sampleOf(
    value: Untrusted | undefined,
    where: readonly string[],
    depth: number,
    open: Set<Untrusted>,
  ): Untrusted {
    this.sampleBudget -= 1;
    const schema: Untrusted | undefined = this.refs.resolve(value, where);
    if (
      schema === undefined ||
      depth > MAX_SAMPLE_DEPTH ||
      this.sampleBudget < 0 ||
      open.has(schema)
    ) {
      return null;
    }
    const given: Untrusted | undefined =
      prop(schema, 'example') ??
      asArray(prop(schema, 'examples'))[0] ??
      prop(schema, 'default') ??
      prop(schema, 'const') ??
      asArray(prop(schema, 'enum'))[0];
    if (given !== undefined) {
      return given;
    }
    open.add(schema);
    try {
      const all: readonly Untrusted[] = asArray(prop(schema, 'allOf'));
      if (all.length > 0) {
        const merged: Record<string, Untrusted> = {};
        for (const part of all) {
          const sampled: Untrusted = this.sampleOf(part, where, depth + 1, open);
          if (asObject(sampled) !== undefined) {
            Object.assign(merged, sampled);
          }
        }
        return merged;
      }
      const choice: Untrusted | undefined =
        asArray(prop(schema, 'oneOf'))[0] ?? asArray(prop(schema, 'anyOf'))[0];
      if (choice !== undefined) {
        return this.sampleOf(choice, where, depth + 1, open);
      }
      const declared: Untrusted | undefined = prop(schema, 'type');
      const type: string | undefined = Array.isArray(declared)
        ? declared
            .map((one: Untrusted): string => asText(one) ?? '')
            .find((one: string): boolean => one !== 'null')
        : (asText(declared) ??
          (prop(schema, 'properties') !== undefined
            ? 'object'
            : prop(schema, 'items') !== undefined
              ? 'array'
              : undefined));
      switch (type) {
        case 'object': {
          const properties: Untrusted | undefined = prop(schema, 'properties');
          const out: Record<string, Untrusted> = {};
          for (const key of keysOf(properties).slice(0, MAX_SAMPLE_PROPERTIES)) {
            const property: Untrusted | undefined = prop(properties, key);
            if (prop(this.refs.resolve(property, where), 'readOnly') !== true) {
              out[key] = this.sampleOf(property, where, depth + 1, open);
            }
          }
          return out;
        }
        case 'array': {
          // An item that leads back to a schema being made is left out rather than written null.
          const item: Untrusted = this.sampleOf(prop(schema, 'items'), where, depth + 1, open);
          return item === null ? [] : [item];
        }
        case 'string':
          return sampleString(textOf(schema, 'format'));
        case 'integer':
        case 'number':
          return typeof prop(schema, 'minimum') === 'number'
            ? (prop(schema, 'minimum') as number)
            : 0;
        case 'boolean':
          return true;
        default:
          return null;
      }
    } finally {
      open.delete(schema);
    }
  }

  /**
   * Works out an operation's auth from the first security requirement that applies to it.
   * @param operation The operation.
   * @param where Where it is.
   * @returns Returns the auth.
   */
  private auth(operation: Untrusted, where: readonly string[]): HttpAuth {
    const requirements: readonly Untrusted[] = asArray(
      prop(operation, 'security') ?? prop(this.root, 'security'),
    );
    const name: string | undefined = keysOf(requirements[0])[0];
    if (name === undefined) {
      return { kind: 'none' };
    }
    const known: HttpAuth | undefined = this.schemes.get(name);
    if (known !== undefined) {
      return known;
    }
    const definitions: Untrusted | undefined = this.swagger
      ? prop(this.root, 'securityDefinitions')
      : prop(prop(this.root, 'components'), 'securitySchemes');
    const scheme: Untrusted | undefined = this.refs.resolve(prop(definitions, name), where);
    const auth: HttpAuth = this.schemeAuth(name, scheme);
    this.schemes.set(name, auth);
    return auth;
  }

  /**
   * Turns a security scheme into an auth whose secret is in a variable.
   * @param name The scheme's name.
   * @param scheme The scheme.
   * @returns Returns the auth.
   */
  private schemeAuth(name: string, scheme: Untrusted | undefined): HttpAuth {
    const variable: string = name.replace(/[^\w.-]/g, '_');
    const where: readonly string[] = [this.title];
    const type: string = textOf(scheme, 'type') ?? '';
    const httpScheme: string = (textOf(scheme, 'scheme') ?? '').toLowerCase();
    if (
      (type === 'http' && httpScheme === 'bearer') ||
      type === 'oauth2' ||
      type === 'openIdConnect'
    ) {
      if (type !== 'http') {
        this.builder.note('oauth', where, variable);
      }
      this.secretVariables.add(variable);
      return { kind: 'bearer', token: `{{${variable}}}` };
    }
    if ((type === 'http' && httpScheme === 'basic') || type === 'basic') {
      this.secretVariables.add('username');
      this.secretVariables.add('password');
      return { kind: 'basic', username: '{{username}}', password: '{{password}}' };
    }
    if (type === 'apiKey') {
      const at: string = textOf(scheme, 'in') ?? 'header';
      const key: string = textOf(scheme, 'name') ?? name;
      if (at === 'cookie') {
        this.builder.note('cookie', where, key);
        return { kind: 'none' };
      }
      this.secretVariables.add(variable);
      return {
        kind: 'api-key',
        key,
        value: `{{${variable}}}`,
        in: at === 'query' ? 'query' : 'header',
      };
    }
    this.builder.note('auth', where, type === 'http' ? `http ${httpScheme}` : type || name);
    return { kind: 'none' };
  }
}

/**
 * Picks the content type a request is most likely sent with: JSON first, then a form, then XML,
 * then text, then whatever is first.
 * @param types The content types offered.
 * @returns Returns one of them.
 */
function pickMediaType(types: readonly string[]): string {
  const find: (test: (type: string) => boolean) => string | undefined = (
    test: (type: string) => boolean,
  ): string | undefined => types.find((type: string): boolean => test(type.toLowerCase()));
  return (
    find((type: string): boolean => type === 'application/json') ??
    find((type: string): boolean => type.includes('json')) ??
    find((type: string): boolean => type === 'application/x-www-form-urlencoded') ??
    find((type: string): boolean => type === 'multipart/form-data') ??
    find((type: string): boolean => type.includes('xml')) ??
    find((type: string): boolean => type.startsWith('text/')) ??
    types[0]
  );
}

/**
 * Makes a string example of a format.
 * @param format The schema's format, or undefined.
 * @returns Returns the example.
 */
function sampleString(format: string | undefined): string {
  switch (format) {
    case 'date-time':
      return '2024-01-01T00:00:00Z';
    case 'date':
      return '2024-01-01';
    case 'email':
      return 'user@example.com';
    case 'uuid':
      return '00000000-0000-0000-0000-000000000000';
    case 'uri':
    case 'url':
      return 'https://example.com';
    default:
      return 'string';
  }
}
