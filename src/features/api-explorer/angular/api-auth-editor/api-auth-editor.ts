import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Button } from '@shared/angular/components/forms/button/button';
import { Checkbox } from '@shared/angular/components/forms/checkbox/checkbox';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { PasswordField } from '@shared/angular/components/forms/password-field/password-field';
import {
  TextField,
  TextFieldCompleter,
} from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { type ApiAuthField, authFields } from '@shared/api/api-auth-types';
import { HttpAuth } from '@shared/api/api-client-types';
import { authField, authSecretFields } from '@shared/api/api-secrets';
import { ApiSecretField } from '../api-secret-field/api-secret-field';
import { authKindText } from '../api-variable-text/api-variable-text';
import type { ApiTokenTarget } from '../api-workspace/api-workspace';
import { ApiOAuth2Token } from './api-oauth2-token';

/**
 * The schemes whose fields are drawn from their list in {@link authFields} rather than one by one:
 * the ones the main process applies (#1668).
 */
const LISTED_SCHEMES: ReadonlySet<string> = new Set<string>([
  'oauth2',
  'digest',
  'aws-sigv4',
  'oauth1',
]);

/**
 * The OAuth 2.0 fields each grant leaves out.
 */
const OAUTH2_UNUSED: Readonly<Record<string, ReadonlySet<string>>> = {
  'authorization-code': new Set<string>(['username', 'password']),
  'client-credentials': new Set<string>(['authUrl', 'username', 'password']),
  password: new Set<string>(['authUrl']),
};

/**
 * Defines a field of an auth marked secret, or plain again.
 */
export interface ApiAuthSecretChange {
  /**
   * Gets the field.
   */
  readonly field: string;

  /**
   * Gets whether it is a secret now.
   */
  readonly secret: boolean;
}

/**
 * Represents the editor of an auth scheme: the picker, and the fields the chosen scheme needs.
 *
 * A request's Auth tab and a collection's or folder's settings use the same one, so a token is typed
 * the same way wherever it is set. It writes nothing itself: it reports a change of scheme and a
 * change of field, and the caller stores them where they belong. A field its scheme marks secret (a
 * token, a password, an API key's value, a client or signing secret) is typed into a password field,
 * and has a button that makes it a secret: a secret field keeps what is typed into it in the
 * keychain, under the key the caller names, and never in the document.
 */
