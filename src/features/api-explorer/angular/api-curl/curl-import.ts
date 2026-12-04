import {
  ApiRequest,
  HTTP_METHODS,
  HttpAuth,
  HttpBody,
  HttpField,
  HttpMethod,
  MAX_REDIRECT_LIMIT,
  MIN_REDIRECT_LIMIT,
} from '@shared/api/api-client-types';
import { encodeKeepingVariables } from '../api-code/code-request';
import { ShellWords, splitShellWords } from './shell-words';

/**
 * Turns a cURL command into a request the API Explorer can save and send: the method, the address
 * and its query, the headers, the body (`-d`, `--data-*`, `--json`, `-F`), basic auth (`-u`), and the
 * options with a counterpart in a request's Settings (`-k`, `-L`, `-m`, `--http2`). Whatever has no
 * counterpart — an output file, a proxy, a client certificate — is listed so the user can be told.
 */

/**
 * Defines what a cURL command became: the request's values, and the options that were not used.
 */
export interface CurlImport {
  /**
   * Gets the request's values, everything but where it is saved.
   */
  readonly request: Omit<ApiRequest, 'id' | 'parentId'>;

  /**
   * Gets the options that were not used, each as it was written (`-o out.json`), in order.
   */
  readonly ignored: readonly string[];
}

/**
 * Represents a cURL command that cannot become a request: not a cURL command, unreadable, or with no
 * address.
 */
export class CurlImportError extends Error {
  /**
   * Initializes a new instance of the {@link CurlImportError} class.
   * @param message Why the command cannot be used, fit to show the user.
   */
  public constructor(message: string) {
    super(message);
    this.name = 'CurlImportError';
  }
}

/**
 * The options this importer understands, by long name, and whether each takes a value. A short
 * option is mapped to its long name by {@link SHORT_OPTIONS}.
 */
const OPTIONS: ReadonlyMap<string, boolean> = new Map<string, boolean>([
  // Used.
  ['request', true],
  ['url', true],
  ['url-query', true],
  ['header', true],
  ['data', true],
  ['data-ascii', true],
  ['data-binary', true],
  ['data-raw', true],
  ['data-urlencode', true],
  ['json', true],
  ['form', true],
  ['form-string', true],
  ['user', true],
  ['oauth2-bearer', true],
  ['user-agent', true],
  ['referer', true],
  ['cookie', true],
  ['max-time', true],
  ['max-redirs', true],
  ['get', false],
  ['head', false],
  ['insecure', false],
  ['compressed', false],
  ['location', false],
  ['http1.0', false],
  ['http1.1', false],
  ['http2', false],
  ['http2-prior-knowledge', false],
  // Only change what curl prints, so leaving them out changes nothing about the request.
  ['silent', false],
  ['show-error', false],
  ['verbose', false],
  ['include', false],
  ['fail', false],
  ['fail-with-body', false],
  ['globoff', false],
  ['no-buffer', false],
  ['progress-bar', false],
  ['no-progress-meter', false],
  // Not used, but known to take a value, so the value is not mistaken for the address.
  ['output', true],
  ['proxy', true],
  ['proxy-user', true],
  ['connect-timeout', true],
  ['write-out', true],
  ['cacert', true],
  ['capath', true],
  ['cert', true],
  ['cert-type', true],
  ['key', true],
  ['key-type', true],
  ['pass', true],
  ['resolve', true],
  ['connect-to', true],
  ['cookie-jar', true],
  ['upload-file', true],
  ['range', true],
  ['retry', true],
  ['retry-delay', true],
  ['retry-max-time', true],
  ['limit-rate', true],
  ['speed-limit', true],
  ['speed-time', true],
  ['time-cond', true],
  ['dump-header', true],
  ['trace', true],
  ['trace-ascii', true],
  ['stderr', true],
  ['config', true],
  ['interface', true],
  ['local-port', true],
  ['max-filesize', true],
  ['netrc-file', true],
  ['noproxy', true],
  ['request-target', true],
  ['unix-socket', true],
  ['abstract-unix-socket', true],
  ['dns-servers', true],
  ['preproxy', true],
  ['proxy-header', true],
  ['socks4', true],
  ['socks4a', true],
  ['socks5', true],
  ['socks5-hostname', true],
  ['aws-sigv4', true],
  ['ciphers', true],
  ['tls-max', true],
  ['variable', true],
  ['continue-at', true],
  ['quote', true],
  ['telnet-option', true],
  ['ftp-port', true],
]);

