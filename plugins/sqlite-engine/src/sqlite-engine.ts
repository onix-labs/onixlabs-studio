import { DatabaseSync, SQLInputValue, SQLOutputValue, StatementSync } from 'node:sqlite';
import {
  CompletionName,
  ConnectionValues,
  DatabaseEngineInfo,
  DatabaseNode,
  DatabaseValue,
  EditOutcome,
  EditParameter,
  EditRequest,
  EditStatement,
  EditValue,
  ExecuteRequest,
  ExplainOutcome,
  NamesScope,
  NodeActionOutcome,
  QueryPlan,
  TransactionAction,
  TransactionOutcome,
  TreeOptions,
} from '../../protocol/database/protocol';
import { applyStatements, EditDialect, updateStatements } from '../../protocol/database/edits';
import { splitStatements } from '../../protocol/database/statements';
import { SqliteRunner } from './sqlite-runner';
import { sqlitePlanTree, SqlitePlanRow } from './sqlite-plan';
import { toValue } from './sqlite-run';
import {
  DatabaseEngine,
  decodePath,
  describeError,
  encodePath,
  EngineExecution,
  EngineSession,
  quoteIdentifier,
  splitQualifiedName,
  text,
} from '../../protocol/database/engine';

/**
 * The folders a SQLite database's objects are filed under, keyed by their `sqlite_schema` type.
 */
const OBJECT_FOLDERS: readonly { readonly type: string; readonly label: string }[] = [
  { type: 'table', label: 'Tables' },
  { type: 'view', label: 'Views' },
  { type: 'index', label: 'Indexes' },
  { type: 'trigger', label: 'Triggers' },
];

/**
 * The actions a table or view offers.
 */
const RELATION_ACTIONS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'select-top', label: 'Select Top 1000 Rows' },
  { id: 'script-create', label: 'Script as CREATE' },
  { id: 'script-insert', label: 'Script as INSERT' },
];

/**
 * SQLite, through the runtime's own `node:sqlite` — no dependency at all, and no server: a connection
 * is a file.
 *
 * `node:sqlite` is synchronous, so queries run in a runner process of their own (see
 * {@link SqliteRunner}), over a second connection to the same file. The plugin itself keeps the
 * first connection for the tree and Script As, so both stay responsive while a query runs, and a query
 * can be cancelled by stopping its runner.
 */
export class SqliteEngine implements DatabaseEngine {
  /**
   * Initializes a new instance of the {@link SqliteEngine} class.
   * @param runnerScript The script the runners start from — this plugin's own bundle, which serves
   * as a runner when started with the runner argument.
   */
  public constructor(private readonly runnerScript: string) {}

  /**
   * Gets what the engine says about itself.
   */
  public readonly info: DatabaseEngineInfo = {
    id: 'sqlite',
    displayName: 'SQLite',
    language: 'sql',
    queryExtension: 'sql',
    capabilities: ['cancel', 'script', 'completion', 'transactions', 'explain', 'edit'],
    connectionFields: [
      {
        id: 'file',
        label: 'Database file',
        kind: 'file',
        required: true,
        placeholder: '/path/to/database.db',
        section: 'server',
      },
      {
        id: 'readOnly',
        label: 'Open read-only',
        kind: 'boolean',
        defaultValue: 'false',
        section: 'options',
      },
    ],
  };

  /**
   * Opens a database file.
   * @param values The connection's field values.
   * @returns Returns a promise resolving the session.
   */
  public connect(values: ConnectionValues): Promise<EngineSession> {
    const file: string = (values['file'] ?? '').trim();
    if (file === '') {
      return Promise.reject(new Error('Choose a database file.'));
    }
    const readOnly: boolean = values['readOnly'] === 'true';
    try {
      const database: DatabaseSync = new DatabaseSync(file, { readOnly });
      // A query in the runner may hold a write lock for a while; the tree waits a little for it
      // rather than failing at once.
      database.exec(`pragma busy_timeout = ${TREE_BUSY_TIMEOUT_MS}`);
      return Promise.resolve(
        new SqliteSession(database, new SqliteRunner(this.runnerScript, file, readOnly)),
      );
    } catch (error: unknown) {
      return Promise.reject(new Error(describeError(error)));
    }
  }
}

