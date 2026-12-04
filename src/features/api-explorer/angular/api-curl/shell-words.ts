/**
 * Splits a pasted shell command into the words the program would be handed, the way a POSIX shell
 * or Windows' `cmd.exe` would, without running anything. The text is untrusted — it comes from a web
 * page's Copy as cURL or a colleague's message — so nothing is expanded or evaluated: `$HOME` stays
 * `$HOME`, a backtick is a backtick, and the size of what is read is bounded.
 */

/**
 * The most characters of a command that are read. A cURL command with a large inline body is still
 * far below this; anything bigger is not a command someone pasted.
 */
export const MAX_COMMAND_LENGTH: number = 1024 * 1024;

/**
 * The most words a command is split into.
 */
export const MAX_WORDS: number = 10_000;

/**
 * The shell a command is written for: a POSIX shell (bash, zsh, sh), or Windows' `cmd.exe`, whose
 * escape is `^` and whose only quote is `"`.
 */
export type ShellDialect = 'posix' | 'cmd';

/**
 * Represents a command that could not be split: an unterminated quote, or text over the limits.
 */
export class ShellWordsError extends Error {
  /**
   * Initializes a new instance of the {@link ShellWordsError} class.
   * @param message Why the command could not be split, fit to show the user.
   */
  public constructor(message: string) {
    super(message);
    this.name = 'ShellWordsError';
  }
}

/**
 * Defines a command split into words.
 */
export interface ShellWords {
  /**
   * Gets the words of the first command, quotes and escapes removed.
   */
  readonly words: readonly string[];

  /**
   * Gets what followed the first command — a pipe, a `;`, a redirect, a second line — which is not
   * read, trimmed; empty when nothing did.
   */
  readonly rest: string;
}

/**
 * The characters that end a word and the command outside quotes: the pipe, list and redirect
 * operators.
 */
const OPERATORS: ReadonlySet<string> = new Set<string>([';', '|', '&', '<', '>']);

/**
 * The single-character escapes of a `$'…'` string.
 */
const ANSI_C_ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  E: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '?': '?',
};

/**
 * Determines whether a character separates words.
 * @param char The character.
 * @returns Returns true for a space or a tab.
 */
function isBlank(char: string): boolean {
  return char === ' ' || char === '\t';
}

/**
 * Determines whether a character ends a line.
 * @param char The character.
 * @returns Returns true for a line feed or a carriage return.
 */
function isNewline(char: string): boolean {
  return char === '\n' || char === '\r';
}

/**
 * Guesses the shell a command was written for. Chrome's and Edge's Copy as cURL (cmd) escapes with
 * `^` and continues lines with a trailing `^`; nothing written for a POSIX shell does either.
 * @param text The command.
 * @returns Returns the dialect.
 */
export function detectDialect(text: string): ShellDialect {
  return /\^\r?\n|\^"/.test(text) && !/\\\r?\n/.test(text) ? 'cmd' : 'posix';
}

/**
 * Splits a command into words.
 * @param text The command.
 * @param dialect The shell it is written for; guessed when not given.
 * @returns Returns the words of its first command, and what followed.
 * @throws {@link ShellWordsError} When a quote is not closed, or the command is over the limits.
 */
export function splitShellWords(
  text: string,
  dialect: ShellDialect = detectDialect(text),
): ShellWords {
  if (text.length > MAX_COMMAND_LENGTH) {
    throw new ShellWordsError(
      $localize`:Error when a pasted command is too long to read:The command is too long to read.`,
    );
  }
  return dialect === 'cmd' ? new CmdWordReader(text).read() : new PosixWordReader(text).read();
}

/**
 * Represents one pass over a POSIX shell command: quotes (`'…'`, `"…"`, `$'…'`), backslash escapes,
 * line continuations and comments, stopping at the first operator or unescaped line end.
 */
class PosixWordReader {
  /**
   * Holds the command.
   */
  private readonly text: string;

  /**
   * Holds the index of the next character to read.
   */
  private at: number = 0;

