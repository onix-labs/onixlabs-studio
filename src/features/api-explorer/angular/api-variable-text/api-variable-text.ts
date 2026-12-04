import type {
  TextFieldCompleter,
  TextFieldCompletion,
  TextFieldCompletions,
} from '@shared/angular/components/forms/text-field/text-field';
import { HttpAuth } from '@shared/api/api-client-types';
import { ApiResolvedVariable, shownValue } from '@shared/api/api-variables';

/**
 * The most suggestions autocomplete offers at once.
 */
const MAX_SUGGESTIONS: number = 50;

/**
 * Says where a value came from, for a hover and the Variables tab: `From the environment "Dev"`.
 * @param resolved The value and its origin.
 * @returns Returns the sentence.
 */
export function originText(resolved: ApiResolvedVariable): string {
  const label: string = resolved.label;
  switch (resolved.origin) {
    case 'runtime':
      return $localize`:Where an API variable's value came from:Set by the agent for this session`;
    case 'request':
      return $localize`:Where an API variable's value came from:From this request's variables`;
    case 'folder':
      return $localize`:Where an API variable's value came from, naming the folder:From the folder ${label}:folder:`;
    case 'environment':
      return $localize`:Where an API variable's value came from, naming the environment:From the environment ${label}:environment:`;
    case 'collection':
      return $localize`:Where an API variable's value came from, naming the collection:From the collection ${label}:collection:`;
    case 'global':
      return $localize`:Where an API variable's value came from:From the global variables`;
    case 'dynamic':
      return $localize`:Where an API variable's value came from:Made new each time the request is sent`;
    case 'prompt':
      return $localize`:Where an API variable's value came from:Asked for when the request is sent`;
    case 'dotenv':
      return $localize`:Where an API variable's value came from:From the .env file beside this document`;
  }
}

/**
 * Says what a reference resolves to and where from, as one line for a hover: `token = •••••• — From
 * the environment Dev`. A secret's value is masked.
 * @param name The reference's name.
 * @param resolved What it resolves to, or undefined when it has no value yet.
 * @param pending What to say of a reference with no value: that it is undefined, or that it gets one
 * at send time.
 * @returns Returns the line.
 */
export function useText(
  name: string,
  resolved: ApiResolvedVariable | undefined,
  pending: string,
): string {
  return resolved === undefined
    ? `${name}: ${pending}`
    : `${name} = ${shownValue(resolved)} — ${originText(resolved)}`;
}

/**
 * Names an auth scheme as the picker does, for the note under an inheriting auth.
 * @param auth The auth.
 * @returns Returns the name.
 */
export function authKindText(auth: HttpAuth): string {
  switch (auth.kind) {
    case 'bearer':
      return $localize`:Auth choice for a bearer token:Bearer Token`;
    case 'basic':
      return $localize`:Auth choice for HTTP Basic authentication:Basic`;
    case 'api-key':
      return $localize`:Auth choice for an API key:API Key`;
    case 'oauth2':
      return $localize`:Auth choice for OAuth 2.0:OAuth 2.0`;
    case 'digest':
      return $localize`:Auth choice for HTTP Digest authentication:Digest`;
    case 'aws-sigv4':
      return $localize`:Auth choice for AWS Signature Version 4:AWS Signature`;
    case 'oauth1':
      return $localize`:Auth choice for OAuth 1.0a:OAuth 1.0`;
    default:
      return $localize`:Auth choice for a request sent without credentials:No Auth`;
  }
}

/**
 * Builds the completer a text field offers variable names with: after `{{`, the names that contain
 * what has been typed since, those that start with it first. The closing braces are added unless they
 * are already there. A prompt (`{{?`) is free text, and nothing is suggested for it.
 * @param names Gets the names a reference could take, with where each comes from.
 * @returns Returns the completer.
 */
export function variableCompleter(names: () => readonly ApiResolvedVariable[]): TextFieldCompleter {
  return (value: string, caret: number): TextFieldCompletions | null => {
    const before: string = value.slice(0, caret);
    const open: number = before.lastIndexOf('{{');
    if (open < 0 || before.includes('}}', open)) {
      return null;
    }
    const typed: string = before.slice(open + 2).trim();
    if (typed.startsWith('?') || /[\s{}]/.test(typed)) {
      return null;
    }
    const closed: boolean = value.slice(caret).trimStart().startsWith('}}');
    const lower: string = typed.toLowerCase();
    const matches: readonly ApiResolvedVariable[] = names()
      .filter((variable: ApiResolvedVariable): boolean =>
        variable.name.toLowerCase().includes(lower),
      )
      .sort(
        (a: ApiResolvedVariable, b: ApiResolvedVariable): number =>
          Number(!a.name.toLowerCase().startsWith(lower)) -
          Number(!b.name.toLowerCase().startsWith(lower)),
      )
      .slice(0, MAX_SUGGESTIONS);
    return {
      from: open + 2,
      items: matches.map((variable: ApiResolvedVariable): TextFieldCompletion => ({
        label: variable.name,
        insert: closed ? variable.name : `${variable.name}}}`,
        detail: variable.origin === 'dynamic' ? variable.value : originText(variable),
      })),
    };
  };
}
