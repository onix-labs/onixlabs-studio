import { describe, expect, it } from 'vitest';
import type {
  TextFieldCompleter,
  TextFieldCompletions,
} from '@shared/angular/components/forms/text-field/text-field';
import type { ApiResolvedVariable } from '@shared/api/api-variables';
import { originText, useText, variableCompleter } from './api-variable-text';

/**
 * The names a completer is offered.
 */
const NAMES: readonly ApiResolvedVariable[] = [
  { name: 'base_url', value: '', origin: 'environment', label: 'Dev', secret: false },
  { name: 'token', value: '', origin: 'collection', label: 'Shop', secret: true },
  { name: '$guid', value: 'A new random UUID', origin: 'dynamic', label: '', secret: false },
];

describe('api-variable-text', () => {
  const complete: TextFieldCompleter = variableCompleter(
    (): readonly ApiResolvedVariable[] => NAMES,
  );

  it('variableCompleter_afterOpenBraces_offersEveryName_withTheClosingBraces', () => {
    const offered: TextFieldCompletions | null = complete('{{', 2);

    expect(offered?.from).toBe(2);
    expect(offered?.items.map((item: { insert: string }): string => item.insert)).toEqual([
      'base_url}}',
      'token}}',
      '$guid}}',
    ]);
    expect(offered?.items[2].detail).toBe('A new random UUID');
    expect(offered?.items[0].detail).toBe('From the environment Dev');
  });

  it('variableCompleter_filtersByWhatWasTyped_thoseThatStartWithItFirst', () => {
    const offered: TextFieldCompletions | null = complete('https://{{u', 11);

    expect(offered?.items.map((item: { label: string }): string => item.label)).toEqual([
      'base_url',
      '$guid',
    ]);
    expect(complete('{{to', 4)?.items[0].label).toBe('token');
  });

  it('variableCompleter_leavesOutTheBracesWhenTheyAreAlreadyThere', () => {
    expect(complete('{{to}}/x', 4)?.items[0].insert).toBe('token');
  });

  it.each([
    { text: 'no braces', caret: 9 },
    { text: '{{done}} ', caret: 9 },
    { text: '{{?Question', caret: 11 },
    { text: '{{two words', caret: 11 },
  ])('variableCompleter_offersNothing_in "$text"', ({ text, caret }) => {
    expect(complete(text, caret)).toBeNull();
  });

  it('useText_masksASecret_andSaysWhereItCameFrom', () => {
    expect(useText('token', { ...NAMES[1], value: 'abc' }, 'not defined')).toBe(
      'token = •••••• — From the collection Shop',
    );
    expect(useText('missing', undefined, 'not defined')).toBe('missing: not defined');
  });

  it.each([
    { origin: 'runtime', text: 'Set by the agent for this session' },
    { origin: 'request', text: "From this request's variables" },
    { origin: 'folder', text: 'From the folder L' },
    { origin: 'environment', text: 'From the environment L' },
    { origin: 'collection', text: 'From the collection L' },
    { origin: 'global', text: 'From the global variables' },
    { origin: 'dynamic', text: 'Made new each time the request is sent' },
    { origin: 'prompt', text: 'Asked for when the request is sent' },
    { origin: 'dotenv', text: 'From the .env file beside this document' },
  ] as { origin: ApiResolvedVariable['origin']; text: string }[])(
    'originText_$origin',
    ({ origin, text }) => {
      expect(originText({ name: 'x', value: '', origin, label: 'L', secret: false })).toBe(text);
    },
  );
});
