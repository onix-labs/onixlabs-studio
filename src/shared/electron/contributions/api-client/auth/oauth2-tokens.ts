import type { ApiOAuth2Status, OAuth2Grant, ResolvedOAuth2 } from '@shared/api/api-auth-types';
import type { ApiTransport, TransportRequest, TransportResponse } from '../api-client-transport';
import { listenForRedirect, LOOPBACK_TIMEOUT_MS, OAuth2FlowError } from './oauth2-loopback';
import { codeChallenge, newCodeVerifier, newState } from './oauth2-pkce';

/**
 * Getting, keeping and refreshing OAuth 2.0 tokens (RFC 6749) in the main process.
 *
 * Tokens are kept here in memory, until Studio quits, and nowhere else: not in the document, not in
 * the renderer, not in the history and not in the system's secure storage. The renderer is told only
 * whether one is kept, its last four characters, and when it expires.
 */

/**
 * The longest a token counts as expired before its stated expiry, so one isn't sent as it runs out.
 */
const EXPIRY_MARGIN_MS: number = 30 * 1000;

/**
 * The most bytes of a token endpoint's answer read.
 */
const MAX_TOKEN_RESPONSE_BYTES: number = 1024 * 1024;

/**
 * The longest error description from a server shown to the user.
 */
const MAX_DESCRIPTION_LENGTH: number = 300;

/**
 * What the agent is told when it sends with OAuth 2.0 and no token is kept.
 */
export const NO_TOKEN_FOR_AGENT: string =
  "Not sent: there's no OAuth 2.0 token for this request yet, and only the user can get one. Ask them to press Get New Token in the request's Auth tab, or to press Send.";

/**
 * Describes how a token endpoint is reached: as the request it is for would be, through the same
 * proxy, with the same certificates and checks.
 */
export type TokenConnection = Pick<
  TransportRequest,
  'maxBodyBytes' | 'acceptSelfSigned' | 'verifyTls' | 'tls' | 'proxy' | 'allowHttp2'
> & {
  /**
   * Gets how long a token endpoint has to answer, in milliseconds; zero for no limit.
   */
  readonly timeoutMs: number;
};

/**
 * Defines what the tokens are got with.
 */
export interface OAuth2Services {
  /**
   * Gets the transport token endpoints are reached through.
   */
  readonly transport: ApiTransport;

  /**
   * Opens an authorisation address in the system browser.
   */
  readonly openBrowser: (url: string) => Promise<void>;

  /**
   * Gets the time, in epoch milliseconds.
   */
  readonly now?: () => number;

  /**
   * Gets how long the browser has to come back; {@link LOOPBACK_TIMEOUT_MS} by default.
   */
  readonly loopbackTimeoutMs?: number;
}

/**
 * Describes a token kept.
 */
interface KeptToken {
  /**
   * Gets the access token.
   */
  readonly accessToken: string;

  /**
   * Gets the refresh token, or undefined for none.
   */
  readonly refreshToken?: string;

  /**
   * Gets when it expires, in epoch milliseconds, or undefined when the server didn't say.
   */
  readonly expiresAt?: number;

  /**
   * Gets how long before {@link expiresAt} it counts as expired, in milliseconds: the smaller of
   * {@link EXPIRY_MARGIN_MS} and a tenth of its lifetime, so a token that lives only seconds is still
   * good when it arrives.
   */
  readonly marginMs?: number;
}

/**
 * Determines whether an address may be an OAuth 2.0 endpoint: HTTPS, or plain HTTP to this machine
 * for a server under development. A code, a secret or a password isn't sent anywhere else in the
 * clear, and the browser isn't opened on anything else.
 * @param address The address.
 * @returns Returns true when it may.
 */
export function isAllowedEndpoint(address: string): boolean {
  try {
    const url: URL = new URL(address);
    return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackName(url.hostname));
  } catch {
    return false;
  }
}

/**
 * Determines whether a host name is this machine by name or address: `localhost`, `::1` or
 * `127.x.x.x`. Not `*.localhost`, which a system resolver may send elsewhere.
 * @param hostname The URL's host name.
 * @returns Returns true when it is.
 */
