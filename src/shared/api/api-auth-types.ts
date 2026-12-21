/**
 * The auth schemes of the API Explorer that need more than a header written once: OAuth 2.0, which
 * gets a token first; and Digest, AWS Signature Version 4 and OAuth 1.0a, which sign each request as
 * it goes. The renderer edits and stores them; the main process gets the tokens and does the signing,
 * because a signature has to cover the exact bytes sent, and a token is kept where the renderer, the
 * history and the agent never see it.
 *
 * Nothing here depends on Angular or Electron, so both halves compile against the same shapes.
 */

/**
 * How an OAuth 2.0 token is got: by the user signing in through the system browser (authorisation
 * code), by the client alone (client credentials), or with the user's username and password.
 */
export type OAuth2Grant = 'authorization-code' | 'client-credentials' | 'password';

/**
 * Every {@link OAuth2Grant}, in the order the picker offers them.
 */
export const OAUTH2_GRANTS: readonly OAuth2Grant[] = [
  'authorization-code',
  'client-credentials',
  'password',
];

/**
 * How the client proves who it is to the token endpoint: a Basic `Authorization` header, or its id
 * and secret in the form body. RFC 6749 says a server must take the header; some take only the body.
 */
export type OAuth2ClientAuthentication = 'basic' | 'body';

/**
 * OAuth 2.0: a bearer token got from an authorisation server, and sent as `Authorization: Bearer`.
 * The token is never part of this: it is kept by the main process, in memory, until Studio quits.
 */
export interface HttpOAuth2Auth {
  /**
   * Discriminates the scheme.
   */
  readonly kind: 'oauth2';

  /**
   * Gets how the token is got.
   */
  readonly grant: OAuth2Grant;

  /**
   * Gets the authorisation endpoint the browser is sent to, for the authorisation code grant.
   */
  readonly authUrl: string;

  /**
   * Gets the token endpoint.
   */
  readonly tokenUrl: string;

  /**
   * Gets the client's identifier.
   */
  readonly clientId: string;

  /**
   * Gets the client's secret; empty for a public client.
   */
  readonly clientSecret: string;

  /**
   * Gets the scopes asked for, separated by spaces; empty for the server's default.
   */
  readonly scope: string;

  /**
   * Gets the username, for the password grant.
   */
  readonly username: string;

  /**
   * Gets the password, for the password grant.
   */
  readonly password: string;

  /**
   * Gets whether the authorisation code grant uses PKCE (RFC 7636), with an S256 challenge.
   */
  readonly pkce: boolean;

  /**
   * Gets how the client proves who it is to the token endpoint.
   */
  readonly clientAuth: OAuth2ClientAuthentication;
}

/**
 * HTTP Digest (RFC 7616): sent once without credentials, and once more with a response to the
 * server's challenge when it answers 401.
 */
export interface HttpDigestAuth {
  /**
   * Discriminates the scheme.
   */
  readonly kind: 'digest';

  /**
   * Gets the username.
   */
  readonly username: string;

  /**
   * Gets the password.
   */
  readonly password: string;
}

/**
 * AWS Signature Version 4: each request signed with an access key for one region and service.
 */
export interface HttpAwsSigV4Auth {
  /**
   * Discriminates the scheme.
   */
  readonly kind: 'aws-sigv4';

  /**
   * Gets the access key's identifier.
   */
  readonly accessKeyId: string;

  /**
   * Gets the secret access key.
   */
  readonly secretAccessKey: string;

  /**
   * Gets the session token of temporary credentials; empty for none.
   */
  readonly sessionToken: string;

  /**
   * Gets the region, such as `eu-west-2`.
   */
  readonly region: string;

  /**
   * Gets the service's signing name, such as `execute-api` or `s3`.
   */
  readonly service: string;

  /**
   * Gets whether the body is left out of the signature (`UNSIGNED-PAYLOAD`), which services such as
   * S3 allow, so a large body isn't hashed.
   */
  readonly unsignedPayload: boolean;
}

/**
 * How an OAuth 1.0a request is signed.
 */
export type OAuth1SignatureMethod = 'HMAC-SHA1' | 'HMAC-SHA256' | 'PLAINTEXT';

/**
 * Every {@link OAuth1SignatureMethod}, in the order the picker offers them.
 */
export const OAUTH1_SIGNATURE_METHODS: readonly OAuth1SignatureMethod[] = [
  'HMAC-SHA1',
  'HMAC-SHA256',
  'PLAINTEXT',
];

/**
 * OAuth 1.0a (RFC 5849): each request signed with the consumer's and the token's secrets.
 */
export interface HttpOAuth1Auth {
  /**
   * Discriminates the scheme.
   */
  readonly kind: 'oauth1';

  /**
   * Gets how requests are signed.
   */
  readonly signatureMethod: OAuth1SignatureMethod;

  /**
   * Gets the consumer key.
   */
  readonly consumerKey: string;

  /**
   * Gets the consumer secret.
   */
  readonly consumerSecret: string;

  /**
   * Gets the access token; empty for a request signed by the consumer alone.
   */
  readonly token: string;

  /**
   * Gets the access token's secret.
   */
  readonly tokenSecret: string;

  /**
   * Gets the realm the `Authorization` header names; empty for none.
   */
  readonly realm: string;
}

