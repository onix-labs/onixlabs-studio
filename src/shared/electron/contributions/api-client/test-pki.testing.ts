import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The passphrase the locked key and the PFX file are made with.
 */
export const TEST_PASSPHRASE: string = 'correct horse';

/**
 * A certificate authority and what it signed, made for one test run, in a temporary folder. Test only:
 * nothing here is a real key.
 */
export interface TestPki {
  /**
   * Gets the folder the files are in.
   */
  readonly folder: string;

  /**
   * Gets the authority's PEM certificate.
   */
  readonly ca: string;

  /**
   * Gets the server's PEM certificate, for `localhost` and `127.0.0.1`, signed by the authority.
   */
  readonly serverCert: string;

  /**
   * Gets the server's PEM key.
   */
  readonly serverKey: string;

  /**
   * Gets the client's PEM certificate, signed by the authority.
   */
  readonly clientCert: string;

  /**
   * Gets the client's PEM key, unlocked.
   */
  readonly clientKey: string;

  /**
   * Gets the client's PEM key, locked with {@link TEST_PASSPHRASE}.
   */
  readonly lockedClientKey: string;

  /**
   * Gets the client's certificate and key as a PFX file locked with {@link TEST_PASSPHRASE}.
   */
  readonly clientPfx: string;
}

/**
 * Runs `openssl` with some arguments in a folder, throwing when it fails.
 *
 * Handed in by the spec rather than started here: only the launcher (`process/launch.ts`) and specs
 * may start programs in the main process's source (#1504), and this file is neither.
 */
export type RunOpenssl = (args: readonly string[], folder: string) => void;

/**
 * Determines whether the `openssl` command is there to make a {@link TestPki} with.
 * @param openssl Runs `openssl`.
 * @returns Returns true when it is.
 */
export function hasOpenssl(openssl: RunOpenssl): boolean {
  try {
    openssl(['version'], tmpdir());
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes a certificate authority, a server certificate and a client certificate with `openssl`.
 * @param run Runs `openssl`.
 * @returns Returns the files.
 */
export function makeTestPki(run: RunOpenssl): TestPki {
  const folder: string = mkdtempSync(join(tmpdir(), 'studio-test-pki-'));
  const at: (name: string) => string = (name: string): string => join(folder, name);
  const openssl: (...args: readonly string[]) => void = (...args: readonly string[]): void => {
    run(args, folder);
  };
  const sign: (name: string, subject: string, extensions: string) => void = (
    name: string,
    subject: string,
    extensions: string,
  ): void => {
    writeFileSync(at(`${name}.ext`), `${extensions}\n`);
    openssl(
      'genpkey',
      '-algorithm',
      'RSA',
      '-pkeyopt',
      'rsa_keygen_bits:2048',
      '-out',
      `${name}.key`,
    );
    openssl('req', '-new', '-key', `${name}.key`, '-out', `${name}.csr`, '-subj', subject);
    openssl(
      'x509',
      '-req',
      '-in',
      `${name}.csr`,
      '-CA',
      'ca.pem',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-days',
      '3650',
      '-out',
      `${name}.pem`,
      '-extfile',
      `${name}.ext`,
    );
  };
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
    '-days',
    '3650',
    '-subj',
    '/CN=Studio Test CA',
  );
  sign('server', '/CN=localhost', 'subjectAltName=DNS:localhost,IP:127.0.0.1');
  sign('client', '/CN=Studio Test Client', 'extendedKeyUsage=clientAuth');
  openssl(
    'pkey',
    '-in',
    'client.key',
    '-aes256',
    '-passout',
    `pass:${TEST_PASSPHRASE}`,
    '-out',
    'client-locked.key',
  );
  openssl(
    'pkcs12',
    '-export',
    '-in',
    'client.pem',
    '-inkey',
    'client.key',
    '-out',
    'client.pfx',
    '-passout',
    `pass:${TEST_PASSPHRASE}`,
  );
  return {
    folder,
    ca: at('ca.pem'),
    serverCert: at('server.pem'),
    serverKey: at('server.key'),
    clientCert: at('client.pem'),
    clientKey: at('client.key'),
    lockedClientKey: at('client-locked.key'),
    clientPfx: at('client.pfx'),
  };
}

/**
 * Reads one of a {@link TestPki}'s files.
 * @param path The file.
 * @returns Returns its bytes.
 */
export function pkiFile(path: string): Buffer {
  return readFileSync(path);
}
