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
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { PasswordField } from '@shared/angular/components/forms/password-field/password-field';
import {
  TextField,
  TextFieldCompleter,
} from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { HttpAuth } from '@shared/api/api-client-types';
import { authField, authSecretFields } from '@shared/api/api-secrets';
import { ApiSecretField } from '../api-secret-field/api-secret-field';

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
 * change of field, and the caller stores them where they belong. A field that may be a secret (a
 * token, a password, an API key's value) has a button that makes it one; a secret field keeps what is
 * typed into it in the keychain, under the key the caller names, and never in the document.
 */
@Component({
  selector: 'app-api-auth-editor',
  imports: [ApiSecretField, Button, Dropdown, NgTemplateOutlet, PasswordField, TextField],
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
  public readonly fieldsChange: OutputEmitterRef<Record<string, string>> =
    output<Record<string, string>>();

  /**
   * Gets the schemes the picker offers.
   */
  protected readonly options: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => [
      { value: 'inherit', label: this.inheritLabel() },
      {
        value: 'none',
        label: $localize`:Auth choice for a request sent without credentials:No Auth`,
      },
      { value: 'bearer', label: $localize`:Auth choice for a bearer token:Bearer Token` },
      { value: 'basic', label: $localize`:Auth choice for HTTP Basic authentication:Basic` },
      { value: 'api-key', label: $localize`:Auth choice for an API key:API Key` },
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
   * Gets the texts the template shows, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      'scheme' | 'token' | 'username' | 'password' | 'key' | 'value' | 'in' | 'mark' | 'unmark',
      string
    >
  > = {
    mark: $localize`:Button beside an auth field that keeps its value in the keychain rather than in the file:Make Secret`,
    unmark: $localize`:Button beside a secret auth field that keeps its value in the file again:Make Plain`,
    scheme: $localize`:Accessible name of the auth scheme picker:Authentication scheme`,
    token: $localize`:Placeholder and accessible name of a bearer token field:Token`,
    username: $localize`:Placeholder and accessible name of a Basic auth username field:Username`,
    password: $localize`:Placeholder of a Basic auth password field:Password`,
    key: $localize`:Placeholder of the field naming an API key's header or query parameter:Key`,
    value: $localize`:Placeholder of an API key's value field:Value`,
    in: $localize`:Accessible name of the picker saying where an API key is sent:Where the key is sent`,
  };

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
   * Reports a change to one field.
   * @param key The field.
   * @param value Its new value.
   */
  protected change(key: string, value: string): void {
    this.fieldsChange.emit({ [key]: value });
  }
}
