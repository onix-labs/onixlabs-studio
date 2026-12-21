import { WORKTREE_FOLDERS } from './worktree-folders';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { Launcher, launchStudioOwned } from './process/launch';
import { promises as fs } from 'node:fs';
import * as nodePath from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ipcMain, IpcMainInvokeEvent } from 'electron';
import { rgPath } from '@vscode/ripgrep';
import {
  ReplaceResponse,
  SearchChannel,
  SearchFileFilter,
  SearchLimits,
  SearchMatch,
  SearchRequest,
  SearchResponse,
  SearchResultFile,
  TextEditsResponse,
} from '@shared/api/search-channels';
import { applyTextEdits, isTextEditsRequest } from './apply-text-edits';
import { isReplaceRequest, replaceInFiles } from './search-replace-files';
import { WorkspaceContext } from './workspace-context';
import { LineSplitter } from './line-splitter';
import { logger } from './logger';

/**
 * Starts this file's programs: Studio's own, which act on no repository (#1504).
 */
const launch: Launcher = launchStudioOwned('search');

/**
 * Caps the number of matches ripgrep is asked to return per file, bounding the work for pathological
 * files (for example a minified bundle on one line).
 */
const MAX_MATCHES_PER_FILE: number = 500;

/**
 * Caps the total number of matches returned across every file, so a broad query cannot flood the
 * renderer. When reached, the search is stopped early and the response is marked capped.
 */
const MAX_TOTAL_MATCHES: number = 5000;

/**
 * The folders Studio leaves out of every search unless asked: the version control systems' own, which
 * are never what a search is for. Ripgrep skips them only as hidden folders, so they are named for a
 * search that reads hidden files.
 */
const EXCLUDED_FOLDERS: readonly string[] = ['.git', '.hg', '.svn'];

/**
 * Caps the length of each match's line preview, so a long line does not bloat the payload.
 */
const MAX_PREVIEW_LENGTH: number = 240;

/**
 * Caps the number of file paths a listing returns, so an enormous workspace cannot flood the
 * renderer's mention picker.
 */
const MAX_LISTED_FILES: number = 20_000;

/**
 * Caps how long, in milliseconds, a ripgrep process may run. A pathological pattern over a huge tree
 * would otherwise burn CPU with no cancel path (and survive an application force-kill).
 */
const RG_TIMEOUT_MS: number = 60_000;

/**
 * Describes the shape of the ripgrep `--json` match event this manager consumes. Only the fields the
 * results tree needs are modelled.
 */
interface RipgrepMatchEvent {
  /**
   * Gets the event discriminator; a match event is `'match'`.
   */
  readonly type: string;

  /**
   * Gets the event payload.
   */
  readonly data: {
    readonly path: { readonly text?: string };
    readonly line_number: number;
    readonly lines: { readonly text?: string };
    readonly submatches: readonly {
      readonly start: number;
      readonly end: number;
      readonly match: { readonly text?: string };
    }[];
  };
}

/**
 * Holds a caller's latest search.
 */
interface LatestSearch {
  /**
   * Holds how to stop it, once its process is running.
   */
  cancel: (() => void) | null;
}

/**
 * Runs workspace text searches in the main process by shelling out to the bundled ripgrep binary.
 * The renderer never spawns processes itself; it names a query and a workspace root, and this manager
 * confines the search to an open root, translates the options to ripgrep flags, parses the streamed
 * `--json` output into matches grouped by file, and returns them capped. The bundled binary is
 * gitignore-aware, so results respect the workspace's ignore rules.
 */
export class SearchManager {
  /**
   * Initializes a new instance of the {@link SearchManager} class.
   * @param workspace The workspace context that decides which roots may be searched.
   */
  public constructor(private readonly workspace: WorkspaceContext) {}

  /**
   * Holds the latest search of each caller, by {@link callerKey}.
   */
  private readonly latest: Map<string, LatestSearch> = new Map<string, LatestSearch>();

