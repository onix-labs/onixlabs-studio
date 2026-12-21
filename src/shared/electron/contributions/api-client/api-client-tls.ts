import { Buffer } from 'node:buffer';
import { open, type FileHandle } from 'node:fs/promises';
import { constants, type Stats } from 'node:fs';
import { createSecureContext, rootCertificates } from 'node:tls';
import type { ApiClientCertificate, ResolvedTls } from '@shared/api/api-client-types';
import {
  certificateFor,
  filesOf,
  isAbsoluteFilePath,
  isCompleteCertificate,
  secretPathOf,
} from '@shared/api/api-tls';

/**
 * Holds the largest certificate, key or PFX file read, in bytes. Real ones are a few kilobytes; the
 * limit stops a path to something else (a disk image, a device) being read into memory.
 */
export const MAX_CERTIFICATE_BYTES: number = 1024 * 1024;

/**
 * Matches what OpenSSL (Node) and BoringSSL (Electron) say when a key or PFX file is locked and the
 * passphrase is missing or wrong.
 */
const LOCKED_MESSAGE: RegExp =
  /bad[ _]decrypt|mac verify failure|bad[ _]password|incorrect[ _]password|interrupted or cancelled|passphrase/i;

/**
 * Where a send's certificate files and passphrases come from.
 */
export interface CertificateSource {
  /**
   * Reads a certificate, key or PFX file.
   * @param path The absolute path.
   * @returns Returns a promise resolving its bytes; rejects when it is not a file that may be read.
   */
  read(path: string): Promise<Buffer>;

  /**
   * Finds the passphrase kept for a key or PFX file.
   * @param path The absolute path.
   * @returns Returns a promise resolving the passphrase, or undefined for none.
   */
  passphrase(path: string): Promise<string | undefined>;
}

/**
 * Reports that a key or PFX file is locked and its passphrase is missing or wrong, so the user can be
 * asked for it. The message names the file, never the passphrase.
 */
export class PassphraseNeededError extends Error {
  /**
   * Initializes a new instance of the {@link PassphraseNeededError} class.
   * @param path The file whose passphrase is needed.
   * @param wrong Whether a passphrase was tried and was wrong, rather than missing.
   * @param options What caused it, if anything.
   */
  public constructor(
    public readonly path: string,
    public readonly wrong: boolean,
    options?: ErrorOptions,
  ) {
    super(
      wrong
        ? `The passphrase for ${path} is wrong`
        : `${path} is locked with a passphrase, and none is saved`,
      options,
    );
    this.name = 'PassphraseNeededError';
  }
}

/**
 * The TLS options one hop is opened with.
 */
export interface TlsConnectionOptions {
  /**
   * Gets whether the server's certificate must verify.
   */
  readonly rejectUnauthorized: boolean;

  /**
   * Gets the authorities trusted, Node's own and the extra ones, or undefined for Node's alone.
   */
  readonly ca?: readonly (string | Buffer)[];

  /**
   * Gets the PEM client certificate.
   */
  readonly cert?: Buffer;

  /**
   * Gets the PEM private key.
   */
  readonly key?: Buffer;

  /**
   * Gets the PFX file.
   */
  readonly pfx?: Buffer;

  /**
   * Gets the passphrase of the key or PFX file.
   */
  readonly passphrase?: string;
}

/**
 * A client certificate's files, read and unlocked.
 */
type ClientMaterial = Pick<TlsConnectionOptions, 'cert' | 'key' | 'pfx' | 'passphrase'>;

/**
 * Reads a certificate, key or PFX file the way the engine allows: an absolute path to a regular file
 * no bigger than {@link MAX_CERTIFICATE_BYTES}. Anything else is refused by name, so the user sees
 * which file was wrong.
 * @param path The path.
 * @returns Returns a promise resolving the bytes.
 */
