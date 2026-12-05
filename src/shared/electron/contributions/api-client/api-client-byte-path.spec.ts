import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import type { ApiUploadFile, ResolvedUpload } from '@shared/api/api-client-bytes';
import type { ApiProxy, HttpResponse, ResolvedHttpRequest } from '@shared/api/api-client-types';
import type { ApiCookie } from '@shared/api/api-cookies';
import type { ContributionContext, InvokeHandler } from '../main-contribution';
import { ApiByteChannels, suggestedFileName } from './api-client-byte-channels';
import { ApiCookieJars, isJarName } from './api-client-cookie-jars';
import { maskedCredential, withJarCookies } from './api-client-hops';
import { ApiPassphrases, type SecretFile, type SecretStorage } from './api-client-passphrases';
import {
  createApiTransport,
  type ApiTransport,
  type TransportRequest,
  type TransportResponse,
} from './api-client-transport';
import {
  ApiUploadGrants,
  readUploadFile,
  uploadBody,
  UploadNotChosenError,
  type UploadReader,
} from './api-client-uploads';

/**
 * A file kept in memory.
 */
class MemoryFile implements SecretFile {
  /**
   * Holds the file's bytes, or null for none.
   */
  public data: Buffer | null = null;

  /**
   * Reads the file.
   * @returns Returns its bytes.
   */
  public read(): Promise<Buffer | null> {
    return Promise.resolve(this.data);
  }

  /**
   * Replaces the file.
   * @param data The bytes.
   * @returns Returns once written.
   */
  public write(data: Buffer): Promise<void> {
    this.data = data;
    return Promise.resolve();
  }

  /**
   * Removes the file.
   * @returns Returns once removed.
   */
  public remove(): Promise<void> {
    this.data = null;
    return Promise.resolve();
  }
}

/**
 * A secure storage that keeps nothing secret, which is all a spec needs.
 */
const STORAGE: SecretStorage = {
  isEncryptionAvailable: (): boolean => true,
  encryptString: (plaintext: string): Buffer => Buffer.from(plaintext, 'utf8'),
  decryptString: (encrypted: Buffer): string => encrypted.toString('utf8'),
};

/**
 * The time the specs run at, in epoch milliseconds.
 */
const NOW: number = Date.UTC(2026, 0, 1);

/**
 * Builds a cookie store kept in memory.
 * @returns Returns the store.
 */
function memoryStore(): ApiPassphrases {
  return new ApiPassphrases(
    (): Promise<SecretStorage> => Promise.resolve(STORAGE),
    new MemoryFile(),
  );
}

/**
 * Reads files from a table instead of the disk.
 * @param files The files' contents, by path.
 * @returns Returns the reader.
 */
function tableReader(files: Readonly<Record<string, string>>): UploadReader {
  return (path: string, budget: number): Promise<Buffer> => {
    const bytes: Buffer = Buffer.from(files[path] ?? '', 'utf8');
    return bytes.byteLength > budget
      ? Promise.reject(new Error('over budget'))
      : Promise.resolve(bytes);
  };
}

describe('ApiUploadGrants', () => {
  it('grant_remembersAChosenFileAcrossInstances', async () => {
    const file: MemoryFile = new MemoryFile();
    await new ApiUploadGrants(file).grant('/a/photo.png');

    const again: ApiUploadGrants = new ApiUploadGrants(file);

    expect(await again.has('/a/photo.png')).toBe(true);
    expect(await again.has('/a/other.png')).toBe(false);
  });

  it('has_ofAnUnreadableFile_takesItForNone', async () => {
    const file: MemoryFile = new MemoryFile();
    file.data = Buffer.from('not json', 'utf8');

    expect(await new ApiUploadGrants(file).has('/a')).toBe(false);
  });
});

