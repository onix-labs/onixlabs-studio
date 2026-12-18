// Excluded commands (#1163), as the Codex harness reads them: the patterns the user declared may run
// outside the sandbox, in Bash permission-rule syntax. A copy of the Claude harness's reading rather
// than an import, as for the protocol: a harness is a separate program whose contract with Studio is
// the wire. Kept behaviourally identical, so one list excludes the same commands whichever agent runs.
//
// An excluded command runs outside Codex's sandbox when Codex asks to run it there (#1169): the
// exclusion is what answers that request, so it is decided as a shell command rather than as a run
// outside the sandbox.
//
// ⛔ Unlike the Claude harness's copy, this one makes grant decisions: a command it matches skips Run
// outside the sandbox. So it matches strictly. Codex sends the command as the joined shell invocation
// (`/bin/zsh -lc 'npx ng test'`), which is unwrapped to the script first. The script must then be
// plain words only, by an allowlist of characters: anything a shell could expand, substitute, glob or
// join into a second command matches nothing, and nor does a script that is itself a shell.

/**
 * Holds the longest pattern accepted.
 */
const MAX_PATTERN_LENGTH: number = 200;

/**
 * Determines whether a pattern is one this harness understands: an exact command, or a prefix written
 * `<command>:*`. Anything else (a bare `*`, a wildcard mid-pattern) is dropped, so it can neither
 * exclude every command nor be read differently here and in the Claude harness.
 * @param pattern The pattern.
 * @returns Returns true when it is understood.
 */
function isUnderstood(pattern: string): boolean {
  if (pattern === '' || pattern.length > MAX_PATTERN_LENGTH || /[\n\r\0]/.test(pattern)) {
    return false;
  }
  const command: string = pattern.endsWith(':*') ? pattern.slice(0, -2) : pattern;
  return command.trim() !== '' && !command.includes('*');
}

/**
 * Reads a turn's excluded commands, keeping the ones this harness understands.
 * @param turn The turn, or anything carrying its excluded commands.
 * @returns Returns the patterns, empty for an older Studio or none configured.
 */
export function excludedCommandsOf(turn: {
  readonly excludedCommands?: readonly string[];
}): readonly string[] {
  const value: unknown = turn.excludedCommands;
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set<string>(
      value
        .filter((entry: unknown): entry is string => typeof entry === 'string')
        .map((entry: string): string => entry.trim().replace(/\s+/g, ' '))
        .filter(isUnderstood),
    ),
  ];
}

/**
 * Determines whether a shell command is excluded: equal to an exact pattern, or equal to or starting
 * with a prefix pattern's command and a space.
 * @param command The command line.
 * @param patterns The turn's patterns.
 * @returns Returns true when one of them excludes it.
 */
export function isExcludedCommand(command: string, patterns: readonly string[]): boolean {
  const line: string = command.trim().replace(/\s+/g, ' ');
  return patterns.some((pattern: string): boolean => {
    if (pattern.endsWith(':*')) {
      const prefix: string = pattern.slice(0, -2);
      return line === prefix || line.startsWith(`${prefix} `);
    }
    return line === pattern;
  });
}

/**
 * The programs a command is wrapped in to run as a script, by their names without a folder.
 */
const SHELLS: readonly string[] = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'cmd'];

/**
 * Matches a plain word: one a shell passes through as it is written, with nothing to expand, substitute
 * or glob. An allowlist rather than a list of what is dangerous, because the dangerous list is open:
 * zsh alone runs code from `=(…)` process substitution and `(e:…:)` glob qualifiers, neither of which
 * uses a separator. No quotes, no backslash, no `$`, no brackets, braces or parentheses, no glob
 * characters, no `~`, `!` or `#`. One anchored character class, so it cannot backtrack.
 */
const PLAIN_WORD: RegExp = /^[A-Za-z0-9_./:@%+,=-]+$/;

/**
 * The characters a plain word may not start with, though it may contain them: `=` (zsh expands
 * `=name` to a path, and `=(…)` runs code). The rest of the reviewer's list (`$ ( ) { ~ !`) is already
 * outside {@link PLAIN_WORD}.
 */
const NOT_FIRST: readonly string[] = ['='];

