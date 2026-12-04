import { GraphqlArgument, GraphqlField, GraphqlSchema, GraphqlType } from './graphql-schema';

/**
 * What a completion offers.
 */
export type GraphqlCompletionKind = 'field' | 'argument' | 'type' | 'keyword';

/**
 * One completion.
 */
export interface GraphqlCompletion {
  /**
   * Gets the text offered, and inserted.
   */
  readonly label: string;

  /**
   * Gets what it is.
   */
  readonly kind: GraphqlCompletionKind;

  /**
   * Gets its type or kind, shown beside it, or an empty string.
   */
  readonly detail: string;

  /**
   * Gets its description, or an empty string.
   */
  readonly documentation: string;
}

/**
 * The words that begin a definition at the top level of a document.
 */
const DEFINITION_KEYWORDS: readonly string[] = ['query', 'mutation', 'subscription', 'fragment'];

/**
 * One significant token of a document: a name, or punctuation.
 */
interface Token {
  /**
   * Gets whether it is a name (or keyword) rather than punctuation.
   */
  readonly name: boolean;

  /**
   * Gets its text.
   */
  readonly text: string;
}

/**
 * Splits a document into its significant tokens, leaving out comments, strings and numbers' digits.
 * @param text The document.
 * @returns Returns the tokens.
 */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let index: number = 0;
  while (index < text.length) {
    const character: string = text[index];
    if (character === '#') {
      const end: number = text.indexOf('\n', index);
      index = end < 0 ? text.length : end + 1;
    } else if (text.startsWith('"""', index)) {
      const end: number = text.indexOf('"""', index + 3);
      index = end < 0 ? text.length : end + 3;
      tokens.push({ name: false, text: 'string' });
    } else if (character === '"') {
      index += 1;
      while (index < text.length && text[index] !== '"' && text[index] !== '\n') {
        index += text[index] === '\\' ? 2 : 1;
      }
      index += 1;
      tokens.push({ name: false, text: 'string' });
    } else if (/[A-Za-z_]/.test(character)) {
      const start: number = index;
      while (index < text.length && /\w/.test(text[index])) {
        index += 1;
      }
      tokens.push({ name: true, text: text.slice(start, index) });
    } else if (text.startsWith('...', index)) {
      tokens.push({ name: false, text: '...' });
      index += 3;
    } else if ('{}():@$=[]!|,'.includes(character)) {
      tokens.push({ name: false, text: character });
      index += 1;
    } else {
      index += 1;
    }
  }
  return tokens;
}

/**
 * Where in a document the caret is, as completion sees it.
 */
interface Place {
  /**
   * Gets the type whose fields a selection here selects, or null outside any selection set or where
   * the type isn't known.
   */
  readonly selecting: string | null;

  /**
   * Gets whether the caret is inside any selection set.
   */
  readonly inSelection: boolean;

  /**
   * Gets the field whose arguments are being written, or null when none are.
   */
  readonly argumentsOf: GraphqlField | null;

  /**
   * Gets whether the caret is inside parentheses.
   */
  readonly inParentheses: boolean;

  /**
   * Gets the last token before the caret, or undefined at the start.
   */
  readonly previous: Token | undefined;
}

/**
 * Finds a field of a type.
 * @param schema The schema.
 * @param typeName The type's name, or null.
 * @param fieldName The field's name.
 * @returns Returns the field, or undefined when either is unknown.
 */
function fieldOf(
  schema: GraphqlSchema,
  typeName: string | null,
  fieldName: string,
): GraphqlField | undefined {
  return typeName === null
    ? undefined
    : schema.types
        .get(typeName)
        ?.fields.find((field: GraphqlField): boolean => field.name === fieldName);
}

/**
 * Works out where the caret is by reading the document up to it: which selection set it is in, of
 * what type, and whether it is among a field's arguments.
 * @param schema The schema.
 * @param tokens The tokens before the caret.
 * @returns Returns the place.
 */
