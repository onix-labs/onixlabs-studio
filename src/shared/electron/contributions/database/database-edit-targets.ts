import type {
  EditColumnValue,
  EditRequest,
  EditTable,
  ResultEditable,
  ResultSet,
  RowUpdate,
} from '@shared/api/database-engine-protocol';

/**
 * How many editable results are remembered per session. Older ones are forgotten, as the engine
 * forgets old result sets: an edit is made to a result the user is looking at, not one from long ago.
 */
const KEPT_TARGETS: number = 64;

/**
 * One result an engine said can be edited, and the database it was read in.
 */
interface EditTarget {
  readonly database: string | undefined;
  readonly editable: ResultEditable;
}

/**
 * Remembers, per session, which tables and columns the engine said a result can be edited through,
 * so main forwards only an edit that matches one (#1100). The renderer is not trusted: without this, a
 * request of the right shape could name any table and any columns, and the engine would write them.
 * With it, an edit can only change columns of a table, by the key, that the engine itself offered.
 */
export class DatabaseEditTargets {
  /**
   * Holds each session's editable results, oldest first.
   */
  private readonly targets: Map<string, EditTarget[]> = new Map<string, EditTarget[]>();

  /**
   * Records the editable results of an execution.
   * @param session The host's session id.
   * @param database The database it ran in, when the engine reaches several.
   * @param resultSets Its result sets.
   */
  public record(
    session: string,
    database: string | undefined,
    resultSets: readonly ResultSet[],
  ): void {
    const kept: EditTarget[] = this.targets.get(session) ?? [];
    for (const set of resultSets) {
      if (set.editable !== undefined) {
        kept.push({ database, editable: set.editable });
      }
    }
    kept.splice(0, Math.max(0, kept.length - KEPT_TARGETS));
    if (kept.length > 0) {
      this.targets.set(session, kept);
    }
  }

  /**
   * Forgets a session's results, when it closes.
   * @param session The host's session id.
   */
  public forget(session: string): void {
    this.targets.delete(session);
  }

  /**
   * Determines whether an edit matches a result the engine said can be edited in its session: the same
   * database and table, every update keyed by exactly that result's key columns, and changing only
   * columns that result reads.
   * @param request The edit, naming the host's session.
   * @returns Returns true when it does.
   */
  public allows(request: EditRequest): boolean {
    return (this.targets.get(request.session) ?? []).some(
      (target: EditTarget): boolean =>
        target.database === request.database &&
        sameTable(target.editable.table, request.table) &&
        request.updates.every((update: RowUpdate): boolean => fits(update, target.editable)),
    );
  }
}

/**
 * Determines whether two tables are the same table, written the same way.
 * @param left One table.
 * @param right The other.
 * @returns Returns true when they are.
 */
function sameTable(left: EditTable, right: EditTable): boolean {
  return (
    left.schema === right.schema &&
    left.name === right.name &&
    (left.only === true) === (right.only === true)
  );
}

/**
 * Determines whether a row update fits a result: keyed by its key columns, in order, and changing only
 * columns it reads, each once.
 * @param update The update.
 * @param editable Where the result's rows can be changed.
 * @returns Returns true when it fits.
 */
function fits(update: RowUpdate, editable: ResultEditable): boolean {
  const key: readonly (string | null)[] = editable.key.map(
    (index: number): string | null => editable.columns[index] ?? null,
  );
  const columns: ReadonlySet<string | null> = new Set<string | null>(editable.columns);
  const changed: readonly string[] = update.values.map(
    (each: EditColumnValue): string => each.column,
  );
  return (
    update.key.length === key.length &&
    update.key.every((each: EditColumnValue, at: number): boolean => each.column === key[at]) &&
    new Set<string>(changed).size === changed.length &&
    changed.every((column: string): boolean => columns.has(column))
  );
}