/**
 * How long the plugin's own connection waits for another's lock while it reads the tree, in
 * milliseconds.
 */
const TREE_BUSY_TIMEOUT_MS: number = 3000;

/**
 * How long an edit waits for another connection's write lock, in milliseconds: short, because the
 * wait blocks the plugin.
 */
const EDIT_BUSY_TIMEOUT_MS: number = 250;

/**
 * What an edit says when another connection holds the database's write lock.
 */
const BUSY_MESSAGE: string =
  'The database is busy: another connection is writing to it. Nothing was saved; try again in a moment.';

/**
 * How SQLite writes an edit's names and placeholders: double-quoted identifiers, and numbered `?NNN`
 * parameters, which bind in order and read in a preview as which value goes where.
 */
export const SQLITE_DIALECT: EditDialect = {
  quote: quoteIdentifier,
  placeholder: (index: number): string => `?${index}`,
};

/**
 * Converts an edit's value into what `node:sqlite` binds: SQLite has no boolean, so a boolean binds as
 * 1 or 0, as SQLite stores one; a big integer binds as one, never rounded through a number; and a date
 * or time binds as the text it was read as.
 * @param value The value.
 * @returns Returns the value to bind.
 */
export function sqliteBinding(value: EditValue): SQLInputValue {
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (value === null || typeof value === 'number' || typeof value === 'string') {
    return value;
  }
  return value.type === 'bigint' ? BigInt(value.value) : value.value;
}

/**
 * Gets the condition that leaves SQLite's own `sqlite_` objects out of a listing.
 * @param system Whether they are wanted after all.
 * @returns Returns the condition, to follow a `where`.
 */
function userObjects(system: boolean): string {
  return system ? '' : ` and name not like 'sqlite\\_%' escape '\\'`;
}

/**
 * One open SQLite database.
 */
class SqliteSession implements EngineSession {
  /**
   * Gets the SQLite library version.
   */
  public readonly serverVersion: string;

  /**
   * Opens the session over an open database.
   * @param database The connection the tree and the scripts are read through, in the plugin.
   * @param runner The process queries run in, over a connection of its own.
   */
  public constructor(
    private readonly database: DatabaseSync,
    private readonly runner: SqliteRunner,
  ) {
    const row: Record<string, SQLOutputValue> | undefined = database
      .prepare('select sqlite_version() as version')
      .get();
    this.serverVersion = `SQLite ${text(row?.['version'] ?? '')}`;
  }

  /**
   * Lists a node's children: the schemas (main, temp and any attached), their object folders, the
   * objects in each, and a table's columns, indexes and foreign keys.
   * @param path The node's path, or null for the top of the tree.
   * @param options How Studio wants the tree described.
   * @returns Returns a promise resolving the children.
   */
  public expand(path: string | null, options?: TreeOptions): Promise<readonly DatabaseNode[]> {
    try {
      return Promise.resolve(
        this.children(path === null ? [] : decodePath(path), options?.systemObjects === true),
      );
    } catch (error: unknown) {
      return Promise.reject(new Error(describeError(error)));
    }
  }