function placeOf(schema: GraphqlSchema, tokens: readonly Token[]): Place {
  // The type each open selection set selects from, innermost last.
  const stack: (string | null)[] = [];
  // The type the next `{` opens a selection of.
  let next: string | null = null;
  // The field last named in the innermost selection set, whose arguments a `(` opens.
  let lastField: GraphqlField | null = null;
  let argumentsOf: GraphqlField | null = null;
  let parentheses: number = 0;
  let afterOn: boolean = false;
  let afterSpread: boolean = false;
  // A name after `@` is a directive's, not a field's.
  let afterAt: boolean = false;
  for (const [index, token] of tokens.entries()) {
    const inSelection: boolean = stack.length > 0;
    if (parentheses > 0) {
      if (token.text === '(') {
        parentheses += 1;
      } else if (token.text === ')') {
        parentheses -= 1;
        if (parentheses === 0) {
          argumentsOf = null;
        }
      }
      continue;
    }
    if (token.name) {
      if (afterAt) {
        afterAt = false;
      } else if (afterOn) {
        next = token.text;
        afterOn = false;
      } else if (afterSpread) {
        // `... on Type` or `...FragmentName`.
        afterSpread = false;
        if (token.text === 'on') {
          afterOn = true;
        }
      } else if (!inSelection) {
        if (token.text === 'query' || token.text === 'mutation' || token.text === 'subscription') {
          next =
            token.text === 'query'
              ? schema.queryType
              : token.text === 'mutation'
                ? schema.mutationType
                : schema.subscriptionType;
        } else if (token.text === 'on') {
          afterOn = true;
        }
      } else if (tokens[index + 1]?.text !== ':') {
        // A field, not an alias for one.
        lastField = fieldOf(schema, stack[stack.length - 1], token.text) ?? null;
        next = lastField?.namedType ?? null;
      }
      continue;
    }
    switch (token.text) {
      case '{':
        stack.push(stack.length === 0 && next === null ? schema.queryType : next);
        next = null;
        lastField = null;
        break;
      case '}':
        stack.pop();
        next = null;
        lastField = null;
        break;
      case '(':
        parentheses = 1;
        // A directive's arguments follow its name; they aren't the field's.
        argumentsOf = inSelection && tokens[index - 2]?.text !== '@' ? lastField : null;
        break;
      case '@':
        afterAt = true;
        break;
      case '...':
        afterSpread = true;
        break;
      default:
        break;
    }
  }
  return {
    selecting: stack.length > 0 ? stack[stack.length - 1] : null,
    inSelection: stack.length > 0,
    argumentsOf,
    inParentheses: parentheses > 0,
    previous: tokens[tokens.length - 1],
  };
}

/**
 * Offers the types a fragment can be on: objects, interfaces and unions.
 * @param schema The schema.
 * @returns Returns the completions.
 */
function typeConditions(schema: GraphqlSchema): GraphqlCompletion[] {
  return [...schema.types.values()]
    .filter((type: GraphqlType): boolean => ['OBJECT', 'INTERFACE', 'UNION'].includes(type.kind))
    .map((type: GraphqlType): GraphqlCompletion => ({
      label: type.name,
      kind: 'type',
      detail: type.kind.toLowerCase(),
      documentation: type.description,
    }));
}

/**
 * Works out what to offer at a point in a GraphQL document, from a schema: a selection set's fields
 * (and `__typename`), a field's arguments, the types a fragment can be on, or the words a definition
 * starts with. It reads the document as far as the caret and no further, so a half-written query
 * still completes.
 * @param schema The schema.
 * @param text The document.
 * @param offset Where the caret is, as a character offset.
 * @returns Returns the completions, in the schema's order.
 */
export function graphqlCompletions(
  schema: GraphqlSchema,
  text: string,
  offset: number,
): readonly GraphqlCompletion[] {
  // The word being typed isn't context: what comes before it is.
  let start: number = offset;
  while (start > 0 && /\w/.test(text[start - 1])) {
    start -= 1;
  }
  const place: Place = placeOf(schema, tokenize(text.slice(0, start)));
  if (place.inParentheses) {
    if (place.argumentsOf === null || place.previous?.text === ':') {
      return [];
    }
    return place.argumentsOf.args.map((arg: GraphqlArgument): GraphqlCompletion => ({
      label: arg.name,
      kind: 'argument',
      detail: arg.type,
      documentation: arg.description,
    }));
  }
  if (place.previous?.text === 'on') {
    return typeConditions(schema);
  }
  if (!place.inSelection) {
    return place.previous === undefined || place.previous.text === '}'
      ? DEFINITION_KEYWORDS.map((word: string): GraphqlCompletion => ({
          label: word,
          kind: 'keyword',
          detail: '',
          documentation: '',
        }))
      : [];
  }
  const type: GraphqlType | undefined =
    place.selecting === null ? undefined : schema.types.get(place.selecting);
  return [
    ...(type?.fields ?? []).map((field: GraphqlField): GraphqlCompletion => ({
      label: field.name,
      kind: 'field',
      detail: field.type,
      documentation: field.description,
    })),
    { label: '__typename', kind: 'field', detail: 'String!', documentation: '' },
  ];
}