  /**
   * Registers the search IPC handler.
   */
  public register(): void {
    ipcMain.handle(
      SearchChannel.Run,
      (event: IpcMainInvokeEvent, request: unknown): Promise<SearchResponse> => {
        logger.trace('SearchManager.register', `IPC ${SearchChannel.Run}`);
        return this.run(request, event?.sender?.id);
      },
    );
    ipcMain.handle(
      SearchChannel.ListFiles,
      (_event: IpcMainInvokeEvent, root: unknown): Promise<readonly string[]> => {
        logger.trace('SearchManager.register', `IPC ${SearchChannel.ListFiles}`);
        return this.listFiles(root);
      },
    );
    ipcMain.handle(
      SearchChannel.Replace,
      (_event: IpcMainInvokeEvent, request: unknown): Promise<ReplaceResponse> => {
        logger.trace('SearchManager.register', `IPC ${SearchChannel.Replace}`);
        if (!isReplaceRequest(request)) {
          logger.warn('SearchManager', 'Rejected malformed replace request');
          return Promise.resolve({ replaced: 0, files: 0, failed: [] });
        }
        return replaceInFiles(request, this.workspace);
      },
    );
    ipcMain.handle(
      SearchChannel.ApplyTextEdits,
      (_event: IpcMainInvokeEvent, request: unknown): Promise<TextEditsResponse> => {
        logger.trace('SearchManager.register', `IPC ${SearchChannel.ApplyTextEdits}`);
        if (!isTextEditsRequest(request)) {
          logger.warn('SearchManager', 'Rejected malformed text-edits request');
          return Promise.resolve({ written: [], failed: [] });
        }
        return applyTextEdits(request, this.workspace);
      },
    );
    logger.info('SearchManager', 'Registered search IPC handlers');
  }

  /**
   * Lists a workspace root's files as gitignore-aware relative paths, confined to an open root and
   * capped at {@link MAX_LISTED_FILES}.
   * @param root The candidate workspace root.
   * @returns Returns the relative paths (empty for an invalid or unknown root).
   */
  private listFiles(root: unknown): Promise<readonly string[]> {
    if (typeof root !== 'string' || root.length === 0 || !this.workspace.isRoot(root)) {
      logger.warn('SearchManager.listFiles', 'Rejected file listing for invalid or unknown root');
      return Promise.resolve([]);
    }
    logger.debug('SearchManager.listFiles', `Listing files under ${root}`);
    return new Promise<readonly string[]>((resolve: (value: readonly string[]) => void): void => {
      const child: ChildProcessWithoutNullStreams = launch.spawn(rgPath, ['--files'], {
        cwd: root,
      });
      const paths: string[] = [];
      let settled: boolean = false;

      const finish: () => void = (): void => {
        if (!settled) {
          settled = true;
          logger.trace('SearchManager.listFiles', `Listed ${paths.length} files under ${root}`);
          resolve(paths);
        }
      };

      // A chunk ends wherever the pipe decides, which can be inside a multi-byte character.
      const decoder: StringDecoder = new StringDecoder('utf8');
      const lines: LineSplitter = new LineSplitter({
        onLine: (raw: string): void => {
          const line: string = raw.replace(/\r$/, '');
          if (line.length === 0) {
            return;
          }
          paths.push(line.startsWith('./') ? line.slice(2) : line);
          if (paths.length >= MAX_LISTED_FILES) {
            logger.warn('SearchManager.listFiles', `Capped file listing at ${MAX_LISTED_FILES}`);
            child.kill();
            finish();
            lines.reset();
          }
        },
      });
      child.stdout.on('data', (chunk: Buffer): void => {
        if (!settled) {
          lines.push(decoder.write(chunk));
        }
      });

      const deadline: NodeJS.Timeout = setTimeout((): void => {
        logger.warn('SearchManager.listFiles', `ripgrep timed out after ${RG_TIMEOUT_MS}ms`);
        child.kill('SIGKILL');
        finish();
      }, RG_TIMEOUT_MS);
      child.on('error', (error: Error): void => {
        logger.error('SearchManager.listFiles', 'ripgrep failed', error);
        finish();
      });
      child.on('close', (): void => {
        clearTimeout(deadline);
        finish();
      });
    });
  }