  /**
   * Builds a node's children from the segments of its path.
   * @param segments The decoded path.
   * @param system Whether to list SQLite's own `sqlite_` tables.
   * @returns Returns the children.
   */
  private children(segments: readonly string[], system: boolean): readonly DatabaseNode[] {
    const [schema, folder, name, part] = segments;
    if (schema === undefined) {
      return this.all('pragma database_list').map(
        (row: readonly DatabaseValue[]): DatabaseNode => ({
          path: encodePath(text(row[1])),
          label: text(row[1]),
          detail: text(row[1]) === 'main' ? undefined : text(row[2] ?? ''),
          icon: 'database',
          leaf: false,
          properties: [
            { name: 'Schema', value: text(row[1]) },
            { name: 'File', value: text(row[2] ?? '') || '(in memory)' },
          ],
        }),
      );
    }
    if (folder === undefined) {
      return OBJECT_FOLDERS.map(
        (entry: { readonly type: string; readonly label: string }): DatabaseNode => {
          const count: number = Number(
            this.all(
              `select count(*) from ${quoteIdentifier(schema)}.sqlite_schema where type = ?${userObjects(system)}`,
              entry.type,
            )[0]?.[0] ?? 0,
          );
          return {
            path: encodePath(schema, entry.type),
            label: entry.label,
            detail: text(count),
            icon: 'folder',
            leaf: count === 0,
          };
        },
      );
    }
    if (name === undefined) {
      return this.objects(schema, folder, system);
    }
    if (part === undefined) {
      return this.tableParts(schema, name);
    }
    return this.partChildren(schema, name, part);
  }

  /**
   * Lists the objects of one kind in a schema.
   * @param schema The schema.
   * @param type The `sqlite_schema` type.
   * @returns Returns the object nodes.
   */
  private objects(schema: string, type: string, system: boolean): readonly DatabaseNode[] {
    return this.all(
      `select name, tbl_name from ${quoteIdentifier(schema)}.sqlite_schema where type = ?${userObjects(system)} order by name`,
      type,
    ).map((row: readonly DatabaseValue[]): DatabaseNode => {
      const name: string = text(row[0]);
      const relation: boolean = type === 'table' || type === 'view';
      return {
        path: encodePath(schema, type, name),
        label: name,
        detail: relation ? undefined : text(row[1]),
        icon:
          type === 'table'
            ? 'table'
            : type === 'view'
              ? 'view'
              : type === 'index'
                ? 'index'
                : 'trigger',
        leaf: !relation,
        actions: relation ? RELATION_ACTIONS : [{ id: 'script-create', label: 'Script as CREATE' }],
        properties: [
          { name: 'Name', value: name },
          { name: 'Type', value: type },
          { name: 'Schema', value: schema },
          ...(relation ? [] : [{ name: 'Table', value: text(row[1]) }]),
        ],
      };
    });
  }

  /**
   * Lists the folders under a table or view: its columns, and a table's indexes and foreign keys.
   * @param schema The schema.
   * @param name The table or view.
   * @returns Returns the folder nodes.
   */
  private tableParts(schema: string, name: string): readonly DatabaseNode[] {
    const type: string = text(
      this.all(
        `select type from ${quoteIdentifier(schema)}.sqlite_schema where name = ?`,
        name,
      )[0]?.[0] ?? 'table',
    );
    const parts: DatabaseNode[] = [
      {
        path: encodePath(schema, type, name, 'columns'),
        label: 'Columns',
        icon: 'folder',
        leaf: false,
      },
    ];
    if (type === 'table') {
      parts.push(
        {
          path: encodePath(schema, type, name, 'indexes'),
          label: 'Indexes',
          icon: 'folder',
          leaf: false,
        },
        {
          path: encodePath(schema, type, name, 'keys'),
          label: 'Foreign Keys',
          icon: 'folder',
          leaf: false,
        },
      );
    }
    return parts;
  }

