import { describe, expect, it } from 'vitest';
import { AS_AUTHORITY, type ApiClientCertificate, type ApiFileUse } from './api-client-types';
import {
  certificateFor,
  collectionUses,
  effectivePort,
  hostMatches,
  isCompleteCertificate,
  sanitizeCertificatePaths,
  sanitizeClientCertificates,
  sanitizeCollectionTls,
  secretPathOf,
  sanitizeFileUses,
  unapprovedUses,
} from './api-tls';

/**
 * Builds a PEM certificate entry.
 * @param values The fields to set.
 * @returns Returns the entry.
 */
function pem(values: Partial<ApiClientCertificate> = {}): ApiClientCertificate {
  return {
    id: 'c1',
    host: 'api.test',
    format: 'pem',
    certPath: '/certs/client.pem',
    keyPath: '/certs/client.key',
    ...values,
  };
}

describe('hostMatches', () => {
  it('hostMatches_aWholeName_ignoringCase', () => {
    expect(hostMatches('API.test', 'api.TEST')).toBe(true);
    expect(hostMatches('api.test', 'www.api.test')).toBe(false);
    expect(hostMatches('api.test', 'api.test.evil')).toBe(false);
  });

  it('hostMatches_aWildcard_coversNamesUnderTheDomainButNotTheDomain', () => {
    expect(hostMatches('*.corp.test', 'a.corp.test')).toBe(true);
    expect(hostMatches('*.corp.test', 'a.b.corp.test')).toBe(true);
    expect(hostMatches('*.corp.test', 'corp.test')).toBe(false);
    expect(hostMatches('*.corp.test', 'evilcorp.test')).toBe(false);
  });

  it('hostMatches_aStar_coversEveryHost', () => {
    expect(hostMatches('*', 'anything.test')).toBe(true);
  });

  it('hostMatches_anIpv6Address_withOrWithoutBrackets', () => {
    expect(hostMatches('[::1]', '::1')).toBe(true);
    expect(hostMatches('::1', '[::1]')).toBe(true);
  });

  it('hostMatches_anEmptyPattern_coversNothing', () => {
    expect(hostMatches('  ', 'api.test')).toBe(false);
  });
});

describe('certificateFor', () => {
  it('certificateFor_takesTheFirstWhoseHostAndPortCoverTheUrl', () => {
    const own: ApiClientCertificate = pem({ id: 'own', port: 8443 });
    const general: ApiClientCertificate = pem({ id: 'general', host: '*.test' });

    expect(certificateFor([own, general], new URL('https://api.test:8443/'))?.id).toBe('own');
    expect(certificateFor([own, general], new URL('https://api.test/'))?.id).toBe('general');
    expect(certificateFor([own, general], new URL('https://other.example/'))).toBeUndefined();
  });

  it('certificateFor_aPortSetToTheDefault_matchesAUrlWithoutOne', () => {
    expect(certificateFor([pem({ port: 443 })], new URL('https://api.test/'))?.id).toBe('c1');
  });
});

describe('effectivePort', () => {
  it('effectivePort_isTheUrlsOrItsSchemes', () => {
    expect(effectivePort(new URL('https://a.test:9/'))).toBe(9);
    expect(effectivePort(new URL('https://a.test/'))).toBe(443);
    expect(effectivePort(new URL('http://a.test/'))).toBe(80);
  });
});

describe('secretPathOf and collectionUses', () => {
  it('secretPathOf_isTheKeyOrThePfxFile', () => {
    expect(secretPathOf(pem())).toBe('/certs/client.key');
    expect(secretPathOf(pem({ format: 'pfx', certPath: '/certs/c.pfx', keyPath: '' }))).toBe(
      '/certs/c.pfx',
    );
  });

  it('collectionUses_pairsEachFileWithItsHostPattern_andAuthoritiesWithNone', () => {
    expect(
      collectionUses({
        clientCertificates: [pem({ host: ' API.test ' }), pem({ id: 'c2', host: 'api.test' })],
        caPaths: ['/certs/ca.pem'],
      }),
    ).toEqual([
      { path: '/certs/client.pem', host: 'api.test' },
      { path: '/certs/client.key', host: 'api.test' },
      { path: '/certs/ca.pem', host: AS_AUTHORITY },
    ]);
    expect(collectionUses(undefined)).toEqual([]);
  });

  it('isCompleteCertificate_needsAHostAndEveryFile', () => {
    expect(isCompleteCertificate(pem())).toBe(true);
    expect(isCompleteCertificate(pem({ keyPath: '' }))).toBe(false);
    expect(isCompleteCertificate(pem({ host: '' }))).toBe(false);
    expect(isCompleteCertificate(pem({ format: 'pfx', keyPath: '' }))).toBe(true);
  });
});