/**
 * The short options, by the long option each stands for.
 */
const SHORT_OPTIONS: Readonly<Record<string, string>> = {
  X: 'request',
  H: 'header',
  d: 'data',
  F: 'form',
  u: 'user',
  A: 'user-agent',
  e: 'referer',
  b: 'cookie',
  m: 'max-time',
  G: 'get',
  I: 'head',
  k: 'insecure',
  L: 'location',
  '0': 'http1.0',
  s: 'silent',
  S: 'show-error',
  v: 'verbose',
  i: 'include',
  f: 'fail',
  g: 'globoff',
  N: 'no-buffer',
  '#': 'progress-bar',
  o: 'output',
  x: 'proxy',
  U: 'proxy-user',
  w: 'write-out',
  E: 'cert',
  c: 'cookie-jar',
  T: 'upload-file',
  r: 'range',
  Y: 'speed-limit',
  y: 'speed-time',
  z: 'time-cond',
  D: 'dump-header',
  K: 'config',
  C: 'continue-at',
  Q: 'quote',
  t: 'telnet-option',
  P: 'ftp-port',
};

/**
 * The options read but not used for the request, because curl's printing is not part of it.
 */
const QUIET_OPTIONS: ReadonlySet<string> = new Set<string>([
  'silent',
  'show-error',
  'verbose',
  'include',
  'fail',
  'fail-with-body',
  'globoff',
  'no-buffer',
  'progress-bar',
  'no-progress-meter',
  // The API Explorer always asks for a compressed response and unpacks it.
  'compressed',
]);

/**
 * The content type curl sends a `-d` body with when the command names none.
 */
const FORM_URLENCODED: string = 'application/x-www-form-urlencoded';

/**
 * Defines one option as it was read: its long name, its value, and how it was written.
 */
interface ReadOption {
  /**
   * Gets the option's long name, or the name as written for an unknown one.
   */
  readonly name: string;

  /**
   * Gets the option's value, or undefined for a switch.
   */
  readonly value?: string;

  /**
   * Gets how the option was written, for the list of ignored ones.
   */
  readonly written: string;
}

/**
 * Determines whether pasted text is a cURL command rather than an address.
 * @param text The text.
 * @returns Returns true when it starts with `curl` and something after it.
 */
export function isCurlCommand(text: string): boolean {
  return /^\s*curl(?:\.exe)?[ \t\r\n^\\]+\S/i.test(text);
}

/**
 * Turns a cURL command into a request.
 * @param command The command, as pasted.
 * @returns Returns the request and the options that were not used.
 * @throws {@link CurlImportError} When the text is not a cURL command, cannot be read, or names no
 * address.
 */
