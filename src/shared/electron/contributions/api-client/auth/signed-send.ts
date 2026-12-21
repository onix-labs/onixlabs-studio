import { randomBytes } from 'node:crypto';
import type { HttpAwsSigV4Auth, ResolvedSigning } from '@shared/api/api-auth-types';
import type { ApiTransport, TransportRequest, TransportResponse } from '../api-client-transport';
import { awsSignatureHeaders } from './aws-sigv4';
import { type DigestChallenge, digestAuthorization, pickDigestChallenge } from './digest';
import { oauth1Authorization } from './oauth1';
import type { ApiOAuth2Tokens, TokenConnection } from './oauth2-tokens';
import { queryPairs } from './percent-encoding';

/**
 * Sending a request with an auth the main process applies (#1668): an OAuth 2.0 token it keeps, or a
 * signature over exactly what goes. Applied here, at the last moment, so what is signed is what the
 * transport writes; and in the main process, so the token and the signature never reach the renderer,
 * the history or the agent.
 */

/**
 * Defines what a signed send needs besides the transport.
 */
export interface SigningServices {
  /**
   * Gets the OAuth 2.0 tokens.
   */
  readonly tokens: ApiOAuth2Tokens;

  /**
   * Gets the time, in epoch milliseconds; the clock by default.
   */
  readonly now?: () => number;

  /**
   * Makes a nonce; 16 random bytes in hex by default.
   */
  readonly nonce?: () => string;

  /**
   * Gets an OAuth 2.0 access token already got for this send, or undefined to ask
   * {@link tokens}. One send asks once: a token that lives only seconds could otherwise count as
   * expired by the second asking and start a second sign-in.
   */
  readonly token?: string;
}

/**
 * Sends a request with its signing applied. Digest sends once without credentials and, when the
 * server answers 401 with a Digest challenge, once more answering it, on a connection of its own as
 * every send has; the second answer is the one returned. A send that carries credentials the main
 * process added follows a redirect only to its own origin, since a session token, say, is carried in
 * a header a redirect would otherwise take elsewhere.
 * @param transport The transport.
 * @param request The request, as it would go without the signing.
 * @param signing The signing, or undefined for none.
 * @param services The tokens (or a token already got), the clock, the nonce, and how long a token
 * endpoint has to answer, in milliseconds (zero for no limit).
 * @returns Returns a promise resolving the response.
 */
export async function sendSigned(
  transport: ApiTransport,
  request: TransportRequest,
  signing: ResolvedSigning | undefined,
  services: SigningServices & { readonly timeoutMs: number },
): Promise<TransportResponse> {
  if (signing === undefined) {
    return transport(request);
  }
  const held: TransportRequest = { ...request, sameOriginRedirects: true };
  switch (signing.kind) {
    case 'oauth2': {
      const token: string =
        services.token ??
        (await services.tokens.accessToken(
          signing,
          connectionOf(request, services.timeoutMs),
          request.signal,
        ));
      return transport(withHeaders(held, { authorization: `Bearer ${token}` }));
    }
    case 'aws-sigv4':
      return transport(withHeaders(held, awsHeaders(held, signing, nowOf(services))));
    case 'oauth1':
      return transport(
        withHeaders(held, {
          authorization: oauth1Authorization(
            { method: request.method, url: request.url, form: formOf(request) },
            signing,
            {
              nonce: nonceOf(services),
              timestamp: Math.floor(nowOf(services) / 1000),
            },
          ),
        }),
      );
    case 'digest':
      return sendDigest(transport, held, signing, services);
  }
}

/**
 * Says how a token endpoint is reached for a request: as the request is.
 * @param request The request.
 * @param timeoutMs How long the endpoint has to answer.
 * @returns Returns the connection.
 */
export function connectionOf(request: TransportRequest, timeoutMs: number): TokenConnection {
  return {
    maxBodyBytes: request.maxBodyBytes,
    acceptSelfSigned: request.acceptSelfSigned,
    ...(request.verifyTls === undefined ? {} : { verifyTls: request.verifyTls }),
    ...(request.tls === undefined ? {} : { tls: request.tls }),
    proxy: request.proxy,
    ...(request.allowHttp2 === undefined ? {} : { allowHttp2: request.allowHttp2 }),
    timeoutMs,
  };
}

