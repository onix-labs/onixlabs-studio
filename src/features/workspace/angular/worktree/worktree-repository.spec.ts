import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { RepositoryInfo } from '@shared/api/source-control-channels';
import type {
  VcsParams,
  VcsWorktree,
  VersionControlCapability,
} from '@shared/api/version-control-protocol';
import { FileOpener } from '@shared/angular/services/file-opener/file-opener';
import {
  NotificationRequest,
  Notifications,
} from '@shared/angular/services/notifications/notifications';
import { Repository } from '@shared/angular/services/repository/repository';
import type { RepositoryWorktree } from '@shared/angular/services/repository-worktrees/repository-worktrees';
import type { MutationResult } from '@shared/angular/services/source-control/source-control-provider';
import { SourceControl } from '@shared/angular/services/source-control/source-control';
import { WorktreeRepository } from './worktree-repository';

/**
 * Builds a worktree as git lists it.
 * @param path Its directory.
 * @param branch Its branch.
 * @param more The rest.
 * @returns Returns the worktree.
 */
function worktreeOf(path: string, branch: string, more: Partial<VcsWorktree> = {}): VcsWorktree {
  return { path, branch, head: 'abc', main: false, locked: false, prunable: false, ...more };
}

/**
 * Stands in for the view's repository.
 */
class FakeRepository {
  public readonly info: WritableSignal<RepositoryInfo | null> = signal<RepositoryInfo | null>({
    root: '/repo',
    name: 'repo',
  } as RepositoryInfo);

  public readonly worktrees: WritableSignal<readonly VcsWorktree[]> = signal<
    readonly VcsWorktree[]
  >([]);

  public readonly changeCount: WritableSignal<number> = signal<number>(4);

  public capabilities: ReadonlySet<VersionControlCapability> = new Set<VersionControlCapability>([
    'worktrees',
  ]);

  public readonly added: VcsParams<'addWorktree'>[] = [];

  public readonly removed: string[] = [];

  public addResult: MutationResult = { success: true };

  public removeResults: MutationResult[] = [];

  public supports(capability: VersionControlCapability): boolean {
    return this.capabilities.has(capability);
  }

  public addWorktree(worktree: VcsParams<'addWorktree'>): Promise<MutationResult> {
    this.added.push(worktree);
    return Promise.resolve(this.addResult);
  }

  public removeWorktree(path: string, force: boolean): Promise<MutationResult> {
    this.removed.push(`${path}${force ? ' --force' : ''}`);
    return Promise.resolve(this.removeResults.shift() ?? { success: true });
  }

  public pruned: number = 0;

  public pruneWorktrees(): Promise<MutationResult> {
    this.pruned += 1;
    return Promise.resolve({ success: true });
  }

  public refresh(): Promise<void> {
    return Promise.resolve();
  }
}

