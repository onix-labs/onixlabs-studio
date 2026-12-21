import { Buffer } from 'node:buffer';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApiProxyEndpoint } from '@shared/api/api-proxy';
import {
  basicProxyAuthorization,
  connectToProxy,
  ipv6Bytes,
  parsePacResult,
  ProxyHandshakeError,
  ProxyUnreachableError,
  socksConnect,
  type HostLookup,
  type ProxyCredentials,
} from './api-client-proxy';
import {
  closedPort,
  startSocksServer,
  type SocksVisit,
  type TestProxy,
} from './test-proxies.testing';

describe('parsePacResult', () => {
  it('parsePacResult_readsEveryKindInOrder', () => {
    expect(parsePacResult('PROXY a:1; HTTPS b:2;SOCKS5 c:3; SOCKS d:4; DIRECT')).toEqual([
      { endpoint: { scheme: 'http', host: 'a', port: 1 } },
      { endpoint: { scheme: 'https', host: 'b', port: 2 } },
      { endpoint: { scheme: 'socks5h', host: 'c', port: 3 } },
      { endpoint: { scheme: 'socks5h', host: 'd', port: 4 } },
      null,
    ]);
  });

  it('parsePacResult_skipsWhatItCantSpeak', () => {
    expect(parsePacResult('SOCKS4 a:1; QUIC b:2; PROXY c:3')).toEqual([
      { endpoint: { scheme: 'http', host: 'c', port: 3 } },
    ]);
  });

  it('parsePacResult_withNothingUsable_goesDirect', () => {
    expect(parsePacResult('')).toEqual([null]);
    expect(parsePacResult('SOCKS4 a:1')).toEqual([null]);
    expect(parsePacResult('PROXY')).toEqual([null]);
  });
});

describe('ipv6Bytes', () => {
  it('ipv6Bytes_expandsTheShortForms', () => {
    expect(ipv6Bytes('::1').toString('hex')).toBe('00000000000000000000000000000001');
    expect(ipv6Bytes('2001:db8::a:1').toString('hex')).toBe('20010db80000000000000000000a0001');
    expect(ipv6Bytes('::ffff:1.2.3.4').toString('hex')).toBe('00000000000000000000ffff01020304');
  });
});

describe('basicProxyAuthorization', () => {
  it('basicProxyAuthorization_encodesTheUsernameAndPasswordAsUtf8', () => {
    expect(basicProxyAuthorization({ username: 'ann', password: 'pässword' })).toBe(
      `Basic ${Buffer.from('ann:pässword', 'utf8').toString('base64')}`,
    );
  });
});

describe('connectToProxy', () => {
  it('connectToProxy_aProxyNothingListensOn_isUnreachable', async () => {
    const port: number = await closedPort();

    const attempt: Promise<Socket> = connectToProxy(
      { scheme: 'http', host: '127.0.0.1', port },
      null,
      new AbortController().signal,
    );

    await expect(attempt).rejects.toBeInstanceOf(ProxyUnreachableError);
    await expect(attempt).rejects.toThrow(`Couldn't reach the proxy at http://127.0.0.1:${port}`);
  });

  it('connectToProxy_alreadyAborted_rejectsWithTheReason', async () => {
    const controller: AbortController = new AbortController();
    controller.abort(new Error('Stopped by the user'));

    await expect(
      connectToProxy({ scheme: 'http', host: '127.0.0.1', port: 1 }, null, controller.signal),
    ).rejects.toThrow('Stopped by the user');
  });
});