export function isLoopbackName(hostname: string): boolean {
  const host: string = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * Represents the OAuth 2.0 tokens the main process keeps, and the flows that get them.
 */
export class ApiOAuth2Tokens {
  /**
   * Holds the tokens kept, by {@link keyOf}.
   */
  private readonly tokens: Map<string, KeptToken> = new Map<string, KeptToken>();

  /**
   * Holds the flows under way, by {@link keyOf}, so two sends that both need a token share one.
   */
  private readonly pending: Map<string, Promise<KeptToken>> = new Map<string, Promise<KeptToken>>();

  /**
   * Holds what the tokens are got with.
   */
  private readonly services: OAuth2Services;

  /**
   * Initializes a new instance of the {@link ApiOAuth2Tokens} class.
   * @param services What the tokens are got with.
   */
  public constructor(services: OAuth2Services) {
    this.services = services;
  }

  /**
   * Reports what is kept for an auth, never the token itself.
   * @param auth The auth.
   * @returns Returns the status.
   */
  public status(auth: ResolvedOAuth2): ApiOAuth2Status {
    const kept: KeptToken | undefined = this.tokens.get(keyOf(auth));
    if (kept === undefined) {
      return { state: 'none', masked: '', refreshable: false };
    }
    return {
      state: this.isFresh(kept) ? 'valid' : 'expired',
      masked: maskOf(kept.accessToken),
      ...(kept.expiresAt === undefined ? {} : { expiresAt: kept.expiresAt }),
      refreshable: kept.refreshToken !== undefined,
    };
  }

  /**
   * Forgets the token kept for an auth.
   * @param auth The auth.
   */
  public forget(auth: ResolvedOAuth2): void {
    this.tokens.delete(keyOf(auth));
  }

  /**
   * Gets the token to send with: the one kept while it is good; else, when the auth may get one, a
   * refreshed one or a new one.
   * @param auth The auth.
   * @param connection How the token endpoint is reached.
   * @param signal Abandons getting one.
   * @returns Returns a promise resolving the access token.
   * @throws {@link OAuth2FlowError} When none is kept and none may be got, or getting one failed.
   */
  public async accessToken(
    auth: ResolvedOAuth2,
    connection: TokenConnection,
    signal: AbortSignal,
  ): Promise<string> {
    const key: string = keyOf(auth);
    const kept: KeptToken | undefined = this.tokens.get(key);
    if (kept !== undefined && this.isFresh(kept)) {
      return kept.accessToken;
    }
    if (!auth.acquire) {
      throw new OAuth2FlowError(NO_TOKEN_FOR_AGENT);
    }
    if (kept?.refreshToken !== undefined) {
      try {
        return (
          await this.once(key, (): Promise<KeptToken> =>
            this.refresh(auth, kept, connection, signal),
          )
        ).accessToken;
      } catch (error: unknown) {
        if (signal.aborted) {
          throw error;
        }
        // A refresh token that is no longer good: get a new token the way the grant does.
        this.tokens.delete(key);
      }
    }
    return (await this.once(key, (): Promise<KeptToken> => this.grant(auth, connection, signal)))
      .accessToken;
  }

  /**
   * Gets a new token, whatever is kept: the Get New Token button.
   * @param auth The auth.
   * @param connection How the token endpoint is reached.
   * @param signal Abandons getting one.
   * @returns Returns a promise resolving the new token's status.
   * @throws {@link OAuth2FlowError} When getting one failed.
   */
  public async renew(
    auth: ResolvedOAuth2,
    connection: TokenConnection,
    signal: AbortSignal,
  ): Promise<ApiOAuth2Status> {
    await this.once(keyOf(auth), (): Promise<KeptToken> => this.grant(auth, connection, signal));
    return this.status(auth);
  }

  /**
   * Runs a flow for a key unless one is already under way, keeping the token it gets.
   * @param key The key.
   * @param flow Gets the token.
   * @returns Returns a promise resolving the token.
   */
  private once(key: string, flow: () => Promise<KeptToken>): Promise<KeptToken> {
    const running: Promise<KeptToken> | undefined = this.pending.get(key);
    if (running !== undefined) {
      return running;
    }
    const started: Promise<KeptToken> = flow()
      .then((token: KeptToken): KeptToken => {
        this.tokens.set(key, token);
        return token;
      })
      .finally((): void => {
        this.pending.delete(key);
      });
    this.pending.set(key, started);
    return started;
  }

  /**
   * Determines whether a kept token is still good.
   * @param token The token.
   * @returns Returns true when it hasn't expired, or doesn't say when it does.
   */
  private isFresh(token: KeptToken): boolean {
    return (
      token.expiresAt === undefined ||
      this.now() < token.expiresAt - (token.marginMs ?? EXPIRY_MARGIN_MS)
    );
  }

  /**
   * Gets the time.
   * @returns Returns the time, in epoch milliseconds.
   */
  private now(): number {
    return this.services.now?.() ?? Date.now();
  }

  /**
   * Gets a token the way the auth's grant does.
   * @param auth The auth.
   * @param connection How the token endpoint is reached.
   * @param signal Abandons the flow.
   * @returns Returns a promise resolving the token.
   */
  private async grant(
    auth: ResolvedOAuth2,
    connection: TokenConnection,
    signal: AbortSignal,
  ): Promise<KeptToken> {
    switch (auth.grant) {
      case 'client-credentials':
        return this.requestToken(auth, [['grant_type', 'client_credentials'], ...scoped(auth)], {
          connection,
          signal,
        });
      case 'password':
        return this.requestToken(
          auth,
          [
            ['grant_type', 'password'],
            ['username', auth.username],
            ['password', auth.password],
            ...scoped(auth),
          ],
          { connection, signal },
        );
      case 'authorization-code':
        return this.authorise(auth, connection, signal);
    }
  }

  /**
   * Gets a token by the authorisation code grant: the system browser is sent to the authorisation
   * endpoint, the code comes back to a loopback server, and is exchanged for a token.
   * @param auth The auth.
   * @param connection How the token endpoint is reached.
   * @param signal Abandons the flow.
   * @returns Returns a promise resolving the token.
   */
  private async authorise(
    auth: ResolvedOAuth2,
    connection: TokenConnection,
    signal: AbortSignal,
  ): Promise<KeptToken> {
    if (!isAllowedEndpoint(auth.authUrl)) {
      throw new OAuth2FlowError(
        'The authorisation URL must start with https:// (or http://localhost for a server on this computer).',
      );
    }
    const state: string = newState();
    const verifier: string = newCodeVerifier();
    const local: AbortController = new AbortController();
    const abandon: () => void = (): void => local.abort();
    signal.addEventListener('abort', abandon, { once: true });
    try {
      const redirect: Awaited<ReturnType<typeof listenForRedirect>> = await listenForRedirect(
        state,
        {
          timeoutMs: this.services.loopbackTimeoutMs ?? LOOPBACK_TIMEOUT_MS,
          signal: local.signal,
        },
      );
      // Handled here as well as awaited below, so a browser that fails to open leaves nothing
      // rejecting unheard.
      redirect.code.catch((): void => undefined);
      const address: URL = new URL(auth.authUrl);
      const params: [string, string][] = [
        ['response_type', 'code'],
        ['client_id', auth.clientId],
        ['redirect_uri', redirect.redirectUri],
        ['state', state],
        ...scoped(auth),
        ...(auth.pkce
          ? [
              ['code_challenge', codeChallenge(verifier)] as [string, string],
              ['code_challenge_method', 'S256'] as [string, string],
            ]
          : []),
      ];
      for (const [name, value] of params) {
        address.searchParams.set(name, value);
      }
      try {
        await this.services.openBrowser(address.href);
      } catch (error: unknown) {
        local.abort();
        throw error;
      }
      const code: string = await redirect.code;
      return await this.requestToken(
        auth,
        [
          ['grant_type', 'authorization_code'],
          ['code', code],
          ['redirect_uri', redirect.redirectUri],
          ...(auth.pkce ? [['code_verifier', verifier] as [string, string]] : []),
        ],
        { connection, signal },
      );
    } finally {
      signal.removeEventListener('abort', abandon);
      local.abort();
    }
  }

  /**
   * Gets a new token with a refresh token (RFC 6749 §6). A server that sends no new refresh token
   * leaves the old one good.
   * @param auth The auth.
   * @param kept The token kept, with its refresh token.
   * @param connection How the token endpoint is reached.
   * @param signal Abandons the request.
   * @returns Returns a promise resolving the new token.
   */
  private async refresh(
    auth: ResolvedOAuth2,
    kept: KeptToken,
    connection: TokenConnection,
    signal: AbortSignal,
  ): Promise<KeptToken> {
    const token: KeptToken = await this.requestToken(
      auth,
      [
        ['grant_type', 'refresh_token'],
        ['refresh_token', kept.refreshToken ?? ''],
        ...scoped(auth),
      ],
      { connection, signal },
    );
    return token.refreshToken === undefined && kept.refreshToken !== undefined
      ? { ...token, refreshToken: kept.refreshToken }
      : token;
  }

  /**
   * Asks the token endpoint for a token, the client proving who it is as the auth says.
   * @param auth The auth.
   * @param form The grant's parameters.
   * @param how How the endpoint is reached, and what abandons the request.
   * @returns Returns a promise resolving the token.
   */
  private async requestToken(
    auth: ResolvedOAuth2,
    form: readonly (readonly [string, string])[],
    how: { readonly connection: TokenConnection; readonly signal: AbortSignal },
  ): Promise<KeptToken> {
    if (!isAllowedEndpoint(auth.tokenUrl)) {
      throw new OAuth2FlowError(
        'The token URL must start with https:// (or http://localhost for a server on this computer).',
      );
    }
    const viaHeader: boolean = auth.clientAuth === 'basic' && auth.clientSecret !== '';
    const body: string = formEncode([
      ...form,
      ...(viaHeader ? [] : [['client_id', auth.clientId] as [string, string]]),
      ...(viaHeader || auth.clientSecret === ''
        ? []
        : [['client_secret', auth.clientSecret] as [string, string]]),
    ]);
    const { connection } = how;
    const signals: AbortSignal[] = [how.signal];
    if (connection.timeoutMs > 0) {
      signals.push(AbortSignal.timeout(connection.timeoutMs));
    }
    const response: TransportResponse = await this.services.transport({
      method: 'POST',
      url: auth.tokenUrl,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        ...(viaHeader
          ? {
              authorization: `Basic ${Buffer.from(
                `${formComponent(auth.clientId)}:${formComponent(auth.clientSecret)}`,
                'utf8',
              ).toString('base64')}`,
            }
          : {}),
      },
      body,
      followRedirects: false,
      maxBodyBytes: Math.min(connection.maxBodyBytes, MAX_TOKEN_RESPONSE_BYTES),
      acceptSelfSigned: connection.acceptSelfSigned,
      ...(connection.verifyTls === undefined ? {} : { verifyTls: connection.verifyTls }),
      ...(connection.tls === undefined ? {} : { tls: connection.tls }),
      proxy: connection.proxy,
      ...(connection.allowHttp2 === undefined ? {} : { allowHttp2: connection.allowHttp2 }),
      signal: AbortSignal.any(signals),
    });
    return this.readToken(response);
  }

  /**
   * Reads a token endpoint's answer (RFC 6749 §5).
   * @param response The answer.
   * @returns Returns the token.
   * @throws {@link OAuth2FlowError} When the answer holds no token.
   */
  private readToken(response: TransportResponse): KeptToken {
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(response.body));
    } catch {
      parsed = undefined;
    }
    const fields: Readonly<Record<string, unknown>> =
      typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    const accessToken: unknown = fields['access_token'];
    if (
      response.status < 200 ||
      response.status >= 300 ||
      typeof accessToken !== 'string' ||
      accessToken === ''
    ) {
      throw new OAuth2FlowError(endpointRefusal(response, fields));
    }
    const lifetime: number = Number(fields['expires_in']);
    const refreshToken: unknown = fields['refresh_token'];
    return {
      accessToken,
      ...(typeof refreshToken === 'string' && refreshToken !== '' ? { refreshToken } : {}),
      ...(Number.isFinite(lifetime) && lifetime > 0
        ? {
            expiresAt: this.now() + lifetime * 1000,
            marginMs: Math.min(EXPIRY_MARGIN_MS, lifetime * 100),
          }
        : {}),
    };
  }
}