  /**
   * Runs a search for the given request, after validating it and confining it to an open root — and,
   * when it names paths, confining each of those to the root too.
   * @param request The candidate search request.
   * @param senderId The window asking, which a caller's name is unique within.
   * @returns Returns the grouped matches, or an empty response for an invalid or empty request, and
   * whatever it had found for one replaced by the same caller's next search.
   */
  private async run(request: unknown, senderId?: number): Promise<SearchResponse> {
    const empty: SearchResponse = { files: [], total: 0, capped: false };
    if (!this.isValidRequest(request)) {
      logger.warn('SearchManager.run', 'Rejected malformed search request');
      return empty;
    }
    // Before anything else can refuse this one: clearing the query must stop the search for it too.
    const key: string | undefined =
      request.caller === undefined ? undefined : `${senderId}:${request.caller}`;
    const search: LatestSearch | undefined = key === undefined ? undefined : this.supersede(key);
    try {
      return await this.runConfined(
        request,
        empty,
        (): boolean => key === undefined || this.latest.get(key) === search,
        search,
      );
    } finally {
      if (key !== undefined && this.latest.get(key) === search) {
        this.latest.delete(key);
      }
    }
  }

  /**
   * Stops a caller's search, if it has one running, and makes way for its next.
   * @param key The caller's key.
   * @returns Returns the record of the next search.
   */
  private supersede(key: string): LatestSearch {
    this.latest.get(key)?.cancel?.();
    const search: LatestSearch = { cancel: null };
    this.latest.set(key, search);
    return search;
  }

  /**
   * Confines a validated search to an open root and runs it.
   * @param request The search request.
   * @param empty The response for a search that is refused.
   * @param isCurrent Reports whether the search has not been replaced.
   * @param search The record of the search, for one that can be replaced.
   * @returns Returns the grouped matches.
   */
  private async runConfined(
    request: SearchRequest,
    empty: SearchResponse,
    isCurrent: () => boolean,
    search: LatestSearch | undefined,
  ): Promise<SearchResponse> {
    if (request.query.length === 0 || !this.workspace.isRoot(request.root)) {
      logger.warn('SearchManager.run', 'Rejected empty query or unknown root');
      return empty;
    }
    let targets: readonly string[] = ['.'];
    if (request.paths !== undefined) {
      const confined: readonly string[] | null = await this.confinePaths(
        request.root,
        request.paths,
      );
      if (confined === null) {
        return empty;
      }
      targets = confined;
    }
    // Confining paths is asynchronous, so a later search can have overtaken this one by here.
    if (!isCurrent()) {
      return empty;
    }
    logger.debug('SearchManager', `Searching ${request.root} for "${request.query}"`);
    return this.spawnSearch(request, targets, search);
  }