describe('socksConnect against a local SOCKS5 server', () => {
  let target: Server;
  let targetPort: number;
  let socks: TestProxy<SocksVisit> | undefined;
  const opened: Socket[] = [];
  const noLookup: HostLookup = (): Promise<string> =>
    Promise.reject(new Error('socks5h never looks names up here'));

  /**
   * Starts a SOCKS5 server and asks it to connect.
   * @param scheme Whether names are looked up here or by the proxy.
   * @param host The host to reach.
   * @param credentials What to sign in with.
   * @param options How the server behaves.
   * @param lookup Looks a name up.
   * @returns Returns a promise resolving the socket, then carrying the connection.
   */
  async function connect(
    scheme: 'socks5' | 'socks5h',
    host: string,
    credentials: ProxyCredentials | null,
    options: { readonly credentials?: ProxyCredentials; readonly reply?: number } = {},
    lookup: HostLookup = noLookup,
  ): Promise<Socket> {
    socks = await startSocksServer({ forwardTo: targetPort, ...options });
    const endpoint: ApiProxyEndpoint = { scheme, host: '127.0.0.1', port: socks.port };
    const socket: Socket = await connectToProxy(endpoint, null, new AbortController().signal);
    opened.push(socket);
    socket.on('error', (): void => undefined);
    await socksConnect(socket, endpoint, host, 8080, credentials, lookup);
    return socket;
  }

  /**
   * Reads what the target echoes back.
   * @param socket The socket.
   * @returns Returns a promise resolving the first data.
   */
  function echo(socket: Socket): Promise<string> {
    return new Promise<string>((resolve: (text: string) => void): void => {
      socket.once('data', (data: Buffer): void => resolve(data.toString('utf8')));
      socket.write('ping');
    });
  }

  beforeEach(async () => {
    target = createServer((socket: Socket): void => {
      opened.push(socket);
      socket.on('data', (data: Buffer): void => {
        socket.write(`echo ${data.toString('utf8')}`);
      });
      socket.on('error', (): void => undefined);
    });
    await new Promise<void>((resolve: () => void): void => {
      target.listen(0, '127.0.0.1', resolve);
    });
    targetPort = (target.address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const socket of opened.splice(0)) {
      socket.destroy();
    }
    await socks?.close();
    socks = undefined;
    await new Promise<void>((resolve: () => void): void => {
      target.close((): void => resolve());
    });
  });

  it('withoutSigningIn_givesTheProxyTheNameOverSocks5h', async () => {
    const socket: Socket = await connect('socks5h', 'api.invalid', null);

    expect(await echo(socket)).toBe('echo ping');
    expect(socks?.visits).toEqual([
      { methods: [0x00], type: 0x03, host: 'api.invalid', port: 8080 },
    ]);
  });

  it('overSocks5_looksTheNameUpHere_andGivesTheAddress', async () => {
    const looked: string[] = [];
    const lookup: HostLookup = (host: string): Promise<string> => {
      looked.push(host);
      return Promise.resolve('10.1.2.3');
    };

    await connect('socks5', 'api.invalid', null, {}, lookup);

    expect(looked).toEqual(['api.invalid']);
    expect(socks?.visits[0]).toMatchObject({ type: 0x01, host: '10.1.2.3' });
  });

  it('anIpv6Address_isGivenAsOne', async () => {
    await connect('socks5h', '2001:db8::1', null);

    expect(socks?.visits[0]).toMatchObject({ type: 0x04, host: '2001:db8:0:0:0:0:0:1' });
  });

  it('withAUsernameAndPassword_signsIn', async () => {
    const credentials: ProxyCredentials = { username: 'ann', password: 's3cret' };

    const socket: Socket = await connect('socks5h', 'api.invalid', credentials, { credentials });

    expect(await echo(socket)).toBe('echo ping');
    expect(socks?.visits[0]).toMatchObject({ methods: [0x00, 0x02], credentials });
  });

  it('withTheWrongPassword_saysTheProxyRefusedThem', async () => {
    await expect(
      connect(
        'socks5h',
        'api.invalid',
        { username: 'ann', password: 'wrong' },
        { credentials: { username: 'ann', password: 's3cret' } },
      ),
    ).rejects.toThrow("didn't accept the username and password");
  });

  it('withoutCredentials_whereTheProxyWantsThem_saysSo', async () => {
    await expect(
      connect('socks5h', 'api.invalid', null, {
        credentials: { username: 'ann', password: 's3cret' },
      }),
    ).rejects.toThrow('needs a username and password');
  });

  it('aRefusal_isNamedByItsCode', async () => {
    await expect(connect('socks5h', 'api.invalid', null, { reply: 5 })).rejects.toThrow(
      "couldn't connect to api.invalid:8080: connection refused (5)",
    );
  });

  it('aRulesetRefusal_isNamedByItsCode', async () => {
    await expect(connect('socks5h', 'api.invalid', null, { reply: 2 })).rejects.toThrow(
      'not allowed by its rules (2)',
    );
  });
});