/**
 * Describes one text field of an auth scheme: its name, and whether it holds a secret.
 *
 * `secret` is what keeps a credential out of the places a value can travel to — generated code for
 * the agent, an exported collection — and what the editor masks. The Secret flag of variables
 * (#1665) can read the same mark to treat a variable used in such a field as secret.
 */
export interface ApiAuthField {
  /**
   * Gets the field's name on the auth object.
   */
  readonly key: string;

  /**
   * Gets whether the field holds a secret.
   */
  readonly secret: boolean;

  /**
   * Gets the `{{name}}` a secret written into the field is replaced with where it mustn't go, or
   * undefined for the field's own name in snake case.
   */
  readonly placeholder?: string;
}

/**
 * The text fields of every auth scheme that has any, in the order the editor shows them. Only text
 * fields: a scheme's choices and switches hold no reference and no secret.
 */
export const AUTH_FIELDS: Readonly<Record<string, readonly ApiAuthField[]>> = {
  bearer: [{ key: 'token', secret: true }],
  basic: [
    { key: 'username', secret: false },
    { key: 'password', secret: true },
  ],
  'api-key': [
    { key: 'key', secret: false },
    { key: 'value', secret: true, placeholder: 'api_key' },
  ],
  oauth2: [
    { key: 'authUrl', secret: false },
    { key: 'tokenUrl', secret: false },
    { key: 'clientId', secret: false },
    { key: 'clientSecret', secret: true },
    { key: 'scope', secret: false },
    { key: 'username', secret: false },
    { key: 'password', secret: true },
  ],
  digest: [
    { key: 'username', secret: false },
    { key: 'password', secret: true },
  ],
  'aws-sigv4': [
    { key: 'accessKeyId', secret: false },
    { key: 'secretAccessKey', secret: true },
    { key: 'sessionToken', secret: true },
    { key: 'region', secret: false },
    { key: 'service', secret: false },
  ],
  oauth1: [
    { key: 'consumerKey', secret: false },
    { key: 'consumerSecret', secret: true },
    { key: 'token', secret: true },
    { key: 'tokenSecret', secret: true },
    { key: 'realm', secret: false },
  ],
};

/**
 * Gets the text fields of an auth scheme.
 * @param kind The scheme.
 * @returns Returns its fields; none for a scheme with no text fields, or one this build doesn't know.
 */
export function authFields(kind: string): readonly ApiAuthField[] {
  return Object.hasOwn(AUTH_FIELDS, kind) ? AUTH_FIELDS[kind] : [];
}

/**
 * Gets the texts of an auth that can hold `{{references}}`: every text field of its scheme, in order.
 * @param auth The auth.
 * @returns Returns the texts; none for a scheme with no text fields.
 */
export function authTexts(auth: { readonly kind: string }): readonly string[] {
  const fields: Readonly<Record<string, unknown>> = auth;
  return authFields(auth.kind).map((field: ApiAuthField): string => {
    const value: unknown = fields[field.key];
    return typeof value === 'string' ? value : '';
  });
}

/**
 * The OAuth 2.0 a send carries to the main process: the scheme with its `{{variables}}` substituted,
 * whose token it is, and whether one may be got if none is kept.
 */
export interface ResolvedOAuth2 extends Omit<HttpOAuth2Auth, 'kind'> {
  /**
   * Discriminates the scheme.
   */
  readonly kind: 'oauth2';

  /**
   * Gets whose token this is: the document, and the request or folder the auth is set on. Tokens are
   * kept per owner and per endpoint, client, scope and user, so another request's is never sent.
   */
  readonly owner: string;

  /**
   * Gets whether a token may be got (or refreshed) when none that is still good is kept. False for
   * the agent's sends: the agent may use a token the user got, and never starts a flow itself.
   */
  readonly acquire: boolean;
}

/**
 * The signing a send carries to the main process, its `{{variables}}` substituted. A scheme whose
 * header is written once (bearer, basic, API key) is folded into the headers instead and never
 * appears here.
 */
export type ResolvedSigning = ResolvedOAuth2 | HttpDigestAuth | HttpAwsSigV4Auth | HttpOAuth1Auth;

/**
 * What the main process holds of an OAuth 2.0 token, as the editor shows it. Never the token.
 */
export interface ApiOAuth2Status {
  /**
   * Gets whether a token is kept: `none`, `valid`, or `expired` (one past its lifetime, which a send
   * refreshes when it can).
   */
  readonly state: 'none' | 'valid' | 'expired';

  /**
   * Gets the token's last four characters, after a mask, or an empty string when none is kept.
   */
  readonly masked: string;

  /**
   * Gets when the token expires, in epoch milliseconds, or undefined when the server didn't say.
   */
  readonly expiresAt?: number;

  /**
   * Gets whether a refresh token is kept with it.
   */
  readonly refreshable: boolean;
}

/**
 * What getting an OAuth 2.0 token came to: the token's status, or why there is none.
 */
export type ApiOAuth2Outcome =
  | { readonly ok: true; readonly status: ApiOAuth2Status }
  | { readonly ok: false; readonly message: string };

/**
 * The most characters any one auth field may have once substituted, bounding what the renderer can
 * hand the main process to sign.
 */
export const MAX_AUTH_FIELD_LENGTH: number = 16 * 1024;