@Component({
  selector: 'app-api-auth-editor',
  imports: [
    ApiOAuth2Token,
    ApiSecretField,
    Button,
    Checkbox,
    Dropdown,
    NgTemplateOutlet,
    PasswordField,
    TextField,
  ],
  templateUrl: './api-auth-editor.html',
  styleUrl: './api-auth-editor.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiAuthEditor {
  /**
   * Gets the auth being edited.
   */
  public readonly auth: InputSignal<HttpAuth> = input.required<HttpAuth>();

  /**
   * Gets the name of what the auth is inherited from when the scheme is `inherit` (a collection's or
   * folder's path), or null when there is nothing above to inherit from.
   */
  public readonly inheritedFrom: InputSignal<string | null> = input<string | null>(null);

  /**
   * Gets the scheme inherited, as the picker names it, or null when nothing is inherited.
   */
  public readonly inheritedKind: InputSignal<string | null> = input<string | null>(null);

  /**
   * Gets what the inherit choice is called: a request takes its auth from its folder or collection,
   * and a folder from the one above it.
   */
  public readonly inheritLabel: InputSignal<string> = input<string>(
    $localize`:Auth choice that takes the auth of the folder or collection above:Inherit from Parent`,
  );

  /**
   * Gets what offers variable names as the user types in a field, or null for none.
   */
  public readonly completer: InputSignal<TextFieldCompleter | null> =
    input<TextFieldCompleter | null>(null);

  /**
   * Gets the request or folder an OAuth 2.0 token is got for, or null to offer no token row.
   */
  public readonly tokenTarget: InputSignal<ApiTokenTarget | null> = input<ApiTokenTarget | null>(
    null,
  );

  /**
   * Gets a value indicating whether the auth inherited is OAuth 2.0, so an inheriting auth offers the
   * token row too.
   */
  public readonly inheritsToken: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets what names the keychain entry of one of the auth's secret fields, or null where secrets
   * can't be kept: the fields then have no secret button.
   */
  public readonly secretKeyOf: InputSignal<((field: string) => string) | null> = input<
    ((field: string) => string) | null
  >(null);

  /**
   * Emits a field marked secret, or plain again.
   */
  public readonly secretChange: OutputEmitterRef<ApiAuthSecretChange> =
    output<ApiAuthSecretChange>();

  /**
   * Gets the icons the template shows.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the fields of the auth that are secrets.
   */
  protected readonly secretFields: Signal<readonly string[]> = computed((): readonly string[] =>
    this.secretKeyOf() === null ? [] : authSecretFields(this.auth()),
  );

  /**
   * Emits the scheme chosen in the picker.
   */
  public readonly kindChange: OutputEmitterRef<string> = output<string>();

  /**
   * Emits a change to one or more of the scheme's fields.
   */
  public readonly fieldsChange: OutputEmitterRef<Record<string, string | boolean>> =
    output<Record<string, string | boolean>>();

  /**
   * Gets the schemes the picker offers.
   */
  protected readonly options: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => [
      { value: 'inherit', label: this.inheritLabel() },
      ...['none', 'bearer', 'basic', 'api-key', 'oauth2', 'digest', 'aws-sigv4', 'oauth1'].map(
        (kind: string): DropdownOption => ({
          value: kind,
          label: authKindText({ kind } as HttpAuth),
        }),
      ),
    ],
  );

  /**
   * Gets where an API key is carried.
   */
  protected readonly apiKeyInOptions: readonly DropdownOption[] = [
    { value: 'header', label: $localize`:An API key sent as a header:Header` },
    { value: 'query', label: $localize`:An API key sent in the query string:Query` },
  ];

  /**
   * Gets the OAuth 2.0 grants.
   */
  protected readonly grantOptions: readonly DropdownOption[] = [
    {
      value: 'authorization-code',
      label: $localize`:OAuth 2.0 grant where the user signs in through the browser:Authorisation Code`,
    },
    {
      value: 'client-credentials',
      label: $localize`:OAuth 2.0 grant where the client gets a token on its own:Client Credentials`,
    },
    {
      value: 'password',
      label: $localize`:OAuth 2.0 grant that uses the user's username and password:Password`,
    },
  ];

  /**
   * Gets how an OAuth 2.0 client proves who it is to the token endpoint.
   */
  protected readonly clientAuthOptions: readonly DropdownOption[] = [
    {
      value: 'basic',
      label: $localize`:OAuth 2.0 client ID and secret sent as a Basic auth header:Send Client Credentials as Basic Auth`,
    },
    {
      value: 'body',
      label: $localize`:OAuth 2.0 client ID and secret sent in the request body:Send Client Credentials in the Body`,
    },
  ];

  /**
   * Gets how an OAuth 1.0a request is signed.
   */
  protected readonly signatureOptions: readonly DropdownOption[] = [
    { value: 'HMAC-SHA1', label: 'HMAC-SHA1' },
    { value: 'HMAC-SHA256', label: 'HMAC-SHA256' },
    { value: 'PLAINTEXT', label: 'PLAINTEXT' },
  ];

  /**
   * Gets the texts the template shows, marked here because a binding can't be.
   */
  protected readonly text: Readonly<Record<string, string>> = {
    mark: $localize`:Button beside an auth field that keeps its value in the keychain rather than in the file:Make Secret`,
    unmark: $localize`:Button beside a secret auth field that keeps its value in the file again:Make Plain`,
    scheme: $localize`:Accessible name of the auth scheme picker:Authentication scheme`,
    token: $localize`:Placeholder and accessible name of a bearer token field:Token`,
    username: $localize`:Placeholder and accessible name of a Basic auth username field:Username`,
    password: $localize`:Placeholder of a Basic auth password field:Password`,
    key: $localize`:Placeholder of the field naming an API key's header or query parameter:Key`,
    value: $localize`:Placeholder of an API key's value field:Value`,
    in: $localize`:Accessible name of the picker saying where an API key is sent:Where the key is sent`,
    grant: $localize`:Accessible name of the OAuth 2.0 grant picker:Grant type`,
    clientAuth: $localize`:Accessible name of the picker saying how an OAuth 2.0 client proves who it is:How the client is authenticated`,
    signatureMethod: $localize`:Accessible name of the OAuth 1.0a signature method picker:Signature method`,
    pkce: $localize`:Checkbox that has an OAuth 2.0 sign-in use PKCE:Use PKCE (S256)`,
    unsignedPayload: $localize`:Checkbox that leaves the body out of an AWS signature:Don't sign the body (for large uploads)`,
    authUrl: $localize`:Placeholder of an OAuth 2.0 authorisation endpoint field:Authorisation URL`,
    tokenUrl: $localize`:Placeholder of an OAuth 2.0 token endpoint field:Token URL`,
    clientId: $localize`:Placeholder of an OAuth 2.0 client ID field:Client ID`,
    clientSecret: $localize`:Placeholder of an OAuth 2.0 client secret field:Client Secret`,
    scope: $localize`:Placeholder of an OAuth 2.0 scope field:Scope`,
    accessKeyId: $localize`:Placeholder of an AWS access key ID field:Access Key ID`,
    secretAccessKey: $localize`:Placeholder of an AWS secret access key field:Secret Access Key`,
    sessionToken: $localize`:Placeholder of an AWS session token field:Session Token (optional)`,
    region: $localize`:Placeholder of an AWS region field:Region`,
    service: $localize`:Placeholder of an AWS service name field:Service`,
    consumerKey: $localize`:Placeholder of an OAuth 1.0a consumer key field:Consumer Key`,
    consumerSecret: $localize`:Placeholder of an OAuth 1.0a consumer secret field:Consumer Secret`,
    oauth1Token: $localize`:Placeholder of an OAuth 1.0a access token field:Access Token`,
    tokenSecret: $localize`:Placeholder of an OAuth 1.0a token secret field:Token Secret`,
    realm: $localize`:Placeholder of an OAuth 1.0a realm field:Realm (optional)`,
  };

  /**
   * Gets the text fields shown for a scheme drawn from its list: every one the scheme has, less the
   * OAuth 2.0 ones its grant doesn't use; none for the other schemes.
   */
  protected readonly listedFields: Signal<readonly ApiAuthField[]> = computed(
    (): readonly ApiAuthField[] => {
      const auth: HttpAuth = this.auth();
      if (!LISTED_SCHEMES.has(auth.kind)) {
        return [];
      }
      const unused: ReadonlySet<string> =
        auth.kind === 'oauth2' ? (OAUTH2_UNUSED[auth.grant] ?? new Set<string>()) : new Set();
      return authFields(auth.kind).filter((field: ApiAuthField): boolean => !unused.has(field.key));
    },
  );

  /**
   * Gets the sentence under an inheriting auth saying what it inherits, or an empty string.
   */
  protected readonly inheritNote: Signal<string> = computed((): string => {
    const from: string | null = this.inheritedFrom();
    const kind: string | null = this.inheritedKind();
    return from === null || kind === null
      ? $localize`:Shown under an auth that inherits when nothing above has auth of its own:Nothing above sets auth, so it is sent without any.`
      : $localize`:Shown under an auth that inherits, naming the scheme and where it comes from:Sent with ${kind}:scheme: from ${from}:source:.`;
  });

  /**
   * Gets a field of the auth being edited, or an empty string when the scheme has no such field.
   * @param key The field.
   * @returns Returns its value.
   */
  protected field(key: string): string {
    return authField(this.auth(), key);
  }

  /**
   * Determines whether a field of the auth is a secret.
   * @param key The field.
   * @returns Returns true when it is.
   */
  protected isSecret(key: string): boolean {
    return this.secretFields().includes(key);
  }

  /**
   * Names the keychain entry of a secret field.
   * @param key The field.
   * @returns Returns the key; empty where secrets can't be kept, which never reaches a secret field.
   */
  protected secretKeyFor(key: string): string {
    return this.secretKeyOf()?.(key) ?? '';
  }

  /**
   * Gets a switch of the auth being edited.
   * @param key The switch.
   * @returns Returns whether it is on; false when the scheme has no such switch.
   */
  protected flag(key: string): boolean {
    return (this.auth() as unknown as Readonly<Record<string, unknown>>)[key] === true;
  }

  /**
   * Names a listed field, for its placeholder and accessible name.
   * @param field The field.
   * @returns Returns the name.
   */
  protected fieldLabel(field: ApiAuthField): string {
    // OAuth 1.0a's token is an access token, not the bearer token of the same key.
    const key: string =
      this.auth().kind === 'oauth1' && field.key === 'token' ? 'oauth1Token' : field.key;
    return this.text[key] ?? field.key;
  }

  /**
   * Reports a change to one field.
   * @param key The field.
   * @param value Its new value.
   */
  protected change(key: string, value: string | boolean): void {
    this.fieldsChange.emit({ [key]: value });
  }
}
