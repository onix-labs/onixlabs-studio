import { ApiGraphql } from '@shared/api/api-client-types';

/**
 * The introspection query a schema is fetched with: the types, their fields and arguments, input
 * fields and enum values, and which types are the roots. Type references are followed seven levels
 * deep, which covers `[[Int!]!]!` and anything a real schema nests.
 */
export const INTROSPECTION_QUERY: string = `query IntrospectionQuery {
  __schema {
    queryType { name }
    mutationType { name }
    subscriptionType { name }
    types {
      kind
      name
      description
      fields(includeDeprecated: true) {
        name
        description
        args { name description type { ...TypeRef } defaultValue }
        type { ...TypeRef }
      }
      inputFields { name description type { ...TypeRef } defaultValue }
      enumValues(includeDeprecated: true) { name description }
    }
  }
}

fragment TypeRef on __Type {
  kind
  name
  ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } } }
}`;

/**
 * An argument of a field, or a field of an input type.
 */
export interface GraphqlArgument {
  /**
   * Gets the argument's name.
   */
  readonly name: string;

  /**
   * Gets its type as GraphQL writes it, such as `[ID!]!`.
   */
  readonly type: string;

  /**
   * Gets its description, or an empty string.
   */
  readonly description: string;
}

/**
 * A field of an object or interface type.
 */
export interface GraphqlField {
  /**
   * Gets the field's name.
   */
  readonly name: string;

  /**
   * Gets its type as GraphQL writes it.
   */
  readonly type: string;

  /**
   * Gets the name of the type under its list and non-null wrappers, which a selection on it selects
   * from.
   */
  readonly namedType: string;

  /**
   * Gets its arguments.
   */
  readonly args: readonly GraphqlArgument[];

  /**
   * Gets its description, or an empty string.
   */
  readonly description: string;
}

/**
 * A type of the schema.
 */
export interface GraphqlType {
  /**
   * Gets the type's name.
   */
  readonly name: string;

  /**
   * Gets its kind: `OBJECT`, `INTERFACE`, `UNION`, `ENUM`, `INPUT_OBJECT` or `SCALAR`.
   */
  readonly kind: string;

  /**
   * Gets its description, or an empty string.
   */
  readonly description: string;

  /**
   * Gets its fields: an object's or interface's, else none.
   */
  readonly fields: readonly GraphqlField[];

  /**
   * Gets an input type's fields, else none.
   */
  readonly inputFields: readonly GraphqlArgument[];

  /**
   * Gets an enum's values, else none.
   */
  readonly enumValues: readonly string[];
}

/**
 * A schema, as much of it as completion and the schema view need.
 */
export interface GraphqlSchema {
  /**
   * Gets the name of the query root type.
   */
  readonly queryType: string | null;

  /**
   * Gets the name of the mutation root type, or null when the schema has none.
   */
  readonly mutationType: string | null;

  /**
   * Gets the name of the subscription root type, or null when the schema has none.
   */
  readonly subscriptionType: string | null;

  /**
   * Gets the types, by name, the schema's own (`__`) ones left out.
   */
  readonly types: ReadonlyMap<string, GraphqlType>;
}

/**
 * A type reference as introspection gives it.
 */
interface TypeRef {
  /**
   * Gets the reference's kind; `NON_NULL` and `LIST` wrap another.
   */
  readonly kind?: unknown;

  /**
   * Gets the named type's name, or null for a wrapper.
   */
  readonly name?: unknown;

  /**
   * Gets the wrapped type, for a wrapper.
   */
  readonly ofType?: TypeRef | null;
}

/**
 * Narrows a value to a record, for reading parsed JSON.
 * @param value The value.
 * @returns Returns the record, or an empty one.
 */
function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * Narrows a value to an array, for reading parsed JSON.
 * @param value The value.
 * @returns Returns the array, or an empty one.
 */
function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Narrows a value to text, for reading parsed JSON.
 * @param value The value.
 * @returns Returns the text, or an empty string.
 */
function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * The most wrappers a type reference is followed through: far more than any real schema nests, and a
 * bound on what a hostile server's answer can make the reading do.
 */
const MAX_TYPE_DEPTH: number = 10;

/**
 * Writes a type reference as GraphQL does: `[User!]!`.
 * @param ref The reference.
 * @param depth How many wrappers have been followed to reach it.
 * @returns Returns the text, or `?` for one that isn't a reference or nests too deep.
 */
export function typeText(ref: TypeRef | null | undefined, depth: number = 0): string {
  if (ref === null || ref === undefined || depth >= MAX_TYPE_DEPTH) {
    return '?';
  }
  if (ref.kind === 'NON_NULL') {
    return `${typeText(ref.ofType, depth + 1)}!`;
  }
  if (ref.kind === 'LIST') {
    return `[${typeText(ref.ofType, depth + 1)}]`;
  }
  return text(ref.name) || '?';
}

