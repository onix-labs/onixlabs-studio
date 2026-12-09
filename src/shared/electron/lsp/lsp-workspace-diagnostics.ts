import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CancellationToken, CancellationTokenSource } from 'vscode-jsonrpc/node';
import { logger } from '../logger';

/**
 * One document's report in a `workspace/diagnostic` answer: its diagnostics (`full`), or word that
 * they have not changed since the result the client last held (`unchanged`).
 */
export interface WorkspaceDocumentReport {
  /**
   * Gets the document's URI.
   */
  readonly uri: string;

  /**
   * Gets whether the report carries the document's diagnostics or says they are unchanged.
   */
  readonly kind: 'full' | 'unchanged';

  /**
   * Gets the document's diagnostics, for a full report.
   */
  readonly items?: readonly unknown[];

  /**
   * Gets the identifier of this result, sent back with the next pull so an unchanged document is
   * answered `unchanged`.
   */
  readonly resultId?: string;
}

/**
 * The part of a server connection the pull uses.
 */
export interface WorkspaceDiagnosticsConnection {
  /**
   * Sends a request, cancellable through a token.
   * @param method The method.
   * @param params The parameters.
   * @param token The cancellation token.
   * @returns Returns the server's answer.
   */
  sendRequest(method: string, params: unknown, token: CancellationToken): Promise<unknown>;
}

/**
 * The shortest time between two pulls, so a server that answers at once rather than holding the
 * request until something changes is not asked in a tight loop.
 */
const MINIMUM_INTERVAL_MS: number = 2_000;

/**
 * How long to wait before pulling again after a pull fails.
 */
const RETRY_MS: number = 5_000;

/**
 * How many pulls in a row may fail before the pull gives up for the session.
 */
const MAX_FAILURES: number = 3;

/**
 * How many files are looked for on disk at once, when checking which held reports are of files that
 * have gone (#1760).
 */
const CHECK_BATCH_SIZE: number = 256;

/**
 * Keeps a server's diagnostics for the whole workspace flowing (#1144) — every file, open or not, as
 * far as the server's own analysis scope reaches.
 *
 * A `workspace/diagnostic` request is held by the server until something changes, and streams its
 * reports as partial results on the request's token as it goes (Roslyn sends one document at a time).
 * So the pull keeps exactly one request open: each report, partial or final, is delivered as it
 * arrives; when the request completes another is sent at once, carrying the result identifiers it
 * holds so only changed documents come back; and when the server says its diagnostics are stale
 * (`workspace/diagnostic/refresh`) the open request is cancelled and a new one sent.
 */
export class WorkspaceDiagnosticsPull {
  /**
   * Holds the last result identifier per document URI.
   */
  private readonly resultIds: Map<string, string> = new Map<string, string>();

  /**
   * Holds each document's latest full report, so a window that attaches to the session later is
   * given what the windows before it were (see {@link snapshot}).
   */
  private readonly latest: Map<string, WorkspaceDocumentReport> = new Map<
    string,
    WorkspaceDocumentReport
  >();

  /**
   * Holds the open request's cancellation, or null when none is open.
   */
  private source: CancellationTokenSource | null = null;

  /**
   * Holds the open request's partial-result token, or null when none is open.
   */
  private token: string | null = null;

  /**
   * Counts the requests sent, naming each one's token and telling a late answer from the current one.
   */
  private generation: number = 0;

  /**
   * Holds when the last request was sent.
   */
  private sentAt: number = 0;

  /**
   * Counts the requests in a row that failed.
   */
  private failures: number = 0;

  /**
   * Holds the timer for the next request, or null when none is waiting.
   */
  private timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Holds whether the pull is running.
   */
  private running: boolean = false;

  /**
   * Holds whether a completed pull's check for files gone from disk is running, so pulls completing
   * in quick succession do not stack them up (#1760).
   */
  private checking: boolean = false;

