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
      'Goose',
    );

    expect(result).toEqual({
      action: 'accept',
      content: { name: 'Ada', count: 3, ok: true, size: 'l', picks: ['a', 'c'], tags: ['x', 'y'] },
    });
    expect(asked[0]).toEqual({
      question: 'Goose asks: Tell me\n\nName: Your name',
      choices: [],
      selection: 'single',
    });
    expect(asked[2].choices).toEqual(['Yes', 'No']);
    expect(asked[3].choices).toEqual(['Large', 'Small']);
    expect(asked[4]).toMatchObject({ choices: ['a', 'b', 'c'], selection: 'multiple' });
  });

  it('cancels_whenTheUserDismissesAQuestion', async () => {
    expect(await elicit(form({ a: { type: 'string' } }), answering([null]).ask, 'Goose')).toEqual({
      action: 'cancel',
    });
  });

  it('declines_whenARequiredFieldIsLeftEmpty_andSkipsAnOptionalOne', async () => {
    expect(
      await elicit(form({ a: { type: 'string' } }, ['a']), answering(['  ']).ask, 'Goose'),
    ).toEqual({
      action: 'decline',
    });
    expect(await elicit(form({ a: { type: 'string' } }), answering(['']).ask, 'Goose')).toEqual({
      action: 'accept',
      content: {},
    });
  });

  it('declines_whenAnAnswerIsNotOneTheFieldCanTake', async () => {
    expect(await elicit(form({ n: { type: 'number' } }), answering(['many']).ask, 'Goose')).toEqual(
      {
        action: 'decline',
      },
    );
    expect(await elicit(form({ n: { type: 'integer' } }), answering(['1.5']).ask, 'Goose')).toEqual(
      {
        action: 'decline',
      },
    );
    expect(
      await elicit(form({ b: { type: 'boolean' } }), answering(['maybe']).ask, 'Goose'),
    ).toEqual({
      action: 'decline',
    });
    expect(
      await elicit(form({ c: { type: 'string', enum: ['x'] } }), answering(['y']).ask, 'Goose'),
    ).toEqual({
      action: 'decline',
    });
    expect(
      await elicit(
        form({ p: { type: 'array', items: { anyOf: [{ const: 'x', title: 'X' }] } } }),
        answering(['X, Z']).ask,
        'Goose',
      ),
    ).toEqual({ action: 'decline' });
  });

  it('declinesAUrlElicitation', async () => {
    expect(
      await elicit(
        { mode: 'url', url: 'https://example.com', elicitationId: 'e' },
        answering([]).ask,
        'Goose',
      ),
    ).toEqual({
      action: 'decline',
    });
  });

  it('declinesAFormLongerThanAPersonWouldFillIn', async () => {
    const fields: Record<string, unknown> = {};
    for (let index: number = 0; index < 21; index += 1) {
      fields[`f${index}`] = { type: 'string' };
    }
    const { ask, asked } = answering([]);

    expect(await elicit(form(fields), ask, 'Goose')).toEqual({ action: 'decline' });
    expect(asked).toHaveLength(0);
  });

  it('clampsWhatAQuestionShows_andStillReadsAClampedChoice', async () => {
    const long: string = 'x'.repeat(300);
    const { ask, asked } = answering([`${'x'.repeat(200)}…`]);
    const result: ElicitationResult = await elicit(
      {
        ...form({ c: { type: 'string', enum: [long], description: 'd'.repeat(500) } }),
        message: 'm'.repeat(5000),
      },
      ask,
      'Goose',
    );

    expect(asked[0].question.length).toBeLessThan(2500);
    expect(asked[0].choices[0]).toHaveLength(201);
    expect(result).toEqual({ action: 'accept', content: { c: long } });
  });
});
