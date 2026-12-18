/**
 * A team's agent work board settings (#1680), committed beside `workspace.json` as `.studio/board.json`:
 * which columns the board has, what each is called and which of Studio's fixed stages it holds, and
 * how many sub-agents may work in the repository at once, and the GitHub project the board is kept in
 * step with (#1681), if any. Kept platform-neutral, so the main process
 * (which reads the file, for the window and for the agents' board tools) and the window share one
 * reading of it.
 *
 * The file is untrusted input: anyone who can push to the repository writes it. It is read only up to
 * {@link BOARD_CONFIG_SIZE_LIMIT}, checked against its schema in full, and read key by key into fresh
 * objects, so a `__proto__` key is just an unknown setting. Any problem leaves the whole file unused,
 * with the problem named, so a team sees what to fix rather than a board half its own.
 */

/**
 * Names the stage a piece of work is at on an agent work board (#1683): Studio's own fixed stages, which
 * a team's columns group as it likes. `done` is a part of an issue its agent finished (#1756), waiting
 * on the issue's own pull request.
 */
export type BoardStage =
  'open' | 'in-progress' | 'testing' | 'done' | 'pull-request' | 'review' | 'merged' | 'closed';

/**
 * Studio's stages, in the order work moves through them.
 */
export const BOARD_STAGES: readonly BoardStage[] = [
  'open',
  'in-progress',
  'testing',
  'done',
  'pull-request',
  'review',
  'merged',
  'closed',
];

/**
 * Each stage's name, as Studio's own column for it is titled, and as a project's column for it is named
 * unless the team says otherwise (#1681).
 */
export const BOARD_STAGE_NAMES: Readonly<Record<BoardStage, string>> = {
  open: 'Open',
  'in-progress': 'In Progress',
  testing: 'Testing',
  done: 'Done',
  'pull-request': 'Pull Request',
  review: 'Review',
  merged: 'Merged',
  closed: 'Closed',
};

/**
 * The name of the board settings file, in the workspace's `.studio` folder.
 */
export const STUDIO_BOARD_FILE: string = 'board.json';

/**
 * The most of the file that is read, in bytes: far more than any board needs, and little enough that
 * a planted file costs nothing to refuse.
 */
export const BOARD_CONFIG_SIZE_LIMIT: number = 64 * 1024;

/**
 * The longest a column's name may be, in characters.
 */
export const BOARD_COLUMN_NAME_LIMIT: number = 40;

/**
 * The highest maximum number of sub-agents a team may set.
 */
export const BOARD_AGENT_LIMIT_MAX: number = 50;

/**
 * The settings the file may hold.
 */
const SETTINGS: readonly string[] = ['version', 'columns', 'maxAgents', 'project'];

/**
 * The fields the project setting may hold.
 */
const PROJECT_SETTINGS: readonly string[] = ['owner', 'number', 'statuses'];

/**
 * The longest a project column's (Status option's) name may be, in characters.
 */
export const BOARD_STATUS_NAME_LIMIT: number = 100;

/**
 * The highest project number accepted.
 */
const PROJECT_NUMBER_MAX: number = 1_000_000;

/**
 * Matches an account's login on the host: letters, digits and dashes, not starting with a dash, as
 * GitHub's are. Plain, so it cannot backtrack.
 */
const OWNER_LOGIN: RegExp = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

/**
 * The fields a column may hold.
 */
const COLUMN_FIELDS: readonly string[] = ['name', 'stages'];

/**
 * Describes one of a team's columns: what it is called, and the stages whose cards it holds.
 */
export interface BoardColumnConfig {
  /**
   * Gets the column's name.
   */
  readonly name: string;

  /**
   * Gets the stages whose cards it holds, in the order the file names them.
   */
  readonly stages: readonly BoardStage[];
}

/**
 * Describes the project board on the host a team's board is kept in step with (#1681): which one, and
 * which of its columns (Status values, on GitHub) each of Studio's stages goes to.
 */
export interface BoardProjectConfig {
  /**
   * Gets the login of the account that owns the project.
   */
  readonly owner: string;

  /**
   * Gets the project's number within that account.
   */
  readonly number: number;

  /**
   * Gets the column each stage goes to, by the column's name, for the stages the team names. A stage
   * left out goes to the column named as Studio's own column holding it is.
   */
  readonly statuses?: Readonly<Partial<Record<BoardStage, string>>>;
}

/**
 * Describes a team's board settings, as far as the file sets them.
 */
