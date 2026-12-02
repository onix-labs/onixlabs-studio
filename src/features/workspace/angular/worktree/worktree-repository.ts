import { computed, effect, inject, Service, Signal, signal, WritableSignal } from '@angular/core';
import type { SourceControlClient } from '@shared/api/source-control-channels';
import type { VcsWorktree, VersionControlResponse } from '@shared/api/version-control-protocol';
import { FileOpener } from '@shared/angular/services/file-opener/file-opener';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { Repository } from '@shared/angular/services/repository/repository';
import type {
  RepositoryWorktree,
  RepositoryWorktrees,
} from '@shared/angular/services/repository-worktrees/repository-worktrees';
import type { MutationResult } from '@shared/angular/services/source-control/source-control-provider';
import { SourceControl } from '@shared/angular/services/source-control/source-control';

/**
 * The folder, relative to a repository's root, Studio keeps the worktrees it makes in (#1677): inside the
 * repository, as Claude Code keeps its own in `.claude/worktrees`, and kept out of the repository's own
 * version control in this clone only.
 */
export const STUDIO_WORKTREES_FOLDER: string = '.studio/worktrees';

/**
 * Describes how many changes another worktree holds.
 */
interface WorktreeChanges {
  /**
   * Gets the worktree's directory.
   */
  readonly path: string;

  /**
   * Gets its changed entries: staged, unstaged and conflicted.
   */
  readonly changes: number;
}

/**
 * Describes a new worktree, as the New Worktree dialog asks for it.
 */
export interface NewWorktree {
  /**
   * Gets its branch.
   */
  readonly branch: string;

  /**
   * Gets whether the branch is made for it, rather than one that exists.
   */
  readonly create: boolean;

  /**
   * Gets the branch a new one is made from, or undefined for the current head.
   */
  readonly base?: string;

  /**
   * Gets the name of its folder in {@link STUDIO_WORKTREES_FOLDER}.
   */
  readonly folder: string;
}

/**
 * Serves the Repository panel's git worktrees for one workspace view (#1677): every worktree git knows of
 * — made by Studio, by git itself, or by an agent — the one this view shows among them, and the New
 * Worktree and Remove Worktree dialogs (rendered by `WorktreeDialogs`, which reads the requests held
 * here).
 *
 * Provided per view, beside the view's own repository, because "the current worktree" is the one THIS
 * view shows. Another opens as a workspace of its own.
 */
@Service()
export class WorktreeRepository implements RepositoryWorktrees {
  /**
   * Holds the view's repository.
   */
  private readonly repository: Repository = inject(Repository);

  /**
   * Holds the version-control client another worktree's changes are read through.
   */
  private readonly sourceControl: SourceControl = inject(SourceControl);

  /**
   * Holds the opener a worktree is opened as a workspace through.
   */
  private readonly fileOpener: FileOpener = inject(FileOpener);

  /**
   * Holds the notifications a failure is reported through.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the changes counted in each worktree other than this view's, by directory.
   */
  private readonly otherChanges: WritableSignal<ReadonlyMap<string, number>> = signal<
    ReadonlyMap<string, number>
  >(new Map<string, number>());

  /**
   * Holds the number of the newest count of the other worktrees' changes, so an older one landing late
   * is dropped.
   */
  private counting: number = 0;

  /**
   * Holds whether a worktree is being added or removed.
   */
  private readonly busySignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds whether the New Worktree dialog is open.
   */
  public readonly addOpen: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the worktree awaiting removal confirmation, or null while that dialog is closed.
   */
  public readonly removeTarget: WritableSignal<RepositoryWorktree | null> =
    signal<RepositoryWorktree | null>(null);

  /**
   * Holds the worktree git would not remove for the changes it holds, awaiting "Remove Anyway", or null.
   */
  public readonly forceTarget: WritableSignal<RepositoryWorktree | null> =
    signal<RepositoryWorktree | null>(null);

  /**
   * Gets the repository's root, which the current worktree is.
   */
  private readonly root: Signal<string | null> = computed(
    (): string | null => this.repository.info()?.root ?? null,
  );

  /**
   * Gets the worktrees, or null while the repository has only its main one.
   */
  public readonly worktrees: Signal<readonly RepositoryWorktree[] | null> = computed(
    (): readonly RepositoryWorktree[] | null => {
      const listed: readonly VcsWorktree[] = this.repository.worktrees();
      if (listed.length < 2) {
        return null;
      }
      const root: string | null = this.root();
      const others: ReadonlyMap<string, number> = this.otherChanges();
      return listed.map((worktree: VcsWorktree): RepositoryWorktree => {
        const current: boolean = root !== null && samePath(worktree.path, root);
        return {
          id: worktree.path,
          label: folderName(worktree.path),
          path: worktree.path,
          branch: worktree.branch,
          changes: current ? this.repository.changeCount() : (others.get(worktree.path) ?? null),
          current,
          main: worktree.main,
          missing: worktree.prunable,
        };
      });
    },
  );

