import type * as MonacoApi from 'monaco-editor';
import {
  type MonarchToken,
  monarchColouring,
  monarchTokenize,
  monarchTokenOf,
} from '@shared/angular/testing/monarch-tokenize';
import { CSS_LANGUAGE_ID, cssGrammar, registerCssLanguage } from './monaco-css-language';

describe('CSS grammar', (): void => {
  it('should read selectors, declarations, values and an escaped class name', (): void => {
    const tokens: MonarchToken[] = monarchTokenize(
      cssGrammar(),
      '.\\31 0, a:hover { color: red; width: calc(10px + 2em); background: url(a.png); }',
    );

    expect(monarchTokenOf(tokens, '.\\31 0')).toBe('tag');
    expect(monarchTokenOf(tokens, 'a:hover')).toBe('tag');
    expect(monarchTokenOf(tokens, 'color:')).toBe('attribute.name');
    expect(monarchTokenOf(tokens, 'red')).toBe('attribute.value');
    expect(monarchTokenOf(tokens, 'calc(')).toBe('attribute.value');
    expect(monarchTokenOf(tokens, '10')).toBe('attribute.value.number');
    expect(monarchTokenOf(tokens, 'px')).toBe('attribute.value.unit');
    expect(monarchTokenOf(tokens, 'url')).toBe('attribute.value');
    expect(monarchTokenOf(tokens, 'a.png')).toBe('string');
  });

  it('should colour a name in a rule body that is not a declaration as plain text', (): void => {
    expect(monarchColouring(cssGrammar(), 'a { b c: d; }')).toEqual([
      [
        { text: 'a', token: 'tag' },
        { text: ' ', token: '' },
        { text: '{', token: 'delimiter.bracket' },
        { text: ' b ', token: '' },
        { text: 'c:', token: 'attribute.name' },
        { text: ' ', token: '' },
        { text: 'd', token: 'attribute.value' },
        { text: ';', token: 'delimiter' },
        { text: ' ', token: '' },
        { text: '}', token: 'delimiter.bracket' },
      ],
    ]);
  });
});

describe('registerCssLanguage', (): void => {
  it('should replace the CSS tokens provider', (): void => {
    const calls: [string, unknown][] = [];
    const monaco: typeof MonacoApi = {
      languages: {
        setMonarchTokensProvider: (id: string, grammar: unknown): void => {
          calls.push([id, grammar]);
        },
      },
    } as unknown as typeof MonacoApi;

    registerCssLanguage(monaco);

    expect(calls).toEqual([[CSS_LANGUAGE_ID, cssGrammar()]]);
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

    registerCssLanguage(monaco, window);

    expect(registered).not.toBe(cssGrammar());
    expect(registered?.tokenPostfix).toBe('.css');
  });

  it('should do nothing before Monaco has loaded', (): void => {
    expect((): void => registerCssLanguage(undefined)).not.toThrow();
  });
});
