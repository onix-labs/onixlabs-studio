import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import {
  type AddressInfo,
  connect as netConnect,
  createServer as createNetServer,
  type Server,
  type Socket,
} from 'node:net';

/**
 * What a test SOCKS5 server was asked for, by one connection.
 */
export interface SocksVisit {
  /**
   * Gets the sign-in methods the client offered.
   */
  readonly methods: readonly number[];

  /**
   * Gets the username and password given, when the client signed in.
   */
  readonly credentials?: { readonly username: string; readonly password: string };

  /**
   * Gets the address type asked for: 1 IPv4, 3 a name, 4 IPv6.
   */
  readonly type?: number;

  /**
   * Gets the host asked for, as an address or a name.
   */
  readonly host?: string;

  /**
   * Gets the port asked for.
   */
  readonly port?: number;
}

/**
 * How a test SOCKS5 server behaves.
 */
export interface SocksServerOptions {
  /**
   * Gets the username and password it requires, or undefined for none.
   */
  readonly credentials?: { readonly username: string; readonly password: string };

  /**
   * Gets the reply code it gives a CONNECT (0 succeeds), by default 0.
   */
  readonly reply?: number;

  /**
   * Gets the port on this machine every connection is carried to, whatever it asks for.
   */
  readonly forwardTo: number;
}

/**
 * A test server and what it saw.
 */
export interface TestProxy<TVisit> {
  /**
   * Gets the port it listens on, on 127.0.0.1.
   */
  readonly port: number;

  /**
   * Gets what each connection or request asked for.
   */
  readonly visits: TVisit[];

  /**
   * Stops it, and every connection it holds.
   * @returns Returns a promise resolving once stopped.
   */
  close(): Promise<void>;
}

/**
 * Reads exactly so many bytes from a socket.
 * @param socket The socket.
 * @param length The bytes.
 * @returns Returns a promise resolving them.
 */
async function take(socket: Socket, length: number): Promise<Buffer> {
  for (;;) {
    const chunk: Buffer | null = socket.read(length) as Buffer | null;
    if (chunk !== null) {
      return chunk;
    }
    if (socket.readableEnded || socket.destroyed) {
      throw new Error('closed');
    }
    await Promise.race([once(socket, 'readable'), once(socket, 'close')]);
  }
}

/**
 * Formats an IPv6 address from its bytes.
 * @param bytes The sixteen bytes.
 * @returns Returns the address, groups in hex.
 */
function ipv6Text(bytes: Buffer): string {
  const groups: string[] = [];
  for (let index: number = 0; index < 16; index += 2) {
    groups.push(bytes.readUInt16BE(index).toString(16));
  }
  return groups.join(':');
}

/**
 * Starts a listener on 127.0.0.1 and tracks its connections, so it can be stopped at once.
 * @param server The server.
 * @param sockets Where its connections are tracked.
 * @returns Returns a promise resolving the port.
 */