/**
 * Masks a token for showing: its last four characters after a mask, or the mask alone for a token
 * so short that four characters would be much of it.
 * @param token The token.
 * @returns Returns the masked token.
 */
function maskOf(token: string): string {
  return token.length <= 8 ? '••••' : `••••${token.slice(-4)}`;
}

/**
 * A short code for each grant in a kept token's name, so the name is built from codes and
 * identifiers rather than from the grant's own words.
 */
const GRANT_CODES: Readonly<Record<OAuth2Grant, number>> = {
  'authorization-code': 1,
  'client-credentials': 2,
  password: 3,
};

/**
 * Names the token kept for an auth: whose it is, and the endpoint, client, scope and user it is
 * for, so a change to any of them means another token rather than sending one got for something
 * else. Only those fields are read: no secret or password goes into the name.
 * @param auth The auth.
 * @returns Returns the name.
 */
function keyOf(auth: ResolvedOAuth2): string {
  const grant: number = GRANT_CODES[auth.grant];
  return cacheKeyOf(
    auth.owner,
    grant,
    [auth.authUrl, auth.tokenUrl],
    [auth.clientId, auth.scope, grant === GRANT_CODES.password ? auth.username : ''],
  );
}

/**
 * Makes the name a token is kept under from what identifies it, never from a credential. It is a
 * key in a map in this process's memory and needs only to be distinct, so nothing is hashed: every
 * part is an identifier the user can see in the auth editor.
 * @param owner The document and the request or folder the auth is set on.
 * @param grant The grant's code, from {@link GRANT_CODES}.
 * @param endpoints The authorisation and token endpoints.
 * @param identity The client's identifier, the scope, and the username of the password grant.
 * @returns Returns the name.
 */
