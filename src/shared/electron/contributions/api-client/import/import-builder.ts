import { randomUUID } from 'node:crypto';
import {
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HTTP_METHODS,
  HttpAuth,
  HttpBody,
  HttpBodyKind,
  HttpField,
  HttpMethod,
  MAX_REDIRECT_LIMIT,
  MIN_REDIRECT_LIMIT,
} from '@shared/api/api-client-types';
import type {
  ApiImportFormat,
  ApiImportNote,
  ApiImportNoteCode,
  ApiImportResult,
} from '@shared/api/api-import-types';

/**
 * The most requests one import makes.
 */
export const MAX_REQUESTS: number = 10_000;

/**
 * The most collections and folders one import makes.
 */
export const MAX_FOLDERS: number = 5_000;

/**
 * The most environments one import makes.
 */
export const MAX_ENVIRONMENTS: number = 100;

/**
 * The most variables one imported environment holds.
 */
export const MAX_VARIABLES: number = 5_000;

/**
 * The characters in a mebibyte of text, near enough: the limits below are told to the user in MB.
 */
export const CHARS_PER_MIB: number = 1024 * 1024;

/**
 * The longest body one imported request holds; a longer one is left out.
 */
export const MAX_BODY_CHARS: number = CHARS_PER_MIB;

/**
 * The most text one imported request holds in all; a request with more is left out.
 */
export const MAX_REQUEST_CHARS: number = 2 * CHARS_PER_MIB;

/**
 * The most text one import's requests hold in all; requests past it are left out.
 */
export const MAX_IMPORT_CHARS: number = 64 * CHARS_PER_MIB;

/**
 * The most notes one report keeps; the rest are counted.
 */
export const MAX_NOTES: number = 1_000;

/**
 * What a request is made from: everything a saved request has but its identity and its place.
 */
export type RequestDraft = Omit<ApiRequest, 'id' | 'parentId'>;

/**
 * A variable as an importer collects it, before it becomes an environment's row.
 */
export interface DraftVariable {
  /**
   * Gets the variable's name.
   */
  readonly name: string;

  /**
   * Gets its value.
   */
  readonly value: string;

  /**
   * Gets whether it is used; defaults to true.
   */
  readonly enabled?: boolean;
}

/**
 * The empty body a request without one has.
 */
export const NO_BODY: HttpBody = { kind: 'none', text: '', fields: [] };

/**
 * Builds a name/value row.
 * @param name The name.
 * @param value The value.
 * @param enabled Whether it is sent.
 * @returns Returns the row.
 */
export function field(name: string, value: string, enabled: boolean = true): HttpField {
  return { id: randomUUID(), name, value, enabled };
}

/**
 * Reads a method as one the API Explorer sends.
 * @param text The method as written, in any case.
 * @returns Returns the method, or undefined for one it cannot send.
 */
export function methodOf(text: string | undefined): HttpMethod | undefined {
  const upper: string = (text ?? 'GET').trim().toUpperCase();
  return (HTTP_METHODS as readonly string[]).includes(upper) ? (upper as HttpMethod) : undefined;
}

/**
 * Picks the body kind a content type is edited as.
 * @param contentType The content type, or the empty string.
 * @returns Returns `json`, `xml` or `text`.
 */
export function rawKindOf(contentType: string): HttpBodyKind {
  const type: string = contentType.toLowerCase();
  if (type.includes('json')) {
    return 'json';
  }
  return type.includes('xml') ? 'xml' : 'text';
}

/**
 * The content types a raw body's kind sets by itself, so an explicit header saying the same is not
 * needed.
 */
const KIND_TYPES: Readonly<Partial<Record<HttpBodyKind, string>>> = {
  json: 'application/json',
  xml: 'application/xml',
  text: 'text/plain',
};

/**
 * Determines whether a content type needs a header of its own once a body of a kind is sent: a
 * vendor JSON type, or `text/xml`, is not what the kind sets by itself.
 * @param kind The body's kind.
 * @param contentType The content type the file gives, or the empty string.
 * @returns Returns true when the header should be kept.
 */