describe('socksConnect against a misbehaving server', () => {
  let server: Server;
  let reply: (socket: Socket, data: Buffer) => void;
  const opened: Socket[] = [];

  /**
   * Connects to the server and runs the handshake.
   * @param credentials What to sign in with.
   * @param timeoutMs How long the server has.
   * @returns Returns the handshake's promise.
   */
  async function handshake(
    credentials: ProxyCredentials | null = null,
    timeoutMs: number = 2_000,
  ): Promise<void> {
    const endpoint: ApiProxyEndpoint = {
      scheme: 'socks5h',
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
    };
    const socket: Socket = await connectToProxy(endpoint, null, new AbortController().signal);
    socket.on('error', (): void => undefined);
    opened.push(socket);
    return socksConnect(
      socket,
      endpoint,
      'api.invalid',
      80,
      credentials,
      (): Promise<string> => Promise.reject(new Error('unused')),
      timeoutMs,
    );
  }

  beforeEach(async () => {
    reply = (): void => undefined;
    server = createServer((socket: Socket): void => {
      opened.push(socket);
      socket.on('error', (): void => undefined);
      socket.on('data', (data: Buffer): void => {
        reply(socket, data);
      });
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
  });

  afterEach(async () => {
    for (const socket of opened.splice(0)) {
      socket.destroy();
    }
    await new Promise<void>((resolve: () => void): void => {
      server.close((): void => resolve());
    });
  });

  it('aServerThatSaysNothing_timesOut_asAHandshakeFailure', async () => {
    const attempt: Promise<void> = handshake(null, 100);

    await expect(attempt).rejects.toBeInstanceOf(ProxyHandshakeError);
    await expect(attempt).rejects.toThrow("didn't answer in time");
  });

  it('aServerThatIsntSocks5_isAHandshakeFailure', async () => {
    reply = (socket: Socket): void => {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    };

    await expect(handshake()).rejects.toBeInstanceOf(ProxyHandshakeError);
  });

  it('choosingUsernameAndPasswordThatWerentOffered_saysTheyreNeeded', async () => {
    reply = (socket: Socket): void => {
      socket.write(Buffer.from([0x05, 0x02]));
    };

    await expect(handshake()).rejects.toThrow('needs a username and password');
  });

  it('aSignInAnswerOfAnotherVersion_isRefused', async () => {
    reply = (socket: Socket, data: Buffer): void => {
      socket.write(Buffer.from(data[0] === 0x05 ? [0x05, 0x02] : [0x05, 0x00]));
    };

    await expect(handshake({ username: 'a', password: 'b' })).rejects.toThrow(
      'answered the sign-in with something else',
    );
  });

  it('aConnectReplyOfAnotherVersion_isRefused', async () => {
    reply = (socket: Socket, data: Buffer): void => {
      socket.write(
        Buffer.from(data.length > 4 ? [0x04, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0] : [0x05, 0x00]),
      );
    };

    await expect(handshake()).rejects.toThrow('something other than SOCKS5');
  });

  it('aConnectReplyWithAnUnknownAddressType_isRefused', async () => {
    reply = (socket: Socket, data: Buffer): void => {
      socket.write(
        Buffer.from(data.length > 4 ? [0x05, 0x00, 0x00, 0x09, 0, 0, 0, 0, 0, 0] : [0x05, 0x00]),
      );
    };

    const attempt: Promise<void> = handshake();

    await expect(attempt).rejects.toThrow('unknown type 9');
    // After the CONNECT command: not passed over for another proxy.
    await expect(attempt).rejects.not.toBeInstanceOf(ProxyHandshakeError);
  });
});