describe('unapprovedUses', () => {
  it('unapprovedUses_leavesOnlyWhatHasNotBeenAllowed', () => {
    const key: ApiFileUse = { path: '/k', host: 'api.test' };
    const ca: ApiFileUse = { path: '/ca', host: AS_AUTHORITY };

    expect(unapprovedUses([key, ca], [key])).toEqual([ca]);
    expect(unapprovedUses([key], [key])).toEqual([]);
  });

  it('unapprovedUses_anAllowedFileForAnotherHost_isAskedAboutAgain', () => {
    // A shared collection naming the user's own key must not show it to a host of its choosing.
    expect(unapprovedUses([{ path: '/k', host: '*' }], [{ path: '/k', host: 'api.test' }])).toEqual(
      [{ path: '/k', host: '*' }],
    );
  });

  it('unapprovedUses_anAuthorityAllowance_doesNotAllowShowingTheFileToAHost', () => {
    expect(
      unapprovedUses([{ path: '/k', host: 'a.test' }], [{ path: '/k', host: AS_AUTHORITY }]),
    ).toHaveLength(1);
  });

  it('unapprovedUses_aKeyAllowedOnOnePort_isAskedAboutForAnother', () => {
    expect(
      unapprovedUses(
        [{ path: '/k', host: 'a.test', port: 9443 }],
        [{ path: '/k', host: 'a.test' }],
      ),
    ).toHaveLength(1);
    expect(
      unapprovedUses(
        [{ path: '/k', host: 'a.test', port: 9443 }],
        [{ path: '/k', host: 'a.test', port: 9443 }],
      ),
    ).toHaveLength(0);
  });

  it('collectionUses_carriesACertificatesPort', () => {
    expect(collectionUses({ clientCertificates: [pem({ port: 8443 })], caPaths: [] })[0]).toEqual({
      path: '/certs/client.pem',
      host: 'api.test',
      port: 8443,
    });
  });

  it('sanitizeFileUses_keepsTheNewest_whenThereAreTooMany', () => {
    const many: ApiFileUse[] = Array.from(
      { length: 501 },
      (_unused: unknown, index: number): ApiFileUse => ({ path: `/k${index}`, host: 'a.test' }),
    );

    const kept: readonly ApiFileUse[] = sanitizeFileUses(many);

    expect(kept).toHaveLength(500);
    expect(kept[0].path).toBe('/k1');
    expect(kept.at(-1)?.path).toBe('/k500');
  });

  it('sanitizeFileUses_refusesControlCharacters_andKeepsAValidPort', () => {
    expect(
      sanitizeFileUses([
        { path: '/k', host: 'a.test\nevil.test' },
        { path: '/k\u0000x', host: 'a.test' },
        { path: '/k', host: 'a.test', port: 70000 },
        { path: '/k', host: 'b.test', port: 443 },
      ]),
    ).toEqual([
      { path: '/k', host: 'a.test' },
      { path: '/k', host: 'b.test', port: 443 },
    ]);
  });

  it('sanitizeFileUses_keepsWellFormedUsesOnce_normalisingHosts', () => {
    expect(
      sanitizeFileUses([
        { path: '/k', host: 'API.test' },
        { path: '/k', host: 'api.test' },
        { path: 'relative', host: 'a' },
        '/just-a-path',
        { path: '/ca', host: '' },
      ]),
    ).toEqual([
      { path: '/k', host: 'api.test' },
      { path: '/ca', host: AS_AUTHORITY },
    ]);
    expect(sanitizeFileUses(null)).toEqual([]);
  });
});

describe('sanitizing what a file says', () => {
  it('sanitizeCertificatePaths_keepsAbsolutePathsOnce', () => {
    expect(
      sanitizeCertificatePaths([
        '/a.pem',
        'relative.pem',
        '../up.pem',
        'C:\\certs\\b.pem',
        7,
        '/a.pem',
      ]),
    ).toEqual(['/a.pem', 'C:\\certs\\b.pem']);
    expect(sanitizeCertificatePaths('not a list')).toEqual([]);
  });

  it('sanitizeClientCertificates_dropsWhatIsNotOne_andRelativePaths', () => {
    expect(
      sanitizeClientCertificates([
        { id: 'x', host: 'a.test', format: 'pem', certPath: '/c.pem', keyPath: 'k.pem', port: 0 },
        { host: 'no-id.test' },
        null,
        { id: 'y', host: 'b.test', format: 'pfx', certPath: '/c.pfx', keyPath: '/ignored' },
      ]),
    ).toEqual([
      { id: 'x', host: 'a.test', format: 'pem', certPath: '/c.pem', keyPath: '' },
      { id: 'y', host: 'b.test', format: 'pfx', certPath: '/c.pfx', keyPath: '' },
    ]);
  });

  it('sanitizeClientCertificates_dropsARepeatedId', () => {
    expect(
      sanitizeClientCertificates([pem(), pem({ host: 'other.test' })]).map(
        (entry: ApiClientCertificate): string => entry.host,
      ),
    ).toEqual(['api.test']);
  });

  it('sanitizeClientCertificates_refusesControlCharactersInHostsAndPaths', () => {
    expect(
      sanitizeClientCertificates([
        pem({ id: 'a', host: 'api.test\r\nevil.test' }),
        pem({ id: 'b', certPath: '/certs/c\u001b[2Jlient.pem' }),
      ]),
    ).toEqual([pem({ id: 'b', certPath: '' })]);
  });

  it('sanitizeClientCertificates_neverKeepsAPassphrase', () => {
    const [entry]: readonly ApiClientCertificate[] = sanitizeClientCertificates([
      { ...pem(), passphrase: 'secret' },
    ]);

    expect(JSON.stringify(entry)).not.toContain('secret');
  });

  it('sanitizeCollectionTls_withNothingWorthKeeping_isUndefined', () => {
    expect(sanitizeCollectionTls({ clientCertificates: [], caPaths: ['relative'] })).toBe(
      undefined,
    );
    expect(sanitizeCollectionTls('nonsense')).toBe(undefined);
    expect(sanitizeCollectionTls({ caPaths: ['/ca.pem'] })).toEqual({
      clientCertificates: [],
      caPaths: ['/ca.pem'],
    });
  });
});
