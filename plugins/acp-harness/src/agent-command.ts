// Which agent a connection runs, and where it is on this machine.
//
// A connection names its agent by kind — Gemini CLI, Goose — and optionally by a command the user set
// on it, which wins. The program is looked for on the PATH (or taken as given when it is a path), and
// when it is not there the turn fails saying what to install. ⛔ Nothing is ever downloaded: no default
// command goes through `npx` or any other runner that fetches a package, because an agent is a program
// that acts on the user's files and installing one is the user's decision, not a side effect of
// sending a message.

import { existsSync, statSync } from 'node:fs';
import { basename, delimiter, extname, isAbsolute, join } from 'node:path';

/**
 * An agent this harness knows how to start without being told.
 */
export interface KnownAgent {
  /**
   * Gets the agent's name, for messages.
   */
  readonly name: string;

  /**
   * Gets the command line that starts it speaking ACP over stdio.
   */
  readonly command: string;

  /**
   * Gets how to install it, said to the user when it is not found.
   */
  readonly install: string;
}

/**
 * The agents a connection kind starts by default, keyed by the kind the manifest's providers declare.
 */
export const KNOWN_AGENTS: Readonly<Record<string, KnownAgent>> = {
  'gemini-cli': {
    name: 'Gemini CLI',
    command: 'gemini --experimental-acp',
    install:
      'Install it with `npm install -g @google/gemini-cli`, then sign in by running `gemini`.',
  },
  goose: {
    name: 'Goose',
    command: 'goose acp',
    install: 'Install it from https://block.github.io/goose, then run `goose configure`.',
  },
};

/**
 * The longest agent command accepted, matching Studio's own limit.
 */
const MAX_COMMAND_LENGTH: number = 4096;

/**
 * A command resolved to a program on this machine.
 */
export interface ResolvedCommand {
  /**
   * Gets the program's absolute path.
   */
  readonly command: string;

  /**
   * Gets the arguments.
   */
  readonly args: readonly string[];

  /**
   * Gets the command line it was resolved from, which identifies the agent across turns.
   */
  readonly line: string;

  /**
   * Gets the agent's name, for messages.
   */
  readonly name: string;
}

/**
 * Splits a command line into words: whitespace separates them, and single or double quotes keep
 * whitespace inside one. A backslash outside single quotes escapes the next character, except on
 * Windows, where it is a path separator and is kept as written.
 * @param line The command line.
 * @param platform The platform; defaults to this process's.
 * @returns Returns the words, or null when a quote is left open.
 */
export function splitCommandLine(
  line: string,
  platform: NodeJS.Platform = process.platform,
): string[] | null {
  const words: string[] = [];
  let word: string = '';
  let started: boolean = false;
  let quote: '"' | "'" | null = null;
  for (let index: number = 0; index < line.length; index += 1) {
    const character: string = line[index];
    if (character === '\\' && quote !== "'" && platform !== 'win32' && index + 1 < line.length) {
      index += 1;
      word += line[index];
      started = true;
    } else if (quote !== null) {
      if (character === quote) {
        quote = null;
      } else {
        word += character;
      }
    } else if (character === '"' || character === "'") {
      quote = character;
      started = true;
    } else if (/\s/.test(character)) {
      if (started) {
        words.push(word);
        word = '';
        started = false;
      }
    } else {
      word += character;
      started = true;
    }
  }
  if (quote !== null) {
    return null;
  }
  if (started) {
    words.push(word);
  }
  return words;
}

/**
 * Finds a program: a path is taken as given when it exists, and a bare name is looked for in each
 * PATH folder, with Windows's executable extensions tried in turn.
 * @param program The program as written.
 * @param env The environment whose PATH is searched.
 * @param platform The platform.
 * @returns Returns the absolute path, or undefined when it is not found.
 */
export function findProgram(
  program: string,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): string | undefined {
  // On Windows only a program with one of its executable extensions runs: a bare `gemini` beside
  // `gemini.cmd` is npm's shell script for other systems, and is never the candidate.
  const executable: readonly string[] = (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter((extension: string): boolean => extension.length > 0);
  const extensions: readonly string[] =
    platform !== 'win32'
      ? ['']
      : executable.some(
            (extension: string): boolean =>
              extname(program).toLowerCase() === extension.toLowerCase(),
          )
        ? ['']
        : executable;
  const isFile: (candidate: string) => boolean = (candidate: string): boolean => {
    try {
      return existsSync(candidate) && statSync(candidate).isFile();
    } catch {
      return false;
    }
  };
  if (isAbsolute(program) || program.includes('/') || program.includes('\\')) {
    return extensions
      .map((extension: string): string => `${program}${extension}`)
      .find((candidate: string): boolean => isAbsolute(candidate) && isFile(candidate));
  }
  const separator: string = platform === 'win32' ? ';' : delimiter;
  for (const folder of (env['PATH'] ?? env['Path'] ?? '').split(separator)) {
    // A relative PATH entry (`.`, `bin`) would find a program in whatever folder the agent is started
    // from — the workspace, which the agent itself can write to.
    if (folder.length === 0 || !isAbsolute(folder)) {
      continue;
    }
    for (const extension of extensions) {
      const candidate: string = join(folder, `${program}${extension}`);
      if (isFile(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

/**
 * Resolves the agent a connection runs: the command set on the connection when there is one, or the
 * kind's own, found on this machine.
 * @param kind The connection's kind, as Studio sent it in `providerSettings.connectionKind`.
 * @param configured The command set on the connection, as Studio sent it in
 * `providerSettings.agentCommand`.
 * @param env The environment whose PATH is searched.
 * @param platform The platform; defaults to this process's.
 * @returns Returns the command, or what to tell the user when there is none to run.
 */
export function resolveAgentCommand(
  kind: unknown,
  configured: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): ResolvedCommand | { readonly error: string } {
  const known: KnownAgent | undefined =
    typeof kind === 'string' && Object.hasOwn(KNOWN_AGENTS, kind) ? KNOWN_AGENTS[kind] : undefined;
  const own: string = typeof configured === 'string' ? configured.trim() : '';
  // Studio narrows the command before sending it; checked again because a harness trusts nothing.
  // eslint-disable-next-line no-control-regex
  if (own.length > MAX_COMMAND_LENGTH || /[\u0000-\u001f\u007f]/.test(own)) {
    return {
      error: 'The agent command is too long, or has characters a command line cannot hold.',
    };
  }
  // The kind's own agent, unless the user named another.
  const preset: KnownAgent | undefined = own.length === 0 ? known : undefined;
  const line: string = own.length > 0 ? own : (known?.command ?? '');
  if (line.length === 0) {
    return {
      error:
        'This configuration has no agent command. Set one in Settings › AI, for example ' +
        '`gemini --experimental-acp` or `goose acp`.',
    };
  }
  const words: string[] | null = splitCommandLine(line, platform);
  if (words === null || words.length === 0) {
    return { error: `The agent command \`${line}\` has an unclosed quote.` };
  }
  const [program, ...args] = words;
  const found: string | undefined = findProgram(program, env, platform);
  if (found === undefined) {
    return {
      error:
        `${preset?.name ?? 'The agent'} was not found: there is no \`${program}\` on your PATH.` +
        (preset === undefined ? '' : ` ${preset.install}`),
    };
  }
  return { command: found, args, line, name: preset?.name ?? basename(program) };
}