describe('uploadBody', () => {
  const chosen: Pick<ApiUploadGrants, 'has'> = {
    has: (path: string): Promise<boolean> => Promise.resolve(path.startsWith('/chosen/')),
  };

  it('uploadBody_refusesAFileTheUserDidNotChoose', async () => {
    const upload: ResolvedUpload = { kind: 'file', path: '/home/me/.ssh/id_rsa' };

    await expect(uploadBody(upload, chosen, tableReader({}))).rejects.toBeInstanceOf(
      UploadNotChosenError,
    );
  });

  it('uploadBody_refusesAFormWithOneFileNotChosen_beforeReadingAny', async () => {
    const read: string[] = [];
    const reader: UploadReader = (path: string): Promise<Buffer> => {
      read.push(path);
      return Promise.resolve(Buffer.from('x'));
    };

    await expect(
      uploadBody(
        {
          kind: 'multipart',
          boundary: 'b',
          parts: [
            { name: 'a', path: '/chosen/a.txt' },
            { name: 'b', path: '/etc/passwd' },
          ],
        },
        chosen,
        reader,
      ),
    ).rejects.toThrow('Choose passwd again');
    expect(read).toEqual([]);
  });

  it('uploadBody_ofAFile_isItsBytes', async () => {
    const body: Buffer = await uploadBody(
      { kind: 'file', path: '/chosen/a.bin' },
      chosen,
      tableReader({ '/chosen/a.bin': 'bytes' }),
    );

    expect(body.toString('utf8')).toBe('bytes');
  });

  it('uploadBody_ofAForm_writesItsFieldsAndFilesAsTheStandardDoes', async () => {
    const body: Buffer = await uploadBody(
      {
        kind: 'multipart',
        boundary: 'XYZ',
        parts: [
          { name: 'title', value: 'Hello' },
          { name: 'up"load', path: '/chosen/photo.png' },
        ],
      },
      chosen,
      tableReader({ '/chosen/photo.png': 'PNGDATA' }),
    );

    expect(body.toString('utf8')).toBe(
      '--XYZ\r\nContent-Disposition: form-data; name="title"\r\n\r\nHello\r\n' +
        '--XYZ\r\nContent-Disposition: form-data; name="up%22load"; filename="photo.png"\r\n' +
        'Content-Type: image/png\r\n\r\nPNGDATA\r\n--XYZ--\r\n',
    );
  });

  it('readUploadFile_readsAFile_andRefusesAFolderOrOneOverTheBudget', async () => {
    const folder: string = mkdtempSync(join(tmpdir(), 'b1672-upload-'));
    const file: string = join(folder, 'a.txt');
    writeFileSync(file, 'hello');

    expect((await readUploadFile(file, 100)).toString('utf8')).toBe('hello');
    await expect(readUploadFile(file, 2)).rejects.toThrow('more than');
    await expect(readUploadFile(folder, 100)).rejects.toThrow();
  });
});

describe('cookie jars', () => {
  it('isJarName_takesIdsJoinedByAColon_only', () => {
    expect(isJarName('9f1c-aa:c1')).toBe(true);
    expect(isJarName('')).toBe(false);
    expect(isJarName('../etc')).toBe(false);
    expect(isJarName('a b')).toBe(false);
    expect(isJarName('x'.repeat(201))).toBe(false);
    expect(isJarName(7)).toBe(false);
  });

  it('save_keepsOnlyLastingCookies_acrossInstances', async () => {
    const store: ApiPassphrases = memoryStore();
    const jars: ApiCookieJars = new ApiCookieJars(store, (): number => NOW);
    (await jars.jar('d:c')).store(
      new URL('https://a.test/'),
      ['session=1', 'kept=2; Max-Age=3600'],
      NOW,
    );

    await jars.save('d:c');
    const again: ApiCookieJars = new ApiCookieJars(store, (): number => NOW);

    expect((await again.jar('d:c')).header(new URL('https://a.test/'), NOW)).toBe('kept=2');
  });

  it('clear_forgetsTheCookiesKeptAcrossLaunchesToo', async () => {
    const store: ApiPassphrases = memoryStore();
    const jars: ApiCookieJars = new ApiCookieJars(store, (): number => NOW);
    (await jars.jar('d:c')).store(new URL('https://a.test/'), ['kept=2; Max-Age=3600'], NOW);
    await jars.save('d:c');

    await jars.clear('d:c');

    expect(await store.get('d:c')).toBeUndefined();
    expect((await jars.jar('d:c')).list(NOW)).toEqual([]);
  });

  it('jar_ofAnUnreadableEntry_isEmpty', async () => {
    const store: ApiPassphrases = memoryStore();
    await store.set('d:c', 'not json');

    expect((await new ApiCookieJars(store).jar('d:c')).list(NOW)).toEqual([]);
  });
});

