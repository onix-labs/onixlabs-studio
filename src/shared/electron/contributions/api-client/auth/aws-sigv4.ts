import { createHash, createHmac } from 'node:crypto';
import type { HttpAwsSigV4Auth } from '@shared/api/api-auth-types';
import { percentDecode, rfc3986 } from './percent-encoding';

/**
 * AWS Signature Version 4, worked out where the request is sent so the signature covers the bytes
 * that go: the path and query as the transport writes them, the headers the user set, and the body.
 * See https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html.
 */

/**
 * The algorithm named in the `Authorization` header and the string to sign.
 */
const ALGORITHM: string = 'AWS4-HMAC-SHA256';

/**
 * What stands for the body's hash when the body is left out of the signature.
 */
export const UNSIGNED_PAYLOAD: string = 'UNSIGNED-PAYLOAD';

/**
 * The headers never signed: ones a proxy or the transport may add, change or drop on the way, which
 * would break the signature without anything being wrong. Lower case.
 */
const UNSIGNABLE: ReadonlySet<string> = new Set<string>([
  'authorization',
  'cache-control',
  'connection',
  'content-length',
  'expect',
  'from',
  'keep-alive',
  'max-forwards',
  'pragma',
  'proxy-authorization',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'x-amzn-trace-id',
]);

/**
 * Describes a request in the parts the signature is worked out from.
 */
export interface AwsSigningRequest {
  /**
   * Gets the HTTP method.
   */
  readonly method: string;

  /**
   * Gets the host the request names, as the `Host` header carries it.
   */
  readonly host: string;

  /**
   * Gets the path, as {@link escapePath} says to take it.
   */
  readonly path: string;

  /**
   * Gets the query's names and values, decoded.
   */
  readonly query: readonly (readonly [string, string])[];

  /**
   * Gets the headers to sign besides `host` and the ones the signing adds.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the body's bytes, or null for none.
   */
  readonly body: Uint8Array | null;

  /**
   * Gets whether each segment of the path is percent-encoded once more before it is signed, as every
   * service but S3 does with the path it was sent. False for S3, which signs each segment decoded and
   * then encoded once, RFC 3986's way: `/b/photo%20(1).jpg` is signed as `/b/photo%20%281%29.jpg`.
   */
  readonly escapePath: boolean;
}

/**
 * Describes the credentials and scope a request is signed for.
 */
export type AwsCredentials = Pick<
  HttpAwsSigV4Auth,
  'accessKeyId' | 'secretAccessKey' | 'sessionToken' | 'region' | 'service' | 'unsignedPayload'
>;

/**
 * Signs a request, returning the headers to add to it: `X-Amz-Date`, `Authorization`, and where they
 * apply `X-Amz-Security-Token` and `X-Amz-Content-Sha256`.
 * @param request The request.
 * @param credentials The credentials and scope.
 * @param now When it is signed.
 * @returns Returns the headers to add.
 */
export function awsSignatureHeaders(
  request: AwsSigningRequest,
  credentials: AwsCredentials,
  now: Date,
): Record<string, string> {
  const stamp: string = amzDate(now);
  const day: string = stamp.slice(0, 8);
  const payloadHash: string = credentials.unsignedPayload
    ? UNSIGNED_PAYLOAD
    : sha256Hex(request.body ?? new Uint8Array());
  const added: Record<string, string> = { 'x-amz-date': stamp };
  if (credentials.sessionToken !== '') {
    added['x-amz-security-token'] = credentials.sessionToken;
  }
  // S3 refuses a request without it; any other service takes it when the body isn't signed.
  if (credentials.service === 's3' || credentials.unsignedPayload) {
    added['x-amz-content-sha256'] = payloadHash;
  }
  const canonical: CanonicalRequest = canonicalRequest(
    { ...request, headers: { ...request.headers, ...added } },
    payloadHash,
  );
  const scope: string = `${day}/${credentials.region}/${credentials.service}/aws4_request`;
  const toSign: string = [ALGORITHM, stamp, scope, sha256Hex(canonical.text)].join('\n');
  const signature: string = createHmac('sha256', signingKey(credentials, day))
    .update(toSign, 'utf8')
    .digest('hex');
  return {
    ...added,
    authorization: `${ALGORITHM} Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${canonical.signedHeaders}, Signature=${signature}`,
  };
}

