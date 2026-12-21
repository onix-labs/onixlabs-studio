import { InjectionToken, Signal } from '@angular/core';

/**
 * One of the repository's git worktrees, as the Repository panel's Local section lists it (#1677): where
 * it is, the branch it has checked out, and how many changes it holds.
 */
export interface RepositoryWorktree {
  /**
   * Gets the worktree's stable identifier: its directory.
   */
  readonly id: string;

  /**
   * Gets the worktree's display label: its folder's name.
   */
  readonly label: string;

  /**
   * Gets the worktree's directory, for opening, revealing and copying.
   */
  readonly path: string;

  /**
   * Gets the branch it has checked out, or null when its head is detached.
   */
  readonly branch: string | null;

  /**
   * Gets the number of changed working-tree entries, or null while it cannot be read — a worktree
   * outside every open folder, or one not trusted.
   */
  readonly changes: number | null;

  /**
   * Gets a value indicating whether this is the worktree the view shows.
   */
  readonly current: boolean;

  /**
   * Gets a value indicating whether this is the repository's main worktree, which cannot be removed.
   */
  readonly main: boolean;

  /**
   * Gets a value indicating whether its directory is gone, so git would forget it on pruning.
   */
  readonly missing: boolean;
}

/**
 * The repository's git worktrees, as the Repository panel reads and acts on them (#1677). A seam: the
 * panel is shared, while worktrees are the workspace feature's — so the feature provides this, and a
 * view without it reads as a repository with one checkout.
 */
export interface RepositoryWorktrees {
  /**
   * Gets the worktrees, the main one first, or null while the repository has only its main one (or its
   * version-control system has none), when Local lists only branches.
   */
  readonly worktrees: Signal<readonly RepositoryWorktree[] | null>;

  /**
   * Gets a value indicating whether a worktree can be added: the repository's version-control system
   * has them.
   */
  readonly canAdd: Signal<boolean>;

  /**
   * Gets a value indicating whether a worktree is being added or removed.
   */
  readonly busy: Signal<boolean>;

  /**
   * Gets a value indicating whether any worktree's directory is gone, so pruning would forget it.
   */
  readonly canPrune: Signal<boolean>;

  /**
   * Opens a worktree as a workspace of its own.
   * @param id The worktree's identifier.
   */
  open(id: string): void;

  /**
   * Asks for a new worktree: the feature puts its New Worktree dialog in front of the user.
   */
  requestAdd(): void;

  /**
   * Asks to remove a worktree: the feature confirms with the user first. Ignored for the main one.
   * @param id The worktree's identifier.
   */
  requestRemove(id: string): void;

  /**
   * Forgets the worktrees whose directories are gone, so their branches can be checked out again. A
   * failure is reported by the feature.
   */
  prune(): void;

  /**
   * Re-reads the worktrees and their changes.
   */
  refresh(): void;
}

/**
 * Provides the view's {@link RepositoryWorktrees}. Optional: a view that does not provide it shows a
 * repository with one checkout.
 */
export const REPOSITORY_WORKTREES: InjectionToken<RepositoryWorktrees> =
  new InjectionToken<RepositoryWorktrees>('REPOSITORY_WORKTREES');
