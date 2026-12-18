// An agent's request for structured input (`elicitation/create`), put to the user one field at a time.
//
// ACP's form elicitation sends a flat JSON Schema: each property a string, a number, a yes-or-no, a
// choice of one or a choice of several. Studio's question card asks one question with suggested
// answers, so each field becomes one question — a choice offers its options, a yes-or-no offers Yes
// and No, and anything else is answered in the user's own words. Dismissing any question cancels the
// whole request, which is what the agent is told.
//
// Only forms are offered at the handshake. A URL elicitation asks the client to send the user to a web
// page, and Studio has no card that does that and reports back, so one is declined if it comes anyway.

import { record, records, text } from './updates';

/**
 * One question a field becomes.
 */
export interface FieldQuestion {
  /**
   * Gets the question, as the user reads it.
   */
  readonly question: string;

  /**
   * Gets the suggested answers, empty for one in the user's own words.
   */
  readonly choices: readonly string[];

  /**
   * Gets how many of the choices may be picked.
   */
  readonly selection: 'single' | 'multiple';
}

/**
 * How Studio's question card is asked a question.
 * @param question The question.
 * @returns Returns the user's answer, or null when they dismissed it.
 */
export type AskQuestion = (question: FieldQuestion) => Promise<string | null>;

/**
 * What the agent is answered with.
 */
export type ElicitationResult =
  | {
      readonly action: 'accept';
      readonly content: Record<string, string | number | boolean | string[]>;
    }
  | { readonly action: 'decline' }
  | { readonly action: 'cancel' };

/**
 * The most fields a form may ask for.
 */
const MAX_FIELDS: number = 20;

/**
 * The most choices one field offers.
 */
const MAX_CHOICES: number = 50;

/**
 * The longest message a question shows.
 */
const MAX_MESSAGE_LENGTH: number = 2000;

/**
 * The longest label, description or choice a question shows.
 */
const MAX_LABEL_LENGTH: number = 200;

/**
 * Cuts text to a length, marking the cut.
 * @param value The text.
 * @param limit The longest it may be.
 * @returns Returns the text, cut when it was longer.
 */
