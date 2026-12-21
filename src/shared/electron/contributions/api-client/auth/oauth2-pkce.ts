import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The random values of an OAuth 2.0 authorisation code flow: the PKCE verifier and its challenge
 * (RFC 7636), and the `state` that ties the redirect to the flow that asked for it.
 */

/**
 * Makes a code verifier: 32 random bytes, base64url, so 43 characters of the unreserved set RFC 7636
 * §4.1 allows.
 * @returns Returns the verifier.
 */
export function newCodeVerifier(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Works out the S256 challenge of a verifier (RFC 7636 §4.2): its SHA-256, base64url, unpadded.
 * @param verifier The verifier.
 * @returns Returns the challenge.
 */
export function codeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/**
 * Makes a `state`: 32 random bytes, base64url, which a forged redirect can't guess.
 * @returns Returns the state.
 */
export function newState(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Compares a `state` that came back with the one sent, in time that doesn't depend on where they
 * differ.
 * @param sent The state sent.
 * @param received The state that came back, or null for none.
 * @returns Returns true when they are the same.
 */
export function sameState(sent: string, received: string | null): boolean {
  if (received === null) {
    return false;
  }
  const a: Buffer = Buffer.from(sent, 'utf8');
  const b: Buffer = Buffer.from(received, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
