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
    expect(resolveLanguage('system', ['ja-JP', 'fr-CA', 'de-DE'])).toBe('fr');
  });

  it('reads tags in any case', () => {
    expect(resolveLanguage('system', ['ES-mx'])).toBe('es');
  });

  it('takes Simplified Chinese from a region that writes it', () => {
    expect(resolveLanguage('system', ['zh-CN', 'en-GB'])).toBe('zh-Hans');
  });

  it('passes over Traditional Chinese, which Studio does not speak yet', () => {
    expect(resolveLanguage('system', ['zh-TW', 'zh-HK', 'fr-FR'])).toBe('fr');
  });

  it('takes Arabic whatever its region', () => {
    expect(resolveLanguage('system', ['ar-EG'])).toBe('ar');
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

  it('falls back to English when the system prefers none Studio speaks', () => {
    expect(resolveLanguage('system', ['ja-JP', 'zh-Hant-TW'])).toBe('en');
  });

  it('falls back to English when the system states no preference', () => {
    expect(resolveLanguage('system', [])).toBe('en');
  });
});
