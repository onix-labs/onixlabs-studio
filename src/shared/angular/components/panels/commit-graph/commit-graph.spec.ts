import type { VcsWorktree } from '@shared/api/version-control-protocol';
import { Settings } from '@shared/angular/services/settings/settings';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Icon } from '@shared/angular/icons/icon';
import { DiffOpener } from '@shared/angular/services/diffs/diff-opener';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import {
  FileDiff,
  MutationResult,
  ParsedRefs,
  ParsedStatus,
  SourceControlProvider,
} from '@shared/angular/services/source-control/source-control-provider';
import { GitOperationState } from '@shared/api/source-control-channels';
import { SourceControlProviders } from '@shared/angular/services/source-control/source-control-providers';
import { Repository, WORKING_NODE_ID } from '@shared/angular/services/repository/repository';
import {
  GitCommit,
  GitFileChange,
  GitStash,
} from '@shared/angular/services/repository/repository-data';

import { CommitGraph } from './commit-graph';

/**
 * Builds a file change targeting the working tree.
 * @param path The file path.
 * @returns Returns the file change.
 */
function workingFile(path: string): GitFileChange {
  return {
    path,
    status: 'modified',
    additions: 0,
    deletions: 0,
    language: '',
    original: '',
    modified: '',
    target: { kind: 'working', staged: false },
  };
}

/**
 * Builds a commit with the given hash and parents.
 * @param hash The commit hash.
 * @param parents The parent hashes.
 * @returns Returns the commit.
 */
function makeCommit(hash: string, parents: readonly string[]): GitCommit {
  return {
    hash,
    shortHash: hash,
    summary: `Commit ${hash}`,
    body: '',
    author: 'Test',
    email: 't@example.com',
    relativeDate: 'now',
    isoDate: '2026-11-02T12:00:00Z',
    parents: [...parents],
    refs: [],
    files: [],
  };
}

/**
 * A canned provider serving a dirty working tree over a two-commit history.
 */