export function importCurl(command: string): CurlImport {
  let split: ShellWords;
  try {
    split = splitShellWords(command);
  } catch (error: unknown) {
    throw new CurlImportError(error instanceof Error ? error.message : String(error));
  }
  const [program, ...words] = split.words;
  if (program === undefined || !/^curl(?:\.exe)?$/i.test(program)) {
    throw new CurlImportError(
      $localize`:Error when text imported as a cURL command does not start with curl:This isn't a cURL command.`,
    );
  }
  const builder: CurlRequestBuilder = new CurlRequestBuilder();
  // Why: curl itself cannot be handed a NUL (`$'\x00'`, `$'\c@'`) — an argument ends at one — so
  // a word is cut at its first, as the shell would hand it to curl, and the user told.
  const cleaned: readonly string[] = words.map((word: string): string => word.split('\0')[0]);
  for (const option of readOptions(cleaned)) {
    builder.apply(option);
  }
  if (cleaned.some((word: string, index: number): boolean => word !== words[index])) {
    builder.ignore(
      $localize`:Listed among the unused parts of an imported cURL command when it held NUL characters:NUL characters`,
    );
  }
  if (split.rest !== '') {
    builder.ignore(split.rest);
  }
  return builder.build();
}

/**
 * Reads the words after `curl` into options, in order. A word that is not an option is an address,
 * read as the `url` option. `-XPOST`, `-sSL`, `--request=POST` and `--request POST` are all read.
 * @param words The words.
 * @returns Returns the options.
 */
function readOptions(words: readonly string[]): readonly ReadOption[] {
  const options: ReadOption[] = [];
  const queue: string[] = [...words];
  const next: () => string | undefined = (): string | undefined => queue.shift();
  let onlyUrls: boolean = false;
  for (let word: string | undefined = next(); word !== undefined; word = next()) {
    if (onlyUrls || !word.startsWith('-') || word === '-') {
      options.push({ name: 'url', value: word, written: word });
    } else if (word === '--') {
      onlyUrls = true;
    } else if (word.startsWith('--')) {
      options.push(readLongOption(word, next));
    } else {
      options.push(...readShortOptions(word, next));
    }
  }
  return options;
}

/**
 * Reads one `--name`, `--name value` or `--name=value` option.
 * @param word The word.
 * @param next Takes the next word as the option's value.
 * @returns Returns the option.
 */
function readLongOption(word: string, next: () => string | undefined): ReadOption {
  const equals: number = word.indexOf('=');
  const written: string = equals < 0 ? word : word.slice(0, equals);
  // `--no-silent` and the like turn a switch off; for what is read here that is the same as absent.
  const name: string = written.slice(2).toLowerCase();
  const takesValue: boolean | undefined = OPTIONS.get(name);
  if (equals >= 0) {
    return { name, value: word.slice(equals + 1), written: word };
  }
  if (takesValue !== true) {
    return { name, written: word };
  }
  const value: string = next() ?? '';
  return { name, value, written: `${word} ${value}` };
}

/**
 * Reads one word of short options: `-k`, `-sSL`, `-X POST`, `-XPOST`.
 * @param word The word.
 * @param next Takes the next word as the last option's value.
 * @returns Returns the options.
 */
function readShortOptions(word: string, next: () => string | undefined): readonly ReadOption[] {
  const options: ReadOption[] = [];
  for (let at: number = 1; at < word.length; at += 1) {
    const letter: string = word[at];
    const name: string | undefined = SHORT_OPTIONS[letter];
    if (name === undefined || OPTIONS.get(name) !== true) {
      options.push({ name: name ?? `-${letter}`, written: `-${letter}` });
      continue;
    }
    const attached: string = word.slice(at + 1);
    const value: string = attached !== '' ? attached : (next() ?? '');
    options.push({ name, value, written: `-${letter} ${value}` });
    break;
  }
  return options;
}

/**
 * Encodes text as curl's `--data-urlencode` does: everything but letters, digits and `-._~`.
 * @param text The text.
 * @returns Returns the encoded text.
 */
