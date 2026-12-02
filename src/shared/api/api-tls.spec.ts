import { describe, expect, it } from 'vitest';
import type { ApiClientCertificate } from './api-client-types';
import {
  certificateFor,
  collectionFiles,
  effectivePort,
  hostMatches,
  isCompleteCertificate,
  sanitizeCertificatePaths,
  sanitizeClientCertificates,
  sanitizeCollectionTls,
  secretPathOf,
  unapprovedFiles,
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

describe('secretPathOf and collectionFiles', () => {
  it('secretPathOf_isTheKeyOrThePfxFile', () => {
    expect(secretPathOf(pem())).toBe('/certs/client.key');
    expect(secretPathOf(pem({ format: 'pfx', certPath: '/certs/c.pfx', keyPath: '' }))).toBe(
      '/certs/c.pfx',
    );
  });

  it('collectionFiles_listsEveryFileOnce', () => {
    expect(
      collectionFiles({
        clientCertificates: [pem(), pem({ id: 'c2' })],
        caPaths: ['/certs/ca.pem', '/certs/client.pem'],
      }),
    ).toEqual(['/certs/client.pem', '/certs/client.key', '/certs/ca.pem']);
    expect(collectionFiles(undefined)).toEqual([]);
  });

  it('isCompleteCertificate_needsAHostAndEveryFile', () => {
    expect(isCompleteCertificate(pem())).toBe(true);
    expect(isCompleteCertificate(pem({ keyPath: '' }))).toBe(false);
    expect(isCompleteCertificate(pem({ host: '' }))).toBe(false);
    expect(isCompleteCertificate(pem({ format: 'pfx', keyPath: '' }))).toBe(true);
  });
});

describe('unapprovedFiles', () => {
  it('unapprovedFiles_leavesOnlyWhatHasNotBeenAllowed', () => {
    expect(unapprovedFiles(['/a', '/b', '/c'], ['/b'])).toEqual(['/a', '/c']);
    expect(unapprovedFiles(['/a'], ['/a'])).toEqual([]);
  });

  it('unapprovedFiles_matchesWholePathsOnly', () => {
    expect(unapprovedFiles(['/certs/key.pem'], ['/certs'])).toEqual(['/certs/key.pem']);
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