class FakeProvider implements SourceControlProvider {
  public ignore(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public stopTracking(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public resolveConflict(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public readWorkingFile(): Promise<string> {
    return Promise.resolve('');
  }

  public constructor(public readonly root: string) {}

  public getStatus(): Promise<ParsedStatus> {
    return Promise.resolve({
      branch: 'main',
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      staged: [workingFile('staged.ts')],
      unstaged: [workingFile('unstaged.ts')],
      conflicted: [],
    });
  }

  public getOperationState(): Promise<GitOperationState> {
    return Promise.resolve({ kind: null });
  }

  public getCommits(): Promise<GitCommit[]> {
    return Promise.resolve([makeCommit('c2', ['c1']), makeCommit('c1', [])]);
  }

  public getRefs(): Promise<ParsedRefs> {
    return Promise.resolve({
      branches: [
        { name: 'main', current: true, upstream: 'origin/main', ahead: 0, behind: 0, tip: 'c2' },
      ],
      remotes: [],
      tags: [],
    });
  }

  public getStashes(): Promise<GitStash[]> {
    return Promise.resolve([]);
  }

  public getWorktrees(): Promise<VcsWorktree[]> {
    return Promise.resolve([]);
  }

  public addWorktree(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public removeWorktree(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public pruneWorktrees(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public getCommitFiles(commit: GitCommit): Promise<GitFileChange[]> {
    return Promise.resolve([
      {
        ...workingFile(`${commit.hash}.ts`),
        target: { kind: 'commit', hash: commit.hash, parent: null },
      },
    ]);
  }

  public getFileDiff(): Promise<FileDiff> {
    return Promise.resolve({ original: '', modified: '' });
  }

  public discard(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public stage(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public unstage(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public commit(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public stash(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public applyStash(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public popStash(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public dropStash(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public checkout(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public createBranch(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public fetch(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public fetchRef(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public pull(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public push(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public createTag(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public deleteTag(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public deleteRemoteTag(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public deleteRemoteBranch(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public pushTag(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public pushAllTags(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public fetchRemote(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public pruneRemote(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public addRemote(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public removeRemote(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public checkoutTracking(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public merge(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public rebase(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public continueOperation(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public skipOperation(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public abortOperation(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public deleteBranch(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public renameBranch(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public setUpstream(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public close(): Promise<void> {
    return Promise.resolve();
  }
}

describe('CommitGraph', () => {
  let fixture: ComponentFixture<CommitGraph>;
  let repository: Repository;

  const panel: DockPanel = {
    id: 'graph',
    title: 'Commits',
    icon: Icon.SOURCE_CONTROL,
    role: 'document',
    component: CommitGraph,
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CommitGraph],
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: {
            create: (root: string): SourceControlProvider => new FakeProvider(root),
          },
        },
      ],
    }).compileComponents();

    repository = TestBed.inject(Repository);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
    await repository.refresh();

    fixture = TestBed.createComponent(CommitGraph);
    fixture.componentRef.setInput('panel', panel);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('render_whenRepositoryLoaded_drawsARowPerCommit', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const rows: NodeListOf<HTMLButtonElement> = element.querySelectorAll('.graph__row');

    expect(rows.length).toBe(2);
    expect(element.textContent).toContain('Commit c2');
    expect(element.textContent).toContain('Commit c1');
  });

  it('render_showsDatesInTheHistoryDateFormat', async () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.graph__date')?.textContent?.trim()).toBe('now');

    TestBed.inject(Settings).set('versionControl.historyDateFormat', 'both');
    await fixture.whenStable();
    fixture.detectChanges();

    // An absolute date in the user's locale, with the relative one after it.
    expect(element.querySelector('.graph__date')?.textContent?.trim()).toMatch(/\(now\)$/);
    localStorage.removeItem('settings');
  });

  it('render_whenWorkingTreeDirty_addsNoRowOfItsOwn', () => {
    // The uncommitted changes belong to the branch they sit on, and are shown there. The history is
    // history.
    const element: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(repository.changeCount()).toBeGreaterThan(0);
    expect(element.querySelectorAll('.graph__dot').length).toBe(2);
    expect(element.textContent).not.toContain('Uncommitted changes');
  });

  it('render_whenGraphHasParentEdges_drawsAnSvgPathPerEdge', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const edges: NodeListOf<SVGPathElement> = element.querySelectorAll('.graph__edge');

    expect(edges.length).toBeGreaterThan(0);
    for (const edge of Array.from(edges)) {
      expect(edge.getAttribute('d')).toMatch(/^M /);
    }
  });

  it('render_sizesTheCanvasFromTheRowCount', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const svg: SVGSVGElement | null = element.querySelector('.graph__lanes');

    expect(svg?.getAttribute('height')).toBe('112');
  });

  it('select_whenCommitRowClicked_drivesTheRepositorySelection', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const rows: NodeListOf<HTMLButtonElement> = element.querySelectorAll('.graph__row');

    // The working tree is still the default selection; it simply has no row here any more.
    expect(repository.selectedNodeId()).toBe(WORKING_NODE_ID);

    rows[0].click();
    fixture.detectChanges();

    expect(repository.selectedNodeId()).toBe('c2');
    expect(rows[0].classList.contains('graph__row--selected')).toBe(true);
  });

  /**
   * Gets a strip button by its label.
   * @param label The label.
   * @returns Returns the button, or undefined.
   */
  function stripButton(label: string): HTMLButtonElement | undefined {
    return Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
        '.commit-graph__strip button',
      ),
    ).find(
      (button: HTMLButtonElement): boolean =>
        button.textContent.trim() === label || button.getAttribute('aria-label') === label,
    );
  }

  /**
   * Filters the history, as the user does.
   * @param text The filter text.
   */
  function filterBy(text: string): void {
    stripButton('Filter')?.click();
    fixture.detectChanges();
    const component: { filterDraft: { set: (value: string) => void }; applyFilter: () => void } =
      fixture.componentInstance as unknown as {
        filterDraft: { set: (value: string) => void };
        applyFilter: () => void;
      };
    component.filterDraft.set(text);
    component.applyFilter();
    fixture.detectChanges();
  }

  it('strip_hasFilterAndGoToHead_andOffersNoScopeToAPluginThatCannotReadEveryBranch', () => {
    // #882: the strip is the panel's own, not the dock's placeholder set.
    expect(stripButton('Filter')).toBeDefined();
    expect(stripButton('Go to HEAD')).toBeDefined();
    expect(stripButton('All Branches')).toBeUndefined();
  });

  it('filter_listsTheMatchesAlone_withoutLanes', () => {
    filterBy('c1');
    const element: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(element.querySelectorAll('.graph__row').length).toBe(1);
    expect(element.textContent).toContain('Commit c1');
    expect(element.querySelector('.graph__lanes')).toBeNull();
    expect(element.querySelector('.commit-graph__summary')?.textContent).toContain(
      'Matches 1 of 2 commits',
    );
  });

  it('filter_runsOnlyWhenApplied_andHidingTheFormDrawsTheWholeGraphAgain', () => {
    stripButton('Filter')?.click();
    fixture.detectChanges();
    (
      fixture.componentInstance as unknown as { filterDraft: { set: (v: string) => void } }
    ).filterDraft.set('c1');
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(element.querySelectorAll('.graph__row').length).toBe(2);

    (fixture.componentInstance as unknown as { applyFilter: () => void }).applyFilter();
    fixture.detectChanges();
    expect(element.querySelectorAll('.graph__row').length).toBe(1);

    stripButton('Filter')?.click();
    fixture.detectChanges();

    expect(element.querySelectorAll('.graph__row').length).toBe(2);
    expect(element.querySelector('.graph__lanes')).not.toBeNull();
  });

  it('goToHead_selectsTheCheckedOutCommit', () => {
    vi.spyOn(repository, 'headCommit').mockReturnValue('c1');

    stripButton('Go to HEAD')?.click();

    expect(repository.selectedNodeId()).toBe('c1');
  });

  it('goToHead_scrollsBackToHead_evenWhenItIsAlreadySelected', () => {
    // Selecting what is already selected changes nothing, so the scroll cannot ride on the selection.
    vi.spyOn(repository, 'headCommit').mockReturnValue('c1');
    repository.selectNode('c1');
    fixture.detectChanges();
    const scroller: HTMLElement = (fixture.nativeElement as HTMLElement).querySelector(
      '.commit-graph__scroller',
    )!;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 40 });
    scroller.scrollTop = 0;

    stripButton('Go to HEAD')?.click();

    // c1 is the second row (56px down), outside a 40px viewport scrolled to the top.
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });

  it('edges_betweenLanes_runOnlyDownAndAcross_withARoundedTurn', () => {
    // Metro-map track rather than a slope across every row between the two commits.
    const edgePath: (x1: number, y1: number, x2: number, y2: number, merge: boolean) => string = (
      fixture.componentInstance as unknown as {
        edgePath: (x1: number, y1: number, x2: number, y2: number, merge: boolean) => string;
      }
    ).edgePath.bind(fixture.componentInstance);

    // A branch: down its own lane, turning across into the parent at the parent's row.
    expect(edgePath(45, 28, 27, 308, false)).toBe('M 45 28 L 45 299 A 9 9 0 0 1 36 308 L 27 308');
    // A merge: across at the merge commit's row, turning down the parent's lane.
    expect(edgePath(27, 28, 45, 308, true)).toBe('M 27 28 L 36 28 A 9 9 0 0 1 45 37 L 45 308');
    // Within a lane: straight.
    expect(edgePath(27, 28, 27, 84, false)).toBe('M 27 28 L 27 84');
  });

  it('theList_endsWithLoadMore_onlyWhenTheHistoryStoppedAtItsLimit', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    // Two commits of a 500-commit page: this is the whole history.
    expect(element.querySelector('.commit-graph__more')).toBeNull();
  });
});

describe('CommitGraph narrowed to a path (#1044)', () => {
  let fixture: ComponentFixture<CommitGraph>;
  let repository: Repository;
  let opened: GitFileChange[];

  beforeEach(async () => {
    opened = [];
    await TestBed.configureTestingModule({
      imports: [CommitGraph],
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: { create: (root: string): SourceControlProvider => new FakeProvider(root) },
        },
        {
          provide: DiffOpener,
          useValue: { open: (file: GitFileChange): number => opened.push(file) },
        },
      ],
    }).compileComponents();

    repository = TestBed.inject(Repository);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
    await repository.refresh();
    await repository.showHistoryOf('c2.ts');

    fixture = TestBed.createComponent(CommitGraph);
    fixture.componentRef.setInput('panel', {
      id: 'graph',
      title: 'Commits',
      icon: Icon.SOURCE_CONTROL,
      role: 'document',
      component: CommitGraph,
    });
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('render_namesThePath_andListsTheCommitsWithoutLanes', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('.commit-graph__path')?.textContent).toContain('History of');
    expect(element.querySelector('.commit-graph__path-name')?.textContent).toBe('c2.ts');
    expect(element.querySelector('.graph__lanes')).toBeNull();
    expect(element.querySelectorAll('.graph__row').length).toBe(2);
  });

  it('select_aCommitThatChangedTheFile_opensItsDiffThere', async () => {
    const rows: NodeListOf<HTMLButtonElement> = (
      fixture.nativeElement as HTMLElement
    ).querySelectorAll('.graph__row');

    rows[0].click(); // c2 changed c2.ts
    await fixture.whenStable();
    rows[1].click(); // c1 did not
    await fixture.whenStable();

    expect(opened.map((file: GitFileChange): string => file.path)).toEqual(['c2.ts']);
  });

  it('showAllHistory_widensItAgain', async () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const widen: HTMLButtonElement | undefined = Array.from(
      element.querySelectorAll<HTMLButtonElement>('.commit-graph__path button'),
    ).find((button: HTMLButtonElement): boolean => button.textContent.includes('Show All History'));

    widen?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(repository.historyPath()).toBeNull();
    expect(element.querySelector('.commit-graph__path')).toBeNull();
    expect(element.querySelector('.graph__lanes')).not.toBeNull();
  });
});

describe('CommitGraph edge order (#882)', () => {
  it('edges_crossingTheMostLanes_areDrawnFirst_soAFanIntoOneCommitReadsInLaneOrder', async () => {
    // Three branches began at `base`, so their lines all turn into its row and overlap along it. The
    // shortest must be drawn last, on top, or the colours along that row come out in commit order.
    class FanProvider extends FakeProvider {
      public override getCommits(): Promise<GitCommit[]> {
        return Promise.resolve([
          makeCommit('m', ['c', 'b', 'a']),
          makeCommit('a', ['base']),
          makeCommit('b', ['base']),
          makeCommit('c', ['base']),
          makeCommit('base', []),
        ]);
      }
    }
    await TestBed.configureTestingModule({
      imports: [CommitGraph],
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: { create: (root: string): SourceControlProvider => new FanProvider(root) },
        },
      ],
    }).compileComponents();
    const repository: Repository = TestBed.inject(Repository);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
    await repository.refresh();
    const fixture: ComponentFixture<CommitGraph> = TestBed.createComponent(CommitGraph);
    fixture.componentRef.setInput('panel', {
      id: 'graph',
      title: 'Commits',
      icon: Icon.SOURCE_CONTROL,
      role: 'document',
      component: CommitGraph,
    });
    fixture.detectChanges();

    const spans: readonly number[] = (
      fixture.componentInstance as unknown as { edges: () => readonly { span: number }[] }
    )
      .edges()
      .map((edge: { span: number }): number => edge.span);

    expect(new Set<number>(spans).size).toBeGreaterThan(2);
    expect(spans).toEqual([...spans].sort((a: number, b: number): number => b - a));
  });
});

describe('CommitGraph ref labels', () => {
  it('refs_areChips_tonedByKind_withATagIconOnlyForTags', async () => {
    class LabelledProvider extends FakeProvider {
      public override getCommits(): Promise<GitCommit[]> {
        return Promise.resolve([
          {
            ...makeCommit('c1', []),
            refs: [
              { name: 'main', kind: 'head' },
              { name: 'feature', kind: 'branch' },
              { name: 'origin/main', kind: 'remote' },
              { name: 'v1.0.0', kind: 'tag' },
            ],
          },
        ]);
      }
    }
    await TestBed.configureTestingModule({
      imports: [CommitGraph],
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: { create: (root: string): SourceControlProvider => new LabelledProvider(root) },
        },
      ],
    }).compileComponents();
    const repository: Repository = TestBed.inject(Repository);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
    await repository.refresh();
    const fixture: ComponentFixture<CommitGraph> = TestBed.createComponent(CommitGraph);
    fixture.componentRef.setInput('panel', {
      id: 'graph',
      title: 'Commits',
      icon: Icon.SOURCE_CONTROL,
      role: 'document',
      component: CommitGraph,
    });
    fixture.detectChanges();

    const chips: HTMLElement[] = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
        'app-chip.graph__ref',
      ),
    ];
    const tones: string[] = chips.map(
      (chip: HTMLElement): string =>
        [...chip.classList].find((name: string): boolean => name.startsWith('chip--')) ?? '',
    );
    expect(chips.map((chip: HTMLElement): string => chip.textContent?.trim() ?? '')).toEqual([
      'main',
      'feature',
      'origin/main',
      'v1.0.0',
    ]);
    expect(tones).toEqual(['chip--accent', 'chip--success', 'chip--neutral', 'chip--warning']);
    expect(chips[3].querySelector('.ph-tag')).not.toBeNull();
    expect(chips[0].querySelector('.ph-tag')).toBeNull();
  });
});
