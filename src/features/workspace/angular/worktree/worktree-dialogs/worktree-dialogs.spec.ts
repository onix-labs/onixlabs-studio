import { signal, Signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Repository } from '@shared/angular/services/repository/repository';
import type { GitBranch } from '@shared/angular/services/repository/repository-data';
import type { VcsWorktree } from '@shared/api/version-control-protocol';
import type { RepositoryWorktree } from '@shared/angular/services/repository-worktrees/repository-worktrees';
import { NewWorktree, WorktreeRepository } from '../worktree-repository';
import { folderFor, WorktreeDialogs } from './worktree-dialogs';

/**
 * The dialog's state the tests drive, as its template does.
 */
interface DialogState {
  readonly choice: WritableSignal<'new' | 'existing'>;
  readonly newBranch: WritableSignal<string>;
  readonly base: WritableSignal<string>;
  readonly existing: WritableSignal<string>;
  readonly folder: Signal<string>;
  readonly problem: Signal<string | null>;
  readonly failure: Signal<string | null>;
  readonly freeOptions: Signal<readonly { value: string }[]>;
  onFolder(value: string): void;
  confirmAdd(): Promise<void>;
}

/**
 * Builds a local branch.
 * @param name Its name.
 * @param more The rest.
 * @returns Returns the branch.
 */
function branchOf(name: string, more: Partial<GitBranch> = {}): GitBranch {
  return { name, current: false, ahead: 0, behind: 0, tip: 'abc', ...more };
}

describe('WorktreeDialogs (#1677)', () => {
  let added: NewWorktree[];
  let answer: string | null;
  let addOpen: WritableSignal<boolean>;
  let fixture: ComponentFixture<WorktreeDialogs>;
  let dialog: DialogState;

  beforeEach(() => {
    added = [];
    answer = null;
    addOpen = signal<boolean>(false);
    const worktrees: Partial<WorktreeRepository> = {
      addOpen,
      removeTarget: signal<RepositoryWorktree | null>(null),
      forceTarget: signal<RepositoryWorktree | null>(null),
      busy: signal<boolean>(false),
      add: (worktree: NewWorktree): Promise<string | null> => {
        added.push(worktree);
        return Promise.resolve(answer);
      },
    };
    const branches: readonly GitBranch[] = [
      branchOf('main', { current: true }),
      branchOf('develop'),
      branchOf('taken', { otherWorktree: '/repo/.claude/worktrees/agent' }),
    ];
    TestBed.configureTestingModule({
      imports: [WorktreeDialogs],
      providers: [
        { provide: WorktreeRepository, useValue: worktrees },
        {
          provide: Repository,
          useValue: {
            branches: signal<readonly GitBranch[]>(branches),
            currentBranch: signal<GitBranch | undefined>(branches[0]),
            worktrees: signal<readonly VcsWorktree[]>([
              {
                path: '/repo',
                branch: 'main',
                head: 'a',
                main: true,
                locked: false,
                prunable: false,
              },
              {
                path: '/repo/.studio/worktrees/used',
                branch: 'used',
                head: 'b',
                main: false,
                locked: false,
                prunable: false,
              },
            ]),
          },
        },
      ],
    });
    fixture = TestBed.createComponent(WorktreeDialogs);
    dialog = fixture.componentInstance as unknown as DialogState;
    addOpen.set(true);
    fixture.detectChanges();
  });

  it('opens_onANewBranch_fromTheOneCheckedOut', () => {
    expect(dialog.choice()).toBe('new');
    expect(dialog.base()).toBe('main');
  });

  it('existingBranches_leaveOutTheOnesAWorktreeHasCheckedOut', () => {
    expect(dialog.freeOptions().map((option: { value: string }): string => option.value)).toEqual([
      'develop',
    ]);
  });

  it('theFolder_followsTheBranch_untilTyped', () => {
    dialog.newBranch.set('feat/settings search');
    expect(dialog.folder()).toBe('feat-settings-search');

    dialog.onFolder('mine');
    expect(dialog.folder()).toBe('mine');

    dialog.onFolder('');
    expect(dialog.folder()).toBe('feat-settings-search');
  });

  it('aNewBranchThatExists_isRefusedBeforeGitIsAsked', () => {
    dialog.newBranch.set('develop');

    expect(dialog.problem()).toBe('A branch with this name already exists.');
  });

  it('confirm_addsANewBranchFromItsBase', async () => {
    dialog.newBranch.set('feat/x');

    await dialog.confirmAdd();

    expect(added).toEqual([{ branch: 'feat/x', create: true, base: 'main', folder: 'feat-x' }]);
  });

  it('confirm_addsAnExistingBranch', async () => {
    dialog.choice.set('existing');
    dialog.existing.set('develop');

    await dialog.confirmAdd();

    expect(added).toEqual([{ branch: 'develop', create: false, folder: 'develop' }]);
  });

  it('confirm_showsGitsReason_whenItFails', async () => {
    answer = 'The branch develop is already checked out in another worktree, at /repo.';
    dialog.choice.set('existing');
    dialog.existing.set('develop');

    await dialog.confirmAdd();

    expect(dialog.failure()).toBe(answer);
  });
  it('aFolderNamedDotOrDotDot_isRefused', () => {
    dialog.newBranch.set('feat/x');
    for (const folder of ['.', '..']) {
      dialog.onFolder(folder);
      expect(dialog.problem()).toContain('folder name');
    }
    dialog.onFolder('.hidden-ok');
    expect(dialog.problem()).toBeNull();
  });

  it('aFolderAnotherWorktreeUses_isRefused', () => {
    dialog.newBranch.set('feat/x');
    dialog.onFolder('used');

    expect(dialog.problem()).toBe('A worktree already uses this folder.');
  });
});

describe('folderFor', () => {
  it('makesAFolderNameFromABranch', () => {
    expect(folderFor('feat/x')).toBe('feat-x');
    expect(folderFor('  -odd name.  ')).toBe('odd-name');
    expect(folderFor('')).toBe('');
  });
});