export interface BoardConfig {
  /**
   * Gets the team's columns, in order, or undefined for Studio's own: one per stage.
   */
  readonly columns?: readonly BoardColumnConfig[];

  /**
   * Gets how many sub-agents may work in the repository at once, or undefined when the team sets no
   * limit.
   */
  readonly maxAgents?: number;

  /**
   * Gets the project on the host the board is kept in step with (#1681), or undefined when it is kept
   * in Studio alone.
   */
  readonly project?: BoardProjectConfig;
}

/**
 * Describes what was read of a board settings file: the settings to use, and, when the file could not
 * be used, why.
 */
export interface BoardConfigRead {
  /**
   * Gets the settings to use: the file's, or none (Studio's defaults) when it is absent or has a
   * problem.
   */
  readonly config: BoardConfig;

  /**
   * Gets what is wrong with the file, in a sentence, or undefined when nothing is.
   */
  readonly problem?: string;
}

/**
 * What is read when there is no file: Studio's defaults.
 */
export const DEFAULT_BOARD_CONFIG_READ: BoardConfigRead = { config: {} };

/**
 * Thrown inside the parser to stop at the first problem, which is what the reader is shown.
 */
class BoardConfigProblem extends Error {}

/**
 * Reads a board settings file's text. Never throws: a file with a problem reads as Studio's defaults,
 * with the problem named.
 * @param text The file's text.
 * @returns Returns the settings to use, and any problem.
 */
export function parseBoardConfig(text: string): BoardConfigRead {
  if (text.length > BOARD_CONFIG_SIZE_LIMIT) {
    return tooLarge();
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { config: {}, problem: 'It is not valid JSON.' };
  }
  try {
    return { config: readConfig(raw) };
  } catch (error: unknown) {
    if (error instanceof BoardConfigProblem) {
      return { config: {}, problem: error.message };
    }
    throw error;
  }
}

/**
 * Builds the read of a file over {@link BOARD_CONFIG_SIZE_LIMIT}.
 * @returns Returns Studio's defaults, with the problem named.
 */
export function tooLarge(): BoardConfigRead {
  return {
    config: {},
    problem: `It is larger than ${BOARD_CONFIG_SIZE_LIMIT / 1024} KB.`,
  };
}

/**
 * Reads the settings out of the parsed file.
 * @param raw The parsed file.
 * @returns Returns the settings.
 * @throws {@link BoardConfigProblem} When the file breaks its schema.
 */
function readConfig(raw: unknown): BoardConfig {
  if (!isRecord(raw)) {
    throw new BoardConfigProblem('It must hold an object, in braces.');
  }
  rejectUnknown(raw, SETTINGS, (key: string): string => `It has an unknown setting "${key}".`);
  if (Object.hasOwn(raw, 'version') && raw['version'] !== 1) {
    throw new BoardConfigProblem('Its "version" must be 1.');
  }
  const columns: readonly BoardColumnConfig[] | undefined = Object.hasOwn(raw, 'columns')
    ? readColumns(raw['columns'])
    : undefined;
  const maxAgents: number | undefined = Object.hasOwn(raw, 'maxAgents')
    ? readMaxAgents(raw['maxAgents'])
    : undefined;
  const project: BoardProjectConfig | undefined = Object.hasOwn(raw, 'project')
    ? readProject(raw['project'])
    : undefined;
  return {
    ...(columns === undefined ? {} : { columns }),
    ...(maxAgents === undefined ? {} : { maxAgents }),
    ...(project === undefined ? {} : { project }),
  };
}

/**
 * Reads the project the board is kept in step with (#1681).
 * @param value What the file holds for it.
 * @returns Returns the project.
 * @throws {@link BoardConfigProblem} When it breaks the schema.
 */
function readProject(value: unknown): BoardProjectConfig {
  if (!isRecord(value)) {
    throw new BoardConfigProblem('Its "project" must be an object, with an owner and a number.');
  }
  rejectUnknown(
    value,
    PROJECT_SETTINGS,
    (key: string): string => `Its "project" has an unknown field "${key}".`,
  );
  const owner: unknown = value['owner'];
  if (typeof owner !== 'string' || !OWNER_LOGIN.test(owner)) {
    throw new BoardConfigProblem(
      'Its "project" needs the "owner" of the project: the account\'s login, such as "octo-org".',
    );
  }
  const number: unknown = value['number'];
  if (
    typeof number !== 'number' ||
    !Number.isInteger(number) ||
    number < 1 ||
    number > PROJECT_NUMBER_MAX
  ) {
    throw new BoardConfigProblem(
      'Its "project" needs the project\'s "number", the whole number at the end of its address.',
    );
  }
  const statuses: Readonly<Partial<Record<BoardStage, string>>> | undefined = Object.hasOwn(
    value,
    'statuses',
  )
    ? readStatuses(value['statuses'])
    : undefined;
  return { owner, number, ...(statuses === undefined ? {} : { statuses }) };
}

