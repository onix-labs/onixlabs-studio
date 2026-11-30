import { isBrowserId, sanitizeBrowserChoice, sanitizeBrowserPath, webAddress } from './browsers';

describe('webAddress', () => {
  it('keepsHttpAndHttpsAddresses_asTheParserWritesThem', () => {
    expect(webAddress('http://localhost:5173')).toBe('http://localhost:5173/');
    expect(webAddress('https://github.com/onix-labs/onixlabs-studio/pull/1')).toBe(
      'https://github.com/onix-labs/onixlabs-studio/pull/1',
    );
  });

  it('refusesOtherSchemesFlagsAndNonText', () => {
    expect(webAddress('mailto:someone@example.com')).toBeUndefined();
    expect(webAddress('file:///etc/passwd')).toBeUndefined();
    expect(webAddress('javascript:alert(1)')).toBeUndefined();
    expect(webAddress('--incognito')).toBeUndefined();
    expect(webAddress('localhost:5173')).toBeUndefined();
    expect(webAddress(42)).toBeUndefined();
    expect(webAddress(undefined)).toBeUndefined();
  });

  it('refusesControlCharactersAndOverlongAddresses', () => {
    expect(webAddress('http://example.com/\nsecond')).toBeUndefined();
    expect(webAddress('http://example.com/\u0000')).toBeUndefined();
    expect(webAddress(`http://example.com/${'a'.repeat(9000)}`)).toBeUndefined();
  });
});

describe('isBrowserId', () => {
  it('acceptsShortLowerCaseIdentifiers', () => {
    expect(isBrowserId('firefox')).toBe(true);
    expect(isBrowserId('firefox-developer')).toBe(true);
    expect(isBrowserId('system')).toBe(true);
  });

  it('refusesAnythingElse', () => {
    expect(isBrowserId('Firefox')).toBe(false);
    expect(isBrowserId('/Applications/Firefox.app')).toBe(false);
    expect(isBrowserId('-a')).toBe(false);
    expect(isBrowserId('')).toBe(false);
    expect(isBrowserId('a'.repeat(41))).toBe(false);
    expect(isBrowserId(undefined)).toBe(false);
  });
});

describe('sanitizeBrowserChoice', () => {
  it('fallsBackToTheSystemDefault', () => {
    expect(sanitizeBrowserChoice('chrome')).toBe('chrome');
    expect(sanitizeBrowserChoice('Chrome; rm -rf')).toBe('system');
    expect(sanitizeBrowserChoice(null)).toBe('system');
  });
});

describe('sanitizeBrowserPath', () => {
  it('keepsAbsolutePaths_onEveryPlatform', () => {
    expect(sanitizeBrowserPath(' /Applications/Firefox.app ')).toBe('/Applications/Firefox.app');
    expect(sanitizeBrowserPath('C:\\Program Files\\Browser\\browser.exe')).toBe(
      'C:\\Program Files\\Browser\\browser.exe',
    );
    expect(sanitizeBrowserPath('\\\\server\\share\\browser.exe')).toBe(
      '\\\\server\\share\\browser.exe',
    );
  });

  it('dropsRelativePathsControlCharactersAndNonText', () => {
    expect(sanitizeBrowserPath('firefox')).toBe('');
    expect(sanitizeBrowserPath('/usr/bin/firefox\n--evil')).toBe('');
    expect(sanitizeBrowserPath(7)).toBe('');
  });
});
