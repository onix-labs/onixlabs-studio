import { CodePair } from './code-request';

/**
 * String literals for each language code is generated in. Every one is total: any text — quotes,
 * backslashes, line ends, control characters, characters outside the Basic Multilingual Plane, a lone
 * surrogate — comes out as a literal that the language reads back as the same text (a lone surrogate,
 * which is not text, as U+FFFD where the language cannot hold one).
 */

/**
 * The replacement character, written where a language cannot hold a lone surrogate.
 */
const REPLACEMENT: number = 0xfffd;

/**
 * Determines whether a character is written as an escape rather than as itself: the C0 and C1
 * controls, DEL, the line and paragraph separators, the byte-order mark, and a lone surrogate. Each
 * is invisible, or ends a line in some language, or is refused in source.
 * @param code The code point.
 * @returns Returns true when it is escaped.
 */
export function isUnprintable(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0xfeff ||
    (code >= 0xd800 && code <= 0xdfff)
  );
}

/**
 * Pads a number's hexadecimal digits.
 * @param code The number.
 * @param width The fewest digits.
 * @returns Returns the digits, upper case.
 */
function hex(code: number, width: number): string {
  return code.toString(16).toUpperCase().padStart(width, '0');
}

/**
 * Writes text with each code point either kept or escaped.
 * @param text The text.
 * @param escape Escapes a code point, or returns undefined to keep it.
 * @returns Returns the escaped text.
 */
function escapeEach(
  text: string,
  escape: (code: number, char: string) => string | undefined,
): string {
  let written: string = '';
  // Why: for…of walks code points, so a pair stays a pair and a lone surrogate arrives on its own.
  for (const char of text) {
    const code: number = char.codePointAt(0) ?? REPLACEMENT;
    written += escape(code, char) ?? char;
  }
  return written;
}

/**
 * Writes a JavaScript string literal.
 * @param text The text.
 * @returns Returns the literal, in double quotes.
 */
export function jsString(text: string): string {
  const named: Readonly<Record<string, string>> = {
    '"': '\\"',
    '\\': '\\\\',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
    '\b': '\\b',
    '\f': '\\f',
  };
  return `"${escapeEach(
    text,
    (code: number, char: string): string | undefined =>
      named[char] ?? (isUnprintable(code) ? `\\u${hex(code, 4)}` : undefined),
  )}"`;
}

/**
 * Writes a Python string literal.
 * @param text The text.
 * @returns Returns the literal, in double quotes.
 */
export function pythonString(text: string): string {
  const named: Readonly<Record<string, string>> = {
    '"': '\\"',
    '\\': '\\\\',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
  };
  return `"${escapeEach(text, (code: number, char: string): string | undefined => {
    if (named[char] !== undefined) {
      return named[char];
    }
    if (!isUnprintable(code)) {
      return undefined;
    }
    return code <= 0xff ? `\\x${hex(code, 2)}` : `\\u${hex(code, 4)}`;
  })}"`;
}

/**
 * Writes a Go interpreted string literal. `\x` writes a byte in Go, so only ASCII is written that
 * way; anything else is `\u`, which Go writes as UTF-8.
 * @param text The text.
 * @returns Returns the literal, in double quotes.
 */
export function goString(text: string): string {
  const named: Readonly<Record<string, string>> = {
    '"': '\\"',
    '\\': '\\\\',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
  };
  return `"${escapeEach(text, (code: number, char: string): string | undefined => {
    if (named[char] !== undefined) {
      return named[char];
    }
    if (!isUnprintable(code)) {
      return undefined;
    }
    if (code >= 0xd800 && code <= 0xdfff) {
      return `\\u${hex(REPLACEMENT, 4)}`;
    }
    return code < 0x80 ? `\\x${hex(code, 2)}` : `\\u${hex(code, 4)}`;
  })}"`;
}

/**
 * Writes a C# regular string literal. `\x` takes up to four digits in C#, so it is never used.
 * @param text The text.
 * @returns Returns the literal, in double quotes.
 */
export function csharpString(text: string): string {
  const named: Readonly<Record<string, string>> = {
    '"': '\\"',
    '\\': '\\\\',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
    '\0': '\\0',
  };
  return `"${escapeEach(
    text,
    (code: number, char: string): string | undefined =>
      named[char] ?? (isUnprintable(code) ? `\\u${hex(code, 4)}` : undefined),
  )}"`;
}

/**
 * Writes a Java string literal. Java turns `\u000A` into a real line end before it reads strings, so
 * the controls are written in octal, which it reads inside the string.
 * @param text The text.
 * @returns Returns the literal, in double quotes.
 */
export function javaString(text: string): string {
  const named: Readonly<Record<string, string>> = {
    '"': '\\"',
    '\\': '\\\\',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
    '\b': '\\b',
    '\f': '\\f',
  };
  return `"${escapeEach(text, (code: number, char: string): string | undefined => {
    if (named[char] !== undefined) {
      return named[char];
    }
    if (!isUnprintable(code)) {
      return undefined;
    }
    return code <= 0xff ? `\\${code.toString(8).padStart(3, '0')}` : `\\u${hex(code, 4)}`;
  })}"`;
}

