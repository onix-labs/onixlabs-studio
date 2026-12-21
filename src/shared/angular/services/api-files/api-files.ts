import { inject, Service } from '@angular/core';
import {
  API_DOCUMENT_KIND,
  API_DOCUMENT_VERSION,
  ApiDocument,
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
} from '@shared/api/api-client-types';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import { ApiCollectionReadOutcome, isCollectionRootName } from '@shared/api/api-collections';
import { migrateApiDocument } from '@shared/api/api-document-migration';
import type { Bridge } from '@shared/api/bridge';
import { FileInfo } from '@shared/api/file-channels';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { RecentItems } from '@shared/angular/services/recent-items/recent-items';
import { OpenOptions, Tab } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';

/**
 * An API document read from disk, paired with the file it came from.
 */
export interface OpenApiDocument {
  /**
   * Gets the absolute path the document was read from.
   */
  readonly path: string;

  /**
   * Gets the file name, shown as the tab's title.
   */
  readonly fileName: string;

  /**
   * Gets the parsed document.
   */
  readonly document: ApiDocument;
}

/**
 * The most skipped files a notice names; the rest are counted.
 */
const MAX_SKIPPED_SHOWN: number = 5;

/**
 * Names an API document the way a tab and a recent item show it: a `*.api.json` by its file name, a
 * collection folder (#1675) by its folder's, since every one of those is `opencollection.yml`.
 * @param path The document's absolute path.
 * @returns Returns the name.
 */
export function displayNameOf(path: string): string {
  const parts: readonly string[] = path.split(/[\\/]/);
  const name: string = parts[parts.length - 1] ?? path;
  return isCollectionRootName(name) && parts.length > 1 ? parts[parts.length - 2] : name;
}

/**
 * Bridges opening an API document on disk to the API Explorer tab that hosts it — the direct analog of
 * {@link import('../workspaces/workspaces').Workspaces} for directory tabs, and the same shape: the
 * parsed document is stashed under the new tab's id and the owning view consumes it once on init.
 *
 * The parse lives here rather than in the view because routing depends on it. A `*.api.json` whose
 * contents are not an API document (a truncated file, someone else's schema, a name collision) is not
 * opened as one at all: {@link open} declines it, and the shared file opener falls through to the text
 * editor — which is exactly where a user needs to be to fix it. So is an `opencollection.yml` whose
 * folder isn't one Studio wrote.
 *
 * It names no feature: it opens a tab of a type the shell already knows and hands over a document
 * described by the shared API contract.
 */
@Service()
export class ApiFiles {
  /**
   * Holds the top-level tab registry.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the recent-items registry, so an opened API document is offered on the welcome screen.
   */
  private readonly recentItems: RecentItems = inject(RecentItems);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the notifications that say which files of a collection folder were left out.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the IPC transport a collection folder is read through, or undefined outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the pending document for each API tab, keyed by tab id, until its view consumes it.
   */
  private readonly pending: Map<string, OpenApiDocument> = new Map<string, OpenApiDocument>();

  /**
   * Opens an API document as a tab, activating the tab that already holds the file rather than opening
   * a second one. A file that does not parse as an API document is declined. An `opencollection.yml`
   * opens the whole OpenCollection folder it heads, which the main process reads (#1675).
   * @param fileInfo The file to open, already read.
   * @param options How to open it; in the background, no tab is brought forward.
   * @returns Returns a promise resolving true when the document was opened or re-activated;
   * otherwise, false.
   */
  public async open(fileInfo: FileInfo, options?: OpenOptions): Promise<boolean> {
    const collection: boolean = isCollectionRootName(fileInfo.path);
    const parsed: ApiDocument | null = collection ? null : this.parse(fileInfo.content);
    // A tab already holding the file is brought forward without the folder being read again.
    const existing: Tab | undefined = this.tabs.findByResource('api-explorer', fileInfo.path);
    if (
      existing !== undefined &&
      (collection ? this.isStudioCollection(fileInfo.content) : parsed !== null)
    ) {
      this.recentItems.record(fileInfo.path, displayNameOf(fileInfo.path), 'api');
      if (options?.background !== true) {
        this.tabs.activate(existing.id);
      }
      this.log.debug('ApiFiles', `Reused API tab for '${fileInfo.name}'`, existing.id);
      return true;
    }
    const document: ApiDocument | null = collection ? await this.readCollection(fileInfo) : parsed;
    if (document === null) {
      this.log.warn(
        'ApiFiles',
        'Not an API document; leaving it to the text editor',
        fileInfo.path,
      );
      return false;
    }
    const name: string = displayNameOf(fileInfo.path);
    this.recentItems.record(fileInfo.path, name, 'api');

    const tab: Tab = this.tabs.open('api-explorer', fileInfo.path, options);
    this.tabs.rename(tab.id, name);
    this.pending.set(tab.id, { path: fileInfo.path, fileName: name, document });
    this.log.info('ApiFiles', `Opened API document '${name}'`, tab.id, fileInfo.path);
    return true;
  }