  /**
   * Initializes a new instance of the {@link WorkspaceDiagnosticsPull} class.
   * @param connection The server connection.
   * @param deliver Receives each batch of document reports, partial or final — or, with `reset`, word to
   * drop every report it holds, or, with `complete`, word that a request ran to its end (#1182).
   * @param label Names the session in the log.
   * @param exists Says whether a file is on disk; asked only about files whose reports it holds.
   */
  public constructor(
    private readonly connection: WorkspaceDiagnosticsConnection,
    private readonly deliver: (
      reports: readonly WorkspaceDocumentReport[],
      reset?: boolean,
      complete?: boolean,
    ) => void,
    private readonly label: string,
    private readonly exists: (filePath: string) => Promise<boolean> = fileExists,
  ) {}

  /**
   * Starts pulling; does nothing when already running.
   */
  public start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.send();
  }

  /**
   * Stops pulling, cancelling the open request.
   */
  public stop(): void {
    this.running = false;
    this.cancel();
  }

  /**
   * Pulls afresh: the server said its diagnostics changed in a way the open request will not report
   * (`workspace/diagnostic/refresh`), or a document closed, so the request is cancelled and another
   * sent.
   * @param forget The URI of a document whose result identifier to drop first, so it comes back in
   * full: Roslyn reports an open document empty, and answers its result identifier `unchanged` after
   * it closes — its text has not changed — leaving its errors unreported.
   */
  public refresh(forget?: string): void {
    if (forget !== undefined) {
      this.resultIds.delete(forget);
    }
    if (!this.running) {
      return;
    }
    this.cancel();
    this.send();
  }

  /**
   * Starts over (#1144): forgets every result identifier, tells the receiver to drop what it holds,
   * and pulls afresh. For a change in what the server reports at all — its analysis scope narrowed to
   * open files, say — after which it simply stops mentioning files whose errors it no longer
   * reports, rather than reporting them empty.
   */
  public reset(): void {
    this.resultIds.clear();
    this.latest.clear();
    this.deliver([], true);
    this.refresh();
  }

  /**
   * Gets every document's latest report, in full: what a window attaching to a running session is
   * given, since the server reports a document again only once it changes.
   * @returns Returns the reports.
   */
  public snapshot(): readonly WorkspaceDocumentReport[] {
    return [...this.latest.values()];
  }

  /**
   * Takes paths the file watcher saw change under the session's root (#1760), and drops the reports
   * it holds for any of them, or for any file beneath them, that is no longer on disk — telling the
   * receiver with an empty full report, which it already takes to mean "no diagnostics". A server
   * never mentions a deleted file again, so without this a file deleted while it had errors (by a git
   * pull, say, while the server briefly saw a half-updated tree) kept them, and every folder above it
   * its squiggle, until the server restarted. A folder deleted whole may be reported as the folder
   * alone, hence "beneath". Only held reports are looked for on disk, so a burst of changes costs no
   * more than the files with reports in it.
   * @param paths The changed paths, absolute.
   */
  public pathsChanged(paths: readonly string[]): void {
    if (paths.length === 0 || this.latest.size === 0) {
      return;
    }
    const changed: ReadonlySet<string> = new Set<string>(paths.map(comparable));
    const candidates: HeldReport[] = [];
    for (const [uri, report] of this.latest) {
      const filePath: string | null = pathOf(uri);
      if (filePath !== null && isAtOrBeneath(comparable(filePath), changed)) {
        candidates.push({ uri, filePath, report });
      }
    }
    if (candidates.length > 0) {
      void this.dropMissing(candidates);
    }
  }

  /**
   * Determines whether a progress token is the open request's, so its partial results come here
   * rather than to the renderer as a server's own progress.
   * @param token The token of a `$/progress` notification.
   * @returns Returns true when it is.
   */
  public owns(token: unknown): boolean {
    return this.token !== null && token === this.token;
  }

  /**
   * Takes a partial result of the open request.
   * @param value The `$/progress` value: `{ items }`.
   */
  public partial(value: unknown): void {
    this.accept((value as { items?: unknown } | null)?.items);
  }

  /**
   * Sends the next request, no sooner than the minimum interval after the last.
   */
  private send(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const wait: number = Math.max(0, this.sentAt + MINIMUM_INTERVAL_MS - Date.now());
    if (wait > 0) {
      this.timer = setTimeout((): void => {
        this.timer = null;
        this.send();
      }, wait);
      return;
    }
    const generation: number = ++this.generation;
    const token: string = `studio-workspace-diagnostics-${generation}`;
    const source: CancellationTokenSource = new CancellationTokenSource();
    this.source = source;
    this.token = token;
    this.sentAt = Date.now();
    const previousResultIds: { uri: string; value: string }[] = [...this.resultIds].map(
      ([uri, value]: [string, string]): { uri: string; value: string } => ({ uri, value }),
    );
    this.connection
      .sendRequest(
        'workspace/diagnostic',
        { previousResultIds, partialResultToken: token },
        source.token,
      )
      .then((result: unknown): void => {
        if (generation !== this.generation || !this.running) {
          return;
        }
        this.accept((result as { items?: unknown } | null)?.items);
        this.failures = 0;
        // The request ran to its end: every document the server reports has been reported (#1182).
        this.deliver([], false, true);
        this.checkHeld();
        this.send();
      })
      .catch((error: unknown): void => {
        if (generation !== this.generation || !this.running) {
          return;
        }
        this.failures += 1;
        if (this.failures >= MAX_FAILURES) {
          logger.warn(
            'WorkspaceDiagnosticsPull',
            `Workspace diagnostics failed ${this.failures} times for ${this.label}; stopping`,
            error,
          );
          this.stop();
          return;
        }
        this.timer = setTimeout((): void => {
          this.timer = null;
          this.send();
        }, RETRY_MS);
      });
  }

  /**
   * Cancels the open request and any waiting one.
   */
  private cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // A cancelled request's late answer is told apart by its generation.
    this.generation += 1;
    this.source?.cancel();
    this.source?.dispose();
    this.source = null;
    this.token = null;
  }

  /**
   * Looks for every file the pull holds problems for, and drops those no longer on disk (#1760): the
   * backstop for a deletion the file watcher missed — a path the watcher filters out, or a watcher
   * that failed — since a server will not report on the file again. Only files with problems are
   * looked for (a clean file shows nothing to go stale), and only one check runs at a time.
   */
  private checkHeld(): void {
    if (this.checking) {
      return;
    }
    const candidates: HeldReport[] = [];
    for (const [uri, report] of this.latest) {
      const filePath: string | null = (report.items?.length ?? 0) > 0 ? pathOf(uri) : null;
      if (filePath !== null) {
        candidates.push({ uri, filePath, report });
      }
    }
    if (candidates.length === 0) {
      return;
    }
    this.checking = true;
    void this.dropMissing(candidates).finally((): void => {
      this.checking = false;
    });
  }

  /**
   * Looks for files on disk and drops the held reports of those that have gone: forgets their result
   * identifiers and latest reports, and delivers an empty full report for each that had diagnostics.
   * @param candidates The held reports to check.
   */
  private async dropMissing(candidates: readonly HeldReport[]): Promise<void> {
    const missing: HeldReport[] = [];
    for (let start: number = 0; start < candidates.length; start += CHECK_BATCH_SIZE) {
      const batch: readonly HeldReport[] = candidates.slice(start, start + CHECK_BATCH_SIZE);
      const present: readonly boolean[] = await Promise.all(
        batch.map((candidate: HeldReport): Promise<boolean> =>
          // One that cannot be looked for is kept: dropping real errors is worse than keeping stale ones.
          this.exists(candidate.filePath).catch((): boolean => true),
        ),
      );
      missing.push(...batch.filter((_: HeldReport, index: number): boolean => !present[index]));
    }
    const dropped: WorkspaceDocumentReport[] = [];
    for (const { uri, report } of missing) {
      // A report given since the file was looked for is newer than the look: the file is back (or the
      // pull started over), and what it says now stands.
      if (this.latest.get(uri) !== report) {
        continue;
      }
      this.latest.delete(uri);
      this.resultIds.delete(uri);
      if ((report.items?.length ?? 0) > 0) {
        dropped.push({ uri, kind: 'full', items: [] });
      }
    }
    if (dropped.length > 0) {
      logger.debug(
        'WorkspaceDiagnosticsPull',
        `Dropped the diagnostics of ${dropped.length} file(s) gone from disk for ${this.label}`,
      );
      this.deliver(dropped);
    }
  }

  /**
   * Takes reports: records each document's result identifier and delivers the well-formed ones.
   * @param items The reports, untrusted.
   */
  private accept(items: unknown): void {
    if (!Array.isArray(items) || items.length === 0) {
      return;
    }
    const reports: WorkspaceDocumentReport[] = [];
    for (const item of items as readonly unknown[]) {
      const report: Partial<WorkspaceDocumentReport> | null =
        (item as Partial<WorkspaceDocumentReport> | null) ?? null;
      if (
        typeof report?.uri !== 'string' ||
        (report.kind !== 'full' && report.kind !== 'unchanged')
      ) {
        continue;
      }
      if (typeof report.resultId === 'string') {
        this.resultIds.set(report.uri, report.resultId);
      }
      const accepted: WorkspaceDocumentReport = {
        uri: report.uri,
        kind: report.kind,
        ...(report.kind === 'full' && Array.isArray(report.items) ? { items: report.items } : {}),
        ...(typeof report.resultId === 'string' ? { resultId: report.resultId } : {}),
      };
      if (accepted.kind === 'full') {
        this.latest.set(accepted.uri, accepted);
      }
      reports.push(accepted);
    }
    if (reports.length > 0) {
      this.deliver(reports);
    }
  }
}

