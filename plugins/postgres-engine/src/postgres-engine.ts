import pg from 'pg';
import {
  CompletionName,
  ConnectionValues,
  ConnectOptions,
  DatabaseEngineInfo,
  DatabaseNode,
  DatabaseNodeAction,
  DatabaseValue,
  EditOutcome,
  EditParameter,
  EditRequest,
  EditStatement,
  ExecuteRequest,
  ExplainOutcome,
  NamesScope,
  NodeActionOutcome,
  QueryMessage,
  QueryPlan,
  ResultColumn,
  ResultColumnKey,
  ResultColumnKeyKind,
  ResultEditable,
  TransactionAction,
  TransactionOutcome,
  TreeOptions,
} from '../../protocol/database/protocol';
import { applyStatements, updateStatements } from '../../protocol/database/edits';
import { countNewlines, splitStatements } from '../../protocol/database/statements';
import {
  bigintValue,
  bytesValue,
  DatabaseEngine,
  decodePath,
  describeError,
  encodePath,
  EngineExecution,
  EngineResultSet,
  EngineSession,
  maxResultRows,
  quoteIdentifier,
  text,
} from '../../protocol/database/engine';
import {
  EDITABLE_TABLE_SQL,
  editableFromCatalogue,
  POSTGRES_DIALECT,
  postgresBinding,
  relationReads,
  singleTable,
} from './postgres-edits';
import { postgresPlanTree } from './postgres-plan';

/**
 * The type oids whose text is kept as written rather than parsed into a JavaScript `Date`, which would
 * drop microseconds and rewrite the time zone: date, time, timetz, timestamp, timestamptz, interval.
 */
const TEMPORAL_OIDS: ReadonlySet<number> = new Set<number>([1082, 1083, 1266, 1114, 1184, 1186]);

/**
 * The type oid of `int8`, which `pg` hands back as a string so no digit is lost.
 */
const INT8_OID: number = 20;

/**
 * Bounds how long an explanation waits for a lock: long enough for an ordinary wait, short enough
 * that a lock the user's own open transaction holds ends in an error rather than a Plan tab that
 * never fills.
 */
const EXPLAIN_LOCK_TIMEOUT: string = "set lock_timeout = '30s'";

/**
 * Bounds how long an edit waits for a row another transaction has locked: an edit is a few single-row
 * updates, so a long wait means a transaction holding the row, and the edit fails and rolls back
 * rather than leaving Apply spinning.
 */
const EDIT_LOCK_TIMEOUT: string = "set lock_timeout = '10s'";

/**
 * How a probe client is set up: read-only, and quick to give up on a lock or a slow plan, so working out
 * whether a result can be edited never holds a run up.
 */
const PROBE_SETTINGS: string =
  "set default_transaction_read_only = on; set lock_timeout = '1s'; set statement_timeout = '2s'";

/**
 * The longest a run waits to learn whether a result can be edited, in milliseconds: a little more than
 * the probe's own statement timeout, for a probe whose connection itself is stuck.
 */
const PROBE_WAIT_MS: number = 2_500;

/**
 * A query sent with the extended query protocol, which carries exactly one statement. `pg` honours
 * `queryMode` though its types do not name it.
 */
interface ExtendedQueryConfig extends pg.QueryArrayConfig {
  readonly queryMode: 'extended';
}

/**
 * The type oid of `text[]`, whose parser reads an array's items as the server wrote them.
 */
const TEXT_ARRAY_OID: number = 1009;

/**
 * The element type of each array type whose items need the same care as a single value: `int8[]`,
 * and the date and time arrays, which are read as text so no microsecond or zone is lost.
 */
const ARRAY_ELEMENT_OIDS: ReadonlyMap<number, number> = new Map<number, number>([
  [1016, INT8_OID],
  [1182, 1082],
  [1183, 1083],
  [1270, 1266],
  [1115, 1114],
  [1185, 1184],
  [1187, 1186],
]);

/**
 * The parts of a server notice (`RAISE NOTICE`, a warning) the Messages tab shows.
 */
interface NoticeLike {
  readonly severity?: string;
  readonly message?: string;
}

/**
 * The actions a table offers.
 */
const TABLE_ACTIONS: readonly DatabaseNodeAction[] = [
  { id: 'select-top', label: 'Select Top 1000 Rows' },
  { id: 'script-create', label: 'Script as CREATE' },
  { id: 'script-select', label: 'Script as SELECT' },
];

/**
 * The actions a view offers.
 */
const VIEW_ACTIONS: readonly DatabaseNodeAction[] = [
  { id: 'select-top', label: 'Select Top 1000 Rows' },
  { id: 'script-create', label: 'Script as CREATE' },
];

/**
 * The folders under a schema, with the `pg_class.relkind` values (or `function`) each lists.
 */
const SCHEMA_FOLDERS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'tables', label: 'Tables' },
  { id: 'views', label: 'Views' },
  { id: 'functions', label: 'Functions' },
  { id: 'sequences', label: 'Sequences' },
];

/**
 * The connection settings shared by every client a session opens.
 */
interface PostgresSettings {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly ssl: false | { readonly rejectUnauthorized: boolean };
  readonly database: string;

  /**
   * Gets whether to fall back to a plain connection when the server has no encryption to offer.
   */
  readonly preferEncryption: boolean;

  /**
   * Gets whether the session's transactions are read-only.
   */
  readonly readOnly: boolean;

  /**
   * Gets how long to wait for the server, in milliseconds.
   */
  readonly connectTimeoutMs: number;
}

/**
 * How long a connection waits for the server when Studio does not say.
 */
const DEFAULT_CONNECT_TIMEOUT_MS: number = 10_000;

/**
 * PostgreSQL through `pg`, the pure-JavaScript client, so the engine needs no native build per
 * platform.
 */