  /**
   * Determines, from its text alone, whether an `opencollection.yml` is one Studio wrote: it names
   * Studio's moniker as its kind. Cheap, so a collection of another tool's isn't sent to main to be
   * read as a folder when it is plainly not one of Studio's.
   * @param text The file's text.
   * @returns Returns true when it is.
   */
  private isStudioCollection(text: string): boolean {
    return text.includes(`kind: ${API_DOCUMENT_KIND}`);
  }

  /**
   * Has the main process read the OpenCollection folder an `opencollection.yml` heads (#1675).
   * @param fileInfo The `opencollection.yml`, already read.
   * @returns Returns a promise resolving the document, or null when the folder isn't one Studio
   * opens: another tool's collection, one from a newer build, or one that can't be read.
   */
  private async readCollection(fileInfo: FileInfo): Promise<ApiDocument | null> {
    if (this.bridge === undefined || !this.isStudioCollection(fileInfo.content)) {
      return null;
    }
    let outcome: ApiCollectionReadOutcome;
    try {
      outcome = await this.bridge.invoke<ApiCollectionReadOutcome>(
        ApiClientChannel.ReadCollection,
        fileInfo.path,
      );
    } catch (error: unknown) {
      this.log.warn('ApiFiles', 'Could not read the collection folder', fileInfo.path, error);
      return null;
    }
    if (outcome.kind !== 'read') {
      this.log.warn('ApiFiles', 'Not a collection folder Studio opens', {
        path: fileInfo.path,
        outcome: outcome.kind,
        detail: outcome.detail,
      });
      return null;
    }
    if (outcome.skipped.length > 0) {
      this.tellSkipped(displayNameOf(fileInfo.path), outcome.skipped);
    }
    return this.fromValue(outcome.document);
  }

  /**
   * Says which files of a collection folder were left out — a request that stopped being YAML after a
   * merge conflict, a file too big to read — so a request missing from the tree isn't a mystery. The
   * files are left as they are: a save neither writes over them nor removes them.
   * @param name The collection's name.
   * @param skipped Their paths within the folder.
   */
  private tellSkipped(name: string, skipped: readonly string[]): void {
    const shown: string = skipped.slice(0, MAX_SKIPPED_SHOWN).join(', ');
    const more: number = skipped.length - MAX_SKIPPED_SHOWN;
    const files: string = more > 0 ? `${shown} (+${more})` : shown;
    this.log.warn('ApiFiles', 'Files of a collection folder were left out', skipped);
    this.notifications.notify({
      severity: 'warning',
      title: $localize`:Title of the notice when some files of an API collection folder couldn't be read; the placeholder is the collection's name:Some files of ${name}:name: weren’t read`,
      detail: $localize`:Detail of the notice when some files of an API collection folder couldn't be read; the placeholder lists their paths:${files}:files: couldn’t be read — a merge conflict, or a file too big. They’re left as they are; fix them and open the collection again.`,
    });
  }

  /**
   * Consumes the document an API tab was opened with, if any, clearing it so it is used once.
   * @param tabId The API tab's id.
   * @returns Returns the stashed document, or undefined when the tab was opened empty.
   */
  public takeInitial(tabId: string): OpenApiDocument | undefined {
    const pending: OpenApiDocument | undefined = this.pending.get(tabId);
    this.pending.delete(tabId);
    return pending;
  }

  /**
   * Reads an API document from text, verifying the moniker and that every collection it claims is
   * actually there. Anything else — malformed JSON, a foreign schema, a newer version this build
   * cannot read — is rejected rather than half-loaded.
   * @param text The file's contents.
   * @returns Returns the document, or null when the text is not one this build can open.
   */
  public parse(text: string): ApiDocument | null {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return null;
    }
    return this.fromValue(raw);
  }

  /**
   * Reads an API document from a parsed value, as {@link parse} does from text.
   * @param raw The value.
   * @returns Returns the document, or null when the value is not one this build can open.
   */
  private fromValue(raw: unknown): ApiDocument | null {
    if (typeof raw !== 'object' || raw === null) {
      return null;
    }
    const candidate: Partial<ApiDocument> = raw;
    if (candidate.kind !== API_DOCUMENT_KIND) {
      return null;
    }
    if (typeof candidate.version !== 'number' || candidate.version > API_DOCUMENT_VERSION) {
      this.log.warn(
        'ApiFiles',
        'API document is from a newer version of Studio',
        candidate.version,
      );
      return null;
    }
    if (
      !Array.isArray(candidate.folders) ||
      !Array.isArray(candidate.requests) ||
      !Array.isArray(candidate.environments)
    ) {
      return null;
    }
    return migrateApiDocument({
      kind: API_DOCUMENT_KIND,
      version: candidate.version,
      id: candidate.id,
      folders: candidate.folders as readonly ApiFolder[],
      requests: candidate.requests as readonly ApiRequest[],
      environments: candidate.environments as readonly ApiEnvironment[],
      activeEnvironmentId: candidate.activeEnvironmentId ?? null,
    });
  }
}
