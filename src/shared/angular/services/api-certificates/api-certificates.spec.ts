import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import { AS_AUTHORITY, type ApiFileUse } from '@shared/api/api-client-types';
import type { Bridge } from '@shared/api/bridge';
import type { ConfirmDestructiveRequest } from '@shared/api/file-channels';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Settings } from '@shared/angular/services/settings/settings';
import { ApiCertificates } from './api-certificates';

describe('ApiCertificates', () => {
  let certificates: ApiCertificates;
  let questions: ConfirmDestructiveRequest[];
  let answer: boolean;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    questions = [];
    answer = true;
    const fileSystem: Partial<FileSystem> = {
      confirmDestructive: (request: ConfirmDestructiveRequest): Promise<boolean> => {
        questions.push(request);
        return Promise.resolve(answer);
      },
    };
    TestBed.configureTestingModule({ providers: [{ provide: FileSystem, useValue: fileSystem }] });
    certificates = TestBed.inject(ApiCertificates);
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  /**
   * A key shown to `api.test`.
   */
  const key: ApiFileUse = { path: '/b.key', host: 'api.test' };

  /**
   * An authority.
   */
  const ca: ApiFileUse = { path: '/ca.pem', host: AS_AUTHORITY };

  it('approve_addsEachUseOnce', () => {
    certificates.approve([key, ca]);
    certificates.approve([ca, { path: '/b.key', host: '*' }]);

    expect(certificates.approved()).toEqual([key, ca, { path: '/b.key', host: '*' }]);
  });

  it('allow_asksOnlyAboutUsesNotYetAllowed_namingTheCollectionAndTheHosts', async () => {
    certificates.approve([ca]);

    expect(await certificates.allow('Payments', [ca, key], 0)).toBe(true);

    expect(questions).toHaveLength(1);
    expect(questions[0].message).toContain('Payments');
    expect(questions[0].detail).toContain('/b.key (shown to api.test)');
    expect(questions[0].detail).not.toContain('/ca.pem');
    expect(certificates.approved()).toEqual([ca, key]);
  });

  it('allow_anAllowedFilePairedWithAnotherHost_asksAgain', async () => {
    certificates.approve([key]);

    expect(await certificates.allow('Shared', [{ path: '/b.key', host: '*' }], 0)).toBe(true);

    expect(questions).toHaveLength(1);
    expect(questions[0].detail).toContain('/b.key (shown to every host)');
  });

  it('describe_namesEveryHost_andThePort', () => {
    expect(certificates.describe({ path: '/k', host: '*' })).toBe('/k (shown to every host)');
    expect(certificates.describe({ path: '/k', host: '*', port: 8443 })).toBe(
      '/k (shown to every host, port 8443)',
    );
    expect(certificates.describe({ path: '/k', host: 'a.test', port: 8443 })).toBe(
      '/k (shown to a.test, port 8443)',
    );
    expect(certificates.describe(ca)).toBe('/ca.pem (as an authority)');
  });

  it('allow_requestsThatSkipTheCheck_areAskedAbout_evenWithNoFiles', async () => {
    answer = false;

    expect(await certificates.allow('Shared', [], 2)).toBe(false);

    expect(questions[0].detail).toContain(
      "Requests in this collection that don't check the server's certificate: 2",
    );
  });

  it('allow_whenEverythingIsAllowed_asksNothing', async () => {
    certificates.approve([key]);

    expect(await certificates.allow('Payments', [key], 0)).toBe(true);
    expect(questions).toHaveLength(0);
  });

  it('allow_whenRefused_remembersNothing', async () => {
    answer = false;

    expect(await certificates.allow('Payments', [key], 0)).toBe(false);
    expect(certificates.approved()).toEqual([]);
  });

  it('approved_ignoresWhatIsNotAUse', () => {
    TestBed.inject(Settings).set('apiExplorer.approvedCertificateFiles', [
      { path: 'relative.pem', host: 'a' },
      '/old-style.pem' as unknown as ApiFileUse,
      key,
    ]);

    expect(certificates.approved()).toEqual([key]);
  });

  it('forgetIfUnused_keepsAPassphraseSomethingStillNames_andForgetsOneNothingDoes', async () => {
    const forgotten: string[] = [];
    certificates.forgetPassphrase = (path: string): Promise<void> => {
      forgotten.push(path);
      return Promise.resolve();
    };
    TestBed.inject(Settings).set('apiExplorer.clientCertificates', [
      { id: 's', host: 'a.test', format: 'pem', certPath: '/s.pem', keyPath: '/settings.key' },
    ]);
    const unregister: () => void = certificates.registerSecretPaths((): readonly string[] => [
      '/collection.key',
    ]);

    await certificates.forgetIfUnused('/settings.key');
    await certificates.forgetIfUnused('/collection.key');
    await certificates.forgetIfUnused('/gone.key');
    unregister();
    await certificates.forgetIfUnused('/collection.key');

    expect(forgotten).toEqual(['/gone.key', '/collection.key']);
  });

  it('outsideElectron_keepsNoPassphrase_andSaysSo', async () => {
    expect(await certificates.setPassphrase('/a.key', 'secret')).toBeNull();
    expect(await certificates.status(['/a.key'])).toEqual({ persistent: false, kept: [] });
  });

  it('allow_aCollectionsOwnProxy_isAskedAbout_namingIt', async () => {
    answer = false;

    expect(
      await certificates.allow('Shared', [], 0, {
        via: 'socks5h://ann@p.test:1080',
        bypass: 'a.test',
      }),
    ).toBe(false);

    expect(questions).toHaveLength(1);
    expect(questions[0].message).toContain('connection settings');
    expect(questions[0].detail).toContain('A proxy sees where every request goes');
    expect(questions[0].detail).toContain('whose certificate check is off');
    expect(questions[0].detail).toContain('sign-in headers and tokens');
    expect(questions[0].detail).toContain(
      'Sends its requests through the proxy socks5h://ann@p.test:1080',
    );
    expect(questions[0].detail).toContain(
      'Reaches these hosts directly, not through a proxy: a.test',
    );
  });

  it('allow_goingDirectly_saysItAvoidsTheSettingsProxy', async () => {
    await certificates.allow('Shared', [], 0, { via: null, bypass: '' });

    expect(questions[0].detail).toContain(
      'Sends its requests directly, not through the proxy Settings uses',
    );
  });

  it('proxyPasswords_goOneWayToMain_andOnlyTheirStatusComesBack', async () => {
    const calls: { readonly channel: string; readonly args: readonly unknown[] }[] = [];
    const bridge: Bridge = {
      invoke: <T>(channel: string, ...args: unknown[]): Promise<T> => {
        calls.push({ channel, args });
        const results: Readonly<Record<string, unknown>> = {
          [ApiClientChannel.ProxyPasswordStatus]: {
            persistent: true,
            kept: ['http://ann@p.test:80'],
          },
          [ApiClientChannel.SetProxyPassword]: 'stored',
        };
        const result: unknown = results[channel];
        return Promise.resolve(result as T);
      },
      send: (): void => undefined,
      on: (): (() => void) => (): void => undefined,
    };
    (window as unknown as { bridge: Bridge }).bridge = bridge;
    try {
      const withBridge: ApiCertificates = TestBed.runInInjectionContext(
        (): ApiCertificates => new ApiCertificates(),
      );

      expect(await withBridge.setProxyPassword('http://ann@p.test:80', 'pw')).toBe('stored');
      expect(await withBridge.proxyPasswordStatus(['http://ann@p.test:80'])).toEqual({
        persistent: true,
        kept: ['http://ann@p.test:80'],
      });
      await withBridge.forgetProxyPassword('http://ann@p.test:80');

      expect(calls).toEqual([
        { channel: ApiClientChannel.SetProxyPassword, args: ['http://ann@p.test:80', 'pw'] },
        { channel: ApiClientChannel.ProxyPasswordStatus, args: [['http://ann@p.test:80']] },
        { channel: ApiClientChannel.ForgetProxyPassword, args: ['http://ann@p.test:80'] },
      ]);
    } finally {
      delete (window as unknown as { bridge?: unknown }).bridge;
    }
  });
});
