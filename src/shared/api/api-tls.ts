/**
 * The API Explorer's TLS (#1674): which client certificate a host is shown, which certificate files a
 * send needs, and which of those the user has yet to allow. Platform-neutral, so the renderer works
 * out a send's TLS with it and the main process picks a certificate per hop with it.
 *
 * Only paths travel. A key's contents are read in the main process when a send needs them, and a
 * passphrase never leaves it.
 */
import {
  AS_AUTHORITY,
  type ApiCertificateFormat,
  type ApiClientCertificate,
  type ApiCollectionTls,
  type ApiFileUse,
} from './api-client-types';

/**
 * Holds the longest path accepted.
 */
const MAX_PATH_LENGTH: number = 1024;

/**
 * Holds the longest host pattern accepted, the longest a DNS name can be.
 */
const MAX_HOST_LENGTH: number = 253;

/**
 * Holds the most entries one list may carry, bounding untrusted input from a collection file.
 */
const MAX_ENTRIES: number = 50;

/**
 * Holds the most allowed file uses kept.
 */
const MAX_APPROVALS: number = 500;

/**
 * Holds the highest TCP port.
 */
const MAX_PORT: number = 65535;

/**
 * Holds the port a URL without one is reached on, by scheme.
 */
const DEFAULT_PORTS: Readonly<Record<string, number>> = { 'http:': 80, 'https:': 443 };

/**
 * Determines whether a path is absolute on any platform Studio runs on: a POSIX path, a Windows drive
 * path, or a Windows UNC path.
 * @param value The path.
 * @returns Returns true when the path is absolute.
 */
export function isAbsoluteFilePath(value: string): boolean {
  return /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(value);
}

/**
 * Determines whether a host pattern covers a host: the whole name, `*.example.com` for any name
 * under the domain (not the domain itself), or `*` for every host. Case is ignored, as DNS ignores
 * it, and an IPv6 address may be written with or without its brackets.
 * @param pattern The pattern, as configured.
 * @param hostname The URL's host name.
 * @returns Returns true when the pattern covers the host.
 */
export function hostMatches(pattern: string, hostname: string): boolean {
  const bare: (value: string) => string = (value: string): string =>
    value
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '');
  const wanted: string = bare(pattern);
  const host: string = bare(hostname);
  if (wanted === '' || host === '') {
    return false;
  }
  if (wanted === '*') {
    return true;
  }
  if (wanted.startsWith('*.')) {
    const domain: string = wanted.slice(1);
    return host.endsWith(domain) && host.length > domain.length;
  }
  return host === wanted;
}

/**
 * Finds the port a URL is reached on.
 * @param url The URL.
 * @returns Returns the port it names, or its scheme's.
 */
export function effectivePort(url: URL): number {
  return Number(url.port) || DEFAULT_PORTS[url.protocol] || 0;
}

/**
 * Finds the client certificate a URL's server is shown: the first whose host and port cover it.
 * @param certificates The certificates, in the order they are tried.
 * @param url The URL being sent to.
 * @returns Returns the certificate, or undefined for none.
 */
export function certificateFor(
  certificates: readonly ApiClientCertificate[],
  url: URL,
): ApiClientCertificate | undefined {
  const port: number = effectivePort(url);
  return certificates.find(
    (certificate: ApiClientCertificate): boolean =>
      hostMatches(certificate.host, url.hostname) &&
      (certificate.port === undefined || certificate.port === port),
  );
}

/**
 * Finds the file whose passphrase a certificate needs: its key, or its PFX file.
 * @param certificate The certificate.
 * @returns Returns the absolute path.
 */
export function secretPathOf(certificate: ApiClientCertificate): string {
  return certificate.format === 'pfx' ? certificate.certPath : certificate.keyPath;
}

/**
 * Lists the files a certificate is read from.
 * @param certificate The certificate.
 * @returns Returns the absolute paths: a PEM certificate and its key, or one PFX file.
 */
export function filesOf(certificate: ApiClientCertificate): readonly string[] {
  return certificate.format === 'pfx'
    ? [certificate.certPath]
    : [certificate.certPath, certificate.keyPath];
}

/**
 * Reduces a host pattern to the form allows are remembered in: trimmed and lower-cased.
 * @param host The pattern.
 * @returns Returns the pattern.
 */
export function normaliseHostPattern(host: string): string {
  return host.trim().toLowerCase();
}

/**
 * Names a file use as one string, for comparing and de-duplicating.
 * @param use The use.
 * @returns Returns its key.
 */
function useKey(use: ApiFileUse): string {
  return `${use.host}\u0000${use.path}`;
}

/**
 * Lists the uses of files a certificate entry makes: each of its files, shown to its host pattern.
 * @param certificate The certificate.
 * @returns Returns the uses.
 */
export function usesOf(certificate: ApiClientCertificate): readonly ApiFileUse[] {
  const host: string = normaliseHostPattern(certificate.host);
  return filesOf(certificate)
    .filter((path: string): boolean => path !== '')
    .map((path: string): ApiFileUse => ({ path, host }));
}

/**
 * Lists every use a collection's TLS makes of files on this machine, once each, in the order they
 * appear: its certificates' files with their host patterns, and its authorities.
 * @param tls The collection's TLS, or undefined for none.
 * @returns Returns the uses.
 */
export function collectionUses(tls: ApiCollectionTls | undefined): readonly ApiFileUse[] {
  if (tls === undefined) {
    return [];
  }
  return uniqueUses([
    ...tls.clientCertificates.flatMap(usesOf),
    ...tls.caPaths.map((path: string): ApiFileUse => ({ path, host: AS_AUTHORITY })),
  ]);
}