function curlEscape(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (char: string): string => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Builds a field row.
 * @param name The field's name.
 * @param value The field's value.
 * @returns Returns the row, enabled.
 */
function field(name: string, value: string): HttpField {
  return { id: crypto.randomUUID(), name, value, enabled: true };
}

/**
 * Splits `name=value&…` into rows, when encoding the rows again gives back exactly the same text —
 * otherwise the request would send something other than what the command does, and the text is kept
 * as it is.
 * @param text The encoded pairs.
 * @returns Returns the rows, or null when they would not give back the same text.
 */
export function splitPairs(text: string): readonly HttpField[] | null {
  if (text === '') {
    return [];
  }
  const fields: HttpField[] = [];
  for (const pair of text.split('&')) {
    const equals: number = pair.indexOf('=');
    if (equals <= 0) {
      return null;
    }
    try {
      fields.push(
        field(
          decodeURIComponent(pair.slice(0, equals)),
          decodeURIComponent(pair.slice(equals + 1)),
        ),
      );
    } catch {
      return null;
    }
  }
  const again: string = fields
    .map(
      (row: HttpField): string =>
        `${encodeKeepingVariables(row.name)}=${encodeKeepingVariables(row.value)}`,
    )
    .join('&');
  return again === text ? fields : null;
}

/**
 * Represents the request a cURL command's options build up, option by option.
 */
class CurlRequestBuilder {
  /**
   * Holds the method named by `-X`, or undefined to work it out from the rest.
   */
  private method: HttpMethod | undefined;

  /**
   * Holds the addresses, the first being the one sent to.
   */
  private readonly urls: string[] = [];

  /**
   * Holds the query pairs added by `--url-query`, encoded.
   */
  private readonly urlQuery: string[] = [];

  /**
   * Holds the headers.
   */
  private readonly headers: HttpField[] = [];

  /**
   * Holds the pieces of a `-d` body, joined with `&`.
   */
  private readonly data: string[] = [];

  /**
   * Holds the pieces of a `--json` body, joined as they are.
   */
  private readonly json: string[] = [];

  /**
   * Holds the fields of a `-F` body.
   */
  private readonly form: HttpField[] = [];

  /**
   * Holds the auth scheme.
   */
  private auth: HttpAuth = { kind: 'none' };

  /**
   * Holds the request's settings that options set.
   */
  private settings: Partial<ApiRequest> = {};

  /**
   * Holds whether `-G` sends the data in the query.
   */
  private dataInQuery: boolean = false;

  /**
   * Holds whether `-I` asks for the head only.
   */
  private headOnly: boolean = false;

  /**
   * Holds the options that were not used, as written.
   */
  private readonly ignored: string[] = [];

  /**
   * Records something of the command that was not used.
   * @param written It, as written.
   */
  public ignore(written: string): void {
    this.ignored.push(written);
  }

  /**
   * Applies one option.
   * @param option The option.
   */
  public apply(option: ReadOption): void {
    const value: string = option.value ?? '';
    if (this.applyBody(option.name, value) || this.applySetting(option.name, value)) {
      return;
    }
    switch (option.name) {
      case 'url':
        this.urls.push(value);
        return;
      case 'url-query':
        this.addUrlQuery(value, option.written);
        return;
      case 'request':
        this.setMethod(value, option.written);
        return;
      case 'header':
        this.addHeader(value, option.written);
        return;
      case 'user': {
        const colon: number = value.indexOf(':');
        this.auth = {
          kind: 'basic',
          username: colon < 0 ? value : value.slice(0, colon),
          password: colon < 0 ? '' : value.slice(colon + 1),
        };
        return;
      }
      case 'oauth2-bearer':
        this.auth = { kind: 'bearer', token: value };
        return;
      case 'user-agent':
        this.headers.push(field('User-Agent', value));
        return;
      case 'referer':
        this.headers.push(field('Referer', value.replace(/;auto$/, '')));
        return;
      case 'cookie':
        // Without `=` it names a file of cookies to read.
        if (value.includes('=')) {
          this.headers.push(field('Cookie', value));
        } else {
          this.ignore(option.written);
        }
        return;
      default:
        if (!QUIET_OPTIONS.has(option.name)) {
          this.ignore(option.written);
        }
    }
  }

  /**
   * Applies an option that adds to the body, when it is one.
   * @param name The option's long name.
   * @param value Its value.
   * @returns Returns true when it was a body option.
   */
  private applyBody(name: string, value: string): boolean {
    switch (name) {
      case 'data':
      case 'data-ascii':
      case 'data-binary':
        // `@name` reads a file, which a pasted command cannot bring with it.
        if (value.startsWith('@')) {
          this.ignore(`--${name} ${value}`);
        } else {
          this.data.push(value);
        }
        return true;
      case 'data-raw':
        this.data.push(value);
        return true;
      case 'data-urlencode':
        this.addUrlEncoded(value);
        return true;
      case 'json':
        if (value.startsWith('@')) {
          this.ignore(`--json ${value}`);
        } else {
          this.json.push(value);
        }
        return true;
      case 'form':
        this.addFormField(value, false);
        return true;
      case 'form-string':
        this.addFormField(value, true);
        return true;
      default:
        return false;
    }
  }

  /**
   * Applies an option with a counterpart in a request's Settings tab, when it is one.
   * @param name The option's long name.
   * @param value Its value.
   * @returns Returns true when it was a settings option.
   */
  private applySetting(name: string, value: string): boolean {
    switch (name) {
      case 'get':
        this.dataInQuery = true;
        return true;
      case 'head':
        this.headOnly = true;
        return true;
      case 'insecure':
        this.settings = { ...this.settings, verifyTls: false };
        return true;
      case 'location':
        this.settings = { ...this.settings, followRedirects: true };
        return true;
      case 'http1.0':
      case 'http1.1':
        this.settings = { ...this.settings, allowHttp2: false };
        return true;
      case 'http2':
      case 'http2-prior-knowledge':
        this.settings = { ...this.settings, allowHttp2: true };
        return true;
      case 'max-time':
        return this.setNumber(
          value,
          (seconds: number): Partial<ApiRequest> => ({
            timeoutSeconds: seconds,
          }),
          `--max-time ${value}`,
        );
      case 'max-redirs':
        return this.setNumber(
          value,
          (count: number): Partial<ApiRequest> => ({
            // curl reads -1 as no limit; the most a request can follow is the nearest thing.
            maxRedirects:
              count < 0
                ? MAX_REDIRECT_LIMIT
                : Math.min(MAX_REDIRECT_LIMIT, Math.max(MIN_REDIRECT_LIMIT, Math.round(count))),
          }),
          `--max-redirs ${value}`,
        );
      default:
        return false;
    }
  }

  /**
   * Applies a numeric setting, or records it as ignored when the value is not a number.
   * @param value The option's value.
   * @param toSetting Makes the setting from the number.
   * @param written The option, as written.
   * @returns Returns true, the option having been handled either way.
   */
  private setNumber(
    value: string,
    toSetting: (count: number) => Partial<ApiRequest>,
    written: string,
  ): boolean {
    const count: number = Number(value);
    if (value.trim() === '' || !Number.isFinite(count)) {
      this.ignore(written);
    } else {
      this.settings = { ...this.settings, ...toSetting(count) };
    }
    return true;
  }

  /**
   * Sets the method `-X` names, when the API Explorer can send it.
   * @param value The method.
   * @param written The option, as written.
   */
  private setMethod(value: string, written: string): void {
    const method: string = value.trim().toUpperCase();
    if ((HTTP_METHODS as readonly string[]).includes(method)) {
      this.method = method as HttpMethod;
    } else {
      this.ignore(written);
    }
  }

  /**
   * Adds a `-H` header. `Name: value` sends it, `Name;` sends it empty, and `Name:` is curl's way of
   * not sending a header it would have, which has nothing to do here.
   * @param value The header line.
   * @param written The option, as written.
   */
  private addHeader(value: string, written: string): void {
    if (value.startsWith('@')) {
      this.ignore(written);
      return;
    }
    const colon: number = value.indexOf(':');
    if (colon < 0) {
      const name: string = value.trim();
      if (name.endsWith(';') && name.length > 1) {
        this.headers.push(field(name.slice(0, -1).trim(), ''));
      } else {
        this.ignore(written);
      }
      return;
    }
    const name: string = value.slice(0, colon).trim();
    const content: string = value.slice(colon + 1).trim();
    if (name === '' || content === '') {
      this.ignore(written);
      return;
    }
    this.headers.push(field(name, content));
  }

  /**
   * Adds a `--data-urlencode` piece: `text`, `=text` or `name=text`, the text encoded.
   * @param value The piece.
   */
  private addUrlEncoded(value: string): void {
    const equals: number = value.indexOf('=');
    const at: number = value.indexOf('@');
    if (at >= 0 && (equals < 0 || at < equals)) {
      this.ignore(`--data-urlencode ${value}`);
      return;
    }
    if (equals < 0) {
      this.data.push(curlEscape(value));
      return;
    }
    const name: string = value.slice(0, equals);
    const encoded: string = curlEscape(value.slice(equals + 1));
    this.data.push(name === '' ? encoded : `${name}=${encoded}`);
  }

  /**
   * Adds a `--url-query` piece, encoded as `--data-urlencode` would be.
   * @param value The piece.
   * @param written The option, as written.
   */
  private addUrlQuery(value: string, written: string): void {
    if (value.startsWith('+')) {
      this.urlQuery.push(value.slice(1));
      return;
    }
    const equals: number = value.indexOf('=');
    if (value.includes('@') && (equals < 0 || value.indexOf('@') < equals)) {
      this.ignore(written);
      return;
    }
    this.urlQuery.push(
      equals < 0
        ? curlEscape(value)
        : `${value.slice(0, equals)}=${curlEscape(value.slice(equals + 1))}`,
    );
  }

  /**
   * Adds a `-F` or `--form-string` field. A file (`@path`, `<path`) is not brought along; a `-F`
   * value's `;type=` and similar parts describe the part rather than being part of the value.
   * @param value `name=value`.
   * @param literal Whether the value is taken as it is, as `--form-string` takes it.
   */
  private addFormField(value: string, literal: boolean): void {
    const option: string = literal ? '--form-string' : '-F';
    const equals: number = value.indexOf('=');
    if (equals <= 0) {
      this.ignore(`${option} ${value}`);
      return;
    }
    const name: string = value.slice(0, equals);
    let content: string = value.slice(equals + 1);
    if (!literal) {
      if (content.startsWith('@') || content.startsWith('<')) {
        this.ignore(`${option} ${value}`);
        return;
      }
      const quoted: RegExpExecArray | null = /^"((?:[^"\\]|\\.)*)"/.exec(content);
      content = quoted
        ? quoted[1].replace(/\\(.)/g, '$1')
        : content.replace(/;\s*(?:type|filename|headers|encoder)=.*$/i, '');
    }
    this.form.push(field(name, content));
  }

  /**
   * Builds the request the options describe.
   * @returns Returns the request and the options that were not used.
   * @throws {@link CurlImportError} When the command names no address.
   */
  public build(): CurlImport {
    const [first, ...others] = this.urls;
    if (first === undefined || first.trim() === '') {
      throw new CurlImportError(
        $localize`:Error when an imported cURL command has no address in it:The cURL command has no address.`,
      );
    }
    for (const other of others) {
      this.ignore(other);
    }
    const body: HttpBody = this.dataInQuery ? this.emptyBody() : this.body();
    const method: HttpMethod = this.method ?? this.impliedMethod(body);
    const address: { readonly url: string; readonly params: readonly HttpField[] } = this.address(
      first.trim(),
    );
    return {
      request: {
        name: this.nameFor(address.url),
        method,
        url: address.url,
        params: address.params,
        headers: this.headers,
        body,
        auth: this.auth,
        description: '',
        ...this.settings,
      },
      ignored: this.ignored,
    };
  }

  /**
   * Works out the method a command without `-X` sends with, as curl does.
   * @param body The body.
   * @returns Returns the method.
   */
  private impliedMethod(body: HttpBody): HttpMethod {
    if (this.headOnly) {
      return 'HEAD';
    }
    return body.kind === 'none' ? 'GET' : 'POST';
  }

  /**
   * Builds an empty body.
   * @returns Returns the body.
   */
  private emptyBody(): HttpBody {
    return { kind: 'none', text: '', fields: [] };
  }

  /**
   * Builds the body the data and form options describe, as the kind its content type says.
   * @returns Returns the body.
   */
  private body(): HttpBody {
    if (this.form.length > 0) {
      return { kind: 'form', text: '', fields: this.form };
    }
    if (this.json.length > 0) {
      this.defaultHeader('Content-Type', 'application/json');
      this.defaultHeader('Accept', 'application/json');
      return { kind: 'json', text: [...this.json, ...this.data].join(''), fields: [] };
    }
    if (this.data.length === 0) {
      return this.emptyBody();
    }
    const text: string = this.data.join('&');
    const type: string = this.header('content-type')?.toLowerCase() ?? '';
    if (type.includes('json')) {
      return { kind: 'json', text, fields: [] };
    }
    if (type.includes('xml')) {
      return { kind: 'xml', text, fields: [] };
    }
    if (type === '' || type.startsWith(FORM_URLENCODED)) {
      const fields: readonly HttpField[] | null = splitPairs(text);
      if (fields !== null) {
        return { kind: 'urlencoded', text: '', fields };
      }
      this.defaultHeader('Content-Type', FORM_URLENCODED);
    }
    return { kind: 'text', text, fields: [] };
  }

  /**
   * Finds a header's value.
   * @param name The header's name, lower case.
   * @returns Returns its value, or undefined when there is none.
   */
  private header(name: string): string | undefined {
    return this.headers.find((row: HttpField): boolean => row.name.toLowerCase() === name)?.value;
  }

  /**
   * Adds a header when the command has not set it.
   * @param name The header's name.
   * @param value Its value.
   */
  private defaultHeader(name: string, value: string): void {
    if (this.header(name.toLowerCase()) === undefined) {
      this.headers.push(field(name, value));
    }
  }

  /**
   * Builds the address and its query rows: `http://` added when the command names no scheme, as curl
   * does, and the query split into rows when that sends exactly the same query.
   * @param written The address as the command has it.
   * @returns Returns the address without its query, and the rows; or the whole address and no rows.
   */
  private address(written: string): {
    readonly url: string;
    readonly params: readonly HttpField[];
  } {
    const schemed: string =
      /^[a-z][a-z0-9+.-]*:\/\//i.test(written) || written.startsWith('{{')
        ? written
        : `http://${written}`;
    const extra: readonly string[] = [
      ...this.urlQuery,
      ...(this.dataInQuery ? [...this.json, ...this.data] : []),
    ];
    const joined: string =
      extra.length === 0
        ? schemed
        : `${schemed}${schemed.includes('?') ? '&' : '?'}${extra.join('&')}`;
    const question: number = joined.indexOf('?');
    if (question < 0 || joined.includes('#')) {
      return { url: joined, params: [] };
    }
    const params: readonly HttpField[] | null = splitPairs(joined.slice(question + 1));
    return params === null
      ? { url: joined, params: [] }
      : { url: joined.slice(0, question), params };
  }

  /**
   * Names the request after the last part of its path, or its host.
   * @param url The address.
   * @returns Returns the name.
   */
  private nameFor(url: string): string {
    try {
      const parsed: URL = new URL(url);
      const segment: string | undefined = parsed.pathname.split('/').filter(Boolean).pop();
      return segment === undefined ? parsed.host : decodeURIComponent(segment);
    } catch {
      return url;
    }
  }
}