export class PostgresEngine implements DatabaseEngine {
  /**
   * Gets what the engine says about itself.
   */
  public readonly info: DatabaseEngineInfo = {
    id: 'postgres',
    displayName: 'PostgreSQL',
    language: 'pgsql',
    queryExtension: 'sql',
    capabilities: [
      'cancel',
      'multipleDatabases',
      'script',
      'completion',
      'transactions',
      'explain',
      'edit',
    ],
    connectionFields: [
      {
        id: 'host',
        label: 'Host',
        kind: 'text',
        required: true,
        defaultValue: 'localhost',
        section: 'server',
      },
      {
        id: 'port',
        label: 'Port',
        kind: 'number',
        required: true,
        defaultValue: '5432',
        section: 'server',
        inline: true,
      },
      {
        id: 'user',
        label: 'User',
        kind: 'text',
        required: true,
        defaultValue: 'postgres',
        section: 'authentication',
      },
      {
        id: 'password',
        label: 'Password',
        kind: 'password',
        secret: true,
        section: 'authentication',
      },
      {
        id: 'database',
        label: 'Database',
        kind: 'text',
        required: true,
        defaultValue: 'postgres',
        section: 'database',
      },
      {
        // Saved as `ssl`, PostgreSQL's own word; labelled for what it does.
        id: 'ssl',
        label: 'Encryption',
        kind: 'choice',
        defaultValue: 'prefer',
        section: 'security',
        options: [
          { value: 'disable', label: 'Disabled' },
          { value: 'prefer', label: 'Prefer' },
          { value: 'require', label: 'Required' },
          { value: 'no-verify', label: 'Required, without verifying the certificate' },
        ],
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
   * Opens a connection to the named database.
   * @param values The connection's field values.
   * @param options How Studio wants it opened.
   * @returns Returns a promise resolving the session.
   */
  public async connect(values: ConnectionValues, options?: ConnectOptions): Promise<EngineSession> {
    // Prefer asks what libpq's `sslmode=prefer` asks: encryption when the server has it, without
    // verifying the certificate, and a plain connection when it has not.
    const mode: string = values['ssl'] ?? 'prefer';
    const settings: PostgresSettings = {
      host: (values['host'] ?? 'localhost').trim() || 'localhost',
      port: Number(values['port'] ?? '5432') || 5432,
      user: (values['user'] ?? '').trim(),
      password: values['password'] ?? '',
      database: (values['database'] ?? 'postgres').trim() || 'postgres',
      ssl:
        mode === 'require'
          ? { rejectUnauthorized: true }
          : mode === 'no-verify' || mode === 'prefer'
            ? { rejectUnauthorized: false }
            : false,
      preferEncryption: mode === 'prefer',
      readOnly: values['readOnly'] === 'true',
      connectTimeoutMs: options?.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
    };
    const session: PostgresSession = new PostgresSession(settings);
    await session.open();
    return session;
  }
}

/**
 * One connection to a PostgreSQL server. A PostgreSQL connection is bound to one database, so the
 * session opens a client per database the user reaches into — lazily, on first expand or query.
 */
class PostgresSession implements EngineSession {
  /**
   * Gets the server's version, read on open.
   */
  public serverVersion: string = 'PostgreSQL';

  /**
   * Holds the open clients, keyed by database.
   */
  private readonly clients: Map<string, Promise<pg.Client>> = new Map<string, Promise<pg.Client>>();

  /**
   * Holds the client each running execution is using, so a cancel can find its backend.
   */
  private readonly running: Map<string, { client: pg.Client; database: string }> = new Map<
    string,
    { client: pg.Client; database: string }
  >();

  /**
   * Holds the executions a cancel has been asked for.
   */
  private readonly cancelled: Set<string> = new Set<string>();

  /**
   * Holds the type names by oid, read once per session for the grid's column types.
   */
  private typeNames: Map<number, string> | null = null;

  /**
   * Holds the clients with a manual transaction open, keyed by database. Each is a client of its own,
   * so a statement that aborts the transaction does not take the tree's reads down with it.
   */
  private readonly transactions: Map<string, pg.Client> = new Map<string, pg.Client>();

  /**
   * Holds the clients that work out whether a result can be edited, keyed by database: a read-only
   * client of their own, never the one the user's statements run on. Planning a statement can fail
   * (`EXPLAIN FETCH` is a syntax error), and a failure on a client inside a transaction would abort
   * that transaction, so the user's own work must never be where the probe runs.
   */
  private readonly probes: Map<string, Promise<pg.Client>> = new Map<string, Promise<pg.Client>>();

  /**
   * Holds how clients are encrypted, which Prefer settles when the first one connects.
   */
  private ssl: PostgresSettings['ssl'];

  /**
   * Creates the session.
   * @param settings The connection settings.
   */
  public constructor(private readonly settings: PostgresSettings) {
    this.ssl = settings.ssl;
  }

  /**
   * Opens the client for the connection's own database and reads the server version.
   */
  public async open(): Promise<void> {
    try {
      const client: pg.Client = await this.client(this.settings.database);
      const result: pg.QueryArrayResult = await client.query({
        text: 'show server_version',
        rowMode: 'array',
      });
      this.serverVersion = `PostgreSQL ${text(result.rows[0]?.[0])}`;
    } catch (error: unknown) {
      if (
        this.settings.preferEncryption &&
        this.ssl !== false &&
        /does not support SSL/i.test(describeError(error))
      ) {
        this.ssl = false;
        return this.open();
      }
      // A session that fails to open is never handed out, so nothing else would close its client.
      await this.close().catch((): void => undefined);
      throw error;
    }
  }

  /**
   * Gets the client for a database, opening it on first use.
   * @param database The database.
   * @returns Returns a promise resolving the client.
   */
  private client(database: string): Promise<pg.Client> {
    const existing: Promise<pg.Client> | undefined = this.clients.get(database);
    if (existing !== undefined) {
      return existing;
    }
    const opening: Promise<pg.Client> = this.newClient(database).catch((error: unknown): never => {
      this.clients.delete(database);
      throw error;
    });
    this.clients.set(database, opening);
    return opening;
  }

  /**
   * Opens a fresh client to a database.
   * @param database The database.
   * @returns Returns a promise resolving the connected client.
   */
  private async newClient(database: string): Promise<pg.Client> {
    const client: pg.Client = new pg.Client({
      host: this.settings.host,
      port: this.settings.port,
      user: this.settings.user,
      password: this.settings.password,
      database,
      ssl: this.ssl === false ? false : { ...this.ssl },
      connectionTimeoutMillis: this.settings.connectTimeoutMs,
      ...(this.settings.readOnly ? { options: '-c default_transaction_read_only=on' } : {}),
      types: {
        getTypeParser: ((oid: number, format?: string): unknown =>
          TEMPORAL_OIDS.has(oid)
            ? (raw: string): string => raw
            : TEMPORAL_OIDS.has(ARRAY_ELEMENT_OIDS.get(oid) ?? 0)
              ? pg.types.getTypeParser(TEXT_ARRAY_OID, 'text')
              : pg.types.getTypeParser(oid, format as 'text')) as never,
      },
    });
    client.on('error', (): void => {
      // A dropped connection is reported by the next query that uses it; the session forgets it so
      // that query opens a fresh one — but only if it is the one remembered, since a cancel's
      // short-lived client is opened the same way and its failure says nothing about the other.
      if (this.transactions.get(database) === client) {
        this.transactions.delete(database);
      }
      const remembered: Promise<pg.Client> | undefined = this.clients.get(database);
      void remembered?.then(
        (current: pg.Client): void => {
          if (current === client && this.clients.get(database) === remembered) {
            this.clients.delete(database);
          }
        },
        (): void => undefined,
      );
    });
    await client.connect();
    return client;
  }

  /**
   * Lists a node's children.
   * @param path The node's path, or null for the top of the tree.
   * @param options How Studio wants the tree described.
   * @returns Returns a promise resolving the children.
   */
  public async expand(
    path: string | null,
    options?: TreeOptions,
  ): Promise<readonly DatabaseNode[]> {
    const segments: readonly string[] = path === null ? [] : decodePath(path);
    const [, database, , schema, kind, name, part] = segments;
    if (database === undefined) {
      return this.databases();
    }
    if (schema === undefined) {
      return this.schemas(database, options?.systemObjects === true);
    }
    if (kind === undefined) {
      return this.schemaFolders(database, schema);
    }
    if (name === undefined) {
      return this.objects(database, schema, kind);
    }
    if (part === undefined) {
      return [
        {
          path: encodePath('db', database, 'schema', schema, kind, name, 'columns'),
          label: 'Columns',
          icon: 'folder',
          leaf: false,
        },
        ...(kind === 'tables'
          ? [
              {
                path: encodePath('db', database, 'schema', schema, kind, name, 'indexes'),
                label: 'Indexes',
                icon: 'folder' as const,
                leaf: false,
              },
              {
                path: encodePath('db', database, 'schema', schema, kind, name, 'constraints'),
                label: 'Constraints',
                icon: 'folder' as const,
                leaf: false,
              },
            ]
          : []),
      ];
    }
    return this.parts(database, schema, name, part);
  }

  /**
   * Lists the databases on the server.
   * @returns Returns the database nodes.
   */
  private async databases(): Promise<readonly DatabaseNode[]> {
    const rows: readonly unknown[][] = await this.rows(
      this.settings.database,
      `select datname, pg_size_pretty(pg_database_size(datname)), pg_get_userbyid(datdba)
         from pg_database where not datistemplate and datallowconn order by datname`,
    );
    return rows.map((row: unknown[]): DatabaseNode => ({
      path: encodePath('db', text(row[0])),
      label: text(row[0]),
      detail: text(row[1]),
      icon: 'database',
      leaf: false,
      database: text(row[0]),
      properties: [
        { name: 'Database', value: text(row[0]) },
        { name: 'Size', value: text(row[1]) },
        { name: 'Owner', value: text(row[2]) },
      ],
    }));
  }

  /**
   * Lists a database's schemas: its users', and with them the system's when asked.
   * @param database The database.
   * @param system Whether to list the system schemas too.
   * @returns Returns the schema nodes.
   */
  private async schemas(database: string, system: boolean): Promise<readonly DatabaseNode[]> {
    const rows: readonly unknown[][] = await this.rows(
      database,
      `select nspname, pg_get_userbyid(nspowner) from pg_namespace
        ${system ? '' : `where nspname not like 'pg\\_%' and nspname <> 'information_schema'`}
        order by nspname`,
    );
    return rows.map((row: unknown[]): DatabaseNode => ({
      path: encodePath('db', database, 'schema', text(row[0])),
      label: text(row[0]),
      icon: 'schema',
      leaf: false,
      database,
      properties: [
        { name: 'Schema', value: text(row[0]) },
        { name: 'Owner', value: text(row[1]) },
      ],
    }));
  }

  /**
   * Lists the object folders of a schema, with their counts.
   * @param database The database.
   * @param schema The schema.
   * @returns Returns the folder nodes.
   */
  private async schemaFolders(database: string, schema: string): Promise<readonly DatabaseNode[]> {
    const rows: readonly unknown[][] = await this.rows(
      database,
      `select
         (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind in ('r', 'p')),
         (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind in ('v', 'm')),
         (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1),
         (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind = 'S')`,
      [schema],
    );
    const counts: unknown[] = rows[0] ?? [];
    return SCHEMA_FOLDERS.map(
      (folder: { readonly id: string; readonly label: string }, index: number): DatabaseNode => ({
        path: encodePath('db', database, 'schema', schema, folder.id),
        label: folder.label,
        detail: text(counts[index] ?? 0),
        icon: 'folder',
        leaf: Number(counts[index] ?? 0) === 0,
        database,
      }),
    );
  }

  /**
   * Lists the objects in one folder of a schema.
   * @param database The database.
   * @param schema The schema.
   * @param kind The folder.
   * @returns Returns the object nodes.
   */
  private async objects(
    database: string,
    schema: string,
    kind: string,
  ): Promise<readonly DatabaseNode[]> {
    if (kind === 'functions') {
      const rows: readonly unknown[][] = await this.rows(
        database,
        `select p.proname, pg_get_function_identity_arguments(p.oid), p.oid::text,
                pg_get_function_result(p.oid), l.lanname
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           join pg_language l on l.oid = p.prolang
          where n.nspname = $1 order by 1, 2`,
        [schema],
      );
      return rows.map((row: unknown[]): DatabaseNode => ({
        path: encodePath('db', database, 'schema', schema, kind, text(row[2])),
        label: `${text(row[0])}(${text(row[1])})`,
        detail: text(row[3] ?? ''),
        icon: 'function',
        leaf: true,
        database,
        actions: [{ id: 'script-create', label: 'Script as CREATE' }],
        properties: [
          { name: 'Function', value: text(row[0]) },
          { name: 'Arguments', value: text(row[1]) || '(none)' },
          { name: 'Returns', value: text(row[3] ?? '') },
          { name: 'Language', value: text(row[4]) },
        ],
      }));
    }
    const relkinds: string = kind === 'tables' ? `'r', 'p'` : kind === 'views' ? `'v', 'm'` : `'S'`;
    const rows: readonly unknown[][] = await this.rows(
      database,
      `select c.relname, c.reltuples::bigint, pg_size_pretty(pg_total_relation_size(c.oid)),
              pg_get_userbyid(c.relowner), c.relkind, coalesce(obj_description(c.oid, 'pg_class'), '')
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1 and c.relkind in (${relkinds}) order by 1`,
      [schema],
    );
    return rows.map((row: unknown[]): DatabaseNode => {
      const name: string = text(row[0]);
      const estimate: number = Number(row[1]);
      return {
        path: encodePath('db', database, 'schema', schema, kind, name),
        label: name,
        icon: kind === 'tables' ? 'table' : kind === 'views' ? 'view' : 'sequence',
        leaf: kind === 'sequences',
        database,
        actions: kind === 'tables' ? TABLE_ACTIONS : kind === 'views' ? VIEW_ACTIONS : [],
        properties: [
          { name: 'Name', value: name },
          { name: 'Schema', value: schema },
          { name: 'Owner', value: text(row[3]) },
          ...(kind === 'sequences'
            ? []
            : [
                {
                  name: 'Rows (estimate)',
                  value: estimate < 0 ? 'Not yet analysed' : estimate.toLocaleString(),
                },
                { name: 'Size', value: text(row[2]) },
              ]),
          ...(text(row[5]) === '' ? [] : [{ name: 'Comment', value: text(row[5]) }]),
        ],
      };
    });
  }

  /**
   * Lists a table's columns, indexes or constraints.
   * @param database The database.
   * @param schema The schema.
   * @param name The table or view.
   * @param part Which list.
   * @returns Returns the nodes.
   */
  private async parts(
    database: string,
    schema: string,
    name: string,
    part: string,
  ): Promise<readonly DatabaseNode[]> {
    const relation: string = `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
    const leaf: (label: string) => string = (label: string): string =>
      encodePath('db', database, 'schema', schema, 'part', name, part, label);
    if (part === 'columns') {
      const rows: readonly unknown[][] = await this.rows(
        database,
        `select a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                pg_get_expr(d.adbin, d.adrelid),
                exists (select 1 from pg_constraint k where k.conrelid = a.attrelid and k.contype = 'p' and a.attnum = any (k.conkey))
           from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
          where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`,
        [relation],
      );
      return rows.map((row: unknown[]): DatabaseNode => {
        const primary: boolean = row[4] === true;
        return {
          path: leaf(text(row[0])),
          label: text(row[0]),
          detail: `${text(row[1])}${primary ? ', PK' : ''}${row[2] === true ? ', not null' : ''}`,
          icon: primary ? 'key' : 'column',
          leaf: true,
          database,
          properties: [
            { name: 'Column', value: text(row[0]) },
            { name: 'Type', value: text(row[1]) },
            { name: 'Primary key', value: primary ? 'Yes' : 'No' },
            { name: 'Nullable', value: row[2] === true ? 'No' : 'Yes' },
            { name: 'Default', value: row[3] === null ? '(none)' : text(row[3]) },
          ],
        };
      });
    }
    if (part === 'indexes') {
      const rows: readonly unknown[][] = await this.rows(
        database,
        `select indexname, indexdef from pg_indexes where schemaname = $1 and tablename = $2 order by 1`,
        [schema, name],
      );
      return rows.map((row: unknown[]): DatabaseNode => ({
        path: leaf(text(row[0])),
        label: text(row[0]),
        icon: 'index',
        leaf: true,
        database,
        properties: [
          { name: 'Index', value: text(row[0]) },
          { name: 'Definition', value: text(row[1]) },
        ],
      }));
    }
    const rows: readonly unknown[][] = await this.rows(
      database,
      `select conname, contype, pg_get_constraintdef(oid) from pg_constraint where conrelid = $1::regclass order by 1`,
      [relation],
    );
    return rows.map((row: unknown[]): DatabaseNode => ({
      path: leaf(text(row[0])),
      label: text(row[0]),
      detail: constraintKind(text(row[1])),
      icon: row[1] === 'p' || row[1] === 'f' ? 'key' : 'constraint',
      leaf: true,
      database,
      properties: [
        { name: 'Constraint', value: text(row[0]) },
        { name: 'Kind', value: constraintKind(text(row[1])) },
        { name: 'Definition', value: text(row[2]) },
      ],
    }));
  }

  /**
   * Runs a script statement by statement against a database, stopping at the first error unless
   * asked to carry on.
   * @param request The execution.
   * @returns Returns a promise resolving what it produced.
   */
  public async execute(request: ExecuteRequest): Promise<EngineExecution> {
    const database: string = request.database ?? this.settings.database;
    const manual: boolean = request.options?.manualTransaction === true;
    const maxRows: number = maxResultRows(request);
    const resultSets: EngineResultSet[] = [];
    const messages: QueryMessage[] = [];
    let client: pg.Client;
    try {
      client = await (manual ? this.transactionClient(database) : this.client(database));
    } catch (error: unknown) {
      return {
        resultSets,
        messages: [{ severity: 'error', text: describeError(error) }],
        failed: true,
        cancelled: false,
      };
    }
    await this.applyTimeout(client, request.options?.timeoutMs);
    const onNotice: (notice: NoticeLike) => void = (notice: NoticeLike): void => {
      messages.push({
        severity: notice.severity === 'WARNING' ? 'warning' : 'info',
        text: `${notice.severity ?? 'NOTICE'}: ${notice.message ?? ''}`,
      });
    };
    client.on('notice', onNotice);
    this.running.set(request.id, { client, database });
    let failed: boolean = false;
    try {
      const names: Map<number, string> = await this.types(client);
      for (const statement of splitStatements(request.text, request.firstLine)) {
        if (this.cancelled.has(request.id)) {
          break;
        }
        try {
          const result: pg.QueryArrayResult = await client.query({
            text: statement.text,
            rowMode: 'array',
          });
          if (result.fields.length > 0) {
            const rows: (readonly DatabaseValue[])[] = result.rows
              .slice(0, maxRows)
              .map((row: unknown[]): readonly DatabaseValue[] =>
                row.map((value: unknown, index: number): DatabaseValue =>
                  toValue(value, result.fields[index]?.dataTypeID ?? 0),
                ),
              );
            const keys: ReadonlyMap<string, readonly ResultColumnKey[]> = await this.columnKeys(
              client,
              result.fields,
            );
            // A result read inside the user's own open transaction stays read-only: its rows may
            // not be committed, and an edit (on a client of its own) would wait on that
            // transaction's locks.
            const editable: ResultEditable | undefined =
              this.settings.readOnly || manual
                ? undefined
                : await this.editable(client, database, result.fields, statement.text);
            resultSets.push({
              columns: result.fields.map((field: pg.FieldDef): ResultColumn => {
                const own: readonly ResultColumnKey[] | undefined = keys.get(
                  `${field.tableID}:${field.columnID}`,
                );
                return {
                  name: field.name,
                  type: names.get(field.dataTypeID),
                  ...(own === undefined ? {} : { keys: own }),
                };
              }),
              rows,
              line: statement.line,
              ...(editable === undefined ? {} : { editable }),
            });
            messages.push({
              severity: result.rows.length > rows.length ? 'warning' : 'info',
              text:
                result.rows.length > rows.length
                  ? `${result.rows.length} rows returned; the first ${rows.length} are kept`
                  : `${result.rows.length} row${result.rows.length === 1 ? '' : 's'} returned`,
              line: statement.line,
            });
          } else {
            messages.push({
              severity: 'info',
              text: `${result.command ?? 'OK'}${result.rowCount === null ? '' : ` ${result.rowCount}`}`,
              line: statement.line,
            });
            // A script may end its own transaction, and then nothing is left to commit.
            if (manual && (result.command === 'COMMIT' || result.command === 'ROLLBACK')) {
              await this.endClient(database);
            }
          }
        } catch (error: unknown) {
          const position: number = Number((error as { position?: string }).position ?? 0);
          const line: number =
            position > 0
              ? statement.line + countNewlines(statement.text.slice(0, position - 1))
              : statement.line;
          // The server answers a cancel by failing the statement; that is the cancel landing, not an
          // error in the query, so it reads as SQLite's does.
          messages.push(
            this.cancelled.has(request.id)
              ? { severity: 'warning', text: 'The query was cancelled.', line: statement.line }
              : { severity: 'error', text: describeError(error), line },
          );
          failed = true;
          if (this.cancelled.has(request.id) || request.options?.continueOnError !== true) {
            break;
          }
        }
      }
    } finally {
      client.removeListener('notice', onNotice);
      this.running.delete(request.id);
    }
    const cancelled: boolean = this.cancelled.delete(request.id);
    return {
      resultSets,
      messages,
      failed: failed && !cancelled,
      cancelled,
      ...(manual ? { transactionOpen: this.transactions.has(database) } : {}),
    };
  }

  /**
   * Gets the client holding a database's manual transaction, beginning one when there is none.
   * @param database The database.
   * @returns Returns a promise resolving the client.
   */
  private async transactionClient(database: string): Promise<pg.Client> {
    const open: pg.Client | undefined = this.transactions.get(database);
    if (open !== undefined) {
      return open;
    }
    const client: pg.Client = await this.newClient(database);
    await client.query('begin');
    this.transactions.set(database, client);
    return client;
  }

  /**
   * Sets how long a statement may run on the server. A transaction a statement has aborted refuses
   * even this, and the host's own limit still holds.
   * @param client The client.
   * @param timeoutMs The limit in milliseconds, 0 for none, or undefined to leave it be.
   */
  private async applyTimeout(client: pg.Client, timeoutMs: number | undefined): Promise<void> {
    if (timeoutMs === undefined) {
      return;
    }
    await client
      .query(`select set_config('statement_timeout', $1, false)`, [`${timeoutMs}`])
      .catch((): void => undefined);
  }

  /**
   * Closes a database's transaction client; closing it rolls back whatever is still open on it.
   * @param database The database.
   */
  private async endClient(database: string): Promise<void> {
    const client: pg.Client | undefined = this.transactions.get(database);
    this.transactions.delete(database);
    await client?.end().catch((): void => undefined);
  }

  /**
   * Commits or rolls back a database's manual transaction.
   * @param action What to do with it.
   * @param database The database, or the connection's own.
   * @returns Returns a promise resolving what it came to.
   */
  public async transaction(
    action: TransactionAction,
    database?: string,
  ): Promise<TransactionOutcome> {
    const target: string = database ?? this.settings.database;
    const client: pg.Client | undefined = this.transactions.get(target);
    if (client === undefined) {
      return { failed: false, message: 'No transaction is open.' };
    }
    try {
      const result: pg.QueryResult = await client.query(action);
      // COMMIT of a transaction a statement aborted rolls it back, and says so only by its tag.
      return result.command === 'ROLLBACK' && action === 'commit'
        ? { failed: true, message: 'The transaction had failed, so it was rolled back.' }
        : {
            failed: false,
            message: action === 'commit' ? 'Transaction committed.' : 'Transaction rolled back.',
          };
    } catch (error: unknown) {
      return { failed: true, message: describeError(error) };
    } finally {
      await this.endClient(target);
    }
  }

  /**
   * Says how PostgreSQL would run each statement, with `EXPLAIN (FORMAT JSON)`, over a short-lived
   * client of its own so neither the tree's client nor an open manual transaction is touched. Analyzing
   * runs the statement, so each analyzed statement runs inside a transaction that is rolled back: its
   * writes are undone, though a sequence it advanced stays advanced, as PostgreSQL never rolls those
   * back. A script cannot end that transaction early: only an explainable statement (a query or a
   * write, never `COMMIT`, `ROLLBACK` or `CALL`) can follow `EXPLAIN`, so each is rolled back whatever
   * it is. Lock waits are bounded, so a plan never hangs on a lock the user's own open transaction
   * holds.
   * @param sql The text, one statement or several.
   * @param database The database, or the connection's own.
   * @param analyze Whether to run the statements and report what actually happened.
   * @returns Returns a promise resolving the plans, up to the first statement that cannot be planned.
   */
  public async explain(sql: string, database?: string, analyze?: boolean): Promise<ExplainOutcome> {
    const plans: QueryPlan[] = [];
    let client: pg.Client;
    try {
      client = await this.newClient(database ?? this.settings.database);
    } catch (error: unknown) {
      return { plans, failed: true, message: describeError(error) };
    }
    try {
      try {
        await client.query(EXPLAIN_LOCK_TIMEOUT);
      } catch (error: unknown) {
        return { plans, failed: true, message: describeError(error) };
      }
      for (const statement of splitStatements(sql)) {
        try {
          if (analyze === true) {
            await client.query('begin');
          }
          const result: pg.QueryArrayResult = await client.query({
            text: `explain (${analyze === true ? 'analyze, ' : ''}format json) ${statement.text}`,
            rowMode: 'array',
          });
          const cell: unknown = result.rows[0]?.[0];
          const document: unknown = typeof cell === 'string' ? JSON.parse(cell) : cell;
          plans.push({
            statement: statement.text,
            line: statement.line,
            root: postgresPlanTree(document),
            raw: JSON.stringify(document, null, 2),
          });
        } catch (error: unknown) {
          return { plans, failed: true, message: describeError(error) };
        } finally {
          if (analyze === true) {
            await client.query('rollback').catch((): void => undefined);
          }
        }
      }
      return { plans, failed: false };
    } finally {
      await client.end().catch((): void => undefined);
    }
  }

  /**
   * Answers the UPDATEs an edit would run, or runs them in one transaction over a short-lived client
   * of its own, so neither the tree's client nor an open manual transaction is touched. Lock waits are
   * bounded, so a row another transaction holds fails the edit rather than hanging it.
   * @param request The edit.
   * @returns Returns a promise resolving what it came to.
   */
  public async edit(request: EditRequest): Promise<EditOutcome> {
    const statements: readonly EditStatement[] = updateStatements(
      POSTGRES_DIALECT,
      request.table,
      request.updates,
    );
    if (!request.apply) {
      return { statements, applied: false, failed: false };
    }
    let client: pg.Client;
    try {
      client = await this.newClient(request.database ?? this.settings.database);
    } catch (error: unknown) {
      return { statements, applied: false, failed: true, message: describeError(error) };
    }
    try {
      return await applyStatements(statements, {
        begin: async (): Promise<void> => {
          await client.query(EDIT_LOCK_TIMEOUT);
          await client.query('begin');
        },
        run: async (statement: EditStatement): Promise<number> => {
          const result: pg.QueryResult = await client.query({
            text: statement.text,
            values: statement.parameters.map((parameter: EditParameter) =>
              postgresBinding(parameter.value),
            ),
          });
          return result.rowCount ?? 0;
        },
        commit: async (): Promise<void> => {
          await client.query('commit');
        },
        rollback: async (): Promise<void> => {
          await client.query('rollback');
        },
      });
    } finally {
      await client.end().catch((): void => undefined);
    }
  }

  /**
   * Cancels a running execution by asking the server to cancel its backend, over a short-lived
   * connection of its own — the way `psql` handles Ctrl+C.
   * @param id The execution's identifier.
   */
  public cancel(id: string): void {
    const running: { client: pg.Client; database: string } | undefined = this.running.get(id);
    if (running === undefined) {
      return;
    }
    this.cancelled.add(id);
    const pid: unknown = (running.client as unknown as { processID?: number }).processID;
    void this.newClient(running.database)
      .then(async (canceller: pg.Client): Promise<void> => {
        try {
          await canceller.query('select pg_cancel_backend($1)', [pid]);
        } finally {
          await canceller.end();
        }
      })
      .catch((): void => {
        // The execution finishes on its own; there is nothing more a failed cancel can do.
      });
  }

  /**
   * Builds the script an object's action asks for.
   * @param path The node's path.
   * @param action The action.
   * @returns Returns a promise resolving the script.
   */
  public async action(path: string, action: string): Promise<NodeActionOutcome> {
    const [, database, , schema, kind, name] = decodePath(path);
    if (database === undefined || schema === undefined || name === undefined) {
      return { kind: 'failure', message: 'Nothing to act on.' };
    }
    const relation: string = `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
    try {
      if (kind === 'functions') {
        const rows: readonly unknown[][] = await this.rows(
          database,
          'select pg_get_functiondef($1::oid)',
          [name],
        );
        return {
          kind: 'script',
          title: 'Function (CREATE)',
          text: `${text(rows[0]?.[0] ?? '')};\n`,
          database,
        };
      }
      switch (action) {
        case 'select-top':
          return {
            kind: 'script',
            title: name,
            text: `SELECT *\nFROM ${relation}\nLIMIT 1000;\n`,
            database,
            reads: true,
          };
        case 'script-select': {
          const columns: readonly unknown[][] = await this.rows(
            database,
            `select attname from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped order by attnum`,
            [relation],
          );
          const list: string = columns
            .map((row: unknown[]): string => `  ${quoteIdentifier(text(row[0]))}`)
            .join(',\n');
          return {
            kind: 'script',
            title: `${name} (SELECT)`,
            text: `SELECT\n${list}\nFROM ${relation};\n`,
            database,
          };
        }
        case 'script-create':
          return {
            kind: 'script',
            title: `${name} (CREATE)`,
            text:
              kind === 'views'
                ? await this.viewDdl(database, relation)
                : await this.tableDdl(database, relation),
            database,
          };
        default:
          return { kind: 'failure', message: `Unknown action '${action}'.` };
      }
    } catch (error: unknown) {
      return { kind: 'failure', message: describeError(error) };
    }
  }

  /**
   * Reconstructs a table's `CREATE TABLE` from the catalogue: its columns, defaults and constraints.
   * Close enough to read and to adapt, which is what Script As is for; `pg_dump` is the tool for an
   * exact copy.
   * @param database The database.
   * @param relation The quoted, schema-qualified table.
   * @returns Returns a promise resolving the DDL.
   */
  private async tableDdl(database: string, relation: string): Promise<string> {
    const columns: readonly unknown[][] = await this.rows(
      database,
      `select a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)
         from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`,
      [relation],
    );
    const constraints: readonly unknown[][] = await this.rows(
      database,
      `select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = $1::regclass order by contype desc, conname`,
      [relation],
    );
    const lines: string[] = [
      ...columns.map(
        (row: unknown[]): string =>
          `  ${quoteIdentifier(text(row[0]))} ${text(row[1])}${row[2] === true ? ' NOT NULL' : ''}${
            row[3] === null ? '' : ` DEFAULT ${text(row[3])}`
          }`,
      ),
      ...constraints.map(
        (row: unknown[]): string => `  CONSTRAINT ${quoteIdentifier(text(row[0]))} ${text(row[1])}`,
      ),
    ];
    return `CREATE TABLE ${relation} (\n${lines.join(',\n')}\n);\n`;
  }

  /**
   * Reads a view's definition as a `CREATE OR REPLACE VIEW`.
   * @param database The database.
   * @param relation The quoted, schema-qualified view.
   * @returns Returns a promise resolving the DDL.
   */
  private async viewDdl(database: string, relation: string): Promise<string> {
    const rows: readonly unknown[][] = await this.rows(
      database,
      'select pg_get_viewdef($1::regclass, true)',
      [relation],
    );
    return `CREATE OR REPLACE VIEW ${relation} AS\n${text(rows[0]?.[0] ?? '').trimEnd()}\n`;
  }

  /**
   * Closes every client the session opened.
   */
  public async close(): Promise<void> {
    const clients: Promise<pg.Client>[] = [...this.clients.values(), ...this.probes.values()];
    this.clients.clear();
    this.probes.clear();
    await Promise.allSettled(
      [...this.transactions.keys()].map((database: string) => this.endClient(database)),
    );
    await Promise.allSettled(
      clients.map(async (opening: Promise<pg.Client>): Promise<void> => (await opening).end()),
    );
  }

  /**
   * Lists names to complete with, in the database the query runs against: its schemas, the tables,
   * views and functions a query reaches unqualified (those on the search path), or the columns of the
   * table or view it names. The name is resolved by the server, search path and quoting included.
   * @param scope Which names.
   * @param database The database, or the connection's own.
   * @returns Returns a promise resolving the names.
   */
  public async names(scope: NamesScope, database?: string): Promise<readonly CompletionName[]> {
    const target: string = database ?? this.settings.database;
    if (scope.kind === 'members') {
      const columns: readonly unknown[][] = await this.rows(
        target,
        `select a.attname, format_type(a.atttypid, a.atttypmod)
           from pg_attribute a
          where a.attrelid = to_regclass($1) and a.attnum > 0 and not a.attisdropped
          order by a.attnum`,
        [scope.of],
      ).catch((): readonly unknown[][] => []);
      return columns.map((row: unknown[]): CompletionName => ({
        name: text(row[0]),
        kind: 'column',
        detail: text(row[1]),
      }));
    }
    // One after another: a client runs one query at a time, and pg no longer queues them for us.
    const schemas: readonly unknown[][] = await this.rows(
      target,
      `select nspname from pg_namespace
          where nspname not in ('information_schema', 'pg_toast') and nspname not like 'pg_temp_%'
            and nspname not like 'pg_toast_temp_%'
          order by nspname`,
    );
    const relations: readonly unknown[][] = await this.rows(
      target,
      `select c.relname, c.relkind, n.nspname
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname = any (current_schemas(false))
          order by c.relname`,
    );
    const functions: readonly unknown[][] = await this.rows(
      target,
      `select distinct p.proname
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = any (current_schemas(true)) and p.prokind in ('f', 'a', 'w')
          order by p.proname`,
    );
    return [
      ...schemas.map((row: unknown[]): CompletionName => ({ name: text(row[0]), kind: 'schema' })),
      ...relations.map((row: unknown[]): CompletionName => ({
        name: text(row[0]),
        kind: text(row[1]) === 'v' || text(row[1]) === 'm' ? 'view' : 'table',
        detail: text(row[2]),
      })),
      ...functions.map((row: unknown[]): CompletionName => ({
        name: text(row[0]),
        kind: 'function',
      })),
    ];
  }

  /**
   * Runs a metadata query and returns its rows as arrays.
   * @param database The database to run it in.
   * @param sql The query.
   * @param parameters Its parameters.
   * @returns Returns a promise resolving the rows.
   */
  private async rows(
    database: string,
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<readonly unknown[][]> {
    const client: pg.Client = await this.client(database);
    const result: pg.QueryArrayResult = await client.query({
      text: sql,
      values: [...parameters],
      rowMode: 'array',
    });
    return result.rows;
  }

  /**
   * Reads the keys of the tables a result's columns come from — primary, unique and foreign
   * constraints, and unique indexes with no constraint of their own — so the grid can mark the key
   * columns. A column the server cannot trace to a table (computed, or from a function) has no table
   * id and is in no key. Best effort: a catalogue the role cannot read leaves the columns unmarked.
   * @param client The client the statement ran on.
   * @param fields The result's fields.
   * @returns Returns a promise resolving each traced column's keys, by `tableID:columnID`.
   */
  private async columnKeys(
    client: pg.Client,
    fields: readonly pg.FieldDef[],
  ): Promise<ReadonlyMap<string, readonly ResultColumnKey[]>> {
    const tables: readonly number[] = [
      ...new Set<number>(
        fields.map((field: pg.FieldDef): number => field.tableID).filter((id: number) => id > 0),
      ),
    ];
    const keys: Map<string, ResultColumnKey[]> = new Map<string, ResultColumnKey[]>();
    if (tables.length === 0) {
      return keys;
    }
    let rows: unknown[][];
    try {
      const result: pg.QueryArrayResult = await client.query({
        text: COLUMN_KEYS_SQL,
        values: [tables],
        rowMode: 'array',
      });
      rows = result.rows;
    } catch {
      return keys;
    }
    for (const row of rows) {
      const kind: ResultColumnKeyKind | null = columnKeyKind(text(row[2]));
      if (kind === null) {
        continue;
      }
      const at: string = `${Number(row[0])}:${Number(row[3])}`;
      keys.set(at, [...(keys.get(at) ?? []), { kind, name: text(row[1]) }]);
    }
    for (const list of keys.values()) {
      list.sort(
        (a: ResultColumnKey, b: ResultColumnKey): number =>
          KEY_ORDER.indexOf(a.kind) - KEY_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name),
      );
    }
    return keys;
  }

  /**
   * Works out where a result's rows can be changed: when its columns were all read from one table, and
   * the statement's plan reads that table once and nothing else, the catalogue says whether it is a
   * table an UPDATE changes and whether the result holds its whole primary key. Best effort: anything
   * that cannot be read in time leaves the result read-only.
   *
   * A result read inside a transaction the user opened — by typing BEGIN, with Studio's transactions
   * automatic — stays read-only: its rows may not be committed, and the user's locks would hold an
   * edit up. Otherwise the plan and catalogue are read on the database's probe client, never on the
   * client the statement ran on (see {@link probes}), and the run never waits on them longer than
   * {@link PROBE_WAIT_MS}: a probe stuck on a lock is dropped and the result left read-only.
   * @param client The client the statement ran on.
   * @param database The database the statement ran in.
   * @param fields The result's fields.
   * @param sql The statement, planned again (never run) to count the tables it reads.
   * @returns Returns a promise resolving where the rows can be changed, or undefined.
   */
  private async editable(
    client: pg.Client,
    database: string,
    fields: readonly pg.FieldDef[],
    sql: string,
  ): Promise<ResultEditable | undefined> {
    const table: number | undefined = singleTable(fields);
    // 'I' is idle outside a transaction; 'T' and 'E' are inside one, healthy or failed.
    if (table === undefined || client.getTransactionStatus() !== 'I') {
      return undefined;
    }
    let timer: NodeJS.Timeout | undefined;
    const late: Promise<'late'> = new Promise<'late'>((resolve: (value: 'late') => void): void => {
      timer = setTimeout((): void => resolve('late'), PROBE_WAIT_MS);
    });
    const answer: ResultEditable | undefined | 'late' = await Promise.race([
      this.probeEditable(database, table, fields, sql),
      late,
    ]);
    clearTimeout(timer);
    if (answer === 'late') {
      this.dropProbe(database);
      return undefined;
    }
    return answer;
  }

  /**
   * Reads, on the probe client, whether a result read from one table can be edited. `EXPLAIN` without
   * `ANALYZE` runs nothing, though planning does fold constant calls of IMMUTABLE functions; the probe
   * client is read-only besides, and the statement is sent with the extended query protocol, which
   * takes exactly one statement, so text the splitter got wrong cannot run a second one.
   * @param database The database.
   * @param table The table's oid.
   * @param fields The result's fields.
   * @param sql The statement.
   * @returns Returns a promise resolving where the rows can be changed, or undefined; it never rejects.
   */
  private async probeEditable(
    database: string,
    table: number,
    fields: readonly pg.FieldDef[],
    sql: string,
  ): Promise<ResultEditable | undefined> {
    try {
      const client: pg.Client = await this.probe(database);
      const explain: ExtendedQueryConfig = {
        text: `explain (format json) ${sql}`,
        rowMode: 'array',
        queryMode: 'extended',
      };
      const plan: pg.QueryArrayResult = await client.query(explain);
      const cell: unknown = plan.rows[0]?.[0];
      if (relationReads(typeof cell === 'string' ? JSON.parse(cell) : cell) !== 1) {
        return undefined;
      }
      const result: pg.QueryArrayResult = await client.query({
        text: EDITABLE_TABLE_SQL,
        values: [table],
        rowMode: 'array',
      });
      return editableFromCatalogue(fields, result.rows[0]);
    } catch {
      return undefined;
    }
  }

  /**
   * Gets a database's probe client, opening it on first use: read-only, and with short lock and
   * statement timeouts, so a probe that meets a lock (the user's own, from a transaction they opened)
   * fails quickly rather than queueing every later probe behind it. A client that errors is forgotten,
   * so the next probe opens a fresh one.
   * @param database The database.
   * @returns Returns a promise resolving the client.
   */
  private probe(database: string): Promise<pg.Client> {
    const existing: Promise<pg.Client> | undefined = this.probes.get(database);
    if (existing !== undefined) {
      return existing;
    }
    const opening: Promise<pg.Client> = (async (): Promise<pg.Client> => {
      const client: pg.Client = await this.newClient(database);
      client.on('error', (): void => {
        if (this.probes.get(database) === opening) {
          this.probes.delete(database);
        }
      });
      try {
        await client.query(PROBE_SETTINGS);
      } catch (error: unknown) {
        await client.end().catch((): void => undefined);
        throw error;
      }
      return client;
    })().catch((error: unknown): never => {
      this.probes.delete(database);
      throw error;
    });
    this.probes.set(database, opening);
    return opening;
  }

  /**
   * Forgets a database's probe client and closes it, when a probe has taken too long: whatever it is
   * stuck on, the next probe starts on a fresh client rather than queueing behind it.
   * @param database The database.
   */
  private dropProbe(database: string): void {
    const opening: Promise<pg.Client> | undefined = this.probes.get(database);
    this.probes.delete(database);
    void opening?.then(
      (client: pg.Client): Promise<void> => client.end().catch((): void => undefined),
      (): void => undefined,
    );
  }

  /**
   * Reads the type names by oid, once, for the grid's column headers.
   * @param client The client to read them through.
   * @returns Returns a promise resolving the names.
   */
  private async types(client: pg.Client): Promise<Map<number, string>> {
    if (this.typeNames === null) {
      const result: pg.QueryArrayResult = await client.query({
        text: 'select oid::int, typname from pg_type',
        rowMode: 'array',
      });
      this.typeNames = new Map<number, string>(
        result.rows.map((row: unknown[]): [number, string] => [Number(row[0]), text(row[1])]),
      );
    }
    return this.typeNames;
  }
}

/**
 * Reads every key over the given tables, one row per key and column: the table, the key's name, its
 * kind (`pg_constraint.contype`, or `i` for a unique index no constraint owns) and the column's number.
 * An expression in an index has no column number, and is skipped.
 */
const COLUMN_KEYS_SQL: string = `
  select c.conrelid::int, c.conname, c.contype::text, k.attnum::int
    from pg_constraint c cross join unnest(c.conkey) as k(attnum)
   where c.conrelid = any($1::oid[]) and c.contype in ('p', 'u', 'f')
  union all
  select i.indrelid::int, x.relname, 'i', k.attnum::int
    from pg_index i
    join pg_class x on x.oid = i.indexrelid
    cross join unnest(i.indkey::int2[]) as k(attnum)
   where i.indrelid = any($1::oid[]) and i.indisunique and not i.indisprimary and k.attnum > 0
     and not exists (select 1 from pg_constraint c where c.conindid = i.indexrelid
                     and c.contype in ('p', 'u'))`;

/**
 * The order a column's keys are listed in: the primary key first.
 */
const KEY_ORDER: readonly ResultColumnKeyKind[] = ['primary', 'unique', 'foreign'];

/**
 * Maps a key's catalogue code to its kind.
 * @param code The `pg_constraint.contype`, or `i` for a unique index.
 * @returns Returns the kind, or null for a code that is not a key.
 */
export function columnKeyKind(code: string): ResultColumnKeyKind | null {
  switch (code) {
    case 'p':
      return 'primary';
    case 'u':
    case 'i':
      return 'unique';
    case 'f':
      return 'foreign';
    default:
      return null;
  }
}

/**
 * Names a `pg_constraint.contype`.
 * @param code The one-letter code.
 * @returns Returns the name.
 */
export function constraintKind(code: string): string {
  switch (code) {
    case 'p':
      return 'primary key';
    case 'f':
      return 'foreign key';
    case 'u':
      return 'unique';
    case 'c':
      return 'check';
    case 'x':
      return 'exclusion';
    default:
      return code;
  }
}

/**
 * Converts a value `pg` returned into a typed cell.
 * @param value The parsed value.
 * @param oid The column's type oid.
 * @returns Returns the typed cell.
 */
export function toValue(value: unknown, oid: number): DatabaseValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (TEMPORAL_OIDS.has(oid) && typeof value === 'string') {
    return { type: 'temporal', value };
  }
  if (oid === INT8_OID && typeof value === 'string') {
    return bigintValue(BigInt(value));
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') {
    return bigintValue(value);
  }
  if (value instanceof Uint8Array) {
    return bytesValue(value);
  }
  if (value instanceof Date) {
    return { type: 'temporal', value: value.toISOString() };
  }
  if (Array.isArray(value)) {
    // A multidimensional array nests arrays of the same type; the innermost items take its element's.
    const element: number = ARRAY_ELEMENT_OIDS.get(oid) ?? 0;
    return {
      type: 'list',
      items: value.map((item: unknown): DatabaseValue =>
        toValue(item, Array.isArray(item) ? oid : element),
      ),
    };
  }
  return { type: 'json', value };
}