/**
 * Drops repeated uses, keeping the first of each.
 * @param uses The uses.
 * @returns Returns them once each.
 */
export function uniqueUses(uses: readonly ApiFileUse[]): readonly ApiFileUse[] {
  const seen: Set<string> = new Set<string>();
  return uses.filter((use: ApiFileUse): boolean => {
    const key: string = useKey(use);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/**
 * Finds the uses of files a collection makes that the user has not allowed on this machine. A
 * collection can come from anyone: naming a file in one must not be enough to have it read, and an
 * allowed key must not be shown to hosts it was not allowed for.
 * @param uses The uses the collection makes.
 * @param approved The uses the user has allowed.
 * @returns Returns the uses still to ask about.
 */
export function unapprovedUses(
  uses: readonly ApiFileUse[],
  approved: readonly ApiFileUse[],
): readonly ApiFileUse[] {
  const allowed: ReadonlySet<string> = new Set<string>(approved.map(useKey));
  return uses.filter((use: ApiFileUse): boolean => !allowed.has(useKey(use)));
}

/**
 * Cleans the allowed file uses read from Settings: absolute paths, sensible host patterns, once each.
 * @param value The value as read.
 * @returns Returns the uses.
 */
export function sanitizeFileUses(value: unknown): readonly ApiFileUse[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const uses: ApiFileUse[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const use: Partial<Record<keyof ApiFileUse, unknown>> = entry;
    const path: string = pathField(use.path);
    if (path === '' || typeof use.host !== 'string' || use.host.length > MAX_HOST_LENGTH) {
      continue;
    }
    uses.push({ path, host: normaliseHostPattern(use.host) });
  }
  return uniqueUses(uses).slice(0, MAX_APPROVALS);
}

/**
 * Cleans a list of file paths read from a setting or a collection file: absolute paths only, of a
 * sensible length, once each, and not too many of them.
 * @param value The value as read.
 * @returns Returns the paths.
 */
export function sanitizeCertificatePaths(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const paths: string[] = value
    .filter((entry: unknown): entry is string => typeof entry === 'string')
    .map((entry: string): string => entry.trim())
    .filter(
      (entry: string): boolean => entry.length <= MAX_PATH_LENGTH && isAbsoluteFilePath(entry),
    );
  return [...new Set<string>(paths)].slice(0, MAX_ENTRIES);
}

/**
 * Reads a path field of a certificate entry.
 * @param value The field as read.
 * @returns Returns the path, or an empty string when it is not an absolute path.
 */
function pathField(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const path: string = value.trim();
  return path.length <= MAX_PATH_LENGTH && isAbsoluteFilePath(path) ? path : '';
}

/**
 * Reads one client certificate entry from a setting or a collection file.
 * @param value The entry as read.
 * @returns Returns the entry, or null when it is not one.
 */
function sanitizeCertificate(value: unknown): ApiClientCertificate | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const entry: Partial<Record<keyof ApiClientCertificate, unknown>> = value;
  if (typeof entry.id !== 'string' || entry.id === '' || typeof entry.host !== 'string') {
    return null;
  }
  const format: ApiCertificateFormat = entry.format === 'pfx' ? 'pfx' : 'pem';
  const port: number | undefined =
    typeof entry.port === 'number' &&
    Number.isInteger(entry.port) &&
    entry.port > 0 &&
    entry.port <= MAX_PORT
      ? entry.port
      : undefined;
  return {
    id: entry.id,
    host: entry.host.trim().slice(0, MAX_HOST_LENGTH),
    ...(port === undefined ? {} : { port }),
    format,
    certPath: pathField(entry.certPath),
    keyPath: format === 'pfx' ? '' : pathField(entry.keyPath),
  };
}

/**
 * Cleans a list of client certificates read from a setting or a collection file, dropping what is not
 * one and any path that is not absolute.
 * @param value The value as read.
 * @returns Returns the certificates.
 */
export function sanitizeClientCertificates(value: unknown): readonly ApiClientCertificate[] {
  if (!Array.isArray(value)) {
    return [];
  }
  // Ids are the file's to choose, so a repeat is dropped rather than left to be confused with the first.
  const ids: Set<string> = new Set<string>();
  return value
    .map(sanitizeCertificate)
    .filter((entry: ApiClientCertificate | null): entry is ApiClientCertificate => {
      if (entry === null || ids.has(entry.id)) {
        return false;
      }
      ids.add(entry.id);
      return true;
    })
    .slice(0, MAX_ENTRIES);
}

/**
 * Cleans a collection's TLS read from a file.
 * @param value The value as read.
 * @returns Returns the TLS, or undefined when there is none worth keeping.
 */
export function sanitizeCollectionTls(value: unknown): ApiCollectionTls | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const tls: Partial<Record<keyof ApiCollectionTls, unknown>> = value;
  const clientCertificates: readonly ApiClientCertificate[] = sanitizeClientCertificates(
    tls.clientCertificates,
  );
  const caPaths: readonly string[] = sanitizeCertificatePaths(tls.caPaths);
  return clientCertificates.length === 0 && caPaths.length === 0
    ? undefined
    : { clientCertificates, caPaths };
}

/**
 * Determines whether a certificate entry names every file it needs, so it can be sent.
 * @param certificate The certificate.
 * @returns Returns true when it is complete.
 */
export function isCompleteCertificate(certificate: ApiClientCertificate): boolean {
  return (
    certificate.host.trim() !== '' &&
    filesOf(certificate).every((file: string): boolean => file !== '')
  );
}