  /**
   * Gets a value indicating whether a worktree can be added: the repository's version-control system
   * has them.
   */
  public readonly canAdd: Signal<boolean> = computed(
    (): boolean => this.root() !== null && this.repository.supports('worktrees'),
  );

  /**
   * Gets a value indicating whether a worktree is being added or removed.
   */
  public readonly busy: Signal<boolean> = this.busySignal.asReadonly();

  /**
   * Gets a value indicating whether any worktree's directory is gone, so pruning would forget it.
   */
  public readonly canPrune: Signal<boolean> = computed((): boolean =>
    this.repository.worktrees().some((worktree: VcsWorktree): boolean => worktree.prunable),
  );

  public constructor() {
    // Each time the worktrees are read, the others' changes are counted again.
    effect((): void => {
      const listed: readonly VcsWorktree[] = this.repository.worktrees();
      const root: string | null = this.root();
      void this.countOthers(listed, root);
    });
  }

  /**
   * Opens a worktree as a workspace of its own. One outside every open folder cannot be opened from
   * here, which the user is told, with the way to open it.
   * @param id The worktree's identifier: its directory.
   */
  public open(id: string): void {
    void this.openFolder(id);
  }

  /**
   * Opens the New Worktree dialog.
   */
  public requestAdd(): void {
    if (this.canAdd()) {
      this.addOpen.set(true);
    }
  }

  /**
   * Opens the removal confirmation for a worktree: never the main one, nor the one this view shows.
   * @param id The worktree's identifier.
   */
  public requestRemove(id: string): void {
    const worktree: RepositoryWorktree | undefined = this.worktrees()?.find(
      (candidate: RepositoryWorktree): boolean => candidate.id === id,
    );
    if (worktree === undefined || worktree.main || worktree.current) {
      return;
    }
    if (this.refuseNested(worktree)) {
      return;
    }
    this.removeTarget.set(worktree);
  }

  /**
   * Forgets the worktrees whose directories are gone, so their branches can be checked out again.
   */
  public prune(): void {
    if (!this.canPrune()) {
      return;
    }
    void this.repository.pruneWorktrees().then((result: MutationResult): void => {
      if (!result.success) {
        this.notifications.notify({
          severity: 'error',
          title: 'Could not prune the missing worktrees',
          detail: result.error ?? 'Git did not prune them.',
        });
      }
    });
  }

  /**
   * Re-reads the worktrees and their changes.
   */
  public refresh(): void {
    void this.repository.refresh();
  }

  /**
   * Adds a worktree in {@link STUDIO_WORKTREES_FOLDER}, kept out of the repository's own version control,
   * and opens it as a workspace.
   * @param worktree The worktree to add.
   * @returns Returns the failure to show, or null once it is added.
   */
  public async add(worktree: NewWorktree): Promise<string | null> {
    const root: string | null = this.mainRoot();
    if (root === null) {
      return 'No repository is open.';
    }
    const path: string = `${root.replace(/[\\/]+$/, '')}/${STUDIO_WORKTREES_FOLDER}/${worktree.folder}`;
    this.busySignal.set(true);
    try {
      const result: MutationResult = await this.repository.addWorktree({
        path,
        branch: worktree.branch,
        ...(worktree.create ? { create: true } : {}),
        ...(worktree.create && worktree.base !== undefined ? { base: worktree.base } : {}),
        exclude: STUDIO_WORKTREES_FOLDER,
      });
      if (!result.success) {
        return result.error ?? 'Git did not add the worktree.';
      }
    } finally {
      this.busySignal.set(false);
    }
    this.addOpen.set(false);
    this.log.info('WorktreeRepository', `Added worktree '${worktree.folder}'`, worktree.branch);
    await this.openFolder(path);
    return null;
  }

  /**
   * Removes the worktree awaiting confirmation. Git refuses one holding changes unless forced, and that
   * refusal becomes the "Remove Anyway" question rather than a failure.
   * @param force Whether to remove it whatever changes it holds.
   */
  public async remove(force: boolean): Promise<void> {
    const worktree: RepositoryWorktree | null = force ? this.forceTarget() : this.removeTarget();
    this.removeTarget.set(null);
    this.forceTarget.set(null);
    if (worktree === null || this.refuseNested(worktree)) {
      return;
    }
    this.busySignal.set(true);
    let result: MutationResult;
    try {
      result = await this.repository.removeWorktree(worktree.path, force);
    } finally {
      this.busySignal.set(false);
    }
    if (result.success) {
      this.log.info('WorktreeRepository', `Removed worktree '${worktree.label}'`);
      return;
    }
    if (!force && holdsChanges(result.error)) {
      this.forceTarget.set(worktree);
      return;
    }
    this.notifications.notify({
      severity: 'error',
      title: `Could not remove ${worktree.label}`,
      detail: result.error ?? 'Git did not remove the worktree.',
    });
  }

