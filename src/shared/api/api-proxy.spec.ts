import { describe, expect, it } from 'vitest';
import type { ApiProxy } from './api-client-types';
import {
  collectionProxyKey,
  collectionRoute,
  collectionRouteKey,
  describeCollectionProxy,
  formatProxyAddress,
  isProxyCredentialKey,
  isSettingsProxy,
  parseProxyAddress,
  proxyCredentialKey,
  proxyCredentialKeyFor,
  sanitizeCollectionProxy,
} from './api-proxy';

describe('parseProxyAddress', () => {
  it('parseProxyAddress_aBareHostAndPort_isAnHttpProxy', () => {
    expect(parseProxyAddress('proxy.test:8080')).toEqual({
      scheme: 'http',
      host: 'proxy.test',
      port: 8080,
    });
  });

  it('parseProxyAddress_readsEachKind_withItsUsualPort', () => {
    expect(parseProxyAddress('https://P.test')).toEqual({
      scheme: 'https',
      host: 'p.test',
      port: 443,
    });
    expect(parseProxyAddress('socks5://p.test')).toEqual({
      scheme: 'socks5',
      host: 'p.test',
      port: 1080,
    });
    expect(parseProxyAddress('SOCKS5H://p.test:9050/')).toEqual({
      scheme: 'socks5h',
      host: 'p.test',
      port: 9050,
    });
    expect(parseProxyAddress('http://[::1]:3128')).toEqual({
      scheme: 'http',
      host: '::1',
      port: 3128,
    });
  });

  it('parseProxyAddress_refusesWhatIsNotOne', () => {
    expect(parseProxyAddress('')).toBeNull();
    expect(parseProxyAddress('ftp://p.test:21')).toBeNull();
    expect(parseProxyAddress('socks4://p.test:1080')).toBeNull();
    expect(parseProxyAddress('http://p.test:8080/path')).toBeNull();
    expect(parseProxyAddress('http://p.test:8080?x=1')).toBeNull();
    expect(parseProxyAddress('p.test:8080\n')).not.toBeNull();
    expect(parseProxyAddress('p.te\u0000st:8080')).toBeNull();
    expect(parseProxyAddress('p test:8080')).toBeNull();
  });

  it('parseProxyAddress_refusesAPasswordOrUsernameInTheAddress', () => {
    expect(parseProxyAddress('http://ann:secret@p.test:8080')).toBeNull();
    expect(parseProxyAddress('socks5://ann@p.test:1080')).toBeNull();
  });
});

describe('proxyCredentialKey', () => {
  it('proxyCredentialKey_namesTheKindHostPortAndUsername', () => {
    expect(proxyCredentialKey({ scheme: 'http', host: 'p.test', port: 80 }, 'ann')).toBe(
      'http://ann@p.test:80',
    );
    expect(proxyCredentialKey({ scheme: 'https', host: '::1', port: 443 }, 'a@b')).toBe(
      'https://a%40b@[::1]:443',
    );
  });

  it('proxyCredentialKey_sharesOnePasswordBetweenSocks5AndSocks5h', () => {
    expect(proxyCredentialKeyFor('socks5h://p.test:1080', 'ann')).toBe(
      proxyCredentialKeyFor('socks5://p.test:1080', 'ann'),
    );
  });

  it('proxyCredentialKey_keepsHttpAndHttpsApart', () => {
    expect(proxyCredentialKeyFor('http://p.test:8080', 'ann')).not.toBe(
      proxyCredentialKeyFor('https://p.test:8080', 'ann'),
    );
  });

  it('proxyCredentialKeyFor_needsAnAddressAndAUsername', () => {
    expect(proxyCredentialKeyFor('p.test:8080', ' ')).toBeNull();
    expect(proxyCredentialKeyFor('nonsense://', 'ann')).toBeNull();
    expect(proxyCredentialKeyFor('p.test:8080', 'x'.repeat(256))).toBeNull();
  });

  it('isProxyCredentialKey_acceptsOnlyWhatProxyCredentialKeyMakes', () => {
    expect(isProxyCredentialKey('http://ann@p.test:80')).toBe(true);
    expect(isProxyCredentialKey('socks5://a%40b@[::1]:1080')).toBe(true);
    expect(isProxyCredentialKey('/c.key')).toBe(false);
    expect(isProxyCredentialKey('http://p.test:80')).toBe(false);
    expect(isProxyCredentialKey('socks5h://ann@p.test:1080')).toBe(false);
    expect(isProxyCredentialKey('http://ann@p.test')).toBe(false);
    expect(isProxyCredentialKey(7)).toBe(false);
  });
});

describe('describeCollectionProxy', () => {
  it('describeCollectionProxy_namesTheAddressAndUsername', () => {
    expect(describeCollectionProxy({ mode: 'custom', address: 'p.test:8080', bypass: '' })).toBe(
      'http://p.test:8080',
    );
    expect(
      describeCollectionProxy({
        mode: 'custom',
        address: 'socks5h://p.test',
        bypass: '',
        username: 'ann',
      }),
    ).toBe('socks5h://ann@p.test:1080');
    expect(describeCollectionProxy({ mode: 'none' })).toBeNull();
    expect(describeCollectionProxy({ mode: 'custom', address: 'ftp://x', bypass: '' })).toBeNull();
  });

  it('formatProxyAddress_bracketsAnIpv6Address', () => {
    expect(formatProxyAddress({ scheme: 'socks5', host: '::1', port: 1080 })).toBe(
      'socks5://[::1]:1080',
    );
  });
});

