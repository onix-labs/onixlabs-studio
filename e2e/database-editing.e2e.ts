import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { invoke, seedInstall, SQLITE_ENGINE } from './seeded-installs';

/**
 * The parts of an execution's outcome the suite reads. Restated rather than imported: the suites drive
 * the application from outside and compile on their own.
 */
interface Outcome {
  readonly failed: boolean;
  readonly resultSets: readonly {
    readonly rows: readonly (readonly unknown[])[];
    readonly editable?: {
      readonly table: { readonly schema?: string; readonly name: string };
      readonly columns: readonly (string | null)[];
      readonly key: readonly number[];
    };
  }[];
}

/**
 * The parts of an edit's outcome the suite reads.
 */
interface EditOutcome {
  readonly statements: readonly {
    readonly text: string;
    readonly parameters: readonly { readonly name: string; readonly value: unknown }[];
  }[];
  readonly applied: boolean;
  readonly failed: boolean;
  readonly failedUpdate?: number;
  readonly affectedRows?: number;
}

/**
 * The database file the suite edits: three customers, keyed by id. Written afresh before each test,
 * outside the application's profile, as a user's own file would be.
 */
const DATABASE: string = path.join(
  fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-e2e-sqlite-'))),
  'shop.db',
);

test.beforeEach((): void => {
  fs.rmSync(DATABASE, { force: true });
  const database: DatabaseSync = new DatabaseSync(DATABASE);
  database.exec(
    'create table customers (id integer primary key, name text not null);' +
      "insert into customers (name) values ('Ada'), ('Grace'), ('Edsger');",
  );
  database.close();
});

test.afterAll((): void => {
  fs.rmSync(path.dirname(DATABASE), { recursive: true, force: true });
});

// The SQLite engine plugin as built from this repository, installed into the test profile.
test.use({ seedUserData: { write: (dir: string): void => seedInstall(dir, SQLITE_ENGINE) } });

/**
 * Opens a session on the database file through the main process, as the Database Explorer does.
 * @param page The main window.
 * @returns Returns the session's id.
 */
async function connect(page: Page): Promise<string> {
  const outcome: { kind: string; session?: string; message?: string } = await invoke(
    page,
    'database:connect',
    'sqlite',
    { file: DATABASE },
  );
  expect(outcome.kind, outcome.message).toBe('connected');
  return outcome.session ?? '';
}

/**
 * Reads the customers' names, in id order.
 * @param page The main window.
 * @param session The session.
 * @returns Returns the names.
 */
async function names(page: Page, session: string): Promise<readonly unknown[]> {
  const outcome: Outcome = await invoke(page, 'database:execute', {
    id: `names-${Date.now()}`,
    session,
    text: 'select name from customers order by id',
    firstLine: 1,
  });
  return outcome.resultSets[0].rows.map((row: readonly unknown[]): unknown => row[0]);
}

/**
 * Cell editing end to end (#1100): the real main process forwarding to the real SQLite engine plugin,
 * which traces a result to its table's key, writes parameterised UPDATEs, and applies them in one
 * transaction or not at all.
 */
test.describe('database cell editing', () => {
  test('anEditNoResultOffered_isRefused', async ({ page }) => {
    const session: string = await connect(page);

    const outcome: EditOutcome = await invoke(page, 'database:edit', {
      session,
      table: { schema: 'main', name: 'customers' },
      updates: [{ key: [{ column: 'id', value: 1 }], values: [{ column: 'name', value: 'x' }] }],
      apply: true,
    });

    expect(outcome).toMatchObject({ applied: false, failed: true });
    expect((await names(page, session))[0]).toBe('Ada');
  });

  test('aKeyedResult_isEditable_andAnAppliedEditIsSaved', async ({ page }) => {
    const session: string = await connect(page);
    const read: Outcome = await invoke(page, 'database:execute', {
      id: 'read',
      session,
      text: 'select id, name from customers',
      firstLine: 1,
    });
    const update: Record<string, unknown> = {
      session,
      table: read.resultSets[0].editable?.table,
      updates: [
        { key: [{ column: 'id', value: 2 }], values: [{ column: 'name', value: "Grace O'Hara" }] },
      ],
    };

    const preview: EditOutcome = await invoke(page, 'database:edit', { ...update, apply: false });
    const beforeApply: readonly unknown[] = await names(page, session);
    const applied: EditOutcome = await invoke(page, 'database:edit', { ...update, apply: true });

    expect(read.resultSets[0].editable).toEqual({
      table: { schema: 'main', name: 'customers' },
      columns: ['id', 'name'],
      key: [0],
    });
    // The value is a bound parameter, never written into the statement's text.
    expect(preview.statements).toEqual([
      {
        text: 'UPDATE "main"."customers" SET "name" = ?1 WHERE "id" = ?2',
        parameters: [
          { name: '?1', value: "Grace O'Hara" },
          { name: '?2', value: 2 },
        ],
      },
    ]);
    expect(beforeApply).toEqual(['Ada', 'Grace', 'Edsger']);
    expect(applied).toMatchObject({ applied: true, failed: false });
    expect(await names(page, session)).toEqual(['Ada', "Grace O'Hara", 'Edsger']);
  });

  test('anEditWhoseRowIsGone_isRolledBackWhole', async ({ page }) => {
    const session: string = await connect(page);
    // Main forwards only an edit of a result the engine offered in this session.
    await invoke(page, 'database:execute', {
      id: 'read',
      session,
      text: 'select id, name from customers',
      firstLine: 1,
    });

    const outcome: EditOutcome = await invoke(page, 'database:edit', {
      session,
      table: { schema: 'main', name: 'customers' },
      updates: [
        { key: [{ column: 'id', value: 1 }], values: [{ column: 'name', value: 'Changed' }] },
        { key: [{ column: 'id', value: 404 }], values: [{ column: 'name', value: 'Nobody' }] },
      ],
      apply: true,
    });

    expect(outcome).toMatchObject({
      applied: false,
      failed: true,
      failedUpdate: 1,
      affectedRows: 0,
    });
    expect((await names(page, session))[0]).toBe('Ada');
  });

  test('aResultFromNoTable_staysReadOnly', async ({ page }) => {
    const session: string = await connect(page);

    const outcome: Outcome = await invoke(page, 'database:execute', {
      id: 'computed',
      session,
      text: 'select count(*) as n from customers',
      firstLine: 1,
    });

    expect(outcome.failed).toBe(false);
    expect(outcome.resultSets[0].editable).toBeUndefined();
  });
});