  /**
   * Holds the words read so far.
   */
  private readonly words: string[] = [];

  /**
   * Initializes a new instance of the {@link PosixWordReader} class.
   * @param text The command.
   */
  public constructor(text: string) {
    this.text = text;
  }

  /**
   * Reads the words of the first command.
   * @returns Returns the words and what followed them.
   * @throws {@link ShellWordsError} When a quote is not closed or there are too many words.
   */
  public read(): ShellWords {
    while (this.at < this.text.length) {
      const char: string = this.text[this.at];
      if (isBlank(char) || this.continuation() > 0) {
        this.at += Math.max(1, this.continuation());
        continue;
      }
      if (isNewline(char) || char === '#') {
        if (this.words.length > 0) {
          break;
        }
        // Blank lines and comments before the command are not part of it.
        this.skipLine();
        continue;
      }
      if (OPERATORS.has(char)) {
        break;
      }
      this.push(this.readWord());
    }
    return { words: this.words, rest: this.text.slice(this.at).trim() };
  }

  /**
   * Measures a backslash-newline at the read position, which joins two lines into one.
   * @returns Returns its length, or zero when there is none.
   */
  private continuation(): number {
    if (this.text[this.at] !== '\\') {
      return 0;
    }
    const next: string | undefined = this.text[this.at + 1];
    if (next === '\n') {
      return 2;
    }
    return next === '\r' && this.text[this.at + 2] === '\n' ? 3 : 0;
  }

  /**
   * Moves past the rest of the current line.
   */
  private skipLine(): void {
    while (this.at < this.text.length && !isNewline(this.text[this.at])) {
      this.at += 1;
    }
    this.at += 1;
  }

  /**
   * Adds a word, refusing a command with too many.
   * @param word The word.
   * @throws {@link ShellWordsError} When there are too many words.
   */
  private push(word: string): void {
    if (this.words.length >= MAX_WORDS) {
      throw new ShellWordsError(
        $localize`:Error when a pasted command has too many words to read:The command has too many words to read.`,
      );
    }
    this.words.push(word);
  }

  /**
   * Reads one word: the run of quoted and unquoted text up to a blank, a line end or an operator.
   * @returns Returns the word, quotes and escapes removed.
   */
  private readWord(): string {
    let word: string = '';
    while (this.at < this.text.length) {
      const char: string = this.text[this.at];
      if (isBlank(char) || isNewline(char) || OPERATORS.has(char)) {
        break;
      }
      if (char === '\\') {
        word += this.readEscape();
      } else if (char === "'") {
        word += this.readSingleQuoted();
      } else if (char === '$' && this.text[this.at + 1] === "'") {
        this.at += 1;
        word += this.readAnsiC();
      } else if (char === '"') {
        word += this.readDoubleQuoted();
      } else {
        word += char;
        this.at += 1;
      }
    }
    return word;
  }

  /**
   * Reads an unquoted backslash: a line continuation, or the next character taken literally.
   * @returns Returns the text it stands for.
   */
  private readEscape(): string {
    const joined: number = this.continuation();
    if (joined > 0) {
      this.at += joined;
      return '';
    }
    const next: string | undefined = this.text[this.at + 1];
    this.at += 2;
    return next ?? '';
  }

  /**
   * Reads a `'…'` string, in which every character is literal.
   * @returns Returns its contents.
   * @throws {@link ShellWordsError} When it is not closed.
   */
  private readSingleQuoted(): string {
    const end: number = this.text.indexOf("'", this.at + 1);
    if (end < 0) {
      throw this.unclosed("'");
    }
    const contents: string = this.text.slice(this.at + 1, end);
    this.at = end + 1;
    return contents;
  }