describe('hops', () => {
  it('withJarCookies_addsTheJarsAfterTheRequestsOwn', () => {
    expect(withJarCookies({ a: '1' }, undefined)).toEqual({ a: '1' });
    expect(withJarCookies({}, 'j=1')).toEqual({ cookie: 'j=1' });
    expect(withJarCookies({ Cookie: 'mine=1' }, 'j=1')).toEqual({ Cookie: 'mine=1; j=1' });
    expect(withJarCookies({ Cookie: ' ' }, 'j=1')).toEqual({ Cookie: 'j=1' });
  });

  it('maskedCredential_keepsTheScheme', () => {
    expect(maskedCredential('Bearer abc')).toBe('Bearer ••••');
    expect(maskedCredential('abc')).toBe('••••');
  });

  it('suggestedFileName_keepsANameAndNothingElse', () => {
    expect(suggestedFileName('../../etc/passwd')).toBe('passwd');
    expect(suggestedFileName('a<b>:c.png')).toBe('abc.png');
    expect(suggestedFileName('..')).toBe('response');
    expect(suggestedFileName(undefined)).toBe('response');
  });
});

describe('the byte path against a local server', () => {
  /**
   * Answers one fixture request.
   */
  type Handler = (request: IncomingMessage, response: ServerResponse) => void;

  const noProxy: ApiProxy = { mode: 'none', address: '', bypass: '' };
  const transport: ApiTransport = createApiTransport((): Promise<string> =>
    Promise.reject(new Error('The fixture never asks the system.')),
  );
  const sockets: Set<Socket> = new Set<Socket>();
  let server: Server;
  let origin: string;
  let handler: Handler;
  let handlers: Map<string, InvokeHandler>;
  let channels: ApiByteChannels;
  let grants: ApiUploadGrants;
  let picked: string | null;
  let saveTarget: string | null;
  let opened: string[];

  /**
   * Builds a resolved request to the fixture.
   * @param overrides The fields to set.
   * @returns Returns the request.
   */
  function resolved(overrides: Partial<ResolvedHttpRequest> = {}): ResolvedHttpRequest {
    return {
      id: 'r1',
      method: 'POST',
      url: `${origin}/`,
      headers: {},
      body: null,
      timeoutMs: 5000,
      followRedirects: true,
      ...overrides,
    };
  }

  /**
   * Sends a resolved request through the byte channels and the transport, as the contribution does.
   * @param request The request.
   * @returns Returns the transport's response.
   */
  async function send(request: ResolvedHttpRequest): Promise<TransportResponse> {
    const going: TransportRequest = await channels.prepare(request, {
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: request.body,
      followRedirects: true,
      maxBodyBytes: 1024 * 1024,
      acceptSelfSigned: 'never',
      proxy: noProxy,
      signal: new AbortController().signal,
    });
    return transport(going);
  }

  /**
   * Calls a channel.
   * @param channel The channel.
   * @param args Its arguments.
   * @returns Returns what it resolved.
   */
  function call(channel: ApiClientChannel, ...args: unknown[]): Promise<unknown> {
    return Promise.resolve(handlers.get(channel)!({ sender: {} } as never, ...args));
  }

  beforeEach(async () => {
    handler = (_request: IncomingMessage, response: ServerResponse): void => {
      response.end('ok');
    };
    server = createServer((request: IncomingMessage, response: ServerResponse): void => {
      handler(request, response);
    });
    server.on('connection', (socket: Socket): void => {
      sockets.add(socket);
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    grants = new ApiUploadGrants(new MemoryFile());
    picked = null;
    saveTarget = null;
    opened = [];
    channels = new ApiByteChannels(grants, new ApiCookieJars(memoryStore(), (): number => NOW), {
      pickUpload: (): Promise<string | null> => Promise.resolve(picked),
      pickSaveTarget: (): Promise<string | null> => Promise.resolve(saveTarget),
      openPath: (path: string): Promise<string> => {
        opened.push(path);
        return Promise.resolve('');
      },
      tempFolder: (): string => mkdtempSync(join(tmpdir(), 'b1672-temp-')),
    });
    handlers = new Map<string, InvokeHandler>();
    const context: Partial<ContributionContext> = {
      handle: (channel: string, invoke: InvokeHandler): void => {
        handlers.set(channel, invoke);
      },
      log: {
        info: (): void => undefined,
        warn: (): void => undefined,
        error: (): void => undefined,
      },
    };
    channels.activate(context as ContributionContext);
  });

  afterEach(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    sockets.clear();
    await new Promise<void>((resolve: () => void): void => {
      server.close((): void => resolve());
    });
  });

  it('sendsAChosenFilesBytesExactly', async () => {
    const folder: string = mkdtempSync(join(tmpdir(), 'b1672-send-'));
    const file: string = join(folder, 'image.bin');
    const bytes: Buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]);
    writeFileSync(file, bytes);
    picked = file;
    let received: Buffer = Buffer.alloc(0);
    handler = (request: IncomingMessage, response: ServerResponse): void => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer): void => {
        chunks.push(chunk);
      });
      request.on('end', (): void => {
        received = Buffer.concat(chunks);
        response.end();
      });
    };

    const chosen: ApiUploadFile = (await call(ApiClientChannel.PickUploadFile)) as ApiUploadFile;
    await send(resolved({ upload: { kind: 'file', path: file } }));

    expect(chosen).toEqual({ path: file, name: 'image.bin', size: 7 });
    expect(received.equals(bytes)).toBe(true);
  });

  it('pickUploadFile_whenCancelled_grantsNothing', async () => {
    expect(await call(ApiClientChannel.PickUploadFile)).toBeNull();
  });

  it('refusesAFileNamedButNotChosen', async () => {
    await expect(
      send(resolved({ upload: { kind: 'file', path: '/etc/hosts' } })),
    ).rejects.toBeInstanceOf(UploadNotChosenError);
  });

  it('leavesTheBodyAloneForAGet', async () => {
    const going: TransportRequest = await channels.prepare(
      resolved({ method: 'GET', upload: { kind: 'file', path: '/etc/hosts' } }),
      {
        method: 'GET',
        url: origin,
        headers: {},
        body: null,
        followRedirects: true,
        maxBodyBytes: 1,
        acceptSelfSigned: 'never',
        proxy: noProxy,
        signal: new AbortController().signal,
      },
    );

    expect(going.body).toBeNull();
  });

  it('keepsCookiesAcrossARedirect_andSendsThemWhereTheyApply', async () => {
    const seen: Record<string, string | undefined> = {};
    handler = (request: IncomingMessage, response: ServerResponse): void => {
      seen[request.url ?? ''] = request.headers.cookie;
      if (request.url === '/login') {
        response.writeHead(302, {
          location: '/home',
          'set-cookie': ['sid=abc; Path=/', 'scoped=1; Path=/admin'],
        });
        response.end();
      } else {
        response.end('home');
      }
    };

    await send(resolved({ method: 'GET', url: `${origin}/login`, cookieJar: 'doc:col' }));
    await send(resolved({ method: 'GET', url: `${origin}/admin/x`, cookieJar: 'doc:col' }));
    await send(resolved({ method: 'GET', url: `${origin}/other`, cookieJar: 'doc:other' }));
    const listed: readonly ApiCookie[] = (await call(
      ApiClientChannel.Cookies,
      'doc:col',
    )) as readonly ApiCookie[];
    await call(ApiClientChannel.ClearCookies, 'doc:col');
    await send(resolved({ method: 'GET', url: `${origin}/home`, cookieJar: 'doc:col' }));

    expect(seen['/login']).toBeUndefined();
    expect(seen['/admin/x']).toBe('scoped=1; sid=abc');
    // Another collection's jar is its own.
    expect(seen['/other']).toBeUndefined();
    expect(listed.map((cookie: ApiCookie): string => cookie.name)).toEqual(['sid', 'scoped']);
    expect(seen['/home']).toBeUndefined();
  });

  it('cookieChannels_refuseANameThatIsNotAJar', async () => {
    await expect(call(ApiClientChannel.Cookies, '../x')).rejects.toThrow('Not a cookie jar');
    await expect(call(ApiClientChannel.ClearCookies, 3)).rejects.toThrow('Not a cookie jar');
  });

  it('describe_keepsAnImageAsBytes_withItsHeaderLinesCookiesAndTimeline', async () => {
    const png: Buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    handler = (request: IncomingMessage, response: ServerResponse): void => {
      if (request.url === '/start') {
        response.writeHead(307, { location: '/image' });
        response.end();
        return;
      }
      response.writeHead(200, {
        'content-type': 'image/png',
        'set-cookie': ['a=1', 'b=2'],
      });
      response.end(png);
    };

    const response: TransportResponse = await send(
      resolved({
        method: 'GET',
        url: `${origin}/start`,
        headers: { Authorization: 'Bearer secret-token' },
      }),
    );
    const described: Partial<HttpResponse> = channels.describe(response);

    expect(described.body).toBe('');
    expect(Buffer.from(described.bodyBase64 ?? '', 'base64').equals(png)).toBe(true);
    expect(
      described.headerLines?.filter(
        ([name]: readonly [string, string]): boolean => name === 'set-cookie',
      ),
    ).toEqual([
      ['set-cookie', 'a=1'],
      ['set-cookie', 'b=2'],
    ]);
    expect(described.cookies?.map((cookie: ApiCookie): string => cookie.name)).toEqual(['a', 'b']);
    expect(described.timeline?.map((hop): number => hop.status)).toEqual([307, 200]);
    expect(described.timeline?.[0].requestHeaders).toContainEqual(['authorization', 'Bearer ••••']);
    expect(JSON.stringify(described.timeline)).not.toContain('secret-token');
  });

  it('describe_decodesAText_body', async () => {
    handler = (_request: IncomingMessage, response: ServerResponse): void => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"a":1}');
    };

    const described: Partial<HttpResponse> = channels.describe(await send(resolved()));

    expect(described.body).toBe('{"a":1}');
    expect(described.bodyBase64).toBeUndefined();
    expect(described.cookies).toBeUndefined();
  });

  it('saveResponse_writesTextOrBytesWhereTheUserChose', async () => {
    const folder: string = mkdtempSync(join(tmpdir(), 'b1672-save-'));
    saveTarget = join(folder, 'out.bin');

    const savedBytes: unknown = await call(ApiClientChannel.SaveResponse, 'AAEC', true, 'x.bin');
    const bytes: Buffer = readFileSync(saveTarget);
    saveTarget = join(folder, 'out.txt');
    await call(ApiClientChannel.SaveResponse, 'hello', false, 'x.txt');
    const text: string = readFileSync(saveTarget, 'utf8');
    saveTarget = null;
    const cancelled: unknown = await call(ApiClientChannel.SaveResponse, 'hello', false, 'x');

    expect(savedBytes).toBe(true);
    expect([...bytes]).toEqual([0, 1, 2]);
    expect(text).toBe('hello');
    expect(cancelled).toBe(false);
    await expect(call(ApiClientChannel.SaveResponse, 5, false, 'x')).rejects.toThrow();
  });

  it('openPdf_opensOnlyAPdf', async () => {
    const pdf: string = Buffer.from('%PDF-1.4 body', 'latin1').toString('base64');

    await call(ApiClientChannel.OpenPdf, pdf);

    expect(opened).toHaveLength(1);
    expect(opened[0].endsWith('.pdf')).toBe(true);
    expect(readFileSync(opened[0], 'latin1')).toBe('%PDF-1.4 body');
    await expect(
      call(ApiClientChannel.OpenPdf, Buffer.from('MZ not a pdf').toString('base64')),
    ).rejects.toThrow('Not a PDF');
    await expect(call(ApiClientChannel.OpenPdf, 7)).rejects.toThrow('Not a PDF');
  });
});
