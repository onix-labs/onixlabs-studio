import { describe, expect, it } from 'vitest';
import { GraphqlCompletion, graphqlCompletions, tokenize } from './graphql-completion';
import { GraphqlSchema, readIntrospection } from './graphql-schema';
import { INTROSPECTION } from './graphql-schema.testing';

/**
 * The schema the completions are drawn from.
 */
const SCHEMA: GraphqlSchema = readIntrospection(INTROSPECTION)!;

/**
 * Completes at the caret, marked `|` in the document.
 * @param marked The document, with the caret marked.
 * @returns Returns the labels offered.
 */
function at(marked: string): readonly string[] {
  const offset: number = marked.indexOf('|');
  const text: string = marked.replace('|', '');
  return graphqlCompletions(SCHEMA, text, offset).map(
    (completion: GraphqlCompletion): string => completion.label,
  );
}

describe('graphqlCompletions', () => {
  it('offersTheQueryRootsFields_inAnAnonymousOrNamedQuery', () => {
    expect(at('{ |')).toEqual(['user', '__typename']);
    expect(at('query Find($id: ID!) { us|')).toEqual(['user', '__typename']);
  });

  it('offersTheMutationRootsFields_inAMutation', () => {
    expect(at('mutation { |')).toEqual(['rename', '__typename']);
  });

  it('followsAFieldsTypeIntoItsSelection_throughListsAndAliases', () => {
    expect(at('{ user(id: 1) { friends { |')).toEqual(['id', 'friends', '__typename']);
    expect(at('{ me: user(id: 1) { |')).toEqual(['id', 'friends', '__typename']);
  });

  it('offersAFieldsArguments_butNotWhereAValueGoes', () => {
    expect(at('{ user(|')).toEqual(['id']);
    expect(at('{ user(id: |')).toEqual([]);
    expect(at('{ user(id: 1) { friends(|')).toEqual(['first']);
  });

  it('returnsToTheOuterSelection_whenAnInnerOneCloses', () => {
    expect(at('{ user(id: 1) { friends { id } | } }')).toEqual(['id', 'friends', '__typename']);
  });

  it('readsAFragmentsTypeCondition', () => {
    expect(at('fragment F on User { |')).toEqual(['id', 'friends', '__typename']);
    expect(at('{ user(id: 1) { ... on User { |')).toEqual(['id', 'friends', '__typename']);
    expect(at('fragment F on |')).toEqual(['User', 'Query', 'Mutation']);
  });

  it('isntFooledByADirectiveOrAString', () => {
    expect(at('{ user(id: "{ (") @include(if: true) { |')).toEqual(['id', 'friends', '__typename']);
    expect(at('{ user(id: 1) @skip(|')).toEqual([]);
  });

  it('offersTheDefinitionWords_atTheTopLevel', () => {
    expect(at('|')).toEqual(['query', 'mutation', 'subscription', 'fragment']);
    expect(at('{ user(id: 1) { id } }\nmu|')).toEqual([
      'query',
      'mutation',
      'subscription',
      'fragment',
    ]);
  });

  it('carriesEachFieldsTypeAndDescription', () => {
    const [user]: readonly GraphqlCompletion[] = graphqlCompletions(SCHEMA, '{ ', 2);

    expect(user).toEqual({
      label: 'user',
      kind: 'field',
      detail: 'User',
      documentation: 'Finds a user',
    });
  });
});

describe('tokenize', () => {
  it('leavesOutCommentsAndStrings', () => {
    expect(
      tokenize('# note\n{ a(b: """{x}""") }').map((token: { text: string }) => token.text),
    ).toEqual(['{', 'a', '(', 'b', ':', 'string', ')', '}']);
  });
});