/**
 * Reads which column of the project each stage goes to.
 * @param value What the file holds for them.
 * @returns Returns the columns, by stage.
 * @throws {@link BoardConfigProblem} When they break the schema.
 */
function readStatuses(value: unknown): Readonly<Partial<Record<BoardStage, string>>> {
  if (!isRecord(value)) {
    throw new BoardConfigProblem(
      'Its project\'s "statuses" must be an object naming a column for each stage it sets.',
    );
  }
  rejectUnknown(
    value,
    BOARD_STAGES,
    (key: string): string =>
      `Its project's "statuses" names an unknown stage "${key}". The stages are ${BOARD_STAGES.join(', ')}.`,
  );
  const statuses: Partial<Record<BoardStage, string>> = {};
  for (const stage of BOARD_STAGES) {
    if (!Object.hasOwn(value, stage)) {
      continue;
    }
    const status: unknown = value[stage];
    const name: string = typeof status === 'string' ? status.trim() : '';
    if (
      name.length === 0 ||
      /[\p{Cc}\p{Cf}]/u.test(name) ||
      [...name].length > BOARD_STATUS_NAME_LIMIT
    ) {
      throw new BoardConfigProblem(
        `Its project's column for "${stage}" must be one line of 1 to ${BOARD_STATUS_NAME_LIMIT} characters.`,
      );
    }
    statuses[stage] = name;
  }
  return statuses;
}

/**
 * The stage a team's columns may leave out, having been written before it existed (#1756): its cards go
 * to the column holding {@link LATE_STAGE_HOME}.
 */
const LATE_STAGE: BoardStage = 'done';

/**
 * The stage whose column takes the cards of {@link LATE_STAGE} when a team's columns leave it out: the
 * stage it comes just before. A finished part waits on its issue's pull request, so it belongs with the
 * work being shipped rather than with the work being done, or with the work already merged.
 */
const LATE_STAGE_HOME: BoardStage = 'pull-request';

/**
 * Reads the team's columns, checking that every stage lands in exactly one. A file written before the
 * Done stage (#1756) that leaves it out is not wrong: Done joins the column holding Pull Request, just
 * before it.
 * @param value What the file holds for them.
 * @returns Returns the columns.
 * @throws {@link BoardConfigProblem} When they break the schema.
 */
function readColumns(value: unknown): readonly BoardColumnConfig[] {
  // Every column holds at least one stage, and no stage is held twice, so a longer list is wrong.
  if (!Array.isArray(value) || value.length === 0 || value.length > BOARD_STAGES.length) {
    throw new BoardConfigProblem(
      `Its "columns" must be a list of 1 to ${BOARD_STAGES.length} columns.`,
    );
  }
  const columns: readonly BoardColumnConfig[] = value.map(
    (column: unknown, index: number): BoardColumnConfig => readColumn(column, index + 1),
  );
  const names: Set<string> = new Set<string>();
  const placed: Map<BoardStage, string> = new Map<BoardStage, string>();
  for (const column of columns) {
    const folded: string = column.name.toLocaleLowerCase();
    if (names.has(folded)) {
      throw new BoardConfigProblem(`Two columns are called "${column.name}".`);
    }
    names.add(folded);
    for (const stage of column.stages) {
      const other: string | undefined = placed.get(stage);
      if (other !== undefined) {
        throw new BoardConfigProblem(
          other === column.name
            ? `The column "${column.name}" names the stage "${stage}" twice.`
            : `The stage "${stage}" is in both "${other}" and "${column.name}".`,
        );
      }
      placed.set(stage, column.name);
    }
  }
  const missing: BoardStage | undefined = BOARD_STAGES.find(
    (stage: BoardStage): boolean => stage !== LATE_STAGE && !placed.has(stage),
  );
  if (missing !== undefined) {
    throw new BoardConfigProblem(`The stage "${missing}" is in no column.`);
  }
  return placed.has(LATE_STAGE) ? columns : columns.map(withLateStage);
}