/**
 * Determines whether a script is plain words and nothing else: separated by single spaces or tabs, each
 * one a {@link PLAIN_WORD} not starting with a character in {@link NOT_FIRST}.
 * @param script The script.
 * @returns Returns the words, or null when any part of it could expand into more than it says.
 */
function plainWords(script: string): readonly string[] | null {
  const words: readonly string[] = script
    .split(/[ \t]+/)
    .filter((word: string): boolean => word !== '');
  if (words.length === 0) {
    return null;
  }
  for (const word of words) {
    if (!PLAIN_WORD.test(word) || NOT_FIRST.includes(word[0])) {
      return null;
    }
  }
  return words;
}

/**
 * Finds the excluded command a command Codex asks to run is exactly, if it is one: the shell invocation
 * unwrapped to its script, which must be plain words only (see {@link PLAIN_WORD}), not starting with a
 * shell, and matching one of the turn's patterns.
 * @param command The command as Codex sends it, its argument list joined with shell quoting.
 * @param turn The turn, for its excluded commands.
 * @returns Returns the script, or null when it is not exactly an excluded command.
 */
export function excludedCommandOf(
  command: string,
  turn: { readonly excludedCommands?: readonly string[] },
): string | null {
  const patterns: readonly string[] = excludedCommandsOf(turn);
  if (patterns.length === 0) {
    return null;
  }
  const script: string | null = scriptOf(command);
  if (script === null) {
    return null;
  }
  const words: readonly string[] | null = plainWords(script);
  if (words === null || isShell(words[0])) {
    return null;
  }
  return isExcludedCommand(script, patterns) ? script : null;
}

/**
 * Unwraps a shell invocation (`/bin/zsh -lc '<script>'`) to its script. A command that is not wrapped
 * is its own script; one that runs a shell any other way has no script that can be read.
 * @param command The command as Codex sends it.
 * @returns Returns the script, or null when it cannot be read.
 */
function scriptOf(command: string): string | null {
  const words: readonly string[] | null = splitWords(command);
  if (words === null || words.length === 0) {
    return null;
  }
  if (!isShell(words[0])) {
    return command;
  }
  if (words.length === 3 && ['-c', '-lc', '-cl'].includes(words[1])) {
    return words[2];
  }
  if (words.length === 4 && words[1] === '-l' && words[2] === '-c') {
    return words[3];
  }
  return null;
}

/**
 * Determines whether a program is a shell, whatever folder it is named from.
 * @param program The program as named.
 * @returns Returns true for a shell.
 */
function isShell(program: string): boolean {
  const name: string = (program.split(/[\\/]/).pop() ?? program).replace(/\.exe$/i, '');
  return SHELLS.includes(name.toLowerCase());
}

/**
 * Splits a command line into words the way a POSIX shell quotes them: single quotes are literal, double
 * quotes take backslash escapes, a backslash outside quotes escapes the next character.
 * @param line The command line.
 * @returns Returns the words, or null when a quote is left open.
 */
function splitWords(line: string): readonly string[] | null {
  const words: string[] = [];
  let word: string = '';
  let inWord: boolean = false;
  let index: number = 0;
  while (index < line.length) {
    const character: string = line[index];
    if (character === "'") {
      const end: number = line.indexOf("'", index + 1);
      if (end < 0) {
        return null;
      }
      word += line.slice(index + 1, end);
      inWord = true;
      index = end + 1;
    } else if (character === '"') {
      index += 1;
      let closed: boolean = false;
      while (index < line.length) {
        const inner: string = line[index];
        if (inner === '"') {
          closed = true;
          index += 1;
          break;
        }
        if (inner === '\\' && index + 1 < line.length && '"\\$`'.includes(line[index + 1])) {
          word += line[index + 1];
          index += 2;
        } else {
          word += inner;
          index += 1;
        }
      }
      if (!closed) {
        return null;
      }
      inWord = true;
    } else if (character === '\\' && index + 1 < line.length) {
      word += line[index + 1];
      inWord = true;
      index += 2;
    } else if (character === ' ' || character === '\t') {
      if (inWord) {
        words.push(word);
        word = '';
        inWord = false;
      }
      index += 1;
    } else {
      word += character;
      inWord = true;
      index += 1;
    }
  }
  if (inWord) {
    words.push(word);
  }
  return words;
}