function clamp(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/**
 * The words a yes-or-no field offers.
 */
const YES: string = 'Yes';

/**
 * The words a yes-or-no field offers.
 */
const NO: string = 'No';

/**
 * An option of a choice field: what the user sees, and the value the agent is sent.
 */
interface Option {
  /**
   * Gets what the user sees.
   */
  readonly label: string;

  /**
   * Gets the value the agent is sent.
   */
  readonly value: string;
}

/**
 * Reads the options a choice field offers, from `enum` (untitled) or `oneOf`/`anyOf` (titled).
 * @param schema The field's schema.
 * @returns Returns the options, empty when the field is not a choice.
 */
function optionsOf(schema: Record<string, unknown>): Option[] {
  const plain: unknown = schema['enum'];
  if (Array.isArray(plain)) {
    return plain
      .filter((value: unknown): value is string => typeof value === 'string')
      .map((value: string): Option => ({ label: value, value }));
  }
  const titled: Record<string, unknown>[] = [
    ...records(schema, 'oneOf'),
    ...records(schema, 'anyOf'),
  ];
  return titled
    .map((option: Record<string, unknown>): Option => ({
      label: text(option, 'title', text(option, 'const')),
      value: text(option, 'const'),
    }))
    .filter((option: Option): boolean => option.value.length > 0);
}

/**
 * Finds the option an answer names, by label or by value.
 * @param options The options.
 * @param answer The answer.
 * @returns Returns the option's value, or undefined when the answer names none.
 */
function pick(options: readonly Option[], answer: string): string | undefined {
  const wanted: string = answer.trim();
  return options.find(
    (option: Option): boolean =>
      clamp(option.label, MAX_LABEL_LENGTH) === wanted || option.value === wanted,
  )?.value;
}

/**
 * Asks the user for each field of a form elicitation and builds the agent's answer.
 * @param params The request's parameters.
 * @param ask How a question is put to the user.
 * @returns Returns the answer for the agent.
 */
export async function elicit(
  params: Record<string, unknown>,
  ask: AskQuestion,
  agent: string,
): Promise<ElicitationResult> {
  if (params['mode'] !== 'form') {
    return { action: 'decline' };
  }
  const message: string = clamp(text(params, 'message'), MAX_MESSAGE_LENGTH);
  const schema: Record<string, unknown> = record(params['requestedSchema']);
  const fields: Record<string, unknown> = record(schema['properties']);
  // A form longer than anyone would fill in is not a question for a person; it is declined whole.
  if (Object.keys(fields).length > MAX_FIELDS) {
    return { action: 'decline' };
  }
  const required: readonly unknown[] = Array.isArray(schema['required']) ? schema['required'] : [];
  const content: Record<string, string | number | boolean | string[]> = {};
  for (const [key, value] of Object.entries(fields)) {
    const field: Record<string, unknown> = record(value);
    const type: string = text(field, 'type');
    const label: string = clamp(text(field, 'title', key), MAX_LABEL_LENGTH);
    const description: string = clamp(text(field, 'description'), MAX_LABEL_LENGTH);
    const heading: string = description.length > 0 ? `${label}: ${description}` : label;
    // Said to be the agent's, so its words are not mistaken for Studio's own.
    const question: string = `${agent} asks: ${message.length > 0 ? `${message}\n\n${heading}` : heading}`;
    const options: Option[] =
      type === 'array'
        ? optionsOf(record(field['items']))
        : type === 'string'
          ? optionsOf(field)
          : [];
    const answer: string | null = await ask({
      question,
      choices:
        type === 'boolean'
          ? [YES, NO]
          : options
              .slice(0, MAX_CHOICES)
              .map((option: Option): string => clamp(option.label, MAX_LABEL_LENGTH)),
      selection: type === 'array' ? 'multiple' : 'single',
    });
    if (answer === null) {
      return { action: 'cancel' };
    }
    const trimmed: string = answer.trim();
    if (trimmed.length === 0) {
      if (required.includes(key)) {
        return { action: 'decline' };
      }
      continue;
    }
    const read: string | number | boolean | string[] | undefined = readAnswer(
      type,
      options,
      trimmed,
    );
    if (read === undefined) {
      // An answer the field cannot take, such as a word for a number: the agent is told the user did
      // not give what it asked for rather than handed a value it did not ask for.
      return { action: 'decline' };
    }
    content[key] = read;
  }
  return { action: 'accept', content };
}

/**
 * Reads an answer as the value a field takes.
 * @param type The field's type.
 * @param options The field's options, empty when it is not a choice.
 * @param answer The answer, trimmed.
 * @returns Returns the value, or undefined when the answer is not one the field can take.
 */
function readAnswer(
  type: string,
  options: readonly Option[],
  answer: string,
): string | number | boolean | string[] | undefined {
  switch (type) {
    case 'boolean':
      return answer === YES ? true : answer === NO ? false : undefined;
    case 'number':
    case 'integer': {
      const parsed: number = Number(answer);
      return Number.isFinite(parsed) && (type === 'number' || Number.isInteger(parsed))
        ? parsed
        : undefined;
    }
    case 'array': {
      // Studio answers a choice of several with the picked labels joined by ", ". A list with no
      // options to pick from is the user's own words, separated by commas.
      if (options.length === 0) {
        return answer
          .split(',')
          .map((part: string): string => part.trim())
          .filter((part: string): boolean => part.length > 0);
      }
      const picked: (string | undefined)[] = answer
        .split(', ')
        .map((part: string): string | undefined => pick(options, part));
      return picked.every((value: string | undefined): value is string => value !== undefined)
        ? picked
        : undefined;
    }
    default:
      return options.length > 0 ? pick(options, answer) : answer;
  }
}