  /**
   * Lists a table's columns, indexes or foreign keys.
   * @param schema The schema.
   * @param name The table.
   * @param part Which list.
   * @returns Returns the nodes.
   */
  private partChildren(schema: string, name: string, part: string): readonly DatabaseNode[] {
    const leafPath: (label: string) => string = (label: string): string =>
      encodePath(schema, 'part', name, part, label);
    if (part === 'columns') {
      return this.all(`pragma ${quoteIdentifier(schema)}.table_info(${quoteIdentifier(name)})`).map(
        (row: readonly DatabaseValue[]): DatabaseNode => {
          const column: string = text(row[1]);
          const type: string = text(row[2] ?? '') || 'ANY';
          const primary: boolean = Number(row[5]) > 0;
          const notNull: boolean = Number(row[3]) === 1;
          return {
            path: leafPath(column),
            label: column,
            detail: `${type}${primary ? ', PK' : ''}${notNull ? ', not null' : ''}`,
            icon: primary ? 'key' : 'column',
            leaf: true,
            properties: [
              { name: 'Column', value: column },
              { name: 'Type', value: type },
              { name: 'Primary key', value: primary ? 'Yes' : 'No' },
              { name: 'Nullable', value: notNull ? 'No' : 'Yes' },
              { name: 'Default', value: row[4] === null ? '(none)' : text(row[4]) },
            ],
          };
        },
      );
    }
    if (part === 'indexes') {
      return this.all(`pragma ${quoteIdentifier(schema)}.index_list(${quoteIdentifier(name)})`).map(
        (row: readonly DatabaseValue[]): DatabaseNode => ({
          path: leafPath(text(row[1])),
          label: text(row[1]),
          detail: Number(row[2]) === 1 ? 'unique' : undefined,
          icon: 'index',
          leaf: true,
        }),
      );
    }
    return this.all(
      `pragma ${quoteIdentifier(schema)}.foreign_key_list(${quoteIdentifier(name)})`,
    ).map((row: readonly DatabaseValue[]): DatabaseNode => ({
      path: leafPath(`${text(row[0])}-${text(row[1])}`),
      label: `${text(row[3])} → ${text(row[2])}.${text(row[4] ?? '')}`,
      icon: 'key',
      leaf: true,
    }));
  }

  /**
   * Runs a script in the session's runner, statement by statement, stopping at the first error.
   * The plugin stays free meanwhile, so the tree can still be browsed and the run can be
   * cancelled.
   * @param request The execution.
   * @returns Returns a promise resolving what it produced.
   */
  public execute(request: ExecuteRequest): Promise<EngineExecution> {
    return this.runner.run(request);
  }

  /**
   * Cancels a running execution by killing the runner it is in. SQLite cannot interrupt a
   * statement from outside it, so this is the one way to stop one; the next run starts a fresh
   * runner, which means a temporary table made on the old one is gone.
   * @param id The execution's id.
   */
  public cancel(id: string): void {
    this.runner.cancel(id);
  }

  /**
   * Commits or rolls back the transaction a manual run left open on the runner's connection.
   * @param action What to do with it.
   * @returns Returns a promise resolving what it came to.
   */
  public transaction(action: TransactionAction): Promise<TransactionOutcome> {
    return this.runner.transaction(action);
  }

  /**
   * Says how SQLite would run each statement, with `EXPLAIN QUERY PLAN` on the plugin's own
   * connection: it plans a statement without running it, writes included, so it needs no runner and
   * leaves nothing to undo. SQLite reports no actual rows or times, so there is nothing to analyze,
   * and a temporary table a query made in the runner is not there to plan against.
   * @param sql The text, one statement or several.
   * @returns Returns a promise resolving the plans, up to the first statement that cannot be planned.
   */
  public explain(sql: string): Promise<ExplainOutcome> {
    const plans: QueryPlan[] = [];
    for (const statement of splitStatements(sql)) {
      try {
        const rows: readonly SqlitePlanRow[] = this.all(`explain query plan ${statement.text}`).map(
          (row: readonly DatabaseValue[]): SqlitePlanRow => ({
            id: Number(row[0]),
            parent: Number(row[1]),
            detail: text(row[3] ?? ''),
          }),
        );
        plans.push({
          statement: statement.text,
          line: statement.line,
          root: sqlitePlanTree(rows),
          raw: JSON.stringify(rows, null, 2),
        });
      } catch (error: unknown) {
        return Promise.resolve({ plans, failed: true, message: describeError(error) });
      }
    }
    return Promise.resolve({ plans, failed: false });
  }

