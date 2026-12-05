import { describe, expect, it } from 'vitest';
import {
  HostDecisions,
  hostVerdict,
  isAlwaysDeniedHost,
  readRequestedHost,
  reviewRequestedHosts,
  type HostAsker,
} from './network-hosts';
import type { TurnRequest } from './protocol';

/**
 * The lists a verdict reads.
 */
const NO_LISTS: Pick<
  TurnRequest,
  'allowedNetworkLocations' | 'trustedNetworkLocations' | 'deniedNetworkLocations'
> = { allowedNetworkLocations: [], deniedNetworkLocations: [] };

describe('readRequestedHost', () => {
  it('readRequestedHost_plainHosts_areReadLowerCased', () => {
    expect(readRequestedHost('Example.ORG')).toBe('example.org');
    expect(readRequestedHost('localhost')).toBe('localhost');
    expect(readRequestedHost('10.0.0.1')).toBe('10.0.0.1');
    expect(readRequestedHost('fd00::1')).toBe('fd00::1');
  });

  it('readRequestedHost_anythingButExactlyAHost_isRefused', () => {
    for (const smuggled of [
      'https://example.org',
      'example.org/path',
      'example.org:443',
      'user@example.org',
      '*.example.org',
      '*',
      'example..org',
      '-example.org',
      'exa mple.org',
      '[::1]',
      '',
      42,
      null,
    ]) {
      expect(readRequestedHost(smuggled)).toBeNull();
    }
  });

  it('readRequestedHost_longAdversarialInput_isQuick', () => {
    const adversarial: string = `${'a-'.repeat(120)}!`;
    const started: number = performance.now();

    readRequestedHost(adversarial);
    readRequestedHost(`${'a'.repeat(62)}.`.repeat(4));

    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe('isAlwaysDeniedHost', () => {
  it('isAlwaysDeniedHost_cloudMetadata_andLinkLocal_areDenied', () => {
    for (const host of [
      '169.254.169.254',
      '169.254.170.2',
      'metadata.google.internal',
      'fd00:ec2::254',
      '100.100.100.200',
    ]) {
      expect(isAlwaysDeniedHost(host)).toBe(true);
    }
    expect(isAlwaysDeniedHost('github.com')).toBe(false);
  });
});

describe('isAlwaysDeniedHost, in other spellings', () => {
  it.each([
    ['2852039166'],
    ['0xa9fea9fe'],
    ['0251.0376.0251.0376'],
    ['::ffff:169.254.169.254'],
    ['::ffff:a9fe:a9fe'],
    ['fd00:ec2:0:0:0:0:0:254'],
    ['64:ff9b::a9fe:a9fe'],
    ['metadata.google.internal.'],
    ['fe80::1'],
    ['2002:a9fe:a9fe::1'],
    ['2001:db8:64::a9fe:a9fe'],
    ['1:2:3'],
  ])('isAlwaysDeniedHost_%s_isDenied', (host: string) => {
    expect(isAlwaysDeniedHost(host)).toBe(true);
  });

  it.each([['10.0.0.1'], ['::1'], ['2001:db8::1'], ['github.com']])(
    'isAlwaysDeniedHost_%s_isNot',
    (host: string) => {
      expect(isAlwaysDeniedHost(host)).toBe(false);
    },
  );

  it('hostVerdict_aDecimalMetadataAddress_isRefused_evenWhenListed', () => {
    expect(
      hostVerdict('2852039166', { ...NO_LISTS, allowedNetworkLocations: ['2852039166'] }),
    ).toBe('refuse');
  });
});

describe('hostVerdict', () => {
  it('hostVerdict_followsTheLists_deniedFirst', () => {
    expect(hostVerdict('example.org', NO_LISTS)).toBe('ask');
    expect(
      hostVerdict('github.com', { ...NO_LISTS, trustedNetworkLocations: ['github.com'] }),
    ).toBe('allow');
    expect(
      hostVerdict('example.com', { ...NO_LISTS, allowedNetworkLocations: ['*.example.com'] }),
    ).toBe('allow');
    expect(
      hostVerdict('github.com', {
        allowedNetworkLocations: ['github.com'],
        deniedNetworkLocations: ['github.com'],
      }),
    ).toBe('refuse');
    expect(
      hostVerdict('169.254.169.254', { ...NO_LISTS, allowedNetworkLocations: ['169.254.169.254'] }),
    ).toBe('refuse');
  });
});

describe('reviewRequestedHosts', () => {
  /**
   * Builds a turn's worth of what the review reads.
   * @returns Returns the turn.
   */
  function turn(): TurnRequest {
    return { requestId: 'r1', permissionPosture: 'prompt', ...NO_LISTS } as TurnRequest;
  }

  it('reviewRequestedHosts_leavingTheSandbox_dropsTheListWithoutAsking', async () => {
    const asked: string[] = [];
    const asker: HostAsker = {
      drawsCard: true,
      ask: (host: string): Promise<boolean> => {
        asked.push(host);
        return Promise.resolve(true);
      },
    };

    const reviewed: Record<string, unknown> = await reviewRequestedHosts(
      { command: 'curl x', allowed_domains: ['example.org'] },
      turn(),
      new HostDecisions(),
      asker,
      true,
    );

    expect(reviewed).toEqual({ command: 'curl x' });
    expect(asked).toEqual([]);
  });

  it('reviewRequestedHosts_aHostNamedTwice_isAskedOnce', async () => {
    const asked: string[] = [];
    const asker: HostAsker = {
      drawsCard: true,
      ask: (host: string): Promise<boolean> => {
        asked.push(host);
        return Promise.resolve(true);
      },
    };

    const reviewed: Record<string, unknown> = await reviewRequestedHosts(
      { command: 'x', allowed_domains: ['Example.org', 'example.org'] },
      turn(),
      new HostDecisions(),
      asker,
      false,
    );

    expect(reviewed['allowed_domains']).toEqual(['example.org']);
    expect(asked).toEqual(['example.org']);
  });
});

describe('HostDecisions', () => {
  it('HostDecisions_aNewTurn_forgetsTheLastOnesAnswers', () => {
    const decisions: HostDecisions = new HostDecisions();
    decisions.set('r1', 'example.org', false);

    expect(decisions.get('r1', 'example.org')).toBe(false);
    expect(decisions.get('r2', 'example.org')).toBeUndefined();
  });
});