/**
 * Finds the named type under a reference's wrappers.
 * @param ref The reference.
 * @returns Returns the name, or an empty string.
 */
function namedTypeOf(ref: TypeRef | null | undefined): string {
  let current: TypeRef | null | undefined = ref;
  for (
    let depth: number = 0;
    current !== null && current !== undefined && depth < MAX_TYPE_DEPTH;
    depth += 1
  ) {
    if (current.kind !== 'NON_NULL' && current.kind !== 'LIST') {
      return text(current.name);
    }
    current = current.ofType;
  }
  return '';
}

/**
 * Reads an argument or input field.
 * @param value The value as introspection gave it.
 * @returns Returns the argument.
 */
function readArgument(value: unknown): GraphqlArgument {
  const raw: Record<string, unknown> = record(value);
  return {
    name: text(raw['name']),
    type: typeText(raw['type'] as TypeRef | undefined),
    description: text(raw['description']),
  };
}

/**
 * Reads a schema from an introspection response: the whole response (`{ data: { __schema } }`), or
 * the data, or the schema itself.
 * @param response The parsed response.
 * @returns Returns the schema, or null when the response holds none.
 */
export function readIntrospection(response: unknown): GraphqlSchema | null {
  const outer: Record<string, unknown> = record(response);
  const data: Record<string, unknown> = record(outer['data'] ?? outer);
  const schema: Record<string, unknown> = record(data['__schema'] ?? data);
  if (!Array.isArray(schema['types'])) {
    return null;
  }
  const types: Map<string, GraphqlType> = new Map<string, GraphqlType>();
  for (const entry of list(schema['types'])) {
    const raw: Record<string, unknown> = record(entry);
    const name: string = text(raw['name']);
    if (name === '' || name.startsWith('__')) {
      continue;
    }
    types.set(name, {
      name,
      kind: text(raw['kind']),
      description: text(raw['description']),
      fields: list(raw['fields']).map((field: unknown): GraphqlField => {
        const fieldRaw: Record<string, unknown> = record(field);
        const ref: TypeRef | undefined = fieldRaw['type'] as TypeRef | undefined;
        return {
          name: text(fieldRaw['name']),
          type: typeText(ref),
          namedType: namedTypeOf(ref),
          args: list(fieldRaw['args']).map(readArgument),
          description: text(fieldRaw['description']),
        };
      }),
      inputFields: list(raw['inputFields']).map(readArgument),
      enumValues: list(raw['enumValues']).map((value: unknown): string =>
        text(record(value)['name']),
      ),
    });
  }
  const root: (key: string) => string | null = (key: string): string | null =>
    text(record(schema[key])['name']) || null;
  return {
    queryType: root('queryType'),
    mutationType: root('mutationType'),
    subscriptionType: root('subscriptionType'),
    types,
  };
}

/**
 * Lists a schema's types in the order the schema view shows them: the roots first (query, mutation,
 * subscription), then the rest by name.
 * @param schema The schema.
 * @returns Returns the types.
 */
export function orderedTypes(schema: GraphqlSchema): readonly GraphqlType[] {
  const roots: readonly string[] = [
    schema.queryType,
    schema.mutationType,
    schema.subscriptionType,
  ].filter((name: string | null): name is string => name !== null);
  const first: readonly GraphqlType[] = roots
    .map((name: string): GraphqlType | undefined => schema.types.get(name))
    .filter((type: GraphqlType | undefined): type is GraphqlType => type !== undefined);
  const rest: readonly GraphqlType[] = [...schema.types.values()]
    .filter((type: GraphqlType): boolean => !roots.includes(type.name))
    .sort((a: GraphqlType, b: GraphqlType): number => a.name.localeCompare(b.name));
  return [...first, ...rest];
}

/**
 * The operation a GraphQL request has before anything is written.
 */
export const EMPTY_OPERATION: ApiGraphql = { query: '', variables: '', operationName: '' };

/**
 * Builds the body a GraphQL request is sent with: the JSON object GraphQL over HTTP expects, its
 * variables spliced in as they were written once substituted, so they keep their formatting and an
 * invalid variables document reaches the server, whose error says what is wrong with it.
 * @param graphql The operation.
 * @param substitute Substitutes `{{variables}}` from the environment.
 * @returns Returns the body text.
 */
export function graphqlBody(graphql: ApiGraphql, substitute: (text: string) => string): string {
  const variables: string = substitute(graphql.variables).trim();
  const operationName: string = substitute(graphql.operationName).trim();
  return [
    `{"query":${JSON.stringify(substitute(graphql.query))}`,
    ...(variables === '' ? [] : [`,"variables":${variables}`]),
    ...(operationName === '' ? [] : [`,"operationName":${JSON.stringify(operationName)}`]),
    '}',
  ].join('');
}