  /**
   * Answers the UPDATEs an edit would run, or runs them in one transaction on the plugin's own
   * connection. An edit is a handful of single-row updates by primary key, quick enough not to need the
   * runner; and the runner's connection may hold a transaction the user left open, which an edit must
   * not commit. A write lock that transaction holds makes the edit wait (the busy timeout), then fail
   * and roll back.
   * @param request The edit.
   * @returns Returns a promise resolving what it came to.
   */
  public async edit(request: EditRequest): Promise<EditOutcome> {
    const statements: readonly EditStatement[] = updateStatements(
      SQLITE_DIALECT,
      request.table,
      request.updates,
    );
    if (!request.apply) {
      return { statements, applied: false, failed: false };
    }
    // Why: node:sqlite is synchronous, so a wait for another connection's write lock stops the whole
    // plugin answering. The edit waits only briefly, taking the write lock up front, and says the
    // database is busy rather than holding everything up for the tree's longer timeout.
    this.database.exec(`pragma busy_timeout = ${EDIT_BUSY_TIMEOUT_MS}`);
    let outcome: EditOutcome;
    try {
      outcome = await this.applyEdit(statements);
    } finally {
      this.database.exec(`pragma busy_timeout = ${TREE_BUSY_TIMEOUT_MS}`);
    }
    return outcome.failed && /database is (locked|busy)/i.test(outcome.message ?? '')
      ? { ...outcome, message: BUSY_MESSAGE }
      : outcome;
  }

  /**
   * Runs an edit's statements in one transaction on the plugin's own connection.
   * @param statements The statements.
   * @returns Returns a promise resolving what the edit came to.
   */
  private applyEdit(statements: readonly EditStatement[]): Promise<EditOutcome> {
    return applyStatements(statements, {
      begin: (): Promise<void> => this.exec('begin immediate'),
      run: (statement: EditStatement): Promise<number> => {
        const result: { changes: number | bigint } = this.database
          .prepare(statement.text)
          .run(
            ...statement.parameters.map((parameter: EditParameter): SQLInputValue =>
              sqliteBinding(parameter.value),
            ),
          );
        return Promise.resolve(Number(result.changes));
      },
      commit: (): Promise<void> => this.exec('commit'),
      rollback: (): Promise<void> =>
        this.database.isTransaction ? this.exec('rollback') : Promise.resolve(),
    });
  }