/**
 * A report the pull holds, with the file it is about.
 */
interface HeldReport {
  /**
   * Gets the document's URI, as the server gave it.
   */
  readonly uri: string;

  /**
   * Gets the document's absolute path.
   */
  readonly filePath: string;

  /**
   * Gets the report held for it.
   */
  readonly report: WorkspaceDocumentReport;
}

/**
 * Says whether a file is on disk. Anything but its being absent counts as present, so a file that is
 * merely unreadable keeps its diagnostics.
 * @param filePath The file's absolute path.
 * @returns Returns true unless it is gone.
 */
async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (error: unknown) {
    const code: unknown = (error as { code?: unknown } | null)?.code;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

/**
 * Reads the path a document URI names.
 * @param uri The URI, from the server.
 * @returns Returns the absolute path, or null when it is not a file's.
 */
function pathOf(uri: string): string | null {
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

/**
 * Normalises a path for comparison. Case is folded on every platform: the comparison only picks
 * which files to look for on disk, so a needless match costs one look, while a missed one on a
 * case-insensitive disk (a server's `c:` against the watcher's `C:`) would leave stale errors.
 * @param filePath The absolute path.
 * @returns Returns it normalised.
 */
function comparable(filePath: string): string {
  return path.resolve(filePath).toLowerCase();
}

/**
 * Determines whether a path is one of a set, or lies beneath one of them.
 * @param filePath The path, normalised.
 * @param paths The set, normalised.
 * @returns Returns true when it does.
 */
function isAtOrBeneath(filePath: string, paths: ReadonlySet<string>): boolean {
  let current: string = filePath;
  for (;;) {
    if (paths.has(current)) {
      return true;
    }
    const parent: string = path.dirname(current);
    if (parent === current) {
      return false;
    }
    current = parent;
  }
}