/**
 * Sends with Digest: once, and again answering a challenge.
 * @param transport The transport.
 * @param request The request.
 * @param auth The username and password.
 * @param services The nonce.
 * @returns Returns a promise resolving the response.
 */
async function sendDigest(
  transport: ApiTransport,
  request: TransportRequest,
  auth: { readonly username: string; readonly password: string },
  services: SigningServices,
): Promise<TransportResponse> {
  const first: TransportResponse = await transport(request);
  const header: string | undefined = first.headers['www-authenticate'];
  const challenge: DigestChallenge | null =
    first.status === 401 && header !== undefined ? pickDigestChallenge(header) : null;
  if (challenge === null) {
    return first;
  }
  const url: URL = new URL(request.url);
  return transport(
    withHeaders(request, {
      authorization: digestAuthorization(challenge, {
        username: auth.username,
        password: auth.password,
        method: request.method.toUpperCase(),
        uri: `${url.pathname}${url.search}`,
        body: bodyBytes(request.body),
        cnonce: nonceOf(services),
        nc: 1,
      }),
    }),
  );
}

/**
 * Works out the headers AWS Signature Version 4 adds to a request.
 * @param request The request.
 * @param auth The credentials and scope.
 * @param now The time, in epoch milliseconds.
 * @returns Returns the headers.
 */
function awsHeaders(
  request: TransportRequest,
  auth: HttpAwsSigV4Auth,
  now: number,
): Record<string, string> {
  const url: URL = new URL(request.url);
  return awsSignatureHeaders(
    {
      method: request.method,
      host: url.host,
      path: url.pathname,
      query: queryPairs(url.search.slice(1)),
      headers: request.headers,
      body: bodyBytes(request.body),
      // S3 signs the path as it was sent; every other service encodes it once more.
      escapePath: auth.service !== 's3',
    },
    auth,
    new Date(now),
  );
}

/**
 * Gets the form parameters of a request's body that OAuth 1.0a signs: those of a URL-encoded form.
 * @param request The request.
 * @returns Returns the parameters, decoded; none for any other body.
 */
function formOf(request: TransportRequest): [string, string][] {
  const type: string =
    Object.entries(request.headers).find(
      ([name]: [string, string]): boolean => name.toLowerCase() === 'content-type',
    )?.[1] ?? '';
  return typeof request.body === 'string' &&
    type.split(';')[0].trim().toLowerCase() === 'application/x-www-form-urlencoded'
    ? queryPairs(request.body, true)
    : [];
}

/**
 * Gets a request's body as the bytes that go, for a signature over them.
 * @param body The body: text, bytes (#1672), or null for none.
 * @returns Returns the bytes, or null for none.
 */
function bodyBytes(body: string | Uint8Array | null): Uint8Array | null {
  return typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
}

/**
 * Sets headers on a request, replacing any of the same name whatever their case.
 * @param request The request.
 * @param added The headers, in lower case.
 * @returns Returns the request with them.
 */
function withHeaders(
  request: TransportRequest,
  added: Readonly<Record<string, string>>,
): TransportRequest {
  const replaced: ReadonlySet<string> = new Set<string>(Object.keys(added));
  return {
    ...request,
    headers: {
      ...Object.fromEntries(
        Object.entries(request.headers).filter(
          ([name]: [string, string]): boolean => !replaced.has(name.toLowerCase()),
        ),
      ),
      ...added,
    },
  };
}

/**
 * Gets the time.
 * @param services The services, which may give a clock.
 * @returns Returns the time, in epoch milliseconds.
 */
function nowOf(services: SigningServices): number {
  return services.now?.() ?? Date.now();
}

/**
 * Makes a nonce.
 * @param services The services, which may give a way of making one.
 * @returns Returns the nonce.
 */
function nonceOf(services: SigningServices): string {
  return services.nonce?.() ?? randomBytes(16).toString('hex');
}
