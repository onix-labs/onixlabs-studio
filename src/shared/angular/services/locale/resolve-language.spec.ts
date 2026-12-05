import { describe, expect, it } from 'vitest';
import { resolveLanguage } from './resolve-language';

describe('resolveLanguage', () => {
  it('returns a named language whatever the system prefers', () => {
    expect(resolveLanguage('de', ['fr-FR', 'en-GB'])).toBe('de');
  });

  it('returns the test language only when it is named', () => {
    expect(resolveLanguage('pseudo', ['en-GB'])).toBe('pseudo');
  });

  it('takes the first preferred language Studio speaks, whatever its region', () => {
    expect(resolveLanguage('system', ['sv-SE', 'fr-CA', 'de-DE'])).toBe('fr');
  });

  it('reads tags in any case', () => {
    expect(resolveLanguage('system', ['ES-mx'])).toBe('es');
  });

  it('takes Simplified Chinese from a region that writes it', () => {
    expect(resolveLanguage('system', ['zh-CN', 'en-GB'])).toBe('zh-Hans');
  });

  it('takes Traditional Chinese from a region that writes it', () => {
    expect(resolveLanguage('system', ['zh-TW', 'fr-FR'])).toBe('zh-Hant');
    expect(resolveLanguage('system', ['zh-HK'])).toBe('zh-Hant');
    expect(resolveLanguage('system', ['zh-MO'])).toBe('zh-Hant');
    expect(resolveLanguage('system', ['zh-Hant-TW'])).toBe('zh-Hant');
  });

  it('takes Arabic whatever its region', () => {
    expect(resolveLanguage('system', ['ar-EG'])).toBe('ar');
  });

  it('takes Japanese', () => {
    expect(resolveLanguage('system', ['ja-JP', 'en-GB'])).toBe('ja');
  });

  it('takes Hebrew by its current code or its legacy one', () => {
    expect(resolveLanguage('system', ['he-IL'])).toBe('he');
    expect(resolveLanguage('system', ['iw-IL', 'en-GB'])).toBe('he');
    expect(resolveLanguage('system', ['iw'])).toBe('he');
  });

  it('takes Brazilian Portuguese for Portuguese from any region', () => {
    expect(resolveLanguage('system', ['pt-BR'])).toBe('pt-BR');
    expect(resolveLanguage('system', ['pt', 'en-GB'])).toBe('pt-BR');
    expect(resolveLanguage('system', ['pt-PT', 'en-GB'])).toBe('pt-BR');
    expect(resolveLanguage('system', ['pt-MZ', 'fr-FR'])).toBe('pt-BR');
  });

  it('returns Brazilian Portuguese when it is named', () => {
    expect(resolveLanguage('pt-BR', ['en-GB'])).toBe('pt-BR');
  });

  it('takes Korean whatever its region', () => {
    expect(resolveLanguage('system', ['ko-KR', 'en-GB'])).toBe('ko');
  });

  it('falls back to English when the system prefers none Studio speaks', () => {
    expect(resolveLanguage('system', ['sv-SE', 'tr-TR'])).toBe('en');
  });

  it('falls back to English when the system states no preference', () => {
    expect(resolveLanguage('system', [])).toBe('en');
  });
});