export function needsTypeHeader(kind: HttpBodyKind, contentType: string): boolean {
  const type: string = contentType.split(';')[0].trim().toLowerCase();
  return type !== '' && KIND_TYPES[kind] !== type;
}

/**
 * Encodes a query parameter's name or value as a send does, but leaving `{{variables}}` as they are
 * written, since what they stand for is only known when the request is sent.
 * @param text The text.
 * @returns Returns the encoded text.
 */
function encodeTemplate(text: string): string {
  return text
    .split(/(\{\{[^{}]*\}\})/)
    .map((part: string): string =>
      /^\{\{[^{}]*\}\}$/.test(part) ? part : encodeURIComponent(part),
    )
    .join('');
}

/**
 * Decodes a query parameter's name or value.
 * @param text The text as written in the address.
 * @returns Returns the decoded text, or undefined when it does not decode.
 */
function decodeQueryPart(text: string): string | undefined {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return undefined;
  }
}

/**
 * Splits an address's query into Params rows when the rows send exactly what the address did, and
 * otherwise leaves the address as it was — an address is never changed into a different one for the
 * sake of the Params tab.
 * @param url The address, query included.
 * @returns Returns the address without the query and the rows, or the address as it was and none.
 */
export function splitQuery(url: string): { readonly url: string; readonly params: HttpField[] } {
  const at: number = url.indexOf('?');
  if (at < 0 || url.includes('#', at)) {
    return { url, params: [] };
  }
  const query: string = url.slice(at + 1);
  if (query === '') {
    return { url: url.slice(0, at), params: [] };
  }
  const params: HttpField[] = [];
  for (const pair of query.split('&')) {
    const equals: number = pair.indexOf('=');
    if (equals < 0) {
      return { url, params: [] };
    }
    const name: string | undefined = decodeQueryPart(pair.slice(0, equals));
    const value: string | undefined = decodeQueryPart(pair.slice(equals + 1));
    if (
      name === undefined ||
      value === undefined ||
      name === '' ||
      `${encodeTemplate(name)}=${encodeTemplate(value)}` !== pair
    ) {
      return { url, params: [] };
    }
    params.push(field(name, value));
  }
  return { url: url.slice(0, at), params };
}

/**
 * Finds the dynamic values written into a text (`{{$guid}}`, `{{$timestamp}}`), which other tools
 * work out at send time and the API Explorer leaves as written.
 * @param text The text.
 * @returns Returns each one found, once.
 */
export function dynamicValues(text: string): readonly string[] {
  return [...new Set(text.match(/\{\{\s*\$[\w.-]*\s*\}\}/g) ?? [])];
}

/**
 * Bounds a redirect limit to what a request may say.
 * @param limit The limit the file gives.
 * @returns Returns the limit, or undefined when it is not one.
 */
export function redirectLimitOf(limit: number | undefined): number | undefined {
  return typeof limit === 'number' &&
    Number.isInteger(limit) &&
    limit >= MIN_REDIRECT_LIMIT &&
    limit <= MAX_REDIRECT_LIMIT
    ? limit
    : undefined;
}

/**
 * Collects what an import makes — collections, folders, requests and environments — and the report
 * of what did not come across, within the limits one import is allowed.
 */
export class ImportBuilder {
  /**
   * Holds the collections and folders made.
   */
  private readonly folders: ApiFolder[] = [];

  /**
   * Holds the requests made.
   */
  private readonly requests: ApiRequest[] = [];

  /**
   * Holds the environments made.
   */
  private readonly environments: ApiEnvironment[] = [];

  /**
   * Holds the notes kept.
   */
  private readonly notes: ApiImportNote[] = [];

  /**
   * Holds the notes kept, as keys, so the same one is not kept twice.
   */
  private readonly noted: Set<string> = new Set<string>();

  /**
   * Holds how many notes there were beyond the ones kept.
   */
  private moreNotes: number = 0;

  /**
   * Holds how many more characters of text the import's requests may hold in all. A file can name
   * one large example from many operations, and each copy crosses to the renderer.
   */
  private textLeft: number = MAX_IMPORT_CHARS;

