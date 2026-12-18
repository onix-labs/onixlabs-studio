import { describe, expect, it } from 'vitest';
import { elicit, type ElicitationResult, type FieldQuestion } from './elicitation';

/**
 * Builds a form elicitation.
 * @param properties The fields.
 * @param required The required fields.
 * @returns Returns the request's parameters.
 */
function form(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    sessionId: 's',
    mode: 'form',
    message: 'Tell me',
    requestedSchema: { type: 'object', properties, required },
  };
}

/**
 * Answers questions from a list, recording them.
 * @param answers The answers, in order.
 * @returns Returns the asker and the questions it was asked.
 */
function answering(answers: (string | null)[]): {
  ask: (question: FieldQuestion) => Promise<string | null>;
  asked: FieldQuestion[];
} {
  const asked: FieldQuestion[] = [];
  return {
    ask: (question: FieldQuestion): Promise<string | null> => {
      asked.push(question);
      return Promise.resolve(answers.shift() ?? null);
    },
    asked,
  };
}

describe('elicit', () => {
  it('asksEachFieldAndReadsItsAnswerAsItsType', async () => {
    const { ask, asked } = answering(['Ada', '3', 'Yes', 'Large', 'a, c', 'x, y']);
    const result: ElicitationResult = await elicit(
      form({
        name: { type: 'string', title: 'Name', description: 'Your name' },
        count: { type: 'integer' },
        ok: { type: 'boolean' },
        size: {
          type: 'string',
          oneOf: [
            { const: 'l', title: 'Large' },
            { const: 's', title: 'Small' },
          ],
        },
        picks: { type: 'array', items: { type: 'string', enum: ['a', 'b', 'c'] } },
        tags: { type: 'array', items: { type: 'string' } },
      }),
      ask,
    );

    expect(result).toEqual({
      action: 'accept',
      content: { name: 'Ada', count: 3, ok: true, size: 'l', picks: ['a', 'c'], tags: ['x', 'y'] },
    });
    expect(asked[0]).toEqual({
      question: 'Tell me\n\nName: Your name',
      choices: [],
      selection: 'single',
    });
    expect(asked[2].choices).toEqual(['Yes', 'No']);
    expect(asked[3].choices).toEqual(['Large', 'Small']);
    expect(asked[4]).toMatchObject({ choices: ['a', 'b', 'c'], selection: 'multiple' });
  });

  it('cancels_whenTheUserDismissesAQuestion', async () => {
    expect(await elicit(form({ a: { type: 'string' } }), answering([null]).ask)).toEqual({
      action: 'cancel',
    });
  });

  it('declines_whenARequiredFieldIsLeftEmpty_andSkipsAnOptionalOne', async () => {
    expect(await elicit(form({ a: { type: 'string' } }, ['a']), answering(['  ']).ask)).toEqual({
      action: 'decline',
    });
    expect(await elicit(form({ a: { type: 'string' } }), answering(['']).ask)).toEqual({
      action: 'accept',
      content: {},
    });
  });

  it('declines_whenAnAnswerIsNotOneTheFieldCanTake', async () => {
    expect(await elicit(form({ n: { type: 'number' } }), answering(['many']).ask)).toEqual({
      action: 'decline',
    });
    expect(await elicit(form({ n: { type: 'integer' } }), answering(['1.5']).ask)).toEqual({
      action: 'decline',
    });
    expect(await elicit(form({ b: { type: 'boolean' } }), answering(['maybe']).ask)).toEqual({
      action: 'decline',
    });
    expect(
      await elicit(form({ c: { type: 'string', enum: ['x'] } }), answering(['y']).ask),
    ).toEqual({
      action: 'decline',
    });
    expect(
      await elicit(
        form({ p: { type: 'array', items: { anyOf: [{ const: 'x', title: 'X' }] } } }),
        answering(['X, Z']).ask,
      ),
    ).toEqual({ action: 'decline' });
  });

  it('declinesAUrlElicitation', async () => {
    expect(
      await elicit(
        { mode: 'url', url: 'https://example.com', elicitationId: 'e' },
        answering([]).ask,
      ),
    ).toEqual({
      action: 'decline',
    });
  });
});
