import { CodePair, CodeRequest } from './code-request';
import { shellString } from './code-strings';

/**
 * Writes a request as a cURL command for a POSIX shell, one option to a line. It reads back through
 * the cURL import as the same request.
 * @param request The request.
 * @returns Returns the command.
 */
export function generateCurl(request: CodeRequest): string {
  const lines: string[] = [`curl ${methodOption(request)}${shellString(request.url)}`];
  for (const header of request.headers) {
    if (isDefaultFormType(request, header)) {
      continue;
    }
    // `Name:` with nothing after it tells curl not to send the header, so an empty one is `Name;`.
    lines.push(
      `-H ${shellString(header.value === '' ? `${header.name};` : `${header.name}: ${header.value}`)}`,
    );
  }
  if (request.basicAuth !== undefined) {
    lines.push(`-u ${shellString(`${request.basicAuth.username}:${request.basicAuth.password}`)}`);
  }
  lines.push(...bodyOptions(request), ...settingOptions(request));
  const command: string = lines.join(' \\\n  ');
  return request.body.kind === 'text' && request.body.text.includes('\0')
    ? `printf ${printfFormat(request.body.text)} | ${command}`
    : command;
}

/**
 * Writes the option that sets the method, when curl would not choose it itself: none for a GET with
 * no body or a POST with one, `--head` for a HEAD (curl's `-X HEAD` waits for a body that never
 * comes), and `-X` otherwise. A method that is anything but letters is quoted like every other word:
 * a collection file can say what it likes, and the command is pasted into a terminal.
 * @param request The request.
 * @returns Returns the option and a space, or nothing.
 */
function methodOption(request: CodeRequest): string {
  const hasBody: boolean = request.body.kind !== 'none';
  if (request.method === 'HEAD' && !hasBody) {
    return '--head ';
  }
  if ((request.method === 'GET' && !hasBody) || (request.method === 'POST' && hasBody)) {
    return '';
  }
  const method: string = /^[A-Za-z]+$/.test(request.method)
    ? request.method
    : shellString(request.method);
  return `-X ${method} `;
}

/**
 * Determines whether a header is the URL-encoded content type curl sends with `-d` anyway, which is
 * left out so the command reads as people write it.
 * @param request The request.
 * @param header The header.
 * @returns Returns true when it can be left out.
 */
function isDefaultFormType(request: CodeRequest, header: CodePair): boolean {
  return (
    request.body.kind === 'text' &&
    header.name.toLowerCase() === 'content-type' &&
    header.value.toLowerCase() === 'application/x-www-form-urlencoded' &&
    /^[^&=]+=[^&]*(?:&[^&=]+=[^&]*)*$/.test(request.body.text)
  );
}

/**
 * Writes the options that carry the body. `--data-raw` sends text exactly — no `@file`, no line ends
 * dropped — and `--form-string` sends a field's value without reading `@` or `;type=` in it. A body
 * holding a NUL cannot be an argument at all, so it is piped in and read with `--data-binary @-`.
 * @param request The request.
 * @returns Returns the options.
 */
function bodyOptions(request: CodeRequest): readonly string[] {
  switch (request.body.kind) {
    case 'none':
      return [];
    case 'multipart':
      return request.body.fields.map(
        (field: CodePair): string => `--form-string ${shellString(`${field.name}=${field.value}`)}`,
      );
    case 'text':
      if (request.body.text.includes('\0')) {
        return ['--data-binary @-'];
      }
      return isDefaultFormType(request, { name: 'content-type', value: formType(request) })
        ? [`-d ${shellString(request.body.text)}`]
        : [`--data-raw ${shellString(request.body.text)}`];
  }
}

/**
 * Gets the content type a request sends.
 * @param request The request.
 * @returns Returns the content type, or an empty string.
 */
function formType(request: CodeRequest): string {
  return (
    request.headers.find(
      (header: CodePair): boolean => header.name.toLowerCase() === 'content-type',
    )?.value ?? ''
  );
}

/**
 * Writes the options for a request's own settings.
 * @param request The request.
 * @returns Returns the options.
 */
function settingOptions(request: CodeRequest): readonly string[] {
  const options: string[] = [];
  if (request.verifyTls === false) {
    options.push('-k');
  }
  if (request.followRedirects === true) {
    options.push('-L');
  }
  if (request.maxRedirects !== undefined) {
    options.push(`--max-redirs ${request.maxRedirects}`);
  }
  if (request.timeoutSeconds !== undefined && request.timeoutSeconds > 0) {
    options.push(`-m ${request.timeoutSeconds}`);
  }
  if (request.allowHttp2 !== undefined) {
    options.push(request.allowHttp2 ? '--http2' : '--http1.1');
  }
  return options;
}

/**
 * Writes text as a `printf` format that prints it exactly: `%` doubled, backslash escapes for the
 * characters a shell word cannot hold, and octal for each control byte, NUL included.
 * @param text The text.
 * @returns Returns the format, single-quoted.
 */
function printfFormat(text: string): string {
  let format: string = '';
  for (const char of text) {
    const code: number = char.codePointAt(0) ?? 0;
    if (char === '%') {
      format += '%%';
    } else if (char === '\\') {
      format += '\\\\';
    } else if (char === "'") {
      format += "'\\''";
    } else if (code < 0x20 || code === 0x7f) {
      format += `\\${code.toString(8).padStart(3, '0')}`;
    } else {
      format += char;
    }
  }
  return `'${format}'`;
}