describe('WorktreeRepository (#1677)', () => {
  let repository: FakeRepository;
  let opened: string[];
  let openable: boolean;
  let notified: NotificationRequest[];
  let statuses: Map<string, number | null>;
  let service: WorktreeRepository;

  /**
   * Lets the effects and the change counts settle.
   */
  async function settle(): Promise<void> {
    TestBed.tick();
    for (let turn: number = 0; turn < 5; turn += 1) {
      await Promise.resolve();
    }
  }

  beforeEach(() => {
    repository = new FakeRepository();
    opened = [];
    openable = true;
    notified = [];
    statuses = new Map<string, number | null>();
    TestBed.configureTestingModule({
      providers: [
        WorktreeRepository,
        { provide: Repository, useValue: repository },
        {
          provide: SourceControl,
          useValue: {
            client: {
              request: (root: string): Promise<unknown> => {
                const count: number | null | undefined = statuses.get(root);
                return Promise.resolve(
                  count === null || count === undefined
                    ? { id: 0, ok: false, error: 'refused', code: 'refused' }
                    : {
                        id: 0,
                        ok: true,
                        result: { staged: new Array(count).fill({}), unstaged: [], conflicted: [] },
                      },
                );
              },
            },
          },
        },
        {
          provide: FileOpener,
          useValue: {
            openDirectoryPath: (path: string): Promise<boolean> => {
              opened.push(path);
              return Promise.resolve(openable);
            },
          },
        },
        {
          provide: Notifications,
          useValue: {
            notify: (request: NotificationRequest): void => void notified.push(request),
          },
        },
      ],
    });
    service = TestBed.inject(WorktreeRepository);
  });

  it('worktrees_areNone_whileTheRepositoryHasOnlyItsMainOne', () => {
    repository.worktrees.set([worktreeOf('/repo', 'main', { main: true })]);

    expect(service.worktrees()).toBeNull();
    expect(service.canAdd()).toBe(true);
  });

  it('canAdd_onlyWhereTheVersionControlSystemHasWorktrees', () => {
    repository.capabilities = new Set<VersionControlCapability>();

    expect(service.canAdd()).toBe(false);
  });

  it('worktrees_listEveryOne_theCurrentWithThisViewsChanges_othersCountedOrNot', async () => {
    statuses.set('/repo/.claude/worktrees/agent', 3);
    statuses.set('/elsewhere/x', null);
    repository.info.set({ root: '/repo/.studio/worktrees/fix', name: 'fix' } as RepositoryInfo);
    repository.worktrees.set([
      worktreeOf('/repo', 'main', { main: true }),
      worktreeOf('/repo/.studio/worktrees/fix', 'fix'),
      worktreeOf('/repo/.claude/worktrees/agent', 'agent'),
      worktreeOf('/elsewhere/x', 'x'),
    ]);
    await settle();

    const listed: readonly RepositoryWorktree[] = service.worktrees() ?? [];

    expect(
      listed.map(
        (worktree: RepositoryWorktree): string =>
          `${worktree.label} ${worktree.branch} ${String(worktree.changes)}${worktree.current ? ' current' : ''}${worktree.main ? ' main' : ''}`,
      ),
    ).toEqual(['repo main null main', 'fix fix 4 current', 'agent agent 3', 'x x null']);
  });

  it('add_makesItInStudiosFolder_keptOutOfVersionControl_andOpensIt', async () => {
    const failure: string | null = await service.add({
      branch: 'feat/x',
      create: true,
      base: 'main',
      folder: 'feat-x',
    });

    expect(failure).toBeNull();
    expect(repository.added).toEqual([
      {
        path: '/repo/.studio/worktrees/feat-x',
        branch: 'feat/x',
        create: true,
        base: 'main',
        exclude: '.studio/worktrees',
      },
    ]);
    expect(opened).toEqual(['/repo/.studio/worktrees/feat-x']);
  });

  it('add_onAnExistingBranch_sendsNoBase', async () => {
    await service.add({ branch: 'develop', create: false, base: 'main', folder: 'develop' });

    expect(repository.added[0]).toEqual({
      path: '/repo/.studio/worktrees/develop',
      branch: 'develop',
      exclude: '.studio/worktrees',
    });
  });

  it('add_whenGitRefuses_givesItsReason_andOpensNothing', async () => {
    repository.addResult = {
      success: false,
      error: 'The branch main is already checked out in another worktree, at /repo.',
    };
    service.addOpen.set(true);

    const failure: string | null = await service.add({
      branch: 'main',
      create: false,
      folder: 'main',
    });

    expect(failure).toContain('already checked out in another worktree');
    expect(service.addOpen()).toBe(true);
    expect(opened).toEqual([]);
  });

  it('open_ofAFolderStudioCannotOpenFromHere_saysHowToOpenIt', async () => {
    openable = false;

    service.open('/elsewhere/x');
    await settle();

    expect(opened).toEqual(['/elsewhere/x']);
    expect(notified[0]?.title).toBe('Open x with Open Directory');
  });

  it('remove_asksAgainWhenItHoldsChanges_thenRemovesItAnyway', async () => {
    repository.worktrees.set([
      worktreeOf('/repo', 'main', { main: true }),
      worktreeOf('/repo/.studio/worktrees/fix', 'fix'),
    ]);
    repository.removeResults = [
      {
        success: false,
        error:
          "fatal: '/repo/.studio/worktrees/fix' contains modified or untracked files, use --force to delete it",
      },
    ];

    service.requestRemove('/repo/.studio/worktrees/fix');
    expect(service.removeTarget()?.label).toBe('fix');
    await service.remove(false);
    expect(service.forceTarget()?.label).toBe('fix');
    await service.remove(true);

    expect(repository.removed).toEqual([
      '/repo/.studio/worktrees/fix',
      '/repo/.studio/worktrees/fix --force',
    ]);
    expect(notified).toEqual([]);
  });

  it('requestRemove_isIgnoredForTheMainOneAndTheCurrentOne', () => {
    repository.worktrees.set([
      worktreeOf('/repo', 'main', { main: true }),
      worktreeOf('/repo/.studio/worktrees/fix', 'fix'),
    ]);
    repository.info.set({ root: '/repo/.studio/worktrees/fix', name: 'fix' } as RepositoryInfo);

    service.requestRemove('/repo');
    service.requestRemove('/repo/.studio/worktrees/fix');

    expect(service.removeTarget()).toBeNull();
  });

  it('add_fromALinkedWorktree_makesItInTheMainWorktree_notInsideTheOneShown', async () => {
    repository.info.set({ root: '/repo/.studio/worktrees/fix', name: 'fix' } as RepositoryInfo);
    repository.worktrees.set([
      worktreeOf('/repo', 'main', { main: true }),
      worktreeOf('/repo/.studio/worktrees/fix', 'fix'),
    ]);

    await service.add({ branch: 'feat/y', create: true, folder: 'feat-y' });

    expect(repository.added[0]?.path).toBe('/repo/.studio/worktrees/feat-y');
    expect(repository.added[0]?.exclude).toBe('.studio/worktrees');
  });

  it('remove_ofAWorktreeAnotherSitsInside_isRefused_forcedOrNot', async () => {
    repository.worktrees.set([
      worktreeOf('/repo', 'main', { main: true }),
      worktreeOf('/work/a', 'a'),
      worktreeOf('/work/a/.studio/worktrees/b', 'b'),
    ]);

    service.requestRemove('/work/a');
    expect(service.removeTarget()).toBeNull();
    service.forceTarget.set((service.worktrees() ?? [])[1] ?? null);
    await service.remove(true);

    expect(repository.removed).toEqual([]);
    expect(notified.map((note: NotificationRequest): string => note.title)).toEqual([
      'Could not remove a',
      'Could not remove a',
    ]);
    expect(notified[0]?.detail).toContain('/work/a/.studio/worktrees/b');
  });

  it('remove_ofALockedWorktree_showsGitsReason_ratherThanRemoveAnyway', async () => {
    repository.worktrees.set([
      worktreeOf('/repo', 'main', { main: true }),
      worktreeOf('/repo/.studio/worktrees/fix', 'fix', { locked: true }),
    ]);
    repository.removeResults = [
      {
        success: false,
        error:
          "fatal: cannot remove a locked working tree, lock reason: agent\nuse 'remove -f -f' to override or unlock first",
      },
    ];

    service.requestRemove('/repo/.studio/worktrees/fix');
    await service.remove(false);

    expect(service.forceTarget()).toBeNull();
    expect(notified[0]?.detail).toContain('locked');
  });

  it('prune_forgetsMissingWorktrees_onlyWhileOneIsMissing', () => {
    repository.worktrees.set([
      worktreeOf('/repo', 'main', { main: true }),
      worktreeOf('/repo/.studio/worktrees/fix', 'fix'),
    ]);
    service.prune();
    expect(service.canPrune()).toBe(false);

    repository.worktrees.set([
      worktreeOf('/repo', 'main', { main: true }),
      worktreeOf('/repo/.studio/worktrees/fix', 'fix', { prunable: true }),
    ]);
    service.prune();

    expect(service.canPrune()).toBe(true);
    expect(repository.pruned).toBe(1);
  });
});