export async function readCertificateFile(path: string): Promise<Buffer> {
  if (!isAbsoluteFilePath(path)) {
    throw new Error(`Certificate files are named by absolute path, not ${path}`);
  }
  // Checked and read through one handle, so what is read is what was checked: the path can't be
  // swapped for something else in between.
  // Without blocking, so a FIFO named as a certificate can't hold a worker waiting for a writer; the
  // checks below then refuse it as not a file.
  const handle: FileHandle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info: Stats = await handle.stat();
    if (!info.isFile()) {
      throw new Error(`${path} is not a file`);
    }
    if (info.size > MAX_CERTIFICATE_BYTES) {
      throw new Error(`${path} is too big to be a certificate`);
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/**
 * Determines whether a PEM key is locked with a passphrase.
 * @param key The key's bytes.
 * @returns Returns true for an encrypted key, in either of PEM's two ways of saying so.
 */
function isLockedPem(key: Buffer): boolean {
  const text: string = key.toString('latin1');
  return text.includes('ENCRYPTED PRIVATE KEY') || text.includes('Proc-Type: 4,ENCRYPTED');
}

/**
 * The certificate files of one send, read when a hop first needs them and once for the whole send,
 * so a redirect back to the same host doesn't read them again.
 */
export class TlsMaterial {
  /**
   * Holds the authorities, once read.
   */
  private authorities: Promise<readonly (string | Buffer)[] | undefined> | null = null;

  /**
   * Holds the authorities a proxy is checked against, once read.
   */
  private proxyAuthorities: Promise<readonly (string | Buffer)[] | undefined> | null = null;

  /**
   * Holds each client certificate's files, once read, by its format and files.
   */
  private readonly clients: Map<string, Promise<ClientMaterial>> = new Map<
    string,
    Promise<ClientMaterial>
  >();

  /**
   * Initializes a new instance of the {@link TlsMaterial} class.
   * @param tls The send's client certificates and extra authorities.
   * @param source Where the files and passphrases come from.
   */
  public constructor(
    private readonly tls: ResolvedTls,
    private readonly source: CertificateSource,
  ) {}

  /**
   * Builds the TLS options a hop to a URL is opened with: whether the server must verify, the
   * authorities it may verify against, and the client certificate shown to it, if one covers it.
   * @param url The hop's URL.
   * @param verify Whether the server's certificate must verify.
   * @returns Returns a promise resolving the options.
   */
  public async optionsFor(url: URL, verify: boolean): Promise<TlsConnectionOptions> {
    const ca: readonly (string | Buffer)[] | undefined = await this.ca();
    const certificate: ApiClientCertificate | undefined = certificateFor(
      this.tls.clientCertificates.filter(isCompleteCertificate),
      url,
    );
    const client: ClientMaterial = certificate === undefined ? {} : await this.client(certificate);
    return { rejectUnauthorized: verify, ...(ca === undefined ? {} : { ca }), ...client };
  }

  /**
   * Builds the TLS options an HTTPS proxy is reached with: verified against Node's authorities and
   * Settings' own (never a collection's), and never shown a client certificate, which is meant for the
   * server alone.
   * @param verify Whether the proxy's certificate must verify.
   * @returns Returns a promise resolving the options.
   */
  public async proxyOptions(verify: boolean): Promise<TlsConnectionOptions> {
    this.proxyAuthorities ??= this.readAuthorities(this.tls.proxyCaPaths ?? []);
    const ca: readonly (string | Buffer)[] | undefined = await this.proxyAuthorities;
    return { rejectUnauthorized: verify, ...(ca === undefined ? {} : { ca }) };
  }

  /**
   * Reads the extra authorities, once, adding them to Node's own: an authority of the user's is
   * trusted as well as the public ones, not instead of them.
   * @returns Returns a promise resolving the authorities, or undefined for Node's alone.
   */
  private ca(): Promise<readonly (string | Buffer)[] | undefined> {
    this.authorities ??= this.readAuthorities(this.tls.caPaths);
    return this.authorities;
  }

  /**
   * Reads some authorities, adding them to Node's own.
   * @param paths The PEM files.
   * @returns Returns a promise resolving the authorities, or undefined for Node's alone.
   */
  private async readAuthorities(
    paths: readonly string[],
  ): Promise<readonly (string | Buffer)[] | undefined> {
    if (paths.length === 0) {
      return undefined;
    }
    const extra: readonly Buffer[] = await Promise.all(
      paths.map((path: string): Promise<Buffer> => this.source.read(path)),
    );
    return [...rootCertificates, ...extra];
  }

  /**
   * Reads and unlocks a client certificate's files, once.
   * @param certificate The certificate.
   * @returns Returns a promise resolving what the connection is given.
   */
  private client(certificate: ApiClientCertificate): Promise<ClientMaterial> {
    // Keyed by its files, not its id: the id is the collection file's to choose.
    const key: string = [certificate.format, ...filesOf(certificate)].join('\u0000');
    let material: Promise<ClientMaterial> | undefined = this.clients.get(key);
    if (material === undefined) {
      material = this.unlock(certificate);
      this.clients.set(key, material);
    }
    return material;
  }

  /**
   * Reads a client certificate's files and checks they open, with the passphrase kept for them if
   * there is one: a locked file without its passphrase fails here, by name, rather than as an
   * unexplained handshake failure.
   * @param certificate The certificate.
   * @returns Returns a promise resolving what the connection is given.
   */
  private async unlock(certificate: ApiClientCertificate): Promise<ClientMaterial> {
    const secretPath: string = secretPathOf(certificate);
    const passphrase: string | undefined = await this.source.passphrase(secretPath);
    const material: ClientMaterial =
      certificate.format === 'pfx'
        ? { pfx: await this.source.read(certificate.certPath) }
        : {
            cert: await this.source.read(certificate.certPath),
            key: await this.source.read(certificate.keyPath),
          };
    const withPassphrase: ClientMaterial =
      passphrase === undefined ? material : { ...material, passphrase };
    if (passphrase === undefined && material.key !== undefined && isLockedPem(material.key)) {
      throw new PassphraseNeededError(secretPath, false);
    }
    try {
      createSecureContext({ ...withPassphrase });
    } catch (error: unknown) {
      const message: string = error instanceof Error ? error.message : String(error);
      // Why: a wrong passphrase usually fails as "bad decrypt", but about one time in 256 the garbage
      // it decrypts to passes the padding check and the key then fails to parse instead, with a message
      // that names no passphrase at all. For a locked PEM key that a passphrase was tried on, any
      // failure is that passphrase being wrong.
      const triedOnLockedKey: boolean =
        passphrase !== undefined && material.key !== undefined && isLockedPem(material.key);
      if (LOCKED_MESSAGE.test(message) || triedOnLockedKey) {
        throw new PassphraseNeededError(secretPath, passphrase !== undefined, { cause: error });
      }
      throw new Error(`The client certificate for ${certificate.host} can't be used: ${message}`, {
        cause: error,
      });
    }
    return withPassphrase;
  }
}
