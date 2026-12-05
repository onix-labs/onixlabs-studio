import { describe, expect, it } from 'vitest';
import { spokenLanguageOf } from './spoken-language-of';

describe('spokenLanguageOf', () => {
  it('matches a language whatever its region', () => {
    expect(spokenLanguageOf('de-AT')).toBe('de');
  });

  it('reads Simplified Chinese from its script or a region that writes it', () => {
    expect(spokenLanguageOf('zh-Hans')).toBe('zh-Hans');
    expect(spokenLanguageOf('zh-Hans-HK')).toBe('zh-Hans');
    expect(spokenLanguageOf('zh-CN')).toBe('zh-Hans');
    expect(spokenLanguageOf('zh-SG')).toBe('zh-Hans');
    expect(spokenLanguageOf('zh')).toBe('zh-Hans');
  });

  it('reads Traditional Chinese from its script or a region that writes it', () => {
    expect(spokenLanguageOf('zh-Hant')).toBe('zh-Hant');
    expect(spokenLanguageOf('zh-Hant-CN')).toBe('zh-Hant');
    expect(spokenLanguageOf('zh-Hant-TW')).toBe('zh-Hant');
    expect(spokenLanguageOf('zh-TW')).toBe('zh-Hant');
    expect(spokenLanguageOf('zh-HK')).toBe('zh-Hant');
    expect(spokenLanguageOf('zh-MO')).toBe('zh-Hant');
  });

  it('matches Arabic in any region', () => {
    expect(spokenLanguageOf('ar-MA')).toBe('ar');
  });

  it('matches Japanese', () => {
    expect(spokenLanguageOf('ja-JP')).toBe('ja');
    expect(spokenLanguageOf('ja')).toBe('ja');
  });

  it('matches Hebrew by its legacy code too', () => {
    expect(spokenLanguageOf('he-IL')).toBe('he');
    expect(spokenLanguageOf('iw-IL')).toBe('he');
  });

  it('matches Brazilian Portuguese for Portuguese from any region', () => {
    expect(spokenLanguageOf('pt-BR')).toBe('pt-BR');
    expect(spokenLanguageOf('pt')).toBe('pt-BR');
    expect(spokenLanguageOf('pt-PT')).toBe('pt-BR');
    expect(spokenLanguageOf('pt-AO')).toBe('pt-BR');
  });

  it('matches Korean in any region', () => {
    expect(spokenLanguageOf('ko-KR')).toBe('ko');
    expect(spokenLanguageOf('ko-KP')).toBe('ko');
  });

  it('never matches the test language', () => {
    expect(spokenLanguageOf('pseudo')).toBeUndefined();
  });

  it('matches nothing for a malformed tag', () => {
    expect(spokenLanguageOf('not a tag')).toBeUndefined();
  });
});