  /**
   * Gets the repository's main worktree, which new worktrees are made inside: one made inside a linked
   * worktree would be lost with it when that one is removed.
   * @returns Returns its directory, or the view's own root before the worktrees are read.
   */
  private mainRoot(): string | null {
    return (
      this.repository.worktrees().find((worktree: VcsWorktree): boolean => worktree.main)?.path ??
      this.root()
    );
  }

  /**
   * Refuses to remove a worktree another one sits inside, which git would delete with it — the other's
   * files ignored in it, so not counted as changes — telling the user why.
   * @param worktree The worktree to remove.
   * @returns Returns true when it is refused.
   */
  private refuseNested(worktree: RepositoryWorktree): boolean {
    const inside: VcsWorktree | undefined = this.repository
      .worktrees()
      .find(
        (other: VcsWorktree): boolean =>
          !samePath(other.path, worktree.path) && isWithin(other.path, worktree.path),
      );
    if (inside === undefined) {
      return false;
    }
    this.notifications.notify({
      severity: 'error',
      title: `Could not remove ${worktree.label}`,
      detail: `The worktree ${folderName(inside.path)} is inside it, at ${inside.path}, and would be deleted with it. Remove that one first.`,
    });
    return true;
  }

  /**
   * Opens a folder as a workspace, telling the user when it cannot be opened from here.
   * @param path The folder.
   */
  private async openFolder(path: string): Promise<void> {
    if (await this.fileOpener.openDirectoryPath(path)) {
      return;
    }
    this.notifications.notify({
      severity: 'info',
      title: `Open ${folderName(path)} with Open Directory`,
      detail: `It is outside the folders Studio has open, so open ${path} from Open Directory or File.`,
    });
  }

  /**
   * Counts the changes in every worktree but this view's. One outside every open folder, or not trusted,
   * cannot be read, and shows no count.
   * @param listed The worktrees.
   * @param root This view's worktree.
   */
  private async countOthers(listed: readonly VcsWorktree[], root: string | null): Promise<void> {
    const count: number = ++this.counting;
    const others: readonly VcsWorktree[] = listed.filter(
      (worktree: VcsWorktree): boolean =>
        !worktree.prunable && (root === null || !samePath(worktree.path, root)),
    );
    const client: SourceControlClient | undefined = this.sourceControl.client;
    const counted: readonly (WorktreeChanges | null)[] = await Promise.all(
      others.map(async (worktree: VcsWorktree): Promise<WorktreeChanges | null> => {
        if (client === undefined) {
          return null;
        }
        try {
          const response: VersionControlResponse<'status'> = await client.request(
            worktree.path,
            'status',
            {},
          );
          return response.ok
            ? {
                path: worktree.path,
                changes:
                  response.result.staged.length +
                  response.result.unstaged.length +
                  response.result.conflicted.length,
              }
            : null;
        } catch {
          return null;
        }
      }),
    );
    if (count !== this.counting) {
      return;
    }
    this.otherChanges.set(
      new Map<string, number>(
        counted
          .filter((entry: WorktreeChanges | null): entry is WorktreeChanges => entry !== null)
          .map((entry: WorktreeChanges): [string, number] => [entry.path, entry.changes]),
      ),
    );
  }
}

/**
 * Gets the name of a folder: the last part of its path.
 * @param path The folder.
 * @returns Returns its name.
 */
function folderName(path: string): string {
  return (
    path
      .split(/[\\/]/)
      .filter((part: string): boolean => part.length > 0)
      .pop() ?? path
  );
}

/**
 * Determines whether two paths name the same folder, whichever separators they use.
 * @param left One path.
 * @param right The other.
 * @returns Returns true when they do.
 */
function samePath(left: string, right: string): boolean {
  const normal: (path: string) => string = (path: string): string =>
    path.replace(/\\/g, '/').replace(/\/+$/, '');
  return normal(left) === normal(right);
}

/**
 * Determines whether git refused to remove a worktree for what it holds: changes, or untracked files.
 * @param error Git's reason.
 * @returns Returns true when it did.
 */
function holdsChanges(error: string | undefined): boolean {
  // A locked worktree is refused too, but forcing once does not move git: its own message is shown.
  return (
    error !== undefined &&
    !/locked/i.test(error) &&
    /modified or untracked files|contains modified|--force/i.test(error)
  );
}

/**
 * Determines whether one folder lies inside another, whichever separators they use.
 * @param inner The folder that may be inside.
 * @param outer The folder it may be inside.
 * @returns Returns true when it does.
 */
function isWithin(inner: string, outer: string): boolean {
  const normal: (path: string) => string = (path: string): string =>
    path.replace(/\\/g, '/').replace(/\/+$/, '');
  return normal(inner).startsWith(`${normal(outer)}/`);
}