  /**
   * Confines the paths a search names to its root (#1007), as named and as resolved through any link —
   * a link inside the workspace pointing out of it would otherwise let a search read anywhere the user
   * can — and turns them into the root-relative paths ripgrep is given, so its results stay labelled
   * relative to the root.
   * @param root The validated, open workspace root.
   * @param paths The absolute paths the request names.
   * @returns Returns the root-relative paths, or null when any path is outside the root (or none is
   * named), which refuses the whole search.
   */
  private async confinePaths(
    root: string,
    paths: readonly string[],
  ): Promise<readonly string[] | null> {
    if (paths.length === 0) {
      logger.warn('SearchManager.run', 'Rejected a search naming an empty set of paths');
      return null;
    }
    const resolvedRoot: string = nodePath.resolve(root);
    let realRoot: string;
    try {
      realRoot = await fs.realpath(resolvedRoot);
    } catch (error: unknown) {
      logger.warn('SearchManager.run', `The root ${resolvedRoot} could not be resolved`, error);
      return null;
    }
    const relative: string[] = [];
    for (const path of paths) {
      const resolved: string = nodePath.resolve(path);
      if (!isWithin(resolved, resolvedRoot)) {
        logger.warn('SearchManager.run', `Rejected a search path outside the root: ${path}`);
        return null;
      }
      let real: string;
      try {
        real = await fs.realpath(resolved);
      } catch {
        logger.warn('SearchManager.run', `Rejected a search path that does not exist: ${path}`);
        return null;
      }
      if (!isWithin(real, realRoot)) {
        logger.warn('SearchManager.run', `Rejected a search path linking out of the root: ${path}`);
        return null;
      }
      relative.push(nodePath.relative(resolvedRoot, resolved) || '.');
    }
    return relative;
  }

  /**
   * Determines whether an unknown value is a well-formed {@link SearchRequest}.
   * @param request The value to check.
   * @returns Returns true when the value has the expected shape.
   */
  private isValidRequest(request: unknown): request is SearchRequest {
    if (typeof request !== 'object' || request === null) {
      return false;
    }
    const candidate: Partial<Record<keyof SearchRequest, unknown>> = request;
    return (
      (candidate.caller === undefined || typeof candidate.caller === 'string') &&
      isFileFilter(candidate.files) &&
      isLimits(candidate.limits) &&
      typeof candidate.query === 'string' &&
      typeof candidate.root === 'string' &&
      typeof candidate.caseSensitive === 'boolean' &&
      typeof candidate.wholeWord === 'boolean' &&
      typeof candidate.regexp === 'boolean' &&
      (candidate.paths === undefined ||
        (Array.isArray(candidate.paths) &&
          candidate.paths.every(
            (path: unknown): boolean => typeof path === 'string' && path.length > 0,
          )))
    );
  }

