import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiProxy } from '@shared/api/api-client-types';
import {
  parseProxyAddress,
  proxyCredentialKey,
  type ApiProxyEndpoint,
} from '@shared/api/api-proxy';
import { readCertificateFile } from './api-client-tls';
import {
  createApiTransport,
  redirected,
  type ApiTransport,
  type ProxyServices,
  type SystemProxyResolver,
  type TransportRequest,
  type TransportResponse,
} from './api-client-transport';
import {
  hasOpenssl,
  makeTestPki,
  pkiFile,
  type RunOpenssl,
  type TestPki,
} from './test-pki.testing';
import {
  closedPort,
  startHttpProxy,
  startSocksServer,
  type HttpProxyVisit,
  type SocksVisit,
  type TestProxy,
} from './test-proxies.testing';

/**
 * Runs `openssl` for the test certificates. Here, in the spec, because only specs and the launcher
 * may start programs in the main process's source (#1504).
 * @param args The arguments.
 * @param folder The folder to run it in.
 */
const openssl: RunOpenssl = (args: readonly string[], folder: string): void => {
  execFileSync('openssl', args, { cwd: folder, stdio: 'ignore' });
};

/**
 * What the origin server saw of one request.
 */
interface OriginVisit {
  readonly url: string;
  readonly host: string;
  readonly proxyAuthorization?: string;
  readonly authorization?: string;
}

/**
 * The passwords kept, by `proxyCredentialKey`, standing in for the secure store.
 */
const kept: Map<string, string> = new Map<string, string>();

/**
 * Proxy services over {@link kept}, with no name ever looked up.
 */
const services: ProxyServices = {
  password: (key: string): Promise<string | undefined> => Promise.resolve(kept.get(key)),
  lookup: (): Promise<string> => Promise.reject(new Error('Nothing is looked up here.')),
};

/**
 * Keeps a password for a username on a proxy.
 * @param address The proxy's address.
 * @param username The username.
 * @param password The password.
 */
function keep(address: string, username: string, password: string): void {
  const endpoint: ApiProxyEndpoint | null = parseProxyAddress(address);
  if (endpoint === null) {
    throw new Error(`Not a proxy: ${address}`);
  }
  kept.set(proxyCredentialKey(endpoint, username), password);
}

/**
 * Records what an origin server was sent.
 * @param visits Where it is recorded.
 * @returns Returns the handler, which answers `ok`.
 */
function origin(
  visits: OriginVisit[],
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request: IncomingMessage, response: ServerResponse): void => {
    const proxyAuthorization: string | undefined = request.headers['proxy-authorization'];
    const authorization: string | undefined = request.headers.authorization;
    visits.push({
      url: request.url ?? '',
      host: request.headers.host ?? '',
      ...(proxyAuthorization === undefined ? {} : { proxyAuthorization }),
      ...(authorization === undefined ? {} : { authorization }),
    });
    if (request.url === '/elsewhere') {
      response.statusCode = 302;
      response.setHeader('location', 'http://other.invalid/landed');
      response.end();
      return;
    }
    response.end('ok');
  };
}