function cacheKeyOf(
  owner: string,
  grant: number,
  endpoints: readonly [string, string],
  identity: readonly [string, string, string],
): string {
  return JSON.stringify([owner, grant, ...endpoints, ...identity]);
}

/**
 * Gets the `scope` parameter of an auth, or none when it asks for the server's default.
 * @param auth The auth.
 * @returns Returns the parameter, or nothing.
 */
function scoped(auth: ResolvedOAuth2): [string, string][] {
  return auth.scope.trim() === '' ? [] : [['scope', auth.scope.trim()]];
}

/**
 * Encodes one name or value as `application/x-www-form-urlencoded` has it.
 * @param text The text.
 * @returns Returns the encoded text.
 */
function formComponent(text: string): string {
  return encodeURIComponent(text).replace(/%20/g, '+');
}

/**
 * Writes a form body.
 * @param form The names and values.
 * @returns Returns the body.
 */
function formEncode(form: readonly (readonly [string, string])[]): string {
  return form
    .map(
      ([name, value]: readonly [string, string]): string =>
        `${formComponent(name)}=${formComponent(value)}`,
    )
    .join('&');
}

/**
 * Says why a token endpoint gave no token: its `error` and `error_description` when it sent them,
 * else its status.
 * @param response The answer.
 * @param fields The answer's JSON fields, or none.
 * @returns Returns the message.
 */
function endpointRefusal(
  response: TransportResponse,
  fields: Readonly<Record<string, unknown>>,
): string {
  const error: unknown = fields['error'];
  const description: unknown = fields['error_description'];
  if (typeof error === 'string') {
    return `The token endpoint refused: ${error.slice(0, 100)}${
      typeof description === 'string' && description !== ''
        ? ` (${description.slice(0, MAX_DESCRIPTION_LENGTH)})`
        : ''
    }.`;
  }
  const status: string = `${response.status} ${response.statusText}`.trim();
  return `The token endpoint answered ${status} with no token.`;
}