  /**
   * Reads a `"…"` string, in which a backslash escapes only `$`, a backtick, `"`, a backslash and a
   * line end. Nothing is expanded.
   * @returns Returns its contents.
   * @throws {@link ShellWordsError} When it is not closed.
   */
  private readDoubleQuoted(): string {
    let contents: string = '';
    this.at += 1;
    while (this.at < this.text.length) {
      const char: string = this.text[this.at];
      if (char === '"') {
        this.at += 1;
        return contents;
      }
      if (char === '\\') {
        const joined: number = this.continuation();
        const next: string | undefined = this.text[this.at + 1];
        if (joined > 0) {
          this.at += joined;
        } else if (next !== undefined && '$`"\\'.includes(next)) {
          contents += next;
          this.at += 2;
        } else {
          contents += char;
          this.at += 1;
        }
        continue;
      }
      contents += char;
      this.at += 1;
    }
    throw this.unclosed('"');
  }

  /**
   * Reads a `$'…'` string, with the read position on its opening quote: C-style escapes such as
   * `\n`, `\x41` and `é`.
   * @returns Returns its contents.
   * @throws {@link ShellWordsError} When it is not closed.
   */
  private readAnsiC(): string {
    let contents: string = '';
    // Why: `\xHH` and octal escapes are bytes, and a run of them spells one UTF-8 character.
    let bytes: number[] = [];
    const flush: () => void = (): void => {
      // A byte-order mark spelled out is part of the text, not a mark to drop.
      contents += new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(bytes));
      bytes = [];
    };
    this.at += 1;
    while (this.at < this.text.length) {
      const char: string = this.text[this.at];
      if (char === "'") {
        this.at += 1;
        flush();
        return contents;
      }
      const byte: number | null = char === '\\' ? this.readAnsiCByte() : null;
      if (byte !== null) {
        bytes.push(byte);
        continue;
      }
      flush();
      if (char !== '\\') {
        contents += char;
        this.at += 1;
        continue;
      }
      contents += this.readAnsiCEscape();
    }
    throw this.unclosed("$'");
  }

  /**
   * Reads a `\xHH` or octal escape of a `$'…'` string, with the read position on its backslash.
   * @returns Returns the byte it stands for, or null when the escape is not a byte, leaving the read
   * position where it was.
   */
  private readAnsiCByte(): number | null {
    const rest: string = this.text.slice(this.at + 1, this.at + 5);
    const hexDigits: string | undefined = /^x([0-9a-fA-F]{1,2})/.exec(rest)?.[1];
    if (hexDigits !== undefined) {
      this.at += 2 + hexDigits.length;
      return parseInt(hexDigits, 16);
    }
    const octalDigits: string | undefined = /^[0-7]{1,3}/.exec(rest)?.[0];
    if (octalDigits !== undefined) {
      this.at += 1 + octalDigits.length;
      return parseInt(octalDigits, 8) & 0xff;
    }
    return null;
  }

  /**
   * Reads one escape of a `$'…'` string that is not a byte, with the read position on its backslash.
   * @returns Returns the text it stands for.
   */
  private readAnsiCEscape(): string {
    const kind: string = this.text[this.at + 1] ?? '';
    const simple: string | undefined = ANSI_C_ESCAPES[kind];
    if (simple !== undefined) {
      this.at += 2;
      return simple;
    }
    if (kind === 'c' && this.at + 2 < this.text.length) {
      const control: number = this.text.charCodeAt(this.at + 2) & 0x1f;
      this.at += 3;
      return String.fromCharCode(control);
    }
    const pattern: RegExp | null =
      kind === 'u' ? /^[0-9a-fA-F]{1,4}/ : kind === 'U' ? /^[0-9a-fA-F]{1,8}/ : null;
    const digits: string | undefined =
      pattern === null ? undefined : pattern.exec(this.text.slice(this.at + 2))?.[0];
    if (digits === undefined) {
      // An escape bash does not know is kept as it was written.
      this.at += 2;
      return `\\${kind}`;
    }
    this.at += 2 + digits.length;
    const code: number = parseInt(digits, 16);
    return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '�';
  }

  /**
   * Builds the error for a quote that is never closed.
   * @param quote The opening quote.
   * @returns Returns the error.
   */
  private unclosed(quote: string): ShellWordsError {
    return new ShellWordsError(
      $localize`:Error when a pasted command opens a quote it never closes; the placeholder is the quote:The command has a ${quote}:quote: that is never closed.`,
    );
  }
}