describe('isSettingsProxy', () => {
  it('isSettingsProxy_isTrueOnlyForTheSameProxyAndUsername', () => {
    const settings: Parameters<typeof isSettingsProxy>[1] = {
      mode: 'custom',
      address: 'p.test:8080',
      bypass: 'x',
      username: 'ann',
    };

    expect(
      isSettingsProxy(
        { mode: 'custom', address: 'http://P.test:8080', bypass: '', username: 'ann' },
        settings,
      ),
    ).toBe(true);
    expect(isSettingsProxy({ mode: 'custom', address: 'p.test:8080', bypass: '' }, settings)).toBe(
      false,
    );
    expect(
      isSettingsProxy(
        { mode: 'custom', address: 'p.test:8080', bypass: '', username: 'ann' },
        { ...settings, mode: 'system' },
      ),
    ).toBe(false);
  });
});

describe('sanitizeCollectionProxy', () => {
  it('sanitizeCollectionProxy_keepsNoneAndCustom_andNothingElse', () => {
    expect(sanitizeCollectionProxy({ mode: 'none', address: 'x' })).toEqual({ mode: 'none' });
    expect(
      sanitizeCollectionProxy({
        mode: 'custom',
        address: ' socks5://p.test:1080 ',
        username: 'ann',
        password: 'leaked',
        extra: 1,
      }),
    ).toEqual({ mode: 'custom', address: 'socks5://p.test:1080', bypass: '', username: 'ann' });
  });

  it('sanitizeCollectionProxy_dropsWhatIsNotOne', () => {
    expect(sanitizeCollectionProxy(undefined)).toBeUndefined();
    expect(sanitizeCollectionProxy('socks5://p')).toBeUndefined();
    expect(sanitizeCollectionProxy({ mode: 'system' })).toBeUndefined();
    expect(sanitizeCollectionProxy({ mode: 'custom', address: '' })).toBeUndefined();
    expect(sanitizeCollectionProxy({ mode: 'custom', address: 'p\u0007:1' })).toBeUndefined();
    expect(sanitizeCollectionProxy({ mode: 'custom', address: 'x'.repeat(2000) })).toBeUndefined();
  });

  it('sanitizeCollectionProxy_dropsAUsernameThatCantBeOne', () => {
    expect(sanitizeCollectionProxy({ mode: 'custom', address: 'p:1', username: 'a\nb' })).toEqual({
      mode: 'custom',
      address: 'p:1',
      bypass: '',
    });
  });
});

describe('collectionRoute', () => {
  const viaSettings: ApiProxy = { mode: 'custom', address: 'p.test:8080', bypass: '' };
  const none: ApiProxy = { mode: 'none', address: '', bypass: '' };

  it('collectionRoute_goingDirectly_isAskedOnlyWhenSettingsUseAProxy', () => {
    expect(collectionRoute({ mode: 'none' }, none)).toBeNull();
    expect(collectionRoute({ mode: 'none' }, viaSettings)).toEqual({ via: null, bypass: '' });
    expect(collectionRoute({ mode: 'none' }, { ...none, mode: 'system' })).toEqual({
      via: null,
      bypass: '',
    });
  });

  it('collectionRoute_theSettingsProxy_isAskedOnlyWithABypassListOfItsOwn', () => {
    expect(
      collectionRoute({ mode: 'custom', address: 'p.test:8080', bypass: '' }, viaSettings),
    ).toBeNull();
    expect(
      collectionRoute({ mode: 'custom', address: 'p.test:8080', bypass: ' a.test ' }, viaSettings),
    ).toEqual({ via: 'http://p.test:8080', bypass: 'a.test' });
  });

  it('collectionRoute_anotherProxy_isAsked_andAnUnusableOneIsNot', () => {
    expect(collectionRoute({ mode: 'custom', address: 'q.test:1', bypass: '' }, none)).toEqual({
      via: 'http://q.test:1',
      bypass: '',
    });
    expect(collectionRoute({ mode: 'custom', address: 'ftp://q', bypass: '' }, none)).toBeNull();
  });

  it('collectionProxyKey_namesTheRouteAsCollectionRouteKeyDoes', () => {
    expect(collectionProxyKey({ mode: 'none' })).toBe(
      collectionRouteKey({ via: null, bypass: '' }),
    );
    expect(collectionProxyKey({ mode: 'custom', address: 'q.test:1', bypass: 'a.test ' })).toBe(
      collectionRouteKey({ via: 'http://q.test:1', bypass: 'a.test' }),
    );
    expect(collectionProxyKey({ mode: 'custom', address: 'ftp://q', bypass: '' })).toBeNull();
  });
});
