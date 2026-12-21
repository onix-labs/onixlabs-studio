import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MARKDOWN_CONVENTIONS,
  detectMarkdownConventions,
  type MarkdownConventions,
  toLf,
} from './markdown-conventions';

describe('detectMarkdownConventions', () => {
  it('givesTheDefaults_forAFileThatShowsNoConventions', () => {
    expect(detectMarkdownConventions('')).toEqual(DEFAULT_MARKDOWN_CONVENTIONS);
    expect(detectMarkdownConventions('Just a paragraph.\n')).toEqual(DEFAULT_MARKDOWN_CONVENTIONS);
  });

  it('readsTheLineEnding_fromTheFirstLine', () => {
    expect(detectMarkdownConventions('a\r\nb\n').lineEnding).toBe('\r\n');
    expect(detectMarkdownConventions('a\nb\r\n').lineEnding).toBe('\n');
    expect(detectMarkdownConventions('one line').lineEnding).toBe('\n');
  });

  it('readsTheBullet_fromTheFirstList', () => {
    expect(detectMarkdownConventions('- a\n\n* b\n').bullet).toBe('-');
    expect(detectMarkdownConventions('+ a\n').bullet).toBe('+');
    expect(detectMarkdownConventions('* a\n').bullet).toBe('*');
  });

  it('readsTheOrderedDelimiterAndNumbering', () => {
    const repeated: MarkdownConventions = detectMarkdownConventions('1) a\n1) b\n');
    expect(repeated.bulletOrdered).toBe(')');
    expect(repeated.incrementListMarker).toBe(false);
    expect(detectMarkdownConventions('3. a\n4. b\n').incrementListMarker).toBe(true);
    // One item shows no numbering.
    expect(detectMarkdownConventions('1. a\n').incrementListMarker).toBe(true);
  });

  it('readsTheDivider_ignoringFrontMatterFences', () => {
    const dashes: MarkdownConventions = detectMarkdownConventions('---\nt: x\n---\n\n-----\n');
    expect(dashes.rule).toBe('-');
    expect(dashes.ruleRepetition).toBe(5);
    expect(dashes.ruleSpaces).toBe(false);
    const spaced: MarkdownConventions = detectMarkdownConventions('a\n\n* * *\n');
    expect(spaced.rule).toBe('*');
    expect(spaced.ruleRepetition).toBe(3);
    expect(spaced.ruleSpaces).toBe(true);
    // The front matter's own fences are no divider.
    expect(detectMarkdownConventions('---\nt: x\n---\n\nBody\n').rule).toBe('*');
  });

  it('readsTheFence_skippingIndentedCode', () => {
    expect(detectMarkdownConventions('    indented\n\n~~~\nx\n~~~\n').fence).toBe('~');
    expect(detectMarkdownConventions('```\nx\n```\n').fence).toBe('`');
  });

  it('readsHeadingStyles', () => {
    const setext: MarkdownConventions = detectMarkdownConventions(
      'Title\n=====\n\n### Three ###\n',
    );
    expect(setext.setext).toBe(true);
    expect(setext.closeAtx).toBe(true);
    // A level-three heading cannot be underlined, so says nothing about it.
    expect(detectMarkdownConventions('### Three\n\nTitle\n---\n').setext).toBe(true);
    expect(detectMarkdownConventions('# C#\n').closeAtx).toBe(false);
  });

  it('readsTheEmphasisMarkers', () => {
    const underscores: MarkdownConventions = detectMarkdownConventions('_a_ and __b__\n');
    expect(underscores.emphasis).toBe('_');
    expect(underscores.strong).toBe('_');
  });

  it('readsTheBlankLinesAfterFrontMatter', () => {
    expect(detectMarkdownConventions('---\nt: x\n---\n# H\n').frontMatterGap).toBe(0);
    expect(detectMarkdownConventions('---\nt: x\n---\n\n\n# H\n').frontMatterGap).toBe(2);
  });

  it('readsACrlfFile_asItReadsTheSameFileInLf', () => {
    const lf: string = '---\nt: x\n---\n\n- a\n\n___\n';
    expect({ ...detectMarkdownConventions(lf.replace(/\n/g, '\r\n')), lineEnding: '\n' }).toEqual(
      detectMarkdownConventions(lf),
    );
  });
});

describe('toLf', () => {
  it('convertsCrlfAndLoneCarriageReturns', () => {
    expect(toLf('a\r\nb\rc\n')).toBe('a\nb\nc\n');
  });
});
