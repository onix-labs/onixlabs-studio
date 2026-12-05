import {
  DEVELOPMENT_HOSTS,
  expandNetworkLocations,
  isAlwaysDeniedHost,
  readRequestedHost,
  isNetworkLocationAllowed,
  isValidNetworkLocation,
  matchesNetworkLocation,
  normaliseNetworkLocation,
  sanitizeNetworkLocations,
} from './network-locations';

describe('network-locations', () => {
  describe('normaliseNetworkLocation', () => {
    it('normalise_reducesWhateverTheUserTypedToAHost', () => {
      // One list, however it is typed: a pasted URL, a host with a port, or a bare host.
      expect(normaliseNetworkLocation('https://api.example.com/v1/orders?x=1')).toBe(
        'api.example.com',
      );
      expect(normaliseNetworkLocation('api.example.com:8443')).toBe('api.example.com');
      expect(normaliseNetworkLocation('  API.Example.COM  ')).toBe('api.example.com');
      expect(normaliseNetworkLocation('user:pass@api.example.com')).toBe('api.example.com');
    });

    it('normalise_keepsAWildcardPatternAsWritten', () => {
      expect(normaliseNetworkLocation('*.example.com')).toBe('*.example.com');
      expect(normaliseNetworkLocation('https://*.example.com/')).toBe('*.example.com');
    });

    it('normalise_unwrapsAnIpv6Literal', () => {
      expect(normaliseNetworkLocation('http://[::1]:9000/health')).toBe('::1');
    });

    it('normalise_whenNothingUsableRemains_returnsEmpty', () => {
      expect(normaliseNetworkLocation('   ')).toBe('');
      expect(normaliseNetworkLocation('https://')).toBe('');
    });
  });

  describe('sanitizeNetworkLocations', () => {
    it('sanitize_dropsBlanksAndDuplicatesAndNonStrings', () => {
      expect(
        sanitizeNetworkLocations([
          'https://api.example.com',
          'api.example.com',
          '  ',
          42,
          null,
          '*.corp.test',
        ]),
      ).toEqual(['api.example.com', '*.corp.test']);
    });

    it('sanitize_dropsPatternsTheSandboxWouldRefuse', () => {
      expect(sanitizeNetworkLocations(['*', '*.com', 'api.example.com'])).toEqual([
        'api.example.com',
      ]);
    });

    it('sanitize_whenNotAList_returnsEmpty', () => {
      expect(sanitizeNetworkLocations('api.example.com')).toEqual([]);
      expect(sanitizeNetworkLocations(undefined)).toEqual([]);
    });
  });

  describe('isValidNetworkLocation', () => {
    it('valid_acceptsAHostOrALeftmostWildcard', () => {
      expect(isValidNetworkLocation('api.example.com')).toBe(true);
      expect(isValidNetworkLocation('*.example.com')).toBe(true);
      expect(isValidNetworkLocation('api-*.example.com')).toBe(true);
    });

    it('valid_rejectsThePatternsTheSandboxRefuses', () => {
      // Saving one of these would store a rule the sandbox then throws out — a boundary that silently
      // is not one.
      expect(isValidNetworkLocation('*')).toBe(false);
      expect(isValidNetworkLocation('*.com')).toBe(false);
      expect(isValidNetworkLocation('*.*.example.com')).toBe(false);
      expect(isValidNetworkLocation('api.*.example.com')).toBe(false);
      expect(isValidNetworkLocation('api..example.com')).toBe(false);
    });
  });

  describe('expandNetworkLocations', () => {
    it('expand_addsTheApexAWildcardIsTakenToInclude', () => {
      expect(expandNetworkLocations(['*.example.com'])).toEqual(['*.example.com', 'example.com']);
    });

    it('expand_leavesAPlainHostAlone_andDeduplicates', () => {
      expect(expandNetworkLocations(['example.com', '*.example.com'])).toEqual([
        'example.com',
        '*.example.com',
      ]);
    });
  });

  describe('matchesNetworkLocation', () => {
    it('match_wildcardCoversOneLabel_asTheSandboxDoes', () => {
      expect(matchesNetworkLocation('api.example.com', '*.example.com')).toBe(true);
      expect(matchesNetworkLocation('api-eu.example.com', 'api-*.example.com')).toBe(true);
    });

    it('match_wildcardDoesNotSpanLabels', () => {
      // The sandbox matches label-for-label; a suffix test here would allow what the shell blocks.
      expect(matchesNetworkLocation('deep.api.example.com', '*.example.com')).toBe(false);
      expect(matchesNetworkLocation('example.com', '*.example.com')).toBe(false);
    });

    it('match_wildcardDoesNotCoverALookalikeDomain', () => {
      expect(matchesNetworkLocation('notexample.com', '*.example.com')).toBe(false);
      expect(matchesNetworkLocation('example.com.evil.test', '*.example.com')).toBe(false);
    });

    it('match_exactPatternMatchesOnlyThatHost', () => {
      expect(matchesNetworkLocation('api.example.com', 'api.example.com')).toBe(true);
      expect(matchesNetworkLocation('other.example.com', 'api.example.com')).toBe(false);
    });
  });

  describe('isNetworkLocationAllowed', () => {
    it('allowed_whenNoListIsConfigured_permitsAnything', () => {
      // Empty means "as Studio has always behaved", so the setting is opt-in.
      expect(isNetworkLocationAllowed('https://anywhere.test/x', [], [])).toBe(true);
    });

    it('allowed_whenAListIsConfigured_permitsOnlyWhatItNames', () => {
      const allowed: readonly string[] = ['*.corp.test'];
      expect(isNetworkLocationAllowed('https://api.corp.test/orders', allowed, [])).toBe(true);
      expect(isNetworkLocationAllowed('https://pastebin.test/upload', allowed, [])).toBe(false);
    });

    it('allowed_aWildcardIncludesTheApex_matchingWhatTheSandboxIsHanded', () => {
      // The one convenience over the sandbox's own rule, and it is expanded on the way out so both
      // enforcement points agree.
      expect(isNetworkLocationAllowed('https://corp.test/', ['*.corp.test'], [])).toBe(true);
    });

    it('allowed_aWildcardDoesNotReachADeeperSubdomain', () => {
      // The sandbox cannot express this, so neither does the check: one list, one meaning.
      expect(isNetworkLocationAllowed('https://a.b.corp.test/', ['*.corp.test'], [])).toBe(false);
    });

    it('allowed_github_needsTheHostTheToolActuallyTalksTo', () => {
      // The case that started this: `github.com` does not cover `api.github.com` in either matcher.
      expect(isNetworkLocationAllowed('https://api.github.com/repos', ['github.com'], [])).toBe(
        false,
      );
      expect(isNetworkLocationAllowed('https://api.github.com/repos', ['*.github.com'], [])).toBe(
        true,
      );
      expect(isNetworkLocationAllowed('https://github.com/x', ['*.github.com'], [])).toBe(true);
    });

    it('allowed_deniedWinsOverAllowed', () => {
      expect(
        isNetworkLocationAllowed('https://admin.corp.test/', ['*.corp.test'], ['admin.corp.test']),
      ).toBe(false);
    });

    it('allowed_refusesTheCloudMetadataAddressWhateverIsConfigured', () => {
      // The sharpest edge: unauthenticated role credentials, one request away.
      expect(isNetworkLocationAllowed('http://169.254.169.254/latest/meta-data/', [], [])).toBe(
        false,
      );
      expect(isNetworkLocationAllowed('http://169.254.169.254/', ['169.254.169.254'], [])).toBe(
        false,
      );
      expect(isNetworkLocationAllowed('http://metadata.google.internal/', [], [])).toBe(false);
    });

    it('allowed_permitsLoopback_becauseThatIsWhatTheViewIsFor', () => {
      expect(isNetworkLocationAllowed('http://localhost:8080/health', [], [])).toBe(true);
    });

    it('allowed_whenTheUrlCannotBeParsed_refuses', () => {
      // An engine that cannot tell where a request is going cannot claim it is allowed.
      expect(isNetworkLocationAllowed('not a url', [], [])).toBe(false);
    });
  });

  describe('the development hosts (#1161)', () => {
    it('developmentHosts_areValidLocations_andNoneIsDenied', () => {
      expect(sanitizeNetworkLocations(DEVELOPMENT_HOSTS)).toEqual(DEVELOPMENT_HOSTS);
    });

    it('aUserListNamingADevelopmentHost_staysRestrictive', () => {
      // The development hosts are a list of their own, so a host the user typed is never taken for one.
      expect(isNetworkLocationAllowed('https://api.example.com/x', ['github.com'], [])).toBe(false);
    });
  });

  describe('isAlwaysDeniedHost', () => {
    it('isAlwaysDeniedHost_deniesCloudMetadata_andTheLinkLocalRange', () => {
      for (const host of [
        '169.254.169.254',
        '169.254.170.2',
        '100.100.100.200',
        'metadata.google.internal',
        'METADATA.google.internal.',
        'metadata.goog',
      ]) {
        expect(isAlwaysDeniedHost(host)).toBe(true);
      }
    });

    it.each([
      ['2852039166'],
      ['0xa9fea9fe'],
      ['0251.0376.0251.0376'],
      ['169.254.0251.0376'],
      ['0x0a.0.0.1'],
      ['010.0.0.1'],
      ['169.254.169'],
      ['::ffff:169.254.169.254'],
      ['::ffff:a9fe:a9fe'],
      ['[::ffff:a9fe:a9fe]'],
      ['::169.254.169.254'],
      ['fd00:ec2::254'],
      ['fd00:ec2:0:0:0:0:0:254'],
      ['64:ff9b::a9fe:a9fe'],
      ['64:ff9b::169.254.169.254'],
      ['64:ff9b:1::a9fe:a9fe'],
      ['fe80::1'],
      ['2002:a9fe:a9fe::1'],
      ['2001:db8:64::a9fe:a9fe'],
      ['1:2:3'],
      [':::'],
    ])('isAlwaysDeniedHost_anotherSpellingOrAnUnreadableAddress_isDenied %s', (host: string) => {
      expect(isAlwaysDeniedHost(host)).toBe(true);
    });

    it.each([['github.com'], ['10.0.0.1'], ['127.0.0.1'], ['::1'], ['2001:db8::1'], ['localhost']])(
      'isAlwaysDeniedHost_anOrdinaryHost_isNot %s',
      (host: string) => {
        expect(isAlwaysDeniedHost(host)).toBe(false);
      },
    );

    it.each([['*.254.169.254'], ['16*.254.169.254'], ['*.169.254'], ['*.100.100.200'], ['*.0x10']])(
      'isValidNetworkLocation_aWildcardFixingAnAddress_isRefused %s',
      (pattern: string) => {
        expect(isValidNetworkLocation(pattern)).toBe(false);
      },
    );

    it('sanitize_dropsAnAlwaysDeniedHost_andAWildcardCoveringOne', () => {
      expect(
        sanitizeNetworkLocations([
          '169.254.169.254',
          '2852039166',
          '*.google.internal',
          '*etadata.goog',
          'github.com',
          '*.github.com',
        ]),
      ).toEqual(['github.com', '*.github.com']);
    });

    it('isAlwaysDeniedHost_longAdversarialInput_isQuick', () => {
      const started: number = performance.now();

      isAlwaysDeniedHost(`${'0'.repeat(5000)}x`);
      isAlwaysDeniedHost(`${'1:'.repeat(2000)}::`);

      expect(performance.now() - started).toBeLessThan(50);
    });
  });

  describe('readRequestedHost', () => {
    it('readRequestedHost_refusesAnythingButExactlyAHost', () => {
      expect(readRequestedHost('Example.org')).toBe('example.org');
      for (const smuggled of ['https://a.org', 'a.org/x', 'a.org:80', 'u@a.org', '*.a.org', '*']) {
        expect(readRequestedHost(smuggled)).toBeNull();
      }
    });

    it('readRequestedHost_longAdversarialInput_isQuick', () => {
      const started: number = performance.now();

      readRequestedHost(`${'a-'.repeat(120)}!`);

      expect(performance.now() - started).toBeLessThan(50);
    });
  });
});
