import { createHash } from 'node:crypto';

/**
 * HTTP Digest authentication (RFC 7616): reading a server's challenge, and answering it.
 */

/**
 * The hash algorithms a challenge may name that this answers, each with Node's name for its hash.
 * SHA-512-256 isn't here: Node has no hash of that name, and a server offering it offers SHA-256 too.
 */
const ALGORITHMS: ReadonlyMap<string, string> = new Map<string, string>([
  ['MD5', 'md5'],
  ['MD5-SESS', 'md5'],
  ['SHA-256', 'sha256'],
  ['SHA-256-SESS', 'sha256'],
]);

/**
 * The longest challenge header read, bounding the work a hostile server can ask for.
 */
const MAX_CHALLENGE_LENGTH: number = 16 * 1024;

/**
 * Describes one Digest challenge from a `WWW-Authenticate` header.
 */
export interface DigestChallenge {
  /**
   * Gets the realm.
   */
  readonly realm: string;

  /**
   * Gets the server's nonce.
   */
  readonly nonce: string;

  /**
   * Gets the opaque value to send back, or undefined for none.
   */
  readonly opaque?: string;

  /**
   * Gets the algorithm as the server named it (`MD5` when it named none).
   */
  readonly algorithm: string;

  /**
   * Gets the qualities of protection offered, lower case; empty for a server of RFC 2069's day.
   */
  readonly qop: readonly string[];

  /**
   * Gets whether the server wants the username hashed.
   */
  readonly userhash: boolean;
}

/**
 * Describes what an answer to a challenge is worked out from.
 */
export interface DigestAnswer {
  /**
   * Gets the username.
   */
  readonly username: string;

  /**
   * Gets the password.
   */
  readonly password: string;

  /**
   * Gets the request's method.
   */
  readonly method: string;

  /**
   * Gets the request target: the path and query, as sent.
   */
  readonly uri: string;

  /**
   * Gets the request's body, hashed for `auth-int`; null for none.
   */
  readonly body: Uint8Array | null;

  /**
   * Gets the client nonce.
   */
  readonly cnonce: string;

  /**
   * Gets the nonce count, which a first answer to a nonce starts at 1.
   */
  readonly nc: number;
}

/**
 * Reads the Digest challenges out of a `WWW-Authenticate` header, which may hold several challenges
 * of several schemes separated by commas, and picks the one to answer: the strongest algorithm this
 * answers.
 * @param header The header's value, its several lines joined by commas.
 * @returns Returns the challenge, or null when there is no Digest challenge this can answer.
 */
export function pickDigestChallenge(header: string): DigestChallenge | null {
  if (header.length > MAX_CHALLENGE_LENGTH) {
    return null;
  }
  const answerable: DigestChallenge[] = parseChallenges(header)
    .filter((challenge: RawChallenge): boolean => challenge.scheme.toLowerCase() === 'digest')
    .map(toDigestChallenge)
    .filter(
      (challenge: DigestChallenge | null): challenge is DigestChallenge => challenge !== null,
    );
  // SHA-256 before MD5, when a server offers both.
  return (
    answerable.find((challenge: DigestChallenge): boolean =>
      challenge.algorithm.toUpperCase().startsWith('SHA-256'),
    ) ??
    answerable[0] ??
    null
  );
}

/**
 * Writes the `Authorization` header answering a challenge.
 * @param challenge The challenge.
 * @param answer What the answer is worked out from.
 * @returns Returns the header's value.
 */