/**
 * Represents one pass over a `cmd.exe` command, in two layers as Windows reads it: `cmd.exe` takes
 * `^` escapes, its quotes and its operators off the line, then the program's C runtime splits what is
 * left into words by the Microsoft rules — `"` quotes, `\"` is a literal quote, `""` inside quotes is
 * one quote.
 */
class CmdWordReader {
  /**
   * Holds the command.
   */
  private readonly text: string;

  /**
   * Initializes a new instance of the {@link CmdWordReader} class.
   * @param text The command.
   */
  public constructor(text: string) {
    this.text = text;
  }

  /**
   * Reads the words of the first command.
   * @returns Returns the words and what followed them.
   * @throws {@link ShellWordsError} When a quote is not closed or there are too many words.
   */
  public read(): ShellWords {
    const { line, rest } = this.commandLine();
    return { words: this.splitArguments(line), rest };
  }

  /**
   * Takes the first command's line off the text as `cmd.exe` does: a `^` makes the next character
   * literal (and a `^` at a line end joins the next line), inside `"…"` it is literal itself, and an
   * operator or a line end outside quotes ends the command.
   * @returns Returns the line the program is handed, and what followed it.
   */
  private commandLine(): { readonly line: string; readonly rest: string } {
    let line: string = '';
    let quoted: boolean = false;
    let at: number = 0;
    while (at < this.text.length) {
      const char: string = this.text[at];
      if (char === '"') {
        quoted = !quoted;
      } else if (!quoted && char === '^') {
        const next: number = this.text[at + 1] === '\r' && this.text[at + 2] === '\n' ? 3 : 2;
        line += isNewline(this.text[at + 1] ?? '') ? '' : (this.text[at + 1] ?? '');
        at += next;
        continue;
      } else if (!quoted && (OPERATORS.has(char) || (isNewline(char) && line.trim() !== ''))) {
        break;
      }
      line += char;
      at += 1;
    }
    return { line, rest: this.text.slice(at).trim() };
  }

  /**
   * Splits a program's command line into words by the Microsoft C runtime's rules.
   * @param line The command line.
   * @returns Returns the words.
   * @throws {@link ShellWordsError} When a quote is not closed or there are too many words.
   */
  private splitArguments(line: string): readonly string[] {
    const words: string[] = [];
    let word: string = '';
    let started: boolean = false;
    let quoted: boolean = false;
    let at: number = 0;
    while (at < line.length) {
      const char: string = line[at];
      if (!quoted && (isBlank(char) || isNewline(char))) {
        if (started) {
          words.push(word);
          if (words.length > MAX_WORDS) {
            throw new ShellWordsError(
              $localize`:Error when a pasted command has too many words to read:The command has too many words to read.`,
            );
          }
        }
        word = '';
        started = false;
        at += 1;
        continue;
      }
      started = true;
      if (char === '\\') {
        let slashes: number = 0;
        while (line[at + slashes] === '\\') {
          slashes += 1;
        }
        if (line[at + slashes] === '"') {
          // 2n backslashes then a quote: n backslashes and the quote toggles; 2n+1: n and a literal.
          word += '\\'.repeat(Math.floor(slashes / 2));
          if (slashes % 2 === 1) {
            word += '"';
            at += slashes + 1;
          } else {
            at += slashes;
          }
        } else {
          word += '\\'.repeat(slashes);
          at += slashes;
        }
        continue;
      }
      if (char === '"') {
        if (quoted && line[at + 1] === '"') {
          word += '"';
          at += 2;
          continue;
        }
        quoted = !quoted;
        at += 1;
        continue;
      }
      word += char;
      at += 1;
    }
    if (quoted) {
      throw new ShellWordsError(
        $localize`:Error when a pasted command opens a quote it never closes; the placeholder is the quote:The command has a ${'"'}:quote: that is never closed.`,
      );
    }
    if (started) {
      words.push(word);
    }
    return words;
  }
}
