import type * as MonacoApi from 'monaco-editor';
import {
  type MonarchToken,
  monarchTokenize,
  monarchTokenOf,
} from '@shared/angular/testing/monarch-tokenize';
import { LESS_LANGUAGE_ID, lessGrammar, registerLessLanguage } from './monaco-less-language';

describe('Less grammar', (): void => {
  it('should read variables, mixins, guards and an escaped class name', (): void => {
    const tokens: MonarchToken[] = monarchTokenize(
      lessGrammar(),
      '@primary: #336699;',
      '.mixin(@a) when (iscolor(@a)) { color: @a; }',
      '.\\31 0 { .mixin(@primary); }',
    );

    expect(monarchTokenOf(tokens, '@primary')).toBe('variable');
    expect(monarchTokenOf(tokens, '#336699')).toBe('attribute.value.hex');
    expect(monarchTokenOf(tokens, '.mixin')).toBe('tag.class');
    expect(monarchTokenOf(tokens, 'when')).toBe('keyword');
    expect(monarchTokenOf(tokens, 'iscolor')).toBe('keyword');
    expect(monarchTokenOf(tokens, '.\\31 0')).toBe('tag.class');
  });
});

describe('registerLessLanguage', (): void => {
  it('should replace the Less tokens provider', (): void => {
    const calls: [string, unknown][] = [];
    const monaco: typeof MonacoApi = {
      languages: {
        setMonarchTokensProvider: (id: string, grammar: unknown): void => {
          calls.push([id, grammar]);
        },
      },
    } as unknown as typeof MonacoApi;

    registerLessLanguage(monaco);

    expect(calls).toEqual([[LESS_LANGUAGE_ID, lessGrammar()]]);
  });

  it('should rebuild the grammar for a child window', (): void => {
    let registered: MonacoApi.languages.IMonarchLanguage | undefined;
    const monaco: typeof MonacoApi = {
      languages: {
        setMonarchTokensProvider: (
          _id: string,
          grammar: MonacoApi.languages.IMonarchLanguage,
        ): void => {
          registered = grammar;
        },
      },
    } as unknown as typeof MonacoApi;

    registerLessLanguage(monaco, window);

    expect(registered).not.toBe(lessGrammar());
    expect(registered?.tokenPostfix).toBe('.less');
  });

  it('should do nothing before Monaco has loaded', (): void => {
    expect((): void => registerLessLanguage(undefined)).not.toThrow();
  });
});