  /**
   * Holds which limits have been reported, so each is reported once.
   */
  private readonly limitsReported: Set<string> = new Set<string>();

  /**
   * Records something that did not come across, or came across differently.
   * @param code What happened.
   * @param where Where in the file, as the names leading to it.
   * @param detail The particular thing.
   */
  public note(code: ApiImportNoteCode, where: readonly string[], detail: string = ''): void {
    const note: ApiImportNote = { code, where: where.join(' / '), detail };
    const key: string = `${note.code}\u0000${note.where}\u0000${note.detail}`;
    if (this.noted.has(key)) {
      return;
    }
    if (this.notes.length >= MAX_NOTES) {
      this.moreNotes += 1;
      return;
    }
    this.noted.add(key);
    this.notes.push(note);
  }

  /**
   * Records, once, that a limit was reached.
   * @param what What there was too much of.
   */
  private limit(what: string): void {
    if (!this.limitsReported.has(what)) {
      this.limitsReported.add(what);
      this.note('limit', [], what);
    }
  }

  /**
   * Makes a collection.
   * @param name Its name.
   * @returns Returns its identifier, or undefined when the limit has been reached.
   */
  public addCollection(name: string): string | undefined {
    return this.addFolderTo(null, name);
  }

  /**
   * Makes a folder inside a collection or folder.
   * @param parentId The identifier of the collection or folder.
   * @param name Its name.
   * @returns Returns its identifier, or undefined when the limit has been reached.
   */
  public addFolder(parentId: string, name: string): string | undefined {
    return this.addFolderTo(parentId, name);
  }

  /**
   * Makes a collection or folder.
   * @param parentId The parent's identifier, or null for a collection.
   * @param name Its name.
   * @returns Returns its identifier, or undefined when the limit has been reached.
   */
  private addFolderTo(parentId: string | null, name: string): string | undefined {
    if (this.folders.length >= MAX_FOLDERS) {
      this.limit('folders');
      return undefined;
    }
    const folder: ApiFolder = {
      id: randomUUID(),
      parentId,
      name: name.trim() === '' ? 'Untitled' : name.trim(),
    };
    this.folders.push(folder);
    return folder.id;
  }

  /**
   * Makes a request inside a collection or folder, noting any dynamic values it carries.
   * @param parentId The identifier of the collection or folder.
   * @param given The request.
   * @param where Where it was in the file.
   */
  public addRequest(parentId: string, given: RequestDraft, where: readonly string[]): void {
    if (this.requests.length >= MAX_REQUESTS) {
      this.limit('requests');
      return;
    }
    if (this.textLeft <= 0) {
      return;
    }
    // A body over the limit is left out on its own, so the rest of the request still comes across.
    let draft: RequestDraft = given;
    if (draft.body.text.length > MAX_BODY_CHARS) {
      draft = { ...draft, body: { ...draft.body, text: '' } };
      this.note('body-too-large', where, String(MAX_BODY_CHARS / CHARS_PER_MIB));
    }
    const texts: readonly string[] = [
      draft.url,
      ...draft.params.flatMap((row: HttpField): string[] => [row.name, row.value]),
      ...draft.headers.flatMap((row: HttpField): string[] => [row.name, row.value]),
      draft.body.text,
      ...draft.body.fields.flatMap((row: HttpField): string[] => [row.name, row.value]),
      ...authTexts(draft.auth),
    ];
    const size: number = texts.reduce(
      (sum: number, text: string): number => sum + text.length,
      draft.name.length + draft.description.length,
    );
    if (size > MAX_REQUEST_CHARS) {
      this.note('request-too-large', where, String(MAX_REQUEST_CHARS / CHARS_PER_MIB));
      return;
    }
    if (size > this.textLeft) {
      // Spent: what the import has made so far is kept, and the rest is left out, once said.
      this.textLeft = 0;
      this.note('import-too-large', [], String(MAX_IMPORT_CHARS / CHARS_PER_MIB));
      return;
    }
    this.textLeft -= size;
    for (const value of new Set(texts.flatMap(dynamicValues))) {
      this.note('template', where, value);
    }
    this.requests.push({
      ...draft,
      id: randomUUID(),
      parentId,
      name: draft.name.trim() === '' ? 'Untitled request' : draft.name.trim(),
    });
  }