  /**
   * Spawns ripgrep for a validated request and collects its results.
   * @param request The validated search request.
   * @param targets The root-relative paths to search ('.' for the whole root).
   * @param search The record to leave a way of stopping it in, for one that can be replaced.
   * @returns Returns the grouped matches.
   */
  private spawnSearch(
    request: SearchRequest,
    targets: readonly string[],
    search?: LatestSearch,
  ): Promise<SearchResponse> {
    const maxResults: number = request.limits?.maxResults ?? MAX_TOTAL_MATCHES;
    const timeout: number = (request.limits?.timeoutSeconds ?? RG_TIMEOUT_MS / 1000) * 1000;
    return new Promise<SearchResponse>((resolve: (value: SearchResponse) => void): void => {
      const child: ChildProcessWithoutNullStreams = launch.spawn(
        rgPath,
        this.buildArgs(request, targets),
        {
          cwd: request.root,
        },
      );
      const files: Map<string, SearchMatch[]> = new Map<string, SearchMatch[]>();
      const order: string[] = [];
      let total: number = 0;
      let capped: boolean = false;
      let settled: boolean = false;

      const finish: () => void = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        const results: SearchResultFile[] = order.map((relativePath: string): SearchResultFile => ({
          path: nodePath.join(request.root, relativePath),
          relativePath,
          matches: files.get(relativePath) ?? [],
        }));
        logger.trace(
          'SearchManager.spawnSearch',
          `Search complete: ${total} matches in ${results.length} files${capped ? ' (capped)' : ''}`,
        );
        resolve({ files: results, total, capped });
      };

      // A chunk ends wherever the pipe decides, which can be inside a multi-byte character.
      const decoder: StringDecoder = new StringDecoder('utf8');
      const lines: LineSplitter = new LineSplitter({
        onLine: (line: string): void => {
          if (this.consumeLine(line, files, order) && ++total >= maxResults) {
            capped = true;
            logger.warn('SearchManager.spawnSearch', `Capped search at ${maxResults} matches`);
            child.kill();
            finish();
            lines.reset();
          }
        },
      });
      child.stdout.on('data', (chunk: Buffer): void => {
        if (!settled) {
          lines.push(decoder.write(chunk));
        }
      });

      if (search !== undefined) {
        search.cancel = (): void => {
          logger.trace('SearchManager.spawnSearch', 'Stopping a replaced search');
          child.kill();
          finish();
        };
      }

      // No Limit runs until ripgrep is done; a capped search still stops it above.
      const deadline: NodeJS.Timeout | undefined =
        timeout === 0
          ? undefined
          : setTimeout((): void => {
              logger.warn('SearchManager.spawnSearch', `ripgrep timed out after ${timeout}ms`);
              child.kill('SIGKILL');
              finish();
            }, timeout);
      child.on('error', (error: Error): void => {
        logger.error('SearchManager.spawnSearch', 'ripgrep failed', error);
        finish();
      });
      child.on('close', (): void => {
        clearTimeout(deadline);
        finish();
      });
    });
  }

  /**
   * Parses a single ripgrep output line, appending any match it carries to the accumulating results.
   * @param line The raw JSON line.
   * @param files The map of relative path to matches, mutated in place.
   * @param order The list preserving first-seen file order, mutated in place.
   * @returns Returns true when the line contributed a match.
   */
  private consumeLine(line: string, files: Map<string, SearchMatch[]>, order: string[]): boolean {
    if (line.length === 0) {
      return false;
    }
    let event: RipgrepMatchEvent;
    try {
      event = JSON.parse(line) as RipgrepMatchEvent;
    } catch {
      return false;
    }
    if (event.type !== 'match') {
      return false;
    }
    const raw: string | undefined = event.data.path.text;
    if (raw === undefined) {
      return false;
    }
    // ripgrep searches the root as '.', so paths arrive as './src/...'; strip the prefix for display.
    // Named paths (#1007) are handed over root-relative, so they arrive as 'src/...' already.
    const relativePath: string = raw.startsWith('./') ? raw.slice(2) : raw;
    const lineText: string = (event.data.lines.text ?? '').replace(/\r?\n$/, '');
    const submatch: { start: number; end: number; match: { text?: string } } | undefined =
      event.data.submatches[0];
    // ripgrep reports UTF-8 byte offsets; editors count UTF-16 code units, which is what a JavaScript
    // string's length is. Converted, so a match after an accented letter or an emoji puts the caret on
    // the match rather than a few characters past it (#1007).
    const bytes: Buffer = Buffer.from(lineText, 'utf8');
    const toIndex: (offset: number) => number = (offset: number): number =>
      bytes.subarray(0, offset).toString('utf8').length;
    const start: number = toIndex(submatch?.start ?? 0);
    const end: number = toIndex(submatch?.end ?? submatch?.start ?? 0);
    const before: string = lineText.slice(Math.max(0, start - MAX_PREVIEW_LENGTH), start);
    const text: string = submatch?.match.text ?? lineText.slice(start, end);
    const after: string = lineText.slice(end, end + MAX_PREVIEW_LENGTH);
    const match: SearchMatch = {
      line: event.data.line_number,
      column: start + 1,
      before,
      text,
      after,
      occurrences: event.data.submatches.length,
    };
    let matches: SearchMatch[] | undefined = files.get(relativePath);
    if (matches === undefined) {
      matches = [];
      files.set(relativePath, matches);
      order.push(relativePath);
    }
    matches.push(match);
    return true;
  }

  /**
   * Builds the ripgrep argument list for a request. A leading `--` stops flag parsing, so a query
   * beginning with a dash is searched literally rather than treated as an option — and so is a path.
   * @param request The validated search request.
   * @param targets The root-relative paths to search ('.' for the whole root).
   * @returns Returns the argument list.
   */
  private buildArgs(request: SearchRequest, targets: readonly string[]): string[] {
    const args: string[] = ['--json', `--max-count=${MAX_MATCHES_PER_FILE}`];
    args.push(request.caseSensitive ? '--case-sensitive' : '--ignore-case');
    if (request.wholeWord) {
      args.push('--word-regexp');
    }
    if (!request.regexp) {
      args.push('--fixed-strings');
    }
    args.push(...fileArgs(request.files), ...limitArgs(request.limits));
    args.push('--', request.query, ...targets);
    return args;
  }
}