/**
 * Describes a canonical request: its text, and the names of the headers it signs.
 */
interface CanonicalRequest {
  /**
   * Gets the canonical request's text.
   */
  readonly text: string;

  /**
   * Gets the signed headers' names, lower case, sorted, joined by `;`.
   */
  readonly signedHeaders: string;
}

/**
 * Builds the canonical request: the method, the path, the sorted query, the sorted headers, the
 * names of those headers, and the body's hash, one to a line.
 * @param request The request, with the headers the signing adds.
 * @param payloadHash The body's hash, or {@link UNSIGNED_PAYLOAD}.
 * @returns Returns the canonical request.
 */
function canonicalRequest(request: AwsSigningRequest, payloadHash: string): CanonicalRequest {
  // A Host the user typed is the one sent, so it is the one signed.
  const typed: string | undefined = Object.entries(request.headers).find(
    ([name]: [string, string]): boolean => name.trim().toLowerCase() === 'host',
  )?.[1];
  const headers: Map<string, string> = new Map<string, string>([
    ['host', (typed ?? request.host).trim()],
  ]);
  for (const [name, value] of Object.entries(request.headers)) {
    const key: string = name.trim().toLowerCase();
    if (!UNSIGNABLE.has(key) && key !== 'host') {
      // Folded as AWS folds them: trimmed, and every run of spaces one space.
      headers.set(key, value.trim().replace(/\s+/g, ' '));
    }
  }
  const names: readonly string[] = [...headers.keys()].sort();
  const signedHeaders: string = names.join(';');
  return {
    text: [
      request.method.toUpperCase(),
      canonicalPath(request.path, request.escapePath),
      canonicalQuery(request.query),
      names.map((name: string): string => `${name}:${headers.get(name)}\n`).join(''),
      signedHeaders,
      payloadHash,
    ].join('\n'),
    signedHeaders,
  };
}

/**
 * Writes the path as it is signed: each segment encoded once more, or (S3) decoded and encoded once.
 * @param path The path.
 * @param escape Whether each segment is encoded once more, rather than decoded first.
 * @returns Returns the canonical path; `/` for an empty one.
 */
export function canonicalPath(path: string, escape: boolean): string {
  const written: string = path === '' ? '/' : path;
  return written
    .split('/')
    .map((segment: string): string => rfc3986(escape ? segment : percentDecode(segment)))
    .join('/');
}

/**
 * Writes the query as it is signed: each name and value percent-encoded, sorted by name and then by
 * value, joined by `&`.
 * @param query The query's names and values, decoded.
 * @returns Returns the canonical query.
 */
export function canonicalQuery(query: readonly (readonly [string, string])[]): string {
  return query
    .map(([name, value]: readonly [string, string]): [string, string] => [
      rfc3986(name),
      rfc3986(value),
    ])
    .sort(([nameA, valueA]: [string, string], [nameB, valueB]: [string, string]): number =>
      nameA === nameB ? compare(valueA, valueB) : compare(nameA, nameB),
    )
    .map(([name, value]: [string, string]): string => `${name}=${value}`)
    .join('&');
}

/**
 * Compares two encoded strings by their code units, which for ASCII is by byte as AWS sorts.
 * @param a The first.
 * @param b The second.
 * @returns Returns a negative number, zero or a positive number.
 */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Derives the day's signing key from the secret access key, the date, the region and the service.
 * @param credentials The credentials and scope.
 * @param day The date, `YYYYMMDD`.
 * @returns Returns the key.
 */
function signingKey(credentials: AwsCredentials, day: string): Buffer {
  const date: Buffer = hmac(`AWS4${credentials.secretAccessKey}`, day);
  const region: Buffer = hmac(date, credentials.region);
  const service: Buffer = hmac(region, credentials.service);
  return hmac(service, 'aws4_request');
}

/**
 * Works out an HMAC-SHA256.
 * @param key The key.
 * @param data The text.
 * @returns Returns the MAC.
 */
function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/**
 * Hashes bytes or text with SHA-256.
 * @param data The bytes, or text taken as UTF-8.
 * @returns Returns the hash in lower-case hex.
 */
function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Writes a time as AWS dates its signatures: `YYYYMMDDTHHMMSSZ`, in UTC.
 * @param now The time.
 * @returns Returns the stamp.
 */
function amzDate(now: Date): string {
  return now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}