  /**
   * Makes an environment.
   * @param name Its name.
   * @param variables Its variables; a later one of the same name replaces an earlier one's value,
   * where the earlier one was.
   * @returns Returns its identifier, or undefined when the limit has been reached.
   */
  public addEnvironment(name: string, variables: readonly DraftVariable[]): string | undefined {
    if (this.environments.length >= MAX_ENVIRONMENTS) {
      this.limit('environments');
      return undefined;
    }
    const byName: Map<string, DraftVariable> = new Map<string, DraftVariable>();
    for (const variable of variables) {
      if (variable.name.trim() !== '') {
        byName.set(variable.name, variable);
      }
    }
    if (byName.size > MAX_VARIABLES) {
      this.limit('variables');
    }
    const environment: ApiEnvironment = {
      id: randomUUID(),
      name: name.trim() === '' ? 'Imported' : name.trim(),
      variables: [...byName.values()]
        .slice(0, MAX_VARIABLES)
        .map((variable: DraftVariable): HttpField =>
          field(variable.name, variable.value, variable.enabled ?? true),
        ),
    };
    this.environments.push(environment);
    return environment.id;
  }

  /**
   * Adds variables to every environment made so far that lacks them.
   * @param variables The variables.
   */
  public addToEnvironments(variables: readonly DraftVariable[]): void {
    for (let index: number = 0; index < this.environments.length; index += 1) {
      const environment: ApiEnvironment = this.environments[index];
      const have: ReadonlySet<string> = new Set<string>(
        environment.variables.map((row: HttpField): string => row.name),
      );
      const added: readonly HttpField[] = variables
        .filter((variable: DraftVariable): boolean => !have.has(variable.name))
        .map((variable: DraftVariable): HttpField => field(variable.name, variable.value));
      this.environments[index] = {
        ...environment,
        variables: [...environment.variables, ...added].slice(0, MAX_VARIABLES),
      };
    }
  }

  /**
   * Gets how many environments have been made.
   * @returns Returns the count.
   */
  public environmentCount(): number {
    return this.environments.length;
  }

  /**
   * Finishes the import.
   * @param format What kind of file it was.
   * @param name The name of what was imported.
   * @returns Returns the result.
   */
  public result(format: ApiImportFormat, name: string): ApiImportResult {
    return {
      format,
      name,
      folders: this.folders,
      requests: this.requests,
      environments: this.environments,
      counts: {
        collections: this.folders.filter((folder: ApiFolder): boolean => folder.parentId === null)
          .length,
        folders: this.folders.filter((folder: ApiFolder): boolean => folder.parentId !== null)
          .length,
        requests: this.requests.length,
        environments: this.environments.length,
        variables: this.environments.reduce(
          (sum: number, environment: ApiEnvironment): number => sum + environment.variables.length,
          0,
        ),
      },
      notes: this.notes,
      moreNotes: this.moreNotes,
    };
  }
}

/**
 * Lists the texts an auth scheme holds.
 * @param auth The scheme.
 * @returns Returns its texts.
 */
function authTexts(auth: HttpAuth): readonly string[] {
  switch (auth.kind) {
    case 'bearer':
      return [auth.token];
    case 'basic':
      return [auth.username, auth.password];
    case 'api-key':
      return [auth.key, auth.value];
    case 'none':
    case 'inherit':
      return [];
  }
}

/**
 * Builds a request from what a file gives, with an empty default for what it doesn't.
 * @param values What the file gives.
 * @returns Returns the request.
 */
export function draft(values: Partial<RequestDraft> & Pick<RequestDraft, 'name'>): RequestDraft {
  return {
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    body: NO_BODY,
    auth: { kind: 'none' },
    description: '',
    ...values,
  };
}