export function digestAuthorization(challenge: DigestChallenge, answer: DigestAnswer): string {
  const algorithm: string = challenge.algorithm.toUpperCase();
  const hash: (text: string | Uint8Array) => string = (text: string | Uint8Array): string =>
    createHash(ALGORITHMS.get(algorithm) ?? 'md5')
      .update(text)
      .digest('hex');
  const qop: string | undefined = challenge.qop.includes('auth')
    ? 'auth'
    : challenge.qop.includes('auth-int')
      ? 'auth-int'
      : undefined;
  const nc: string = answer.nc.toString(16).padStart(8, '0');
  let ha1: string = digestHa1(ALGORITHMS.get(algorithm) ?? 'md5', {
    username: answer.username,
    realm: challenge.realm,
    password: answer.password,
  });
  if (algorithm.endsWith('-SESS')) {
    ha1 = hash(`${ha1}:${challenge.nonce}:${answer.cnonce}`);
  }
  const ha2: string = hash(
    qop === 'auth-int'
      ? `${answer.method}:${answer.uri}:${hash(answer.body ?? new Uint8Array())}`
      : `${answer.method}:${answer.uri}`,
  );
  const response: string = hash(
    qop === undefined
      ? `${ha1}:${challenge.nonce}:${ha2}`
      : `${ha1}:${challenge.nonce}:${nc}:${answer.cnonce}:${qop}:${ha2}`,
  );
  const username: string = challenge.userhash
    ? hash(`${answer.username}:${challenge.realm}`)
    : answer.username;
  const parts: string[] = [
    `username=${quoted(username)}`,
    `realm=${quoted(challenge.realm)}`,
    `uri=${quoted(answer.uri)}`,
    `algorithm=${challenge.algorithm}`,
    `nonce=${quoted(challenge.nonce)}`,
    ...(qop === undefined ? [] : [`nc=${nc}`, `cnonce=${quoted(answer.cnonce)}`, `qop=${qop}`]),
    `response=${quoted(response)}`,
    ...(challenge.opaque === undefined ? [] : [`opaque=${quoted(challenge.opaque)}`]),
    ...(challenge.userhash ? ['userhash=true'] : []),
  ];
  return `Digest ${parts.join(', ')}`;
}

/**
 * Works out Digest's HA1, `H(username:realm:password)` (RFC 7616 §3.4.2). This is not storing a
 * password: the protocol defines the response as this hash, with the algorithm the server named, and
 * the result goes to that server in place of the password. Nothing is kept.
 * @param hashName Node's name for the server's hash: `md5` or `sha256`.
 * @param credentials The username, the challenge's realm, and the password.
 * @returns Returns HA1, in lower-case hex.
 */
function digestHa1(
  hashName: string,
  credentials: { readonly username: string; readonly realm: string; readonly password: string },
): string {
  return createHash(hashName)
    .update(`${credentials.username}:${credentials.realm}:${credentials.password}`)
    .digest('hex');
}

/**
 * Writes a quoted string, escaping what a quoted string must.
 * @param value The value.
 * @returns Returns the quoted string.
 */
function quoted(value: string): string {
  return `"${value.replace(/[\\"]/g, (character: string): string => `\\${character}`)}"`;
}

/**
 * Describes one challenge as read: its scheme, and its parameters by lower-case name.
 */
interface RawChallenge {
  /**
   * Gets the scheme, as written.
   */
  readonly scheme: string;

  /**
   * Gets the parameters.
   */
  readonly params: Map<string, string>;
}

/**
 * Turns a challenge's parameters into a Digest challenge, when it has what one needs and names an
 * algorithm this answers.
 * @param challenge The challenge.
 * @returns Returns the Digest challenge, or null.
 */
function toDigestChallenge(challenge: RawChallenge): DigestChallenge | null {
  const { params } = challenge;
  const realm: string | undefined = params.get('realm');
  const nonce: string | undefined = params.get('nonce');
  const algorithm: string = params.get('algorithm') ?? 'MD5';
  if (realm === undefined || nonce === undefined || !ALGORITHMS.has(algorithm.toUpperCase())) {
    return null;
  }
  const opaque: string | undefined = params.get('opaque');
  return {
    realm,
    nonce,
    ...(opaque === undefined ? {} : { opaque }),
    algorithm,
    qop: (params.get('qop') ?? '')
      .split(',')
      .map((value: string): string => value.trim().toLowerCase())
      .filter((value: string): boolean => value !== ''),
    userhash: params.get('userhash')?.toLowerCase() === 'true',
  };
}