  /**
   * Runs a statement on the plugin's own connection, as a promise, so a synchronous throw becomes a
   * rejection.
   * @param sql The statement.
   * @returns Returns a promise resolving once it has run.
   */
  private exec(sql: string): Promise<void> {
    try {
      this.database.exec(sql);
      return Promise.resolve();
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Builds the script a table, view, index or trigger action asks for.
   * @param path The node's path.
   * @param action The action.
   * @returns Returns a promise resolving the script.
   */
  public action(path: string, action: string): Promise<NodeActionOutcome> {
    const [schema, , name] = decodePath(path);
    if (schema === undefined || name === undefined) {
      return Promise.resolve({ kind: 'failure', message: 'Nothing to act on.' });
    }
    const qualified: string = `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
    try {
      switch (action) {
        case 'select-top':
          return Promise.resolve({
            kind: 'script',
            reads: true,
            title: name,
            text: `SELECT *\nFROM ${schema === 'main' ? quoteIdentifier(name) : qualified}\nLIMIT 1000;\n`,
          });
        case 'script-create': {
          const sql: DatabaseValue =
            this.all(
              `select sql from ${quoteIdentifier(schema)}.sqlite_schema where name = ?`,
              name,
            )[0]?.[0] ?? null;
          return Promise.resolve({
            kind: 'script',
            title: `${name} (CREATE)`,
            text: `${text(sql ?? '')};\n`,
          });
        }
        case 'script-insert': {
          const columns: readonly string[] = this.all(
            `pragma ${quoteIdentifier(schema)}.table_info(${quoteIdentifier(name)})`,
          ).map((row: readonly DatabaseValue[]): string => quoteIdentifier(text(row[1])));
          return Promise.resolve({
            kind: 'script',
            title: `${name} (INSERT)`,
            text: `INSERT INTO ${quoteIdentifier(name)} (${columns.join(', ')})\nVALUES (${columns.map((): string => '?').join(', ')});\n`,
          });
        }
        default:
          return Promise.resolve({ kind: 'failure', message: `Unknown action '${action}'.` });
      }
    } catch (error: unknown) {
      return Promise.resolve({ kind: 'failure', message: describeError(error) });
    }
  }

  /**
   * Closes the database.
   */
  public close(): Promise<void> {
    this.runner.close();
    this.database.close();
    return Promise.resolve();
  }

  /**
   * Lists names to complete with: the schemas, and the tables and views of `main` and `temp` (which a
   * query names unqualified) and the SQL functions; or a table's columns.
   * @param scope Which names.
   * @returns Returns a promise resolving the names.
   */
  public names(scope: NamesScope): Promise<readonly CompletionName[]> {
    // node:sqlite is synchronous; a schema that does not exist throws, and that is answered as a
    // rejection, which completes with nothing.
    try {
      return Promise.resolve(this.namesNow(scope));
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Reads the names {@link names} answers with.
   * @param scope Which names.
   * @returns Returns the names.
   */
  private namesNow(scope: NamesScope): readonly CompletionName[] {
    if (scope.kind === 'members') {
      const parts: readonly string[] = splitQualifiedName(scope.of);
      const name: string = parts[parts.length - 1] ?? '';
      const schema: string = parts.length > 1 ? parts[parts.length - 2] : 'main';
      return this.all(`pragma ${quoteIdentifier(schema)}.table_info(${quoteIdentifier(name)})`).map(
        (row: readonly DatabaseValue[]): CompletionName => ({
          name: text(row[1]),
          kind: 'column',
          detail: text(row[2] ?? '') || 'ANY',
        }),
      );
    }
    const schemas: readonly string[] = this.all('pragma database_list').map(
      (row: readonly DatabaseValue[]): string => text(row[1]),
    );
    const objects: CompletionName[] = schemas.map((schema: string): CompletionName => ({
      name: schema,
      kind: 'schema',
    }));
    for (const schema of ['main', 'temp'].filter((candidate: string) =>
      schemas.includes(candidate),
    )) {
      for (const row of this.all(
        `select name, type from ${quoteIdentifier(schema)}.sqlite_schema where type in ('table', 'view') and name not like 'sqlite_%' order by name`,
      )) {
        objects.push({
          name: text(row[0]),
          kind: text(row[1]) === 'view' ? 'view' : 'table',
          detail: schema,
        });
      }
    }
    const functions: Set<string> = new Set<string>(
      this.all('select name from pragma_function_list where builtin = 1').map(
        (row: readonly DatabaseValue[]): string => text(row[0]),
      ),
    );
    for (const name of [...functions].sort()) {
      objects.push({ name, kind: 'function' });
    }
    return objects;
  }

  /**
   * Runs a metadata query and returns its rows as arrays of typed cells.
   * @param sql The query.
   * @param parameters Its parameters.
   * @returns Returns the rows.
   */
  private all(sql: string, ...parameters: string[]): readonly (readonly DatabaseValue[])[] {
    const prepared: StatementSync = this.database.prepare(sql);
    prepared.setReturnArrays(true);
    return (prepared.all(...parameters) as unknown as readonly (readonly SQLOutputValue[])[]).map(
      (row: readonly SQLOutputValue[]): readonly DatabaseValue[] => row.map(toValue),
    );
  }
}
