import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Log } from '@shared/angular/services/log/log';
import { Repository } from '@shared/angular/services/repository/repository';
import type { GitBranch } from '@shared/angular/services/repository/repository-data';
import type { VcsWorktree } from '@shared/api/version-control-protocol';
import { STUDIO_WORKTREES_FOLDER, WorktreeRepository } from '../worktree-repository';

/**
 * The names a worktree's folder may have: letters, digits, dots, dashes and underscores, but never `.`
 * or `..`, which would name {@link STUDIO_WORKTREES_FOLDER} itself or the folder above it.
 */
const WORKTREE_FOLDER_NAME: RegExp = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
/**
 * Names whether a new worktree gets a branch of its own, or one that exists.
 */
export type WorktreeBranchChoice = 'new' | 'existing';

/**
 * The workspace's git worktree dialogs (#1677): New Worktree — a branch made for it from a base, or one
 * that exists and no worktree has checked out, in a folder of {@link STUDIO_WORKTREES_FOLDER} — and the
 * removal questions, the second asked only when git will not remove one holding changes. Their requests
 * are held by the view's {@link WorktreeRepository}.
 */
@Component({
  selector: 'app-worktree-dialogs',
  imports: [Button, ButtonRow, Dropdown, Modal, ModalContent, TextField],
  templateUrl: './worktree-dialogs.html',
  styleUrl: './worktree-dialogs.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WorktreeDialogs {
  /**
   * Gets the folder new worktrees go in, exposed for the template.
   */
  protected readonly folderRoot: string = STUDIO_WORKTREES_FOLDER;

  /**
   * Holds the view's worktrees, whose requests open these dialogs.
   */
  protected readonly worktrees: WorktreeRepository = inject(WorktreeRepository);

  /**
   * Holds the view's repository, whose branches the dialog offers.
   */
  private readonly repository: Repository = inject(Repository);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds whether the new worktree gets a branch of its own, or one that exists.
   */
  protected readonly choice: WritableSignal<WorktreeBranchChoice> =
    signal<WorktreeBranchChoice>('new');

  /**
   * Holds the new branch's name.
   */
  protected readonly newBranch: WritableSignal<string> = signal<string>('');

  /**
   * Holds the branch a new one is made from.
   */
  protected readonly base: WritableSignal<string> = signal<string>('');

  /**
   * Holds the existing branch chosen.
   */
  protected readonly existing: WritableSignal<string> = signal<string>('');

  /**
   * Holds the folder name, or null while it follows the branch.
   */
  private readonly folderEdit: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds why the last attempt failed, in git's words, or null.
   */
  protected readonly failure: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the choice between a new branch and an existing one.
   */
  protected readonly choiceOptions: readonly DropdownOption[] = [
    { value: 'new', label: 'New branch' },
    { value: 'existing', label: 'Existing branch' },
  ];

  /**
   * Gets every local branch, which a new one may be made from.
   */
  protected readonly baseOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] =>
      this.repository
        .branches()
        .map((branch: GitBranch): DropdownOption => ({ value: branch.name, label: branch.name })),
  );

  /**
   * Gets the local branches no worktree has checked out, which git lets a new worktree check out.
   */
  protected readonly freeOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] =>
      this.repository
        .branches()
        .filter(
          (branch: GitBranch): boolean => !branch.current && branch.otherWorktree === undefined,
        )
        .map((branch: GitBranch): DropdownOption => ({ value: branch.name, label: branch.name })),
  );

  /**
   * Gets the branch the new worktree checks out.
   */
  protected readonly branch: Signal<string> = computed((): string =>
    this.choice() === 'new' ? this.newBranch().trim() : this.existing(),
  );

  /**
   * Gets the new worktree's folder name: the one typed, else one made from the branch.
   */
  protected readonly folder: Signal<string> = computed(
    (): string => this.folderEdit() ?? folderFor(this.branch()),
  );

  /**
   * Gets why the dialog cannot be confirmed yet, or null when it can.
   */
  protected readonly problem: Signal<string | null> = computed((): string | null => {
    const branch: string = this.branch();
    if (branch.length === 0) {
      return this.choice() === 'new' ? null : 'No branch is free to check out.';
    }
    if (
      this.choice() === 'new' &&
      this.repository.branches().some((existing: GitBranch): boolean => existing.name === branch)
    ) {
      return 'A branch with this name already exists.';
    }
    const folder: string = this.folder();
    if (!WORKTREE_FOLDER_NAME.test(folder)) {
      return 'The folder name may use letters, digits, dots, dashes and underscores.';
    }
    if (
      this.repository
        .worktrees()
        .some(
          (worktree: VcsWorktree): boolean =>
            worktree.path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').slice(-3).join('/') ===
            `${STUDIO_WORKTREES_FOLDER}/${folder}`,
        )
    ) {
      return 'A worktree already uses this folder.';
    }
    return null;
  });

  /**
   * Gets whether the dialog can be confirmed.
   */
  protected readonly canCreate: Signal<boolean> = computed(
    (): boolean => this.branch().length > 0 && this.problem() === null && !this.worktrees.busy(),
  );

  public constructor() {
    effect((): void => {
      if (this.worktrees.addOpen()) {
        untracked((): void => this.prepare());
      }
    });
  }

  /**
   * Records the folder name as it is typed; emptied, it follows the branch again.
   * @param value The name.
   */
  protected onFolder(value: string): void {
    this.folderEdit.set(value.trim().length === 0 ? null : value.trim());
  }

  /**
   * Adds the worktree, keeping the dialog open with git's reason when it fails.
   */
  protected async confirmAdd(): Promise<void> {
    if (!this.canCreate()) {
      return;
    }
    const create: boolean = this.choice() === 'new';
    this.failure.set(null);
    this.log.info('workspace.worktrees', `Add worktree on ${this.branch()}`, this.folder());
    const failure: string | null = await this.worktrees.add({
      branch: this.branch(),
      create,
      ...(create && this.base().length > 0 ? { base: this.base() } : {}),
      folder: this.folder(),
    });
    this.failure.set(failure);
  }

  /**
   * Closes the New Worktree dialog.
   */
  protected cancelAdd(): void {
    this.worktrees.addOpen.set(false);
  }

  /**
   * Closes the removal question.
   */
  protected cancelRemove(): void {
    this.worktrees.removeTarget.set(null);
    this.worktrees.forceTarget.set(null);
  }

  /**
   * Sets the dialog up afresh: a new branch, made from the one checked out.
   */
  private prepare(): void {
    this.log.debug('workspace.worktrees', 'Open New Worktree');
    const current: string = this.repository.currentBranch()?.name ?? '';
    this.choice.set('new');
    this.newBranch.set('');
    this.base.set(current);
    this.existing.set(this.freeOptions()[0]?.value ?? '');
    this.folderEdit.set(null);
    this.failure.set(null);
  }
}

/**
 * Makes a folder name from a branch: its last part, in the characters a folder name keeps.
 * @param branch The branch.
 * @returns Returns the folder name, empty for no branch.
 */
export function folderFor(branch: string): string {
  return branch
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
}