/**
 * Determines whether a value is a list of strings.
 * @param value The value to check.
 * @returns Returns true when it is.
 */
function isStringList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((entry: unknown): boolean => typeof entry === 'string')
  );
}

/**
 * Determines whether a value is absent or a well-formed {@link SearchFileFilter}.
 * @param value The value to check.
 * @returns Returns true when it can be used.
 */
function isFileFilter(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate: Partial<Record<keyof SearchFileFilter, unknown>> = value;
  return (
    (candidate.include === undefined || isStringList(candidate.include)) &&
    (candidate.exclude === undefined || isStringList(candidate.exclude))
  );
}

/**
 * Determines whether a value is absent or a well-formed {@link SearchLimits}: every number whole and
 * not negative, as each ends up in a ripgrep flag or a timer, and a result cap above nothing.
 * @param value The value to check.
 * @returns Returns true when it can be used.
 */
function isLimits(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate: Partial<Record<keyof SearchLimits, unknown>> = value;
  const count: (entry: unknown) => boolean = (entry: unknown): boolean =>
    entry === undefined || (Number.isSafeInteger(entry) && (entry as number) >= 0);
  return (
    count(candidate.maxResults) &&
    candidate.maxResults !== 0 &&
    count(candidate.timeoutSeconds) &&
    count(candidate.maxFileSizeMegabytes)
  );
}

/**
 * Builds the ripgrep flags for which files a search reads. A pattern travels inside its flag, so one
 * beginning with a dash is not read as an option of its own.
 * @param files The filter, if any.
 * @returns Returns the flags.
 */
function fileArgs(files: SearchFileFilter | undefined): string[] {
  const args: string[] = [];
  if (files?.ignored === true) {
    args.push('--no-ignore');
  }
  if (files?.hidden === true || files?.excluded === true) {
    args.push('--hidden');
  }
  args.push(...(files?.include ?? []).map((pattern: string): string => `--glob=${pattern}`));
  if (files?.excluded !== true) {
    args.push(...EXCLUDED_FOLDERS.map((folder: string): string => `--glob=!${folder}`));
    // A worktree kept inside the repository is a whole other copy of its files (#1677).
    args.push(...WORKTREE_FOLDERS.map((folder: string): string => `--glob=!**/${folder}`));
  }
  args.push(...(files?.exclude ?? []).map((pattern: string): string => `--glob=!${pattern}`));
  return args;
}

/**
 * Builds the ripgrep flags for the limits a search runs under.
 * @param limits The limits, if any.
 * @returns Returns the flags.
 */
function limitArgs(limits: SearchLimits | undefined): string[] {
  const size: number = limits?.maxFileSizeMegabytes ?? 0;
  return [
    ...(size > 0 ? [`--max-filesize=${size}M`] : []),
    ...(limits?.followSymlinks === true ? ['--follow'] : []),
  ];
}

/**
 * Determines whether a resolved path is a directory or lies inside it.
 * @param target The resolved path.
 * @param directory The resolved directory.
 * @returns Returns true when the path is the directory or inside it.
 */
function isWithin(target: string, directory: string): boolean {
  return target === directory || target.startsWith(directory + nodePath.sep);
}