/**
 * The characters PowerShell reads as a single quote: the apostrophe and its typographic forms.
 */
const POWERSHELL_SINGLE_QUOTES: string = "'‘’‚‛";

/**
 * The characters PowerShell reads as a double quote: the quotation mark and its typographic forms.
 */
const POWERSHELL_DOUBLE_QUOTES: string = '"“”„';

/**
 * Writes a PowerShell string literal: single-quoted, which expands nothing, unless the text needs an
 * escape, when it is double-quoted with backtick escapes and `$` escaped so nothing expands either.
 * PowerShell reads the typographic quotes as quotes too, so they are doubled or escaped as well.
 * @param text The text.
 * @returns Returns the literal.
 */
export function powershellString(text: string): string {
  const needsEscape: boolean = [...text].some((char: string): boolean =>
    isUnprintable(char.codePointAt(0) ?? REPLACEMENT),
  );
  if (!needsEscape) {
    return `'${escapeEach(text, (_code: number, char: string): string | undefined =>
      POWERSHELL_SINGLE_QUOTES.includes(char) ? `${char}${char}` : undefined,
    )}'`;
  }
  const named: Readonly<Record<string, string>> = {
    '`': '``',
    $: '`$',
    '\n': '`n',
    '\r': '`r',
    '\t': '`t',
    '\0': '`0',
  };
  return `"${escapeEach(text, (code: number, char: string): string | undefined => {
    if (named[char] !== undefined) {
      return named[char];
    }
    if (POWERSHELL_DOUBLE_QUOTES.includes(char)) {
      return `\`${char}`;
    }
    if (!isUnprintable(code)) {
      return undefined;
    }
    return `\`u{${hex(code >= 0xd800 && code <= 0xdfff ? REPLACEMENT : code, 4)}}`;
  })}"`;
}

/**
 * Writes a word for a POSIX shell: single-quoted, in which only the quote itself needs care, unless
 * the text holds a control character, when it is a `$'…'` string with C escapes, so the command stays
 * one line per word and nothing invisible is pasted into a terminal.
 * @param text The text.
 * @returns Returns the quoted word.
 */
export function shellString(text: string): string {
  const needsEscape: boolean = [...text].some((char: string): boolean =>
    isUnprintable(char.codePointAt(0) ?? REPLACEMENT),
  );
  if (!needsEscape) {
    return `'${text.replace(/'/g, "'\\''")}'`;
  }
  const named: Readonly<Record<string, string>> = {
    "'": "\\'",
    '\\': '\\\\',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
  };
  return `$'${escapeEach(text, (code: number, char: string): string | undefined => {
    if (named[char] !== undefined) {
      return named[char];
    }
    if (!isUnprintable(code)) {
      return undefined;
    }
    // Why: bytes rather than `\u`, which macOS's bash 3.2 does not know.
    const written: number = code >= 0xd800 && code <= 0xdfff ? REPLACEMENT : code;
    return [...new TextEncoder().encode(String.fromCodePoint(written))]
      .map((byte: number): string => `\\x${hex(byte, 2)}`)
      .join('');
  })}'`;
}

/**
 * Groups headers by name, ignoring case, for a language whose headers are a map: a repeated header
 * is sent as one, its values joined with commas as HTTP allows.
 * @param headers The headers.
 * @returns Returns each name, as first written, with its values.
 */
export function groupHeaders(headers: readonly CodePair[]): readonly CodePair[] {
  const grouped: Map<string, { name: string; values: string[] }> = new Map<
    string,
    { name: string; values: string[] }
  >();
  for (const header of headers) {
    const key: string = header.name.toLowerCase();
    const group: { name: string; values: string[] } = grouped.get(key) ?? {
      name: header.name,
      values: [],
    };
    group.values.push(header.value);
    grouped.set(key, group);
  }
  return [...grouped.values()].map((group: { name: string; values: string[] }): CodePair => ({
    name: group.name,
    value: group.values.join(', '),
  }));
}

/**
 * The boundary of a multipart body a language has to write out itself.
 */
export const MULTIPART_BOUNDARY: string = '----StudioFormBoundary7MA4YWxkTrZu0gW';

/**
 * Writes the fields of a multipart form as the body text, for a language with no multipart writer
 * of its own.
 * @param fields The fields.
 * @returns Returns the body.
 */
export function multipartText(fields: readonly CodePair[]): string {
  const parts: string = fields
    .map(
      (pair: CodePair): string =>
        `--${MULTIPART_BOUNDARY}\r\nContent-Disposition: form-data; name="${pair.name.replace(
          /"/g,
          '%22',
        )}"\r\n\r\n${pair.value}\r\n`,
    )
    .join('');
  return `${parts}--${MULTIPART_BOUNDARY}--\r\n`;
}
