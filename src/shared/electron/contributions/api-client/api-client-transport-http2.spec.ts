import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import {
  constants as http2Constants,
  createSecureServer,
  type Http2SecureServer,
  type Http2ServerRequest,
  type Http2ServerResponse,
  type Http2Session,
} from 'node:http2';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import type { PeerCertificate, TLSSocket } from 'node:tls';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiProxy } from '@shared/api/api-client-types';
import { readCertificateFile } from './api-client-tls';
import {
  createApiTransport,
  http2Headers,
  identifiedAs,
  type ApiTransport,
  type ProxyServices,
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
 * What a test server saw of one request.
 */
interface Visit {
  readonly server: 'h2' | 'h1';
  readonly version: string;
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
  readonly peer: string;
  readonly servername: string | false | null | undefined;
}

/**
 * Proxy services with no passwords and no names looked up.
 */
const services: ProxyServices = {
  password: (): Promise<undefined> => Promise.resolve(undefined),
  lookup: (): Promise<string> => Promise.reject(new Error('Nothing is looked up here.')),
};

describe('http2Headers', () => {
  it('http2Headers_lowerCasesNames_andLeavesTheConnectionsOwnOut', () => {
    expect(
      http2Headers(
        new URL('https://api.test:8443/a?b=1'),
        'POST',
        {
          Host: 'other.test',
          Connection: 'keep-alive',
          'Keep-Alive': 'timeout=5',
          'Proxy-Connection': 'keep-alive',
          'Transfer-Encoding': 'chunked',
          Upgrade: 'h2c',
          TE: 'trailers',
          'X-Thing': 'A',
          'x-thing': 'B',
        },
        'hello',
      ),
    ).toEqual({
      ':method': 'POST',
      ':scheme': 'https',
      ':authority': 'other.test',
      ':path': '/a?b=1',
      te: 'trailers',
      'x-thing': 'A, B',
      'content-length': '5',
    });
  });

  it('http2Headers_putsThePseudoHeadersLast', () => {
    const keys: readonly string[] = Object.keys(
      http2Headers(new URL('https://api.test/'), 'GET', { 'X-A': '1', Accept: '*/*' }, null),
    );

    expect(keys.slice(-4)).toEqual([':method', ':scheme', ':authority', ':path']);
    expect(keys.slice(0, 2)).toEqual(['x-a', 'accept']);
  });

  it('http2Headers_aBlankHost_isNone', () => {
    const headers: Record<string, unknown> = http2Headers(
      new URL('https://api.test:8443/'),
      'GET',
      { Host: '  ' },
      null,
    );

    expect(headers[':authority']).toBe('api.test:8443');
    expect(
      http2Headers(new URL('https://api.test/'), 'GET', { host: ' other.test ' }, null)[
        ':authority'
      ],
    ).toBe('other.test');
  });

  it('http2Headers_refusesMoreThanOneHost', () => {
    expect(() =>
      http2Headers(new URL('https://api.test/'), 'GET', { Host: 'a.test', host: 'b.test' }, null),
    ).toThrow('A request can have only one Host header');
  });

  it('http2Headers_withoutAHost_namesTheUrlsHost_andDropsATeOtherThanTrailers', () => {
    expect(
      http2Headers(
        new URL('https://api.test/'),
        'GET',
        { te: 'gzip', 'Content-Length': '0' },
        null,
      ),
    ).toEqual({
      ':method': 'GET',
      ':scheme': 'https',
      ':authority': 'api.test',
      ':path': '/',
      'content-length': '0',
    });
  });
});

describe('http2Headers, refusing what HTTP/1.1 would', () => {
  const url: URL = new URL('https://api.test/a');

  it('http2Headers_refusesAHeaderNamedLikeAPseudoHeader', () => {
    expect(() => http2Headers(url, 'GET', { ':method': 'DELETE' }, null)).toThrow(
      /":method" can't be sent as a header/,
    );
    expect(() => http2Headers(url, 'GET', { ':path': '/admin' }, null)).toThrow(/HTTP\/2's own/);
  });

  it('http2Headers_refusesALineBreakInAValue', () => {
    expect(() => http2Headers(url, 'GET', { 'X-A': 'one\r\nx-b: two' }, null)).toThrow(
      /line break/,
    );
    expect(() => http2Headers(url, 'GET', { 'X-A': 'one\ntwo' }, null)).toThrow(/line break/);
  });

  it('http2Headers_joinsCookiesWithASemicolon_andDropsHttp2Settings', () => {
    expect(
      http2Headers(
        url,
        'GET',
        { Cookie: 'a=1', cookie: 'b=2', 'HTTP2-Settings': 'AAMAAABkAAQAAP__' },
        null,
      ),
    ).toEqual({
      cookie: 'a=1; b=2',
      ':method': 'GET',
      ':scheme': 'https',
      ':authority': 'api.test',
      ':path': '/a',
    });
  });
});

describe('identifiedAs', () => {
  it('identifiedAs_namesAServerWithoutAFinalDot_andAnAddressNotAtAll', () => {
    expect(identifiedAs('api.test').servername).toBe('api.test');
    expect(identifiedAs('api.test.').servername).toBe('api.test');
    expect(identifiedAs('127.0.0.1').servername).toBe('');
    expect(identifiedAs('::1').servername).toBe('');
  });

  it('identifiedAs_checksTheCertificateAgainstTheName_withOrWithoutAFinalDot', () => {
    const certificate: PeerCertificate = {
      subject: { CN: 'api.test' },
      subjectaltname: 'DNS:api.test',
    } as PeerCertificate;

    for (const name of ['api.test', 'api.test.']) {
      expect(identifiedAs(name).checkServerIdentity?.('ignored', certificate)).toBeUndefined();
    }
    expect(
      identifiedAs('other.test').checkServerIdentity?.('api.test', certificate),
    ).toBeInstanceOf(Error);
  });
});

describe.skipIf(!hasOpenssl(openssl))('createApiTransport over HTTP/2', () => {
  let pki: TestPki;
  let h2: Http2SecureServer;
  let h1: HttpsServer;
  let plain: HttpServer;
  let plainPort: number;
  let h2Port: number;
  let h1Port: number;
  /**
   * The same two servers on IPv6's loopback, an address their certificate doesn't name, or null
   * where this machine has no IPv6 loopback.
   */
  let v6: {
    readonly h2: Http2SecureServer;
    readonly h1: HttpsServer;
    readonly h2Port: number;
    readonly h1Port: number;
  } | null;
  let visits: Visit[];
  let sessions: Http2Session[];
  /**
   * The server's sockets opened in the running test.
   */
  let opened: Socket[];
  const sockets: Set<Socket> = new Set<Socket>();
  const proxies: TestProxy<unknown>[] = [];

  /**
   * Sends a GET to the HTTP/2 server, directly.
   * @param overrides The fields to set.
   * @param proxy How it goes.
   * @returns Returns the response.
   */
  function send(
    overrides: Partial<TransportRequest> = {},
    proxy: ApiProxy = { mode: 'none', address: '', bypass: '' },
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
      url: `https://localhost:${h2Port}/`,
      headers: {},
      body: null,
      followRedirects: true,
      maxBodyBytes: 1024,
      acceptSelfSigned: 'never',
      tls: { clientCertificates: [], caPaths: [pki.ca] },
      proxy,
      signal: new AbortController().signal,
      ...overrides,
    });
  }

  /**
   * Reads a response's body as text.
   * @param response The response.
   * @returns Returns the text.
   */
  function text(response: TransportResponse): string {
    return new TextDecoder().decode(response.body);
  }

  /**
   * Answers a request to either server, the same way whichever protocol it came by.
   * @param server Which server.
   * @param request The request.
   * @param response The response.
   */
  function answer(
    server: 'h2' | 'h1',
    request: IncomingMessage | Http2ServerRequest,
    response: ServerResponse | Http2ServerResponse,
  ): void {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer): void => {
      chunks.push(chunk);
    });
    request.on('end', (): void => {
      const path: string = request.url ?? '/';
      const peer: string = String(
        (request.socket as TLSSocket).getPeerCertificate?.()?.subject?.CN ?? '',
      );
      const servername: string | false | null | undefined = (request.socket as TLSSocket)
        .servername;
      visits.push({
        servername,
        server,
        version: request.httpVersion,
        method: request.method ?? '',
        path,
        headers: { ...request.headers },
        body: Buffer.concat(chunks).toString('utf8'),
        peer,
      });
      const reply: ServerResponse = response as ServerResponse;
      if (path === '/gzip') {
        reply.setHeader('content-encoding', 'gzip');
        reply.end(gzipSync('zipped'));
      } else if (path === '/br') {
        reply.setHeader('content-encoding', 'br');
        reply.end(brotliCompressSync('brotli'));
      } else if (path === '/big') {
        reply.end('x'.repeat(4096));
      } else if (path === '/slow') {
        reply.writeHead(200);
        reply.write('a');
      } else if (path === '/hang') {
        // Never answers.
      } else if (path === '/reset') {
        // Part of a body of no stated length, then a reset where its end would be.
        reply.writeHead(200);
        reply.write('partial');
        setTimeout((): void => {
          (response as Http2ServerResponse).stream.close(http2Constants.NGHTTP2_CANCEL);
        }, 20);
      } else if (path === '/short') {
        // Less than the stated length, then a reset with NO_ERROR where the rest should be.
        reply.writeHead(200, { 'content-length': '100' });
        reply.write('partial');
        setTimeout((): void => {
          (response as Http2ServerResponse).stream.close(http2Constants.NGHTTP2_NO_ERROR);
        }, 20);
      } else if (path === '/stated') {
        reply.writeHead(200, { 'content-length': '5' });
        reply.end(request.method === 'HEAD' ? undefined : 'hello');
      } else if (path === '/refuse') {
        (response as Http2ServerResponse).stream.close(http2Constants.NGHTTP2_NO_ERROR);
      } else if (path === '/same') {
        reply.writeHead(302, { location: '/landed' });
        reply.end();
      } else if (path === '/to-h1') {
        reply.writeHead(307, { location: `https://localhost:${h1Port}/landed` });
        reply.end();
      } else {
        reply.setHeader('set-cookie', ['a=1', 'b=2']);
        reply.end(`hello over ${request.httpVersion}`);
      }
    });
  }

  /**
   * Starts a listener and tracks its connections.
   * @param listener The server.
   * @param host The address to listen on.
   * @returns Returns a promise resolving its port, or rejecting where the address can't be had.
   */
  async function listen(
    listener: Http2SecureServer | HttpsServer | HttpServer,
    host: string = '127.0.0.1',
  ): Promise<number> {
    listener.on('connection', (socket: Socket): void => {
      sockets.add(socket);
      opened.push(socket);
    });
    listener.on('secureConnection', (socket: Socket): void => {
      sockets.add(socket);
    });
    await new Promise<void>((resolve: () => void, reject: (reason: Error) => void): void => {
      listener.once('error', reject);
      listener.listen(0, host, (): void => {
        listener.off('error', reject);
        resolve();
      });
    });
    return (listener.address() as AddressInfo).port;
  }

  /**
   * Makes the server that offers HTTP/2. It asks for a client certificate, but doesn't need one, so
   * mutual TLS can be seen over HTTP/2.
   * @param credentials Its certificate and key.
   * @returns Returns the server, not yet listening.
   */
  function h2Server(credentials: {
    readonly cert: Buffer;
    readonly key: Buffer;
  }): Http2SecureServer {
    const server: Http2SecureServer = createSecureServer(
      {
        ...credentials,
        ca: pkiFile(pki.ca),
        requestCert: true,
        rejectUnauthorized: false,
        allowHTTP1: true,
      },
      (request: Http2ServerRequest, response: Http2ServerResponse): void => {
        answer('h2', request, response);
      },
    );
    server.on('session', (session: Http2Session): void => {
      sessions.push(session);
    });
    return server;
  }

  /**
   * Makes the server that speaks only HTTP/1.1.
   * @param credentials Its certificate and key.
   * @returns Returns the server, not yet listening.
   */
  function h1Server(credentials: { readonly cert: Buffer; readonly key: Buffer }): HttpsServer {
    return createHttpsServer(credentials, (request: IncomingMessage, response: ServerResponse) => {
      answer('h1', request, response);
    });
  }

  /**
   * Waits for a condition, polling.
   * @param condition The condition.
   */
  async function until(condition: () => boolean): Promise<void> {
    for (let tries: number = 0; tries < 200 && !condition(); tries += 1) {
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 10);
      });
    }
    expect(condition()).toBe(true);
  }

  beforeAll(async () => {
    pki = makeTestPki(openssl);
    const credentials: { readonly cert: Buffer; readonly key: Buffer } = {
      cert: pkiFile(pki.serverCert),
      key: pkiFile(pki.serverKey),
    };
    h2 = h2Server(credentials);
    h1 = h1Server(credentials);
    h2Port = await listen(h2);
    h1Port = await listen(h1);
    plain = createHttpServer((request: IncomingMessage, response: ServerResponse) => {
      answer('h1', request, response);
    });
    plainPort = await listen(plain);
    const h2v6: Http2SecureServer = h2Server(credentials);
    const h1v6: HttpsServer = h1Server(credentials);
    try {
      v6 = {
        h2: h2v6,
        h1: h1v6,
        h2Port: await listen(h2v6, '::1'),
        h1Port: await listen(h1v6, '::1'),
      };
    } catch {
      h2v6.close();
      h1v6.close();
      v6 = null;
    }
  });

  beforeEach(() => {
    visits = [];
    sessions = [];
    opened = [];
  });

  afterEach(async () => {
    await Promise.all(
      proxies.splice(0).map((proxy: TestProxy<unknown>): Promise<void> => proxy.close()),
    );
  });

  afterAll(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    await Promise.all(
      [h2, h1, plain, ...(v6 === null ? [] : [v6.h2, v6.h1])].map(
        (listener: Http2SecureServer | HttpsServer | HttpServer): Promise<void> =>
          new Promise<void>((resolve: () => void): void => {
            listener.close((): void => resolve());
          }),
      ),
    );
    rmSync(pki.folder, { recursive: true, force: true });
  });

  it('aServerThatPicksH2_isSpokenToOverHttp2', async () => {
    const response: TransportResponse = await send();

    expect(response.protocol).toBe('HTTP/2');
    expect(response.status).toBe(200);
    expect(response.statusText).toBe('OK');
    expect(text(response)).toBe('hello over 2.0');
    expect(response.headers['set-cookie']).toBe('a=1, b=2');
    expect(response.headers).not.toHaveProperty(':status');
    expect(response.unverified).toBe(false);
    expect(response.firstByteMs).toBeGreaterThan(0);
  });

  it('aServerThatDoesntOfferH2_isSpokenToOverHttp11', async () => {
    const response: TransportResponse = await send({ url: `https://localhost:${h1Port}/` });

    expect(response.protocol).toBe('HTTP/1.1');
    expect(text(response)).toBe('hello over 1.1');
  });

  it('withHttp2NotAllowed_speaksHttp11_evenToAServerThatOffersIt', async () => {
    const response: TransportResponse = await send({ allowHttp2: false });

    expect(response.protocol).toBe('HTTP/1.1');
    expect(text(response)).toBe('hello over 1.1');
  });

  it('plainHttp_isNeverOfferedHttp2', async () => {
    // No h2c: an http:// address goes as HTTP/1.1.
    const response: TransportResponse = await send({ url: `http://localhost:${plainPort}/` });

    expect(response.protocol).toBe('HTTP/1.1');
    expect(visits[0]).toMatchObject({ version: '1.1' });
    expect(visits[0].headers).not.toHaveProperty('upgrade');
    expect(visits[0].headers).not.toHaveProperty('http2-settings');
  });

  it('aResetMidBody_rejects_ratherThanPassingForTheWholeBody', async () => {
    await expect(send({ url: `https://localhost:${h2Port}/reset` })).rejects.toThrow(
      /reset the HTTP\/2 stream.*\(CANCEL\)/,
    );
  });

  it('aBodyShortOfItsStatedLength_rejects_evenWhenTheResetSaysNoError', async () => {
    await expect(send({ url: `https://localhost:${h2Port}/short` })).rejects.toThrow(
      'The response ended after 7 of the 100 bytes it stated',
    );
  });

  it('aBodyOfItsStatedLength_andAHeadWithNone_areWhole', async () => {
    const whole: TransportResponse = await send({ url: `https://localhost:${h2Port}/stated` });
    const head: TransportResponse = await send({
      method: 'HEAD',
      url: `https://localhost:${h2Port}/stated`,
    });

    expect(text(whole)).toBe('hello');
    expect(head.protocol).toBe('HTTP/2');
    expect(head.body.byteLength).toBe(0);
  });

  it('moreThanOneHost_isRefused_overEitherProtocol', async () => {
    for (const allowHttp2 of [true, false]) {
      await expect(
        send({ headers: { Host: 'localhost', host: 'other.test' }, allowHttp2 }),
      ).rejects.toThrow('A request can have only one Host header');
    }
    expect(visits).toEqual([]);
  });

  it('aStreamClosedBeforeAnyAnswer_rejects_ratherThanHanging', async () => {
    await expect(send({ url: `https://localhost:${h2Port}/refuse` })).rejects.toThrow(
      /closed the HTTP\/2 stream without answering/,
    );
  });

  it('aHeaderNodeRefuses_rejects_andClosesTheConnection', async () => {
    await expect(send({ headers: { 'bad name': 'x' } })).rejects.toThrow();

    // The connection was made (the header is refused only once h2 is picked), and is closed again:
    // the server sees its end of it go.
    await until((): boolean => opened.length === 1);
    await until((): boolean => opened.every((socket: Socket): boolean => socket.destroyed));
  });

  it('aHeaderNamedLikeAPseudoHeader_isRefused_beforeAnythingIsSent', async () => {
    await expect(send({ headers: { ':path': '/admin' } })).rejects.toThrow(/HTTP\/2's own/);
    expect(visits).toEqual([]);
  });

  it('aTypedHost_isSent_butTheCertificateIsCheckedAgainstTheUrlsHost', async () => {
    // The certificate names localhost, not the Host: as curl has it, the URL's host decides.
    for (const [port, allowHttp2] of [
      [h2Port, true],
      [h1Port, true],
      [h2Port, false],
    ] as const) {
      visits = [];
      const response: TransportResponse = await send({
        url: `https://localhost:${port}/`,
        headers: { Host: 'wrong.test' },
        allowHttp2,
      });

      expect(response.status).toBe(200);
      expect(visits[0].servername).toBe('localhost');
      expect(visits[0].headers[visits[0].version === '2.0' ? ':authority' : 'host']).toBe(
        'wrong.test',
      );
    }
  });

  it('aUrlHostTheCertificateDoesntName_isRefused_evenWithATypedHostItDoes', async ({ skip }) => {
    // The certificate names localhost and 127.0.0.1, but not ::1.
    if (v6 === null) {
      skip('This machine has no IPv6 loopback.');
      return;
    }
    for (const [port, allowHttp2] of [
      [v6.h2Port, true],
      [v6.h1Port, true],
      [v6.h2Port, false],
    ] as const) {
      await expect(
        send({ url: `https://[::1]:${port}/`, headers: { Host: 'localhost' }, allowHttp2 }),
      ).rejects.toThrow(/::1|altnames/i);
    }
    expect(visits).toEqual([]);
  });

  it('aUrlHostTheCertificateDoesntName_unverified_isStillReachedOverHttp11', async ({ skip }) => {
    if (v6 === null) {
      skip('This machine has no IPv6 loopback.');
      return;
    }
    const response: TransportResponse = await send({
      url: `https://[::1]:${v6.h1Port}/`,
      verifyTls: false,
      allowHttp2: false,
    });

    expect(response.status).toBe(200);
    expect(response.unverified).toBe(true);
    expect(text(response)).toBe('hello over 1.1');
  });

  it('eachSendOverHttp11_opensItsOwnConnection', async () => {
    for (const url of [`https://localhost:${h1Port}/`, `http://localhost:${plainPort}/`]) {
      opened = [];
      await send({ url, allowHttp2: false });
      await send({ url, allowHttp2: false });

      expect(opened).toHaveLength(2);
    }
  });

  it('anAddress_sendsNoServerName_whateverHostIsTyped', async () => {
    // An address goes with no name (SNI carries none for one), whatever Host was typed.
    for (const [port, allowHttp2] of [
      [h2Port, true],
      [h1Port, true],
      [h2Port, false],
    ] as const) {
      visits = [];
      const response: TransportResponse = await send({
        url: `https://127.0.0.1:${port}/`,
        headers: { Host: `localhost:${port}` },
        allowHttp2,
      });

      expect(response.status).toBe(200);
      expect(visits[0].servername).toBeFalsy();
    }
  });

  it('throughATunnel_aTypedHostTheCertificateNames_doesntPassAUrlHostItDoesnt', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({ forwardTo: h2Port });
    proxies.push(proxy);

    for (const allowHttp2 of [true, false]) {
      await expect(
        send(
          { url: 'https://api.invalid/', headers: { Host: 'localhost' }, allowHttp2 },
          { mode: 'custom', address: `http://127.0.0.1:${proxy.port}`, bypass: '' },
        ),
      ).rejects.toThrow(/api\.invalid|altnames/i);
    }
    expect(visits).toEqual([]);
  });

  it('aHostTheCertificateDoesntName_failsVerificationOverHttp2', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({ forwardTo: h2Port });
    proxies.push(proxy);

    await expect(
      send(
        { url: 'https://api.invalid/' },
        { mode: 'custom', address: `http://127.0.0.1:${proxy.port}`, bypass: '' },
      ),
    ).rejects.toThrow(/api\.invalid|altnames/i);
  });

  it('anIpAddressThroughATunnel_isCheckedAgainstTheAddress_notTheProxysName', async () => {
    // The proxy is called localhost, which the server's certificate names; the address isn't.
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({ forwardTo: h2Port });
    proxies.push(proxy);

    for (const allowHttp2 of [true, false]) {
      await expect(
        send(
          { url: 'https://10.0.0.1/', allowHttp2 },
          { mode: 'custom', address: `http://localhost:${proxy.port}`, bypass: '' },
        ),
      ).rejects.toThrow(/10\.0\.0\.1|altnames/i);
    }
    expect(proxy.visits.map((visit: HttpProxyVisit): string => visit.target)).toEqual([
      '10.0.0.1:443',
      '10.0.0.1:443',
    ]);
  });

  it('translatesTheHeaders_andPostsTheBody', async () => {
    const response: TransportResponse = await send({
      method: 'POST',
      url: `https://localhost:${h2Port}/echo`,
      headers: {
        Host: 'custom.test',
        Connection: 'keep-alive',
        'Keep-Alive': 'timeout=5',
        'Transfer-Encoding': 'chunked',
        Upgrade: 'websocket',
        'X-Thing': 'A',
        'Content-Type': 'text/plain',
      },
      body: 'héllo',
    });

    expect(response.protocol).toBe('HTTP/2');
    const visit: Visit = visits[0];
    expect(visit).toMatchObject({ server: 'h2', version: '2.0', method: 'POST', body: 'héllo' });
    expect(visit.headers[':authority']).toBe('custom.test');
    expect(visit.headers['x-thing']).toBe('A');
    expect(visit.headers['content-type']).toBe('text/plain');
    expect(visit.headers['content-length']).toBe('6');
    expect(visit.headers['user-agent']).toBe('ONIXLabs Studio');
    for (const name of ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'host']) {
      expect(visit.headers).not.toHaveProperty(name);
    }
  });

  it('decodesGzipAndBrotli', async () => {
    expect(text(await send({ url: `https://localhost:${h2Port}/gzip` }))).toBe('zipped');
    expect(text(await send({ url: `https://localhost:${h2Port}/br` }))).toBe('brotli');
  });

  it('cutsALongBodyAtTheLimit_andClosesTheSession', async () => {
    const response: TransportResponse = await send({
      url: `https://localhost:${h2Port}/big`,
      maxBodyBytes: 100,
    });

    expect(response.protocol).toBe('HTTP/2');
    expect(response.truncated).toBe(true);
    expect(response.body.byteLength).toBe(100);
    await until((): boolean => sessions.every((session: Http2Session): boolean => session.closed));
  });

  it('closesTheSession_onceTheResponseIsRead', async () => {
    await send();

    expect(sessions).toHaveLength(1);
    await until((): boolean => sessions[0].closed || sessions[0].destroyed);
  });

  it('aTimeoutWhileWaiting_rejectsWithItsReason_andClosesTheSession', async () => {
    const controller: AbortController = new AbortController();
    setTimeout((): void => {
      controller.abort(new Error('Timed out after 100ms'));
    }, 100);

    await expect(
      send({ url: `https://localhost:${h2Port}/hang`, signal: controller.signal }),
    ).rejects.toThrow('Timed out after 100ms');
    await until((): boolean => sessions.length === 1 && sessions[0].destroyed);
  });

  it('aCancelMidBody_rejectsWithItsReason_andClosesTheSession', async () => {
    const controller: AbortController = new AbortController();
    const sent: Promise<TransportResponse> = send({
      url: `https://localhost:${h2Port}/slow`,
      signal: controller.signal,
    });
    await until((): boolean => visits.length === 1);
    controller.abort(new Error('Cancelled'));

    await expect(sent).rejects.toThrow('Cancelled');
    await until((): boolean => sessions.length === 1 && sessions[0].destroyed);
  });

  it('followsARedirectOverHttp2_keepingCredentialsOnTheSameOrigin', async () => {
    const response: TransportResponse = await send({
      url: `https://localhost:${h2Port}/same`,
      headers: { Authorization: 'Bearer t' },
    });

    expect(response.protocol).toBe('HTTP/2');
    expect(response.redirected).toBe(true);
    expect(response.finalUrl).toBe(`https://localhost:${h2Port}/landed`);
    expect(visits.map((visit: Visit): string => visit.path)).toEqual(['/same', '/landed']);
    expect(visits[1].headers['authorization']).toBe('Bearer t');
    // Each hop is its own connection.
    expect(sessions).toHaveLength(2);
  });

  it('followsARedirectFromHttp2ToHttp11_droppingCredentialsAcrossOrigins', async () => {
    const response: TransportResponse = await send({
      method: 'POST',
      url: `https://localhost:${h2Port}/to-h1`,
      headers: { Authorization: 'Bearer t', Cookie: 'c=1' },
      body: 'kept',
    });

    expect(response.protocol).toBe('HTTP/1.1');
    expect(response.finalUrl).toBe(`https://localhost:${h1Port}/landed`);
    expect(visits[1]).toMatchObject({ server: 'h1', method: 'POST', body: 'kept' });
    expect(visits[1].headers).not.toHaveProperty('authorization');
    expect(visits[1].headers).not.toHaveProperty('cookie');
  });

  it('showsAClientCertificate_overHttp2', async () => {
    const response: TransportResponse = await send({
      tls: {
        clientCertificates: [
          {
            id: 'c',
            host: 'localhost',
            format: 'pem',
            certPath: pki.clientCert,
            keyPath: pki.clientKey,
          },
        ],
        caPaths: [pki.ca],
      },
    });

    expect(response.protocol).toBe('HTTP/2');
    expect(visits[0].peer).toBe('Studio Test Client');
  });

  it('stillChecksTheServersCertificate', async () => {
    await expect(send({ tls: { clientCertificates: [], caPaths: [] } })).rejects.toThrow(
      /certificate/i,
    );
  });

  it('withVerificationOff_saysItWentUnverified', async () => {
    const response: TransportResponse = await send({
      verifyTls: false,
      tls: { clientCertificates: [], caPaths: [] },
    });

    expect(response.protocol).toBe('HTTP/2');
    expect(response.unverified).toBe(true);
  });

  it('goesThroughAnHttpProxysTunnel', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({ forwardTo: h2Port });
    proxies.push(proxy);

    const response: TransportResponse = await send(
      // The test server's certificate names localhost, not api.invalid.
      { url: 'https://api.invalid/', verifyTls: false },
      { mode: 'custom', address: `http://127.0.0.1:${proxy.port}`, bypass: '' },
    );

    expect(response.protocol).toBe('HTTP/2');
    expect(proxy.visits).toEqual([{ method: 'CONNECT', target: 'api.invalid:443' }]);
    expect(visits[0].headers[':authority']).toBe('api.invalid');
  });

  it('goesThroughAnHttpsProxysTunnel', async () => {
    const proxy: TestProxy<HttpProxyVisit> = await startHttpProxy({
      forwardTo: h2Port,
      tls: { cert: pkiFile(pki.serverCert), key: pkiFile(pki.serverKey) },
    });
    proxies.push(proxy);

    const response: TransportResponse = await send(
      {
        url: 'https://api.invalid/',
        verifyTls: false,
        tls: { clientCertificates: [], caPaths: [], proxyCaPaths: [pki.ca] },
      },
      { mode: 'custom', address: `https://localhost:${proxy.port}`, bypass: '' },
    );

    expect(response.protocol).toBe('HTTP/2');
    expect(proxy.visits[0]).toMatchObject({ method: 'CONNECT', target: 'api.invalid:443' });
  });

  it('goesThroughSocks5', async () => {
    const socks: TestProxy<SocksVisit> = await startSocksServer({ forwardTo: h2Port });
    proxies.push(socks);

    const response: TransportResponse = await send(
      { url: 'https://api.invalid/', verifyTls: false },
      { mode: 'custom', address: `socks5h://127.0.0.1:${socks.port}`, bypass: '' },
    );

    expect(response.protocol).toBe('HTTP/2');
    expect(text(response)).toBe('hello over 2.0');
    expect(socks.visits[0]).toMatchObject({ host: 'api.invalid', port: 443 });
  });

  it('throughAProxy_withHttp2NotAllowed_speaksHttp11', async () => {
    const socks: TestProxy<SocksVisit> = await startSocksServer({ forwardTo: h2Port });
    proxies.push(socks);

    const response: TransportResponse = await send(
      { url: 'https://api.invalid/', verifyTls: false, allowHttp2: false },
      { mode: 'custom', address: `socks5h://127.0.0.1:${socks.port}`, bypass: '' },
    );

    expect(response.protocol).toBe('HTTP/1.1');
  });
});