async function listen(server: Server | HttpServer, sockets: Set<Socket>): Promise<number> {
  server.on('connection', (socket: Socket): void => {
    sockets.add(socket);
    socket.on('close', (): void => {
      sockets.delete(socket);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/**
 * Stops a server and its connections.
 * @param server The server.
 * @param sockets Its connections.
 * @returns Returns a promise resolving once stopped.
 */
async function stop(server: Server | HttpServer, sockets: Set<Socket>): Promise<void> {
  for (const socket of sockets) {
    socket.destroy();
  }
  await new Promise<void>((resolve: () => void): void => {
    server.close((): void => resolve());
  });
}

/**
 * Starts a minimal SOCKS5 server (RFC 1928, with RFC 1929 sign-in) on this machine. Test only: it
 * carries every connection to one local port, whatever host it names, and records what was asked.
 * @param options How it behaves.
 * @returns Returns a promise resolving the server.
 */
export async function startSocksServer(
  options: SocksServerOptions,
): Promise<TestProxy<SocksVisit>> {
  const visits: SocksVisit[] = [];
  const sockets: Set<Socket> = new Set<Socket>();
  const server: Server = createNetServer((socket: Socket): void => {
    socket.on('error', (): void => undefined);
    void (async (): Promise<void> => {
      const visit: { -readonly [K in keyof SocksVisit]: SocksVisit[K] } = { methods: [] };
      visits.push(visit);
      const [, count]: Buffer = await take(socket, 2);
      visit.methods = [...(await take(socket, count))];
      const wanted: number = options.credentials === undefined ? 0x00 : 0x02;
      if (!visit.methods.includes(wanted)) {
        socket.end(Buffer.from([0x05, 0xff]));
        return;
      }
      socket.write(Buffer.from([0x05, wanted]));
      if (wanted === 0x02) {
        const [, userLength]: Buffer = await take(socket, 2);
        const username: string = (await take(socket, userLength)).toString('utf8');
        const [passLength]: Buffer = await take(socket, 1);
        const password: string =
          passLength === 0 ? '' : (await take(socket, passLength)).toString('utf8');
        visit.credentials = { username, password };
        const ok: boolean =
          username === options.credentials?.username && password === options.credentials.password;
        if (!ok) {
          socket.end(Buffer.from([0x01, 0x01]));
          return;
        }
        socket.write(Buffer.from([0x01, 0x00]));
      }
      const [, , , type]: Buffer = await take(socket, 4);
      visit.type = type;
      if (type === 0x01) {
        visit.host = [...(await take(socket, 4))].join('.');
      } else if (type === 0x04) {
        visit.host = ipv6Text(await take(socket, 16));
      } else {
        const [length]: Buffer = await take(socket, 1);
        visit.host = (await take(socket, length)).toString('utf8');
      }
      visit.port = (await take(socket, 2)).readUInt16BE(0);
      const reply: number = options.reply ?? 0;
      const answer: Buffer = Buffer.from([0x05, reply, 0x00, 0x01, 127, 0, 0, 1, 0, 0]);
      if (reply !== 0) {
        socket.end(answer);
        return;
      }
      const onward: Socket = netConnect(options.forwardTo, '127.0.0.1');
      onward.on('error', (): void => {
        socket.destroy();
      });
      await once(onward, 'connect');
      socket.write(answer);
      socket.pipe(onward);
      onward.pipe(socket);
    })().catch((): void => {
      socket.destroy();
    });
  });
  const port: number = await listen(server, sockets);
  return { port, visits, close: (): Promise<void> => stop(server, sockets) };
}

/**
 * What a test HTTP proxy was asked for, by one request or CONNECT.
 */
export interface HttpProxyVisit {
  /**
   * Gets the method: CONNECT, or the request's own.
   */
  readonly method: string;

  /**
   * Gets the target: `host:port` for CONNECT, the full address otherwise.
   */
  readonly target: string;

  /**
   * Gets the `Proxy-Authorization` it was given, if any.
   */
  readonly authorization?: string;
}

/**
 * How a test HTTP proxy behaves.
 */
export interface HttpProxyOptions {
  /**
   * Gets the username and password it requires as Basic, or undefined for none.
   */
  readonly credentials?: { readonly username: string; readonly password: string };

  /**
   * Gets the port on this machine every request and tunnel is carried to, whatever it names.
   */
  readonly forwardTo: number;

  /**
   * Gets its certificate and key, to be an HTTPS proxy, or undefined for plain HTTP.
   */
  readonly tls?: { readonly cert: Buffer; readonly key: Buffer };
}

/**
 * Starts a minimal HTTP (or HTTPS) proxy on this machine: CONNECT tunnels, and requests in absolute
 * form. Test only: it carries everything to one local port, whatever host is named, and records what
 * was asked.
 * @param options How it behaves.
 * @returns Returns a promise resolving the proxy.
 */
export async function startHttpProxy(
  options: HttpProxyOptions,
): Promise<TestProxy<HttpProxyVisit>> {
  const visits: HttpProxyVisit[] = [];
  const sockets: Set<Socket> = new Set<Socket>();
  const expected: string | undefined =
    options.credentials === undefined
      ? undefined
      : `Basic ${Buffer.from(`${options.credentials.username}:${options.credentials.password}`).toString('base64')}`;
  const record: (request: IncomingMessage) => boolean = (request: IncomingMessage): boolean => {
    const authorization: string | undefined = request.headers['proxy-authorization'];
    visits.push({
      method: request.method ?? '',
      target: request.url ?? '',
      ...(authorization === undefined ? {} : { authorization }),
    });
    return expected === undefined || authorization === expected;
  };
  const handler: (request: IncomingMessage, response: ServerResponse) => void = (
    request: IncomingMessage,
    response: ServerResponse,
  ): void => {
    if (!record(request)) {
      response.writeHead(407, { 'proxy-authenticate': 'Basic realm="test"' });
      response.end();
      return;
    }
    const target: URL = new URL(request.url ?? '/');
    const headers: Record<string, string | string[] | undefined> = { ...request.headers };
    delete headers['proxy-authorization'];
    const onward: ReturnType<typeof httpRequest> = httpRequest(
      {
        host: '127.0.0.1',
        port: options.forwardTo,
        method: request.method,
        path: `${target.pathname}${target.search}`,
        headers,
      },
      (answer: IncomingMessage): void => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    onward.on('error', (): void => {
      response.destroy();
    });
    request.pipe(onward);
  };
  const server: HttpServer =
    options.tls === undefined ? createHttpServer(handler) : createHttpsServer(options.tls, handler);
  server.on('connect', (request: IncomingMessage, socket: Socket, head: Buffer): void => {
    socket.on('error', (): void => undefined);
    if (!record(request)) {
      socket.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\nContent-Length: 0\r\n\r\n',
      );
      return;
    }
    const onward: Socket = netConnect(options.forwardTo, '127.0.0.1', (): void => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      onward.write(head);
      socket.pipe(onward);
      onward.pipe(socket);
    });
    onward.on('error', (): void => {
      socket.destroy();
    });
  });
  const port: number = await listen(server, sockets);
  return { port, visits, close: (): Promise<void> => stop(server, sockets) };
}

/**
 * Finds a port on this machine nothing listens on.
 * @returns Returns a promise resolving the port.
 */
export async function closedPort(): Promise<number> {
  const server: Server = createNetServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port: number = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve: () => void): void => {
    server.close((): void => resolve());
  });
  return port;
}
