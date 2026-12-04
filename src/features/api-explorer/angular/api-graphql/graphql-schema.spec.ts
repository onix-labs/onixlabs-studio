import { describe, expect, it } from 'vitest';
import { INTROSPECTION } from './graphql-schema.testing';
import {
  GraphqlSchema,
  GraphqlType,
  graphqlBody,
  orderedTypes,
  readIntrospection,
  typeText,
} from './graphql-schema';

describe('readIntrospection', () => {
  it('readsTypesFieldsAndArguments_leavingOutTheSchemasOwnTypes', () => {
    const schema: GraphqlSchema = readIntrospection(INTROSPECTION)!;

    expect(schema.queryType).toBe('Query');
    expect(schema.mutationType).toBe('Mutation');
    expect(schema.subscriptionType).toBeNull();
    expect([...schema.types.keys()]).not.toContain('__Type');
    const user: GraphqlType = schema.types.get('User')!;
    expect(user.fields[1]).toEqual({
      name: 'friends',
      type: '[User!]!',
      namedType: 'User',
      args: [{ name: 'first', type: 'Int', description: '' }],
      description: 'Who they know',
    });
    expect(schema.types.get('RenameInput')!.inputFields[0].type).toBe('String');
    expect(schema.types.get('Role')!.enumValues).toEqual(['ADMIN', 'GUEST']);
  });

  it('readsTheDataOrTheSchemaOnItsOwn_andRefusesAnAnswerWithNone', () => {
    const data: unknown = (INTROSPECTION as { data: unknown }).data;

    expect(readIntrospection(data)?.queryType).toBe('Query');
    expect(readIntrospection((data as { __schema: unknown }).__schema)?.queryType).toBe('Query');
    expect(readIntrospection({ errors: [{ message: 'no' }] })).toBeNull();
    expect(readIntrospection('nonsense')).toBeNull();
  });
});

describe('typeText', () => {
  it('writesWrappersAsGraphqlDoes', () => {
    expect(
      typeText({
        kind: 'LIST',
        ofType: { kind: 'NON_NULL', ofType: { kind: 'SCALAR', name: 'Int' } },
      }),
    ).toBe('[Int!]');
    expect(typeText(undefined)).toBe('?');
    // A hostile answer nesting wrappers without end is cut off rather than followed.
    let deep: { kind: string; ofType?: unknown; name?: string } = { kind: 'SCALAR', name: 'Int' };
    for (let index: number = 0; index < 10_000; index += 1) {
      deep = { kind: 'LIST', ofType: deep };
    }
    expect(typeText(deep as never)).toBe('[[[[[[[[[[?]]]]]]]]]]');
  });
});

describe('orderedTypes', () => {
  it('putsTheRootsFirst_thenTheRestByName', () => {
    const schema: GraphqlSchema = readIntrospection(INTROSPECTION)!;

    expect(orderedTypes(schema).map((type: GraphqlType): string => type.name)).toEqual([
      'Query',
      'Mutation',
      'RenameInput',
      'Role',
      'User',
    ]);
  });
});

describe('graphqlBody', () => {
  /**
   * Substitutes `{{name}}` with `Ann "A"`, as an environment would.
   * @param text The text.
   * @returns Returns the substituted text.
   */
  function substitute(text: string): string {
    return text.replace('{{name}}', 'Ann "A"');
  }

  it('sendsTheQueryVariablesAndOperationName_asGraphqlOverHttpExpects', () => {
    const body: string = graphqlBody(
      {
        query: 'query Who { user(name: "{{name}}") { id } }',
        variables: '{ "id": 1 }',
        operationName: 'Who',
      },
      substitute,
    );

    expect(JSON.parse(body)).toEqual({
      query: 'query Who { user(name: "Ann "A"") { id } }',
      variables: { id: 1 },
      operationName: 'Who',
    });
  });

  it('leavesOutEmptyVariablesAndOperationName', () => {
    expect(
      JSON.parse(graphqlBody({ query: '{ a }', variables: ' ', operationName: '' }, substitute)),
    ).toEqual({ query: '{ a }' });
  });

  it('passesVariablesThatArentJsonOnAsWritten_forTheServerToReport', () => {
    expect(
      graphqlBody({ query: '{ a }', variables: '{ oops', operationName: '' }, substitute),
    ).toBe('{"query":"{ a }","variables":{ oops}');
  });
});
