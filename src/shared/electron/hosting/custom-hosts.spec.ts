import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CustomHosts, normalizeHost, parseHost } from './custom-hosts';

describe('normalizeHost', () => {
  it('acceptsAHostOrAPastedServerUrl_andRefusesAnythingElse', () => {
    expect(normalizeHost(' GitHub.Example.com ')).toBe('github.example.com');
    expect(normalizeHost('https://git.example.com:8443/org/repo')).toBe('git.example.com:8443');
    expect(normalizeHost('localhost')).toBeNull();
    expect(normalizeHost('not a host')).toBeNull();
    expect(normalizeHost('-bad.example.com')).toBeNull();
  });
});

describe('parseHost', () => {
  it('refusesWhatItCannotUse_sayingWhy_ratherThanStrippingIt', () => {
    // #1320: an http:// address or a bad port was once silently changed into something else.
    expect(parseHost('http://git.example.com')).toEqual({ problem: 'insecure' });
    expect(parseHost('bücher.example.com')).toEqual({ problem: 'unicode' });
    expect(parseHost('xn--bcher-kva.example.com')).toEqual({ host: 'xn--bcher-kva.example.com' });
    expect(parseHost('git.example.com:0')).toEqual({ problem: 'port' });
    expect(parseHost('git.example.com:70000')).toEqual({ problem: 'port' });
    expect(parseHost('git.example.com:65535')).toEqual({ host: 'git.example.com:65535' });
    expect(parseHost('localhost')).toEqual({ problem: 'not-a-host' });
  });

  it('readsALongAdversarialAddress_quickly', () => {
    const started: number = performance.now();

    parseHost(`${'a-'.repeat(5000)}!:${'9'.repeat(5000)}`);

    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('CustomHosts', () => {
  it('addsAndRemovesHostsPerPlugin_andKeepsThemAcrossRestarts', () => {
    const file: string = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'custom-hosts-')),
      'h.json',
    );
    const hosts: CustomHosts = new CustomHosts(file);

    expect(hosts.add('onixlabs.github', 'https://github.example.com/')).toBe('github.example.com');
    expect(hosts.add('onixlabs.github', 'github.example.com')).toBe('github.example.com');
    expect(hosts.add('onixlabs.github', 'nope')).toBeNull();
    expect(new CustomHosts(file).hostsFor('onixlabs.github')).toEqual(['github.example.com']);

    expect(hosts.remove('onixlabs.github', 'github.example.com')).toBe(true);
    expect(hosts.remove('onixlabs.github', 'github.example.com')).toBe(false);
    expect(new CustomHosts(file).hostsFor('onixlabs.github')).toEqual([]);
  });
});