/**
 * Puts {@link LATE_STAGE} into a column that holds {@link LATE_STAGE_HOME}, just before it.
 * @param column The column.
 * @returns Returns the column, with the stage added where it holds its home.
 */
function withLateStage(column: BoardColumnConfig): BoardColumnConfig {
  const home: number = column.stages.indexOf(LATE_STAGE_HOME);
  return home < 0
    ? column
    : {
        name: column.name,
        stages: [...column.stages.slice(0, home), LATE_STAGE, ...column.stages.slice(home)],
      };
}

/**
 * Reads one column.
 * @param value What the file holds for it.
 * @param position Its place in the list, counted from 1, for naming it before its name is known.
 * @returns Returns the column.
 * @throws {@link BoardConfigProblem} When it breaks the schema.
 */
function readColumn(value: unknown, position: number): BoardColumnConfig {
  if (!isRecord(value)) {
    throw new BoardConfigProblem(`Column ${position} must be an object, with a name and stages.`);
  }
  rejectUnknown(
    value,
    COLUMN_FIELDS,
    (key: string): string => `Column ${position} has an unknown field "${key}".`,
  );
  const name: string = readName(value['name'], position);
  const stages: unknown = value['stages'];
  if (!Array.isArray(stages) || stages.length === 0) {
    throw new BoardConfigProblem(`The column "${name}" must list at least one stage.`);
  }
  return {
    name,
    stages: stages.map((stage: unknown): BoardStage => {
      const known: BoardStage | undefined = BOARD_STAGES.find(
        (candidate: BoardStage): boolean => candidate === stage,
      );
      if (known === undefined) {
        throw new BoardConfigProblem(
          `The column "${name}" names an unknown stage${typeof stage === 'string' ? ` "${clipped(stage)}"` : ''}. The stages are ${BOARD_STAGES.join(', ')}.`,
        );
      }
      return known;
    }),
  };
}

/**
 * Reads a column's name.
 * @param value What the file holds for it.
 * @param position The column's place in the list, counted from 1.
 * @returns Returns the name, trimmed.
 * @throws {@link BoardConfigProblem} When it is missing, empty, too long or not one line of text.
 */
function readName(value: unknown, position: number): string {
  const name: string = typeof value === 'string' ? value.trim() : '';
  if (name.length === 0) {
    throw new BoardConfigProblem(`Column ${position} needs a name.`);
  }
  // Why: a control character (a new line, say) or a format one (a bidirectional override, say) would
  // let a name pass for something else on the board.
  if (/[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new BoardConfigProblem(`Column ${position}'s name must be one line of plain text.`);
  }
  if ([...name].length > BOARD_COLUMN_NAME_LIMIT) {
    throw new BoardConfigProblem(
      `Column ${position}'s name is longer than ${BOARD_COLUMN_NAME_LIMIT} characters.`,
    );
  }
  return name;
}

/**
 * Reads the maximum number of sub-agents.
 * @param value What the file holds for it.
 * @returns Returns the maximum.
 * @throws {@link BoardConfigProblem} When it is not a whole number in range.
 */
function readMaxAgents(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > BOARD_AGENT_LIMIT_MAX
  ) {
    throw new BoardConfigProblem(
      `Its "maxAgents" must be a whole number from 1 to ${BOARD_AGENT_LIMIT_MAX}.`,
    );
  }
  return value;
}

/**
 * Refuses any key a record may not hold.
 * @param record The record.
 * @param allowed The keys it may hold.
 * @param describe Says what is wrong, given the first key it may not hold.
 * @throws {@link BoardConfigProblem} When it holds one.
 */
function rejectUnknown(
  record: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  describe: (key: string) => string,
): void {
  const unknown: string | undefined = Object.keys(record).find(
    (key: string): boolean => !allowed.includes(key),
  );
  if (unknown !== undefined) {
    throw new BoardConfigProblem(describe(clipped(unknown)));
  }
}

/**
 * Shortens text from the file before it is quoted back, so a long key cannot fill the warning.
 * @param text The text.
 * @returns Returns it, shortened to 40 characters on one line.
 */
function clipped(text: string): string {
  const line: string = text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ');
  return line.length > 40 ? `${line.slice(0, 39)}…` : line;
}

/**
 * Determines whether a value is a plain record.
 * @param value The value.
 * @returns Returns true when it is.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