/**
 * Reads every challenge in a `WWW-Authenticate` header (RFC 9110 §11.6.1): a scheme, then its
 * parameters `name=token` or `name="quoted"`, separated by commas, then the next scheme.
 *
 * A hand-written scanner rather than a regular expression: a header is the server's to write, and
 * the scanner reads each character once whatever it holds.
 * @param header The header.
 * @returns Returns the challenges, in order.
 */
function parseChallenges(header: string): RawChallenge[] {
  const scanner: ChallengeScanner = new ChallengeScanner(header);
  return scanner.challenges();
}

/**
 * Represents one pass over a `WWW-Authenticate` header.
 */
class ChallengeScanner {
  /**
   * Holds the header.
   */
  private readonly text: string;

  /**
   * Holds where the scanner is.
   */
  private at: number = 0;

  /**
   * Initializes a new instance of the {@link ChallengeScanner} class.
   * @param text The header.
   */
  public constructor(text: string) {
    this.text = text;
  }

  /**
   * Reads every challenge.
   * @returns Returns the challenges.
   */
  public challenges(): RawChallenge[] {
    const found: RawChallenge[] = [];
    let current: RawChallenge | null = null;
    while (this.skipSeparators()) {
      const token: string = this.token();
      if (token === '') {
        // Not a token: skip the character, so a header that is nonsense still ends.
        this.at += 1;
        continue;
      }
      this.skipSpaces();
      if (this.text[this.at] === '=' && current !== null && this.text[this.at + 1] !== '=') {
        this.at += 1;
        this.skipSpaces();
        current.params.set(token.toLowerCase(), this.value());
      } else {
        current = { scheme: token, params: new Map<string, string>() };
        found.push(current);
        // A token68 credential (`Basic abc==`) belongs to its scheme and is skipped.
        this.skipToken68();
      }
    }
    return found;
  }

  /**
   * Skips spaces and commas.
   * @returns Returns true while there is more to read.
   */
  private skipSeparators(): boolean {
    while (this.at < this.text.length && /[\s,]/.test(this.text[this.at])) {
      this.at += 1;
    }
    return this.at < this.text.length;
  }

  /**
   * Skips spaces.
   */
  private skipSpaces(): void {
    while (this.at < this.text.length && /\s/.test(this.text[this.at])) {
      this.at += 1;
    }
  }

  /**
   * Reads a token.
   * @returns Returns the token, or an empty string when there is none here.
   */
  private token(): string {
    const start: number = this.at;
    while (this.at < this.text.length && /[!#$%&'*+\-.^_`|~\w]/.test(this.text[this.at])) {
      this.at += 1;
    }
    return this.text.slice(start, this.at);
  }

  /**
   * Reads a parameter's value: a quoted string, unescaped, or a token.
   * @returns Returns the value.
   */
  private value(): string {
    if (this.text[this.at] !== '"') {
      return this.token();
    }
    this.at += 1;
    let value: string = '';
    while (this.at < this.text.length && this.text[this.at] !== '"') {
      if (this.text[this.at] === '\\' && this.at + 1 < this.text.length) {
        this.at += 1;
      }
      value += this.text[this.at];
      this.at += 1;
    }
    this.at += 1;
    return value;
  }

  /**
   * Skips a token68 after a scheme, when what follows isn't a parameter.
   */
  private skipToken68(): void {
    const start: number = this.at;
    this.skipSpaces();
    const mark: number = this.at;
    const token: string = this.token();
    this.skipSpaces();
    if (token !== '' && this.text[this.at] === '=' && this.text[this.at + 1] !== '=') {
      // A parameter, not a token68: go back so it is read as one.
      this.at = mark;
      return;
    }
    while (this.at < this.text.length && this.text[this.at] === '=') {
      this.at += 1;
    }
    if (token === '') {
      this.at = start;
    }
  }
}