describe('createApiTransport through proxies', () => {
  let server: Server;
  let port: number;
  let visits: OriginVisit[];
  let proxies: TestProxy<HttpProxyVisit | SocksVisit>[];
  const sockets: Set<Socket> = new Set<Socket>();

  /**
   * Sends a request through a proxy, with the passwords {@link kept}.
   * @param proxy How it goes.
   * @param overrides The fields to set.
   * @param system Asks the system, for system mode.
   * @returns Returns the response.
   */
  function send(
    proxy: ApiProxy,
    overrides: Partial<TransportRequest> = {},
    system: SystemProxyResolver = (): Promise<string> => Promise.resolve('DIRECT'),
  ): Promise<TransportResponse> {
    const transport: ApiTransport = createApiTransport(system, undefined, services);
    return transport({
      method: 'GET',
      url: 'http://api.invalid/path?q=1',
      headers: {},
      body: null,
      followRedirects: true,
      maxBodyBytes: 1024,
      acceptSelfSigned: 'never',
      proxy,
      signal: new AbortController().signal,
      ...overrides,
    });
  }

  /**
   * Starts a test HTTP proxy that carries everything to the origin, closed after the test.
   * @param credentials The username and password it requires, if any.
   * @returns Returns the proxy.
   */
  async function httpProxy(credentials?: {
    readonly username: string;
    readonly password: string;
  }): Promise<TestProxy<HttpProxyVisit>> {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({
      forwardTo: port,
      ...(credentials === undefined ? {} : { credentials }),
    });
    proxies.push(proxy);
    return proxy;
  }

  /**
   * Starts a test SOCKS5 server that carries everything to the origin, closed after the test.
   * @param credentials The username and password it requires, if any.
   * @returns Returns the server.
   */
  async function socksProxy(credentials?: {
    readonly username: string;
    readonly password: string;
  }): Promise<TestProxy<SocksVisit>> {
    const proxy: TestProxy<SocksVisit> = await startSocksServer({
      forwardTo: port,
      ...(credentials === undefined ? {} : { credentials }),
    });
    proxies.push(proxy);
    return proxy;
  }

  beforeEach(async () => {
    kept.clear();
    visits = [];
    proxies = [];
    server = createServer(origin(visits));
    server.on('connection', (socket: Socket): void => {
      sockets.add(socket);
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await Promise.all(proxies.map((proxy: TestProxy<unknown>): Promise<void> => proxy.close()));
    for (const socket of sockets) {
      socket.destroy();
    }
    sockets.clear();
    await new Promise<void>((resolve: () => void): void => {
      server.close((): void => resolve());
    });
  });

  describe('SOCKS5', () => {
    it('socks5h_carriesThePlainRequest_givingTheProxyTheName', async () => {
      const socks: TestProxy<SocksVisit> = await socksProxy();

      const answer: TransportResponse = await send({
        mode: 'custom',
        address: `socks5h://127.0.0.1:${socks.port}`,
        bypass: '',
      });

      expect(answer.status).toBe(200);
      expect(socks.visits).toEqual([{ methods: [0], type: 3, host: 'api.invalid', port: 80 }]);
      expect(visits).toEqual([{ url: '/path?q=1', host: 'api.invalid' }]);
    });

    it('signsInWithTheKeptPassword', async () => {
      const socks: TestProxy<SocksVisit> = await socksProxy({ username: 'ann', password: 'pw' });
      keep(`socks5h://127.0.0.1:${socks.port}`, 'ann', 'pw');

      const answer: TransportResponse = await send({
        mode: 'custom',
        address: `socks5h://127.0.0.1:${socks.port}`,
        bypass: '',
        username: 'ann',
      });

      expect(answer.status).toBe(200);
      expect(socks.visits[0]).toMatchObject({ credentials: { username: 'ann', password: 'pw' } });
      // The SOCKS password never reaches the server as a header.
      expect(visits[0]).not.toHaveProperty('proxyAuthorization');
    });

    it('aPasswordKeptForSocks5_servesSocks5hToo', async () => {
      const socks: TestProxy<SocksVisit> = await socksProxy({ username: 'ann', password: 'pw' });
      keep(`socks5://127.0.0.1:${socks.port}`, 'ann', 'pw');

      const answer: TransportResponse = await send({
        mode: 'custom',
        address: `socks5h://127.0.0.1:${socks.port}`,
        bypass: '',
        username: 'ann',
      });

      expect(answer.status).toBe(200);
    });

    it('withTheWrongPassword_failsPlainly', async () => {
      const socks: TestProxy<SocksVisit> = await socksProxy({ username: 'ann', password: 'pw' });
      keep(`socks5h://127.0.0.1:${socks.port}`, 'ann', 'nope');

      await expect(
        send({
          mode: 'custom',
          address: `socks5h://127.0.0.1:${socks.port}`,
          bypass: '',
          username: 'ann',
        }),
      ).rejects.toThrow("didn't accept the username and password");
      expect(visits).toEqual([]);
    });

    it('withoutAUsername_whereOneIsNeeded_saysSo', async () => {
      const socks: TestProxy<SocksVisit> = await socksProxy({ username: 'ann', password: 'pw' });

      await expect(
        send({ mode: 'custom', address: `socks5h://127.0.0.1:${socks.port}`, bypass: '' }),
      ).rejects.toThrow('needs a username and password');
    });
  });

  describe('HTTP proxies', () => {
    it('signsInWithBasic_onTheAbsoluteFormRequest_neverPassingItOn', async () => {
      const proxy: TestProxy<HttpProxyVisit> = await httpProxy({ username: 'ann', password: 'pw' });
      keep(`127.0.0.1:${proxy.port}`, 'ann', 'pw');

      const answer: TransportResponse = await send({
        mode: 'custom',
        address: `127.0.0.1:${proxy.port}`,
        bypass: '',
        username: 'ann',
      });

      expect(answer.status).toBe(200);
      expect(proxy.visits).toEqual([
        {
          method: 'GET',
          target: 'http://api.invalid/path?q=1',
          authorization: `Basic ${Buffer.from('ann:pw').toString('base64')}`,
        },
      ]);
      expect(visits[0]).not.toHaveProperty('proxyAuthorization');
    });

    it('a407_saysTheProxyNeedsCredentials', async () => {
      const proxy: TestProxy<HttpProxyVisit> = await httpProxy({ username: 'ann', password: 'pw' });

      await expect(
        send({ mode: 'custom', address: `127.0.0.1:${proxy.port}`, bypass: '' }),
      ).rejects.toThrow('needs a username and password (407 Proxy Authentication Required)');
    });

    it('aUsernameWithNoPasswordKept_signsInWithNothing_andIsToldOneIsNeeded', async () => {
      const proxy: TestProxy<HttpProxyVisit> = await httpProxy({ username: 'ann', password: 'pw' });

      await expect(
        send({ mode: 'custom', address: `127.0.0.1:${proxy.port}`, bypass: '', username: 'ann' }),
      ).rejects.toThrow('needs a username and password');
      expect(proxy.visits[0]).not.toHaveProperty('authorization');
    });

    it('a407ToTheWrongPassword_saysTheyWereRefused', async () => {
      const proxy: TestProxy<HttpProxyVisit> = await httpProxy({ username: 'ann', password: 'pw' });
      keep(`http://127.0.0.1:${proxy.port}`, 'ann', 'nope');

      await expect(
        send({
          mode: 'custom',
          address: `127.0.0.1:${proxy.port}`,
          bypass: '',
          username: 'ann',
        }),
      ).rejects.toThrow("didn't accept the username and password");
    });

    it('aTypedProxyAuthorization_goesToTheProxy_notTheServer', async () => {
      const typed: string = `Basic ${Buffer.from('ann:pw').toString('base64')}`;
      const proxy: TestProxy<HttpProxyVisit> = await httpProxy({ username: 'ann', password: 'pw' });

      await send(
        { mode: 'custom', address: `127.0.0.1:${proxy.port}`, bypass: '' },
        { headers: { 'Proxy-Authorization': typed } },
      );

      expect(proxy.visits[0].authorization).toBe(typed);
      expect(visits[0]).not.toHaveProperty('proxyAuthorization');
    });

    it('aTypedProxyAuthorization_neverGoesToAServerReachedDirectly', async () => {
      await send(
        { mode: 'none', address: '', bypass: '' },
        { url: `http://127.0.0.1:${port}/`, headers: { 'Proxy-Authorization': 'Basic x' } },
      );

      expect(visits).toEqual([{ url: '/', host: `127.0.0.1:${port}` }]);
    });

    it('aRedirectElsewhere_dropsTheServersCredentials_butStillSignsInToTheProxy', async () => {
      const proxy: TestProxy<HttpProxyVisit> = await httpProxy({ username: 'ann', password: 'pw' });
      keep(`127.0.0.1:${proxy.port}`, 'ann', 'pw');

      const answer: TransportResponse = await send(
        { mode: 'custom', address: `127.0.0.1:${proxy.port}`, bypass: '', username: 'ann' },
        { url: 'http://api.invalid/elsewhere', headers: { Authorization: 'Bearer t' } },
      );

      expect(answer.finalUrl).toBe('http://other.invalid/landed');
      expect(visits).toEqual([
        { url: '/elsewhere', host: 'api.invalid', authorization: 'Bearer t' },
        { url: '/landed', host: 'other.invalid' },
      ]);
      expect(
        proxy.visits.map((visit: HttpProxyVisit): boolean => 'authorization' in visit),
      ).toEqual([true, true]);
    });

    it('aTunnel_carriesTheSignInOnTheConnectOnly', async () => {
      const proxy: TestProxy<HttpProxyVisit> = await httpProxy({ username: 'ann', password: 'pw' });
      keep(`127.0.0.1:${proxy.port}`, 'ann', 'pw');

      // The tunnel reaches a plain server, so the TLS inside it fails; the CONNECT is what is checked.
      await expect(
        send(
          { mode: 'custom', address: `127.0.0.1:${proxy.port}`, bypass: '', username: 'ann' },
          { url: 'https://api.invalid/' },
        ),
      ).rejects.toThrow();

      expect(proxy.visits).toEqual([
        {
          method: 'CONNECT',
          target: 'api.invalid:443',
          authorization: `Basic ${Buffer.from('ann:pw').toString('base64')}`,
        },
      ]);
    });

    it('aTunnelRefusedWith407_saysTheProxyNeedsCredentials', async () => {
      const proxy: TestProxy<HttpProxyVisit> = await httpProxy({ username: 'ann', password: 'pw' });

      await expect(
        send(
          { mode: 'custom', address: `127.0.0.1:${proxy.port}`, bypass: '' },
          { url: 'https://api.invalid/' },
        ),
      ).rejects.toThrow('needs a username and password (407');
    });
  });

  describe('the system list', () => {
    it('anUnreachableProxy_isPassedOverForTheNext', async () => {
      const dead: number = await closedPort();
      const socks: TestProxy<SocksVisit> = await socksProxy();

      const answer: TransportResponse = await send(
        { mode: 'system', address: '', bypass: '' },
        {},
        (): Promise<string> =>
          Promise.resolve(`PROXY 127.0.0.1:${dead}; SOCKS5 127.0.0.1:${socks.port}; DIRECT`),
      );

      expect(answer.status).toBe(200);
      expect(socks.visits).toHaveLength(1);
    });

    it('aSocksEntryThatFailsItsHandshake_isPassedOverForTheNext', async () => {
      const notSocks: TestProxy<HttpProxyVisit> = await httpProxy();
      const socks: TestProxy<SocksVisit> = await socksProxy();

      const answer: TransportResponse = await send(
        { mode: 'system', address: '', bypass: '' },
        {},
        (): Promise<string> =>
          Promise.resolve(`SOCKS 127.0.0.1:${notSocks.port}; SOCKS5 127.0.0.1:${socks.port}`),
      );

      expect(answer.status).toBe(200);
      expect(socks.visits).toHaveLength(1);
    });

    it('aProxyThatAnswers_isNotPassedOver_evenWithA407', async () => {
      const first: TestProxy<HttpProxyVisit> = await httpProxy({ username: 'a', password: 'b' });
      const second: TestProxy<HttpProxyVisit> = await httpProxy();

      await expect(
        send({ mode: 'system', address: '', bypass: '' }, {}, (): Promise<string> =>
          Promise.resolve(`PROXY 127.0.0.1:${first.port}; PROXY 127.0.0.1:${second.port}`),
        ),
      ).rejects.toThrow('407');
      expect(second.visits).toEqual([]);
    });

    it('everyProxyUnreachable_saysWhichWasTriedLast', async () => {
      const dead: number = await closedPort();
      const deader: number = await closedPort();

      await expect(
        send({ mode: 'system', address: '', bypass: '' }, {}, (): Promise<string> =>
          Promise.resolve(`PROXY 127.0.0.1:${dead}; PROXY 127.0.0.1:${deader}`),
        ),
      ).rejects.toThrow(`Couldn't reach the proxy at http://127.0.0.1:${deader}`);
    });

    it('theSystemsProxies_areNeverGivenTheCustomPassword', async () => {
      const proxy: TestProxy<HttpProxyVisit> = await httpProxy();
      keep(`127.0.0.1:${proxy.port}`, 'ann', 'pw');

      await send(
        { mode: 'system', address: '', bypass: '', username: 'ann' },
        {},
        (): Promise<string> => Promise.resolve(`PROXY 127.0.0.1:${proxy.port}`),
      );

      expect(proxy.visits[0]).not.toHaveProperty('authorization');
    });
  });
});

describe('redirected and proxy credentials', () => {
  it('redirected_toAnotherOrigin_dropsAProxyAuthorizationToo', () => {
    expect(
      redirected(
        {
          method: 'GET',
          url: 'https://a.test/',
          headers: { 'Proxy-Authorization': 'Basic x' },
          body: null,
        },
        302,
        'https://b.test/',
      ).headers,
    ).toEqual({});
  });
});

describe.skipIf(!hasOpenssl(openssl))('createApiTransport through proxies, over TLS', () => {
  let pki: TestPki;
  let secure: HttpsServer;
  let plain: Server;
  let visits: OriginVisit[];
  const sockets: Set<Socket> = new Set<Socket>();
  const proxies: TestProxy<unknown>[] = [];

  /**
   * Sends a GET through a proxy.
   * @param proxy How it goes.
   * @param overrides The fields to set.
   * @returns Returns the response.
   */
  function send(
    proxy: ApiProxy,
    overrides: Partial<TransportRequest> = {},
  ): Promise<TransportResponse> {
    const transport: ApiTransport = createApiTransport(
      (): Promise<string> => Promise.resolve('DIRECT'),
      {
        read: readCertificateFile,
        passphrase: (): Promise<undefined> => Promise.resolve(undefined),
      },
      services,
    );
    return transport({
      method: 'GET',
      url: 'https://api.invalid/',
      headers: {},
      body: null,
      followRedirects: true,
      maxBodyBytes: 1024,
      acceptSelfSigned: 'never',
      proxy,
      signal: new AbortController().signal,
      ...overrides,
    });
  }

  /**
   * Starts a listener and tracks its connections.
   * @param listener The server.
   * @returns Returns a promise resolving its port.
   */
  async function listen(listener: Server | HttpsServer): Promise<number> {
    listener.on('connection', (socket: Socket): void => {
      sockets.add(socket);
    });
    await new Promise<void>((resolve: () => void): void => {
      listener.listen(0, '127.0.0.1', resolve);
    });
    return (listener.address() as AddressInfo).port;
  }

  let securePort: number;
  let plainPort: number;

  beforeAll(async () => {
    pki = makeTestPki(openssl);
    visits = [];
    secure = createHttpsServer(
      { cert: pkiFile(pki.serverCert), key: pkiFile(pki.serverKey) },
      origin(visits),
    );
    plain = createServer(origin(visits));
    securePort = await listen(secure);
    plainPort = await listen(plain);
  });

  afterEach(async () => {
    visits.splice(0);
    await Promise.all(
      proxies.splice(0).map((proxy: TestProxy<unknown>): Promise<void> => proxy.close()),
    );
  });

  afterAll(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    await Promise.all(
      [secure, plain].map(
        (listener: Server | HttpsServer): Promise<void> =>
          new Promise<void>((resolve: () => void): void => {
            listener.close((): void => resolve());
          }),
      ),
    );
    rmSync(pki.folder, { recursive: true, force: true });
  });

  it('httpsOverSocks_speaksTlsToTheServerThroughTheProxy', async () => {
    const socks: TestProxy<SocksVisit> = await startSocksServer({ forwardTo: securePort });
    proxies.push(socks);

    const answer: TransportResponse = await send(
      { mode: 'custom', address: `socks5h://127.0.0.1:${socks.port}`, bypass: '' },
      // The test server's certificate names localhost, not api.invalid.
      { verifyTls: false, headers: { 'Proxy-Authorization': 'Basic x' } },
    );

    expect(answer.status).toBe(200);
    expect(answer.unverified).toBe(true);
    expect(socks.visits[0]).toMatchObject({ host: 'api.invalid', port: 443 });
    expect(visits[0]).not.toHaveProperty('proxyAuthorization');
  });

  it('httpsOverSocks_stillChecksTheServersCertificate', async () => {
    const socks: TestProxy<SocksVisit> = await startSocksServer({ forwardTo: securePort });
    proxies.push(socks);

    await expect(
      send(
        { mode: 'custom', address: `socks5h://127.0.0.1:${socks.port}`, bypass: '' },
        { tls: { clientCertificates: [], caPaths: [pki.ca] } },
      ),
    ).rejects.toThrow(/certificate|altnames|api\.invalid/i);
  });

  it('anHttpsProxy_isReachedOverTls_verifiedByTheAuthority', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({
      forwardTo: plainPort,
      tls: { cert: pkiFile(pki.serverCert), key: pkiFile(pki.serverKey) },
      credentials: { username: 'ann', password: 'pw' },
    });
    proxies.push(proxy);
    keep(`https://localhost:${proxy.port}`, 'ann', 'pw');

    const answer: TransportResponse = await send(
      { mode: 'custom', address: `https://localhost:${proxy.port}`, bypass: '', username: 'ann' },
      {
        url: 'http://api.invalid/x',
        tls: { clientCertificates: [], caPaths: [], proxyCaPaths: [pki.ca] },
      },
    );

    expect(answer.status).toBe(200);
    expect(answer.unverified).toBe(false);
    expect(proxy.visits[0]).toMatchObject({ method: 'GET', target: 'http://api.invalid/x' });
    expect(visits[0]).not.toHaveProperty('proxyAuthorization');
  });

  it('anHttpsProxy_tunnelsToAnHttpsServer', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({
      forwardTo: securePort,
      tls: { cert: pkiFile(pki.serverCert), key: pkiFile(pki.serverKey) },
    });
    proxies.push(proxy);

    const answer: TransportResponse = await send(
      { mode: 'custom', address: `https://localhost:${proxy.port}`, bypass: '' },
      { verifyTls: false, tls: { clientCertificates: [], caPaths: [], proxyCaPaths: [pki.ca] } },
    );

    expect(answer.status).toBe(200);
    expect(proxy.visits[0]).toMatchObject({ method: 'CONNECT', target: 'api.invalid:443' });
  });

  it('anHttpsProxy_whoseCertificateDoesntVerify_isRefused', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({
      forwardTo: plainPort,
      tls: { cert: pkiFile(pki.serverCert), key: pkiFile(pki.serverKey) },
    });
    proxies.push(proxy);

    await expect(
      send(
        { mode: 'custom', address: `https://localhost:${proxy.port}`, bypass: '' },
        { url: 'http://api.invalid/x' },
      ),
    ).rejects.toThrow(/certificate/i);
    expect(proxy.visits).toEqual([]);
  });

  it('anHttpsProxyOnThisMachine_followsTheLocalhostPolicy_andSaysItWentUnverified', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({
      forwardTo: plainPort,
      tls: { cert: pkiFile(pki.serverCert), key: pkiFile(pki.serverKey) },
    });
    proxies.push(proxy);

    const answer: TransportResponse = await send(
      { mode: 'custom', address: `https://localhost:${proxy.port}`, bypass: '' },
      { url: 'http://api.invalid/x', acceptSelfSigned: 'localhost' },
    );

    expect(answer.status).toBe(200);
    expect(answer.unverified).toBe(true);
  });

  /**
   * Starts an HTTPS proxy signed by the test authority, requiring a sign-in, closed after the test.
   * @returns Returns the proxy, with its password kept.
   */
  async function signedInHttpsProxy(): Promise<TestProxy<HttpProxyVisit>> {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({
      forwardTo: plainPort,
      tls: { cert: pkiFile(pki.serverCert), key: pkiFile(pki.serverKey) },
      credentials: { username: 'ann', password: 'pw' },
    });
    proxies.push(proxy);
    keep(`https://localhost:${proxy.port}`, 'ann', 'pw');
    return proxy;
  }

  it('aRequestsOwnVerifyOff_neverTurnsOffTheProxysCheck', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await signedInHttpsProxy();

    await expect(
      send(
        { mode: 'custom', address: `https://localhost:${proxy.port}`, bypass: '', username: 'ann' },
        { url: 'http://api.invalid/x', verifyTls: false },
      ),
    ).rejects.toThrow(/certificate/i);
    expect(proxy.visits).toEqual([]);
  });

  it('aCollectionsAuthority_neverVouchesForTheProxy', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await signedInHttpsProxy();

    await expect(
      send(
        { mode: 'custom', address: `https://localhost:${proxy.port}`, bypass: '', username: 'ann' },
        { url: 'http://api.invalid/x', tls: { clientCertificates: [], caPaths: [pki.ca] } },
      ),
    ).rejects.toThrow(/certificate/i);
    expect(proxy.visits).toEqual([]);
  });

  it('aPassword_isNeverSentToAProxyWhoseCertificateIsntChecked', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await signedInHttpsProxy();

    await expect(
      send(
        { mode: 'custom', address: `https://localhost:${proxy.port}`, bypass: '', username: 'ann' },
        { url: 'http://api.invalid/x', acceptSelfSigned: 'always' },
      ),
    ).rejects.toThrow("won't send a password to the proxy");
    await expect(
      send(
        { mode: 'custom', address: `https://localhost:${proxy.port}`, bypass: '' },
        {
          url: 'http://api.invalid/x',
          acceptSelfSigned: 'always',
          headers: { 'Proxy-Authorization': 'Basic x' },
        },
      ),
    ).rejects.toThrow("won't send a password to the proxy");
    expect(proxy.visits).toEqual([]);
  });
});
