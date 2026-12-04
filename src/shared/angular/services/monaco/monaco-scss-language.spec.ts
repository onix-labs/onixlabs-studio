import type * as MonacoApi from 'monaco-editor';
import {
  compileMonarchState,
  type MonarchToken as Token,
  monarchTokenize,
  monarchTokenOf,
} from '@shared/angular/testing/monarch-tokenize';
import { registerScssLanguage, SCSS_LANGUAGE_ID, scssGrammar } from './monaco-scss-language';

/**
 * Tokenizes lines against the SCSS grammar.
 * @param lines The source lines.
 * @returns Returns the tokens, across every line.
 */
function tokenize(...lines: string[]): Token[] {
  return monarchTokenize(scssGrammar(), ...lines);
}

/**
 * Gets the token name the first token with the given text was given.
 * @param tokens The tokens.
 * @param text The token text.
 * @returns Returns the token name, or undefined when no token has that text.
 */
function tokenOf(tokens: readonly Token[], text: string): string | undefined {
  return monarchTokenOf(tokens, text);
}

describe('SCSS grammar', (): void => {
  it('should compile every rule and name only states it defines', (): void => {
    const grammar: MonacoApi.languages.IMonarchLanguage = scssGrammar();
    for (const state of Object.keys(grammar.tokenizer)) {
      for (const rule of compileMonarchState(grammar, state)) {
        for (const target of [rule.next, rule.switchTo]) {
          if (target !== undefined && target !== '@pop') {
            expect(Object.keys(grammar.tokenizer)).toContain(target.slice(1));
          }
        }
      }
    }
  });

  it('should read @forward as one keyword, not @for followed by a selector', (): void => {
    const tokens: Token[] = tokenize('@forward "src/list" hide list-reset, $horizontal-list-gap;');

    expect(tokens[0]).toEqual({ text: '@forward', token: 'keyword' });
    expect(tokenOf(tokens, 'hide')).toBe('keyword');
    expect(tokenOf(tokens, 'list-reset')).toBe('attribute.value');
    expect(tokenOf(tokens, '$horizontal-list-gap')).toBe('variable.ref');
    expect(tokenOf(tokens, 'ward')).toBeUndefined();
  });

  it('should not read a member that starts with a clause keyword as the keyword', (): void => {
    const tokens: Token[] = tokenize('@forward "buttons" show show-button;');

    expect(tokenOf(tokens, 'show')).toBe('keyword');
    expect(tokenOf(tokens, 'show-button')).toBe('attribute.value');
  });

  it('should still read @for as a control statement', (): void => {
    const tokens: Token[] = tokenize(
      '@for $i from 1 through 3 {',
      '  .item-#{$i} { width: 2em; }',
      '}',
    );

    expect(tokens[0]).toEqual({ text: '@for', token: 'keyword.flow' });
    expect(tokenOf(tokens, 'from')).toBe('keyword.flow');
    expect(tokenOf(tokens, 'through')).toBe('keyword.flow');
    expect(tokenOf(tokens, 'width:')).toBe('attribute.name');
  });

  it('should read @use with a namespace, and namespaced members', (): void => {
    const tokens: Token[] = tokenize(
      '@use "sass:math" as m;',
      '.a { width: m.div(10px, 2); height: m.$pi; }',
    );

    expect(tokens[0]).toEqual({ text: '@use', token: 'keyword' });
    expect(tokenOf(tokens, 'as')).toBe('keyword');
    expect(tokenOf(tokens, '.a')).toBe('tag');
    expect(tokenOf(tokens, 'm.div(')).toBe('meta');
    expect(tokenOf(tokens, 'm.$pi')).toBe('variable.ref');
  });

  it('should read the configuration of @use ... with', (): void => {
    const tokens: Token[] = tokenize('@use "config" with ($primary: blue, $gap: 4px);', '.b {}');

    expect(tokenOf(tokens, 'with')).toBe('keyword');
    expect(tokenOf(tokens, '$primary:')).toBe('variable.decl');
    expect(tokenOf(tokens, '.b')).toBe('tag');
  });

  it('should read @error and @return inside a function', (): void => {
    const tokens: Token[] = tokenize(
      '@function double($x) {',
      '  @if $x == null { @error "Expected a number."; }',
      '  @return $x * 2;',
      '}',
      '.c {}',
    );

    expect(tokenOf(tokens, '@if')).toBe('keyword.flow');
    expect(tokenOf(tokens, '@error')).toBe('keyword');
    expect(tokenOf(tokens, '@return')).toBe('keyword');
    expect(tokenOf(tokens, '.c')).toBe('tag');
  });

  it('should read a namespaced @include with a using clause', (): void => {
    const tokens: Token[] = tokenize('.d { @include mixins.card using ($theme) { color: red; } }');

    expect(tokenOf(tokens, '@include')).toBe('keyword');
    expect(tokenOf(tokens, 'mixins.card')).toBe('meta');
    expect(tokenOf(tokens, 'using')).toBe('keyword');
    expect(tokenOf(tokens, 'color:')).toBe('attribute.name');
  });

  it('should read CSS at-rules with a block or a semicolon', (): void => {
    const tokens: Token[] = tokenize(
      '@layer base, components;',
      '@media screen and (min-width: 100px) { .e { color: red; } }',
      '@container card (min-width: 20em) { .f {} }',
      '.g {}',
    );

    expect(tokenOf(tokens, '@layer')).toBe('keyword');
    expect(tokenOf(tokens, '@media')).toBe('keyword');
    expect(tokenOf(tokens, '@container')).toBe('keyword');
    expect(tokenOf(tokens, '.e')).toBe('tag');
    expect(tokenOf(tokens, '.f')).toBe('tag');
    expect(tokenOf(tokens, '.g')).toBe('tag');
  });

  it('should read an at-rule it does not know as a keyword rather than a selector', (): void => {
    const tokens: Token[] = tokenize('@tailwind base;', '.h { @apply font-bold; }');

    expect(tokenOf(tokens, '@tailwind')).toBe('keyword');
    expect(tokenOf(tokens, '@apply')).toBe('keyword');
    expect(tokenOf(tokens, '.h')).toBe('tag');
  });

  it('should read @at-root and the !global flag', (): void => {
    const tokens: Token[] = tokenize('.i { @at-root .j { $k: 1 !global; } }');

    expect(tokenOf(tokens, '@at-root')).toBe('keyword');
    expect(tokenOf(tokens, '!global')).toBe('literal');
  });

  it('should read variables, their declarations and references', (): void => {
    const tokens: Token[] = tokenize(
      '$base-colour: #336699 !default;',
      '.k { color: $base-colour; }',
    );

    expect(tokens[0]).toEqual({ text: '$base-colour:', token: 'variable.decl' });
    expect(tokenOf(tokens, '#336699')).toBe('number.hex');
    expect(tokenOf(tokens, '!default')).toBe('literal');
    expect(tokenOf(tokens, '$base-colour')).toBe('variable.ref');
  });

  it('should read a mixin, its parameters and an include of it', (): void => {
    const tokens: Token[] = tokenize(
      '@mixin card($padding: 2px) { padding: $padding; }',
      '.l { @include card(4px); }',
    );

    expect(tokens[0]).toEqual({ text: '@mixin', token: 'keyword' });
    expect(tokenOf(tokens, 'card(')).toBe('meta');
    expect(tokenOf(tokens, '$padding:')).toBe('variable.decl');
    expect(tokenOf(tokens, 'padding:')).toBe('attribute.name');
    expect(tokenOf(tokens, '@include')).toBe('keyword');
    expect(tokenOf(tokens, '4')).toBe('number');
  });

  it('should read nested selectors, the parent selector and nested properties', (): void => {
    const tokens: Token[] = tokenize(
      '.m { &:hover { color: red; } .n { font: { family: serif; } } }',
    );

    expect(tokenOf(tokens, '.m')).toBe('tag');
    expect(tokenOf(tokens, '&')).toBe('tag');
    expect(tokenOf(tokens, ':hover')).toBe('tag');
    expect(tokenOf(tokens, 'color:')).toBe('attribute.name');
    expect(tokenOf(tokens, 'red')).toBe('attribute.value');
    expect(tokenOf(tokens, '.n')).toBe('tag');
    expect(tokenOf(tokens, 'font:')).toBe('attribute.name');
    expect(tokenOf(tokens, 'family:')).toBe('attribute.name');
  });

  it('should read an escape, and the one space that ends a hex escape, as part of the name', (): void => {
    const tokens: Token[] = tokenize(
      '.\\31 0 { width: 10%; }',
      '.a\\:b { color: red; }',
      '.\\@media { margin: 0; }',
      '.icon-\\a2b3c4d { color: blue; }',
    );

    expect(tokenOf(tokens, '.\\31 0')).toBe('tag');
    expect(tokenOf(tokens, '.a\\:b')).toBe('tag');
    expect(tokenOf(tokens, '.\\@media')).toBe('tag');
    // Six hex digits at most belong to an escape; the seventh is an ordinary name character.
    expect(tokenOf(tokens, '.icon-\\a2b3c4d')).toBe('tag');
    expect(tokenOf(tokens, 'width:')).toBe('attribute.name');
  });

  it.each([
    ['alone', (line: string): string[] => [line]],
    ['in a rule body', (line: string): string[] => ['.a {', line]],
    ['in a value', (line: string): string[] => ['.a { color:', line]],
    ['after @include', (line: string): string[] => ['@include', line]],
    ['as a variable', (line: string): string[] => [`$${line}`]],
  ])(
    'should tokenize a 5,000-character line of escapes %s in seconds, not minutes',
    (_where: string, around: (line: string) => string[]): void => {
      const line: string = '\\aaaaaa'.repeat(715).slice(0, 5000);
      const started: number = performance.now();

      // Each of these once tried every way to split the line's hex digits, taking minutes on a line
      // under a hundred characters long (#1657). The limit is generous so a slow runner cannot fail it.
      tokenize(...around(line));

      expect(performance.now() - started).toBeLessThan(10_000);
    },
  );
});

describe('registerScssLanguage', (): void => {
  it('should replace the SCSS tokens provider', (): void => {
    const setMonarchTokensProvider: ReturnType<typeof vi.fn> = vi.fn();
    const monaco: typeof MonacoApi = {
      languages: { setMonarchTokensProvider },
    } as unknown as typeof MonacoApi;

    registerScssLanguage(monaco);

    expect(setMonarchTokensProvider).toHaveBeenCalledWith(SCSS_LANGUAGE_ID, scssGrammar());
  });

  it('should do nothing before Monaco has loaded', (): void => {
    expect((): void => registerScssLanguage(undefined)).not.toThrow();
  });
});
