import { ApplicationRef, signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Bridge } from '@shared/api/bridge';
import { DirectoryChangeEvent, DirectoryEntryChangeKind } from '@shared/api/file-channels';
import { ProjectChannel } from '@shared/api/project-channels';
import { DirectoryListing } from '@shared/api/workspace-channels';
import {
  ProjectCapabilities,
  ProjectItems,
  ProjectModel,
  ProjectOperationResult,
} from '@shared/api/project-system';
import { DirectoryWatch } from '@shared/angular/services/directory-watch/directory-watch';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import { SolutionModel, SolutionRow } from './solution-model';

/**
 * A fake transport whose project model and per-project contents the test controls, and which can defer
 * all contents requests so the root's loading state is observable mid-flight. Routes the project
 * channels; other channels resolve to null.
 */
class FakeProject implements Bridge {
  public model: ProjectModel | null = null;
  public readonly itemsByPath: Map<string, ProjectItems> = new Map<string, ProjectItems>();
  public readonly itemRequests: string[] = [];
  public readonly itemRoots: unknown[] = [];
  public cached: readonly ProjectItems[] | Error = [];
  public modelLoads: number = 0;
  public deferItems: boolean = false;
  public readonly failingItems: Set<string> = new Set<string>();
  public readonly renames: { root: string; folderPath: string; name: string }[] = [];
  public renameResult: ProjectOperationResult = { success: true };
  private resolvers: (() => void)[] = [];

  public invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    if (channel === (ProjectChannel.ModelLoad as string)) {
      this.modelLoads += 1;
      return Promise.resolve(this.model as T);
    }
    if (channel === (ProjectChannel.ItemsLoad as string)) {
      this.itemRoots.push(args[1]);
      return this.loadItems(args[0] as string) as Promise<T>;
    }
    if (channel === (ProjectChannel.ItemsCached as string)) {
      return (
        this.cached instanceof Error ? Promise.reject(this.cached) : Promise.resolve(this.cached)
      ) as Promise<T>;
    }
    if (channel === (ProjectChannel.SolutionFolderRename as string)) {
      this.renames.push({
        root: args[0] as string,
        folderPath: args[1] as string,
        name: args[2] as string,
      });
      return Promise.resolve(this.renameResult as T);
    }
    return Promise.resolve(null as T);
  }

  public send(): void {
    return undefined;
  }

  public on(): () => void {
    return (): void => undefined;
  }

  public resolveAll(): void {
    const resolvers: (() => void)[] = this.resolvers;
    this.resolvers = [];
    for (const resolve of resolvers) {
      resolve();
    }
  }

  private loadItems(projectPath: string): Promise<ProjectItems | null> {
    this.itemRequests.push(projectPath);
    if (this.failingItems.has(projectPath)) {
      return Promise.reject(new Error(`Cannot evaluate ${projectPath}`));
    }
    const value: ProjectItems | null = this.itemsByPath.get(projectPath) ?? null;
    if (this.deferItems) {
      return new Promise<ProjectItems | null>(
        (resolve: (items: ProjectItems | null) => void): void => {
          this.resolvers.push((): void => resolve(value));
        },
      );
    }
    return Promise.resolve(value);
  }
}

/**
 * A representative capability descriptor (the .NET shape) the fake transport stamps onto its model.
 * @returns Returns the capabilities.
 */
function sampleCapabilities(): ProjectCapabilities {
  return {
    actions: ['build', 'clean', 'rebuild'],
    buildConfigurations: [
      { id: 'debug', name: 'Debug' },
      { id: 'release', name: 'Release' },
    ],
    target: { kind: 'platform', label: 'Platform', options: [{ id: 'any-cpu', name: 'Any CPU' }] },
    debug: null,
    renamesSolutionFolders: false,
  };
}

/**
 * A model with a solution folder holding project A and a top-level project B.
 * @returns Returns the model.
 */
function sampleModel(): ProjectModel {
  return {
    kind: 'dotnet',
    root: '/root',
    solution: { name: 'MySolution', path: '/root/MySolution.slnx' },
    projects: [
      { name: 'A', path: '/root/A/A.csproj' },
      { name: 'B', path: '/root/B/B.csproj' },
    ],
    tree: [
      {
        type: 'folder',
        name: 'Group',
        logicalPath: '/Group',
        children: [{ type: 'project', name: 'A', path: '/root/A/A.csproj' }],
      },
      { type: 'project', name: 'B', path: '/root/B/B.csproj' },
    ],
    capabilities: sampleCapabilities(),
  };
}

/**
 * The sample model as it reads once its solution folder has been renamed to 'Cluster'.
 * @returns Returns the model.
 */
function renamedModel(): ProjectModel {
  return {
    ...sampleModel(),
    tree: [
      {
        type: 'folder',
        name: 'Cluster',
        logicalPath: '/Cluster',
        children: [{ type: 'project', name: 'A', path: '/root/A/A.csproj' }],
      },
      { type: 'project', name: 'B', path: '/root/B/B.csproj' },
    ],
  };
}

/**
 * Project A's contents: a sub-folder with a file, and a root file.
 * @returns Returns the contents.
 */
function sampleItems(): ProjectItems {
  return {
    projectPath: '/root/A/A.csproj',
    tree: [
      {
        type: 'folder',
        name: 'Sub',
        path: '/root/A/Sub',
        children: [{ type: 'file', name: 'f.cs', path: '/root/A/Sub/f.cs' }],
      },
      { type: 'file', name: 'g.cs', path: '/root/A/g.cs' },
    ],
  };
}

/**
 * Resolves pending microtasks so the service's async fetches settle.
 * @returns Returns a promise that resolves on the next macrotask.
 */
function flush(): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    setTimeout(resolve, 0);
  });
}

describe('SolutionModel', () => {
  let project: FakeProject;
  let root: WritableSignal<DirectoryListing | null>;
  let treeChanged: ((event: DirectoryChangeEvent) => void) | null;
  let missing: Set<string>;

  /**
   * Builds the service under test with the fakes wired in, capturing the tree-change callback the
   * service registers with the directory watch.
   * @returns Returns the service.
   */
  function build(): SolutionModel {
    TestBed.configureTestingModule({
      providers: [
        SolutionModel,
        {
          provide: Workspace,
          useValue: {
            root,
            readDirectoryListing: (path: string): Promise<DirectoryListing | null> =>
              Promise.resolve(missing.has(path) ? null : { path, name: path, entries: [] }),
          },
        },
        {
          provide: DirectoryWatch,
          useValue: {
            watch: (
              _root: string,
              onChange: (event: DirectoryChangeEvent) => void,
            ): (() => void) => {
              treeChanged = onChange;
              return (): void => undefined;
            },
          },
        },
      ],
    });
    return TestBed.inject(SolutionModel);
  }

  /**
   * Waits long enough for the service's reload debounce to have fired.
   * @returns Returns a promise that resolves once the debounce window has passed.
   */
  function waitForReloadDebounce(): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 350);
    });
  }

  /**
   * Drives the open-root effect and lets the async model/contents fetches settle.
   * @returns Returns a promise that resolves once the service has settled.
   */
  async function settle(): Promise<void> {
    TestBed.inject(ApplicationRef).tick();
    await flush();
  }

  /**
   * Finds the row with the given label.
   * @param model The service under test.
   * @param label The label to find.
   * @returns Returns the row, or undefined.
   */
  function rowFor(model: SolutionModel, label: string): SolutionRow | undefined {
    return model.rows().find((row: SolutionRow): boolean => row.label === label);
  }

  /**
   * Lists the labels of the visible rows.
   * @param model The service under test.
   * @returns Returns the labels in order.
   */
  function labels(model: SolutionModel): string[] {
    return model.rows().map((row: SolutionRow): string => row.label);
  }

  /**
   * Opens the root and settles.
   * @param model The service under test.
   * @returns Returns a promise that resolves once opened.
   */
  async function open(model: SolutionModel): Promise<void> {
    root.set({ path: '/root', name: 'root', entries: [] });
    await settle();
    void model;
  }

  beforeEach(() => {
    project = new FakeProject();
    root = signal<DirectoryListing | null>(null);
    treeChanged = null;
    missing = new Set<string>();
    (window as unknown as { bridge: Bridge }).bridge = project;
  });

  afterEach(() => {
    delete (window as unknown as { bridge?: unknown }).bridge;
  });

  it('rootOpens_withModel_nestsTheStructureUnderASolutionRootNamedAfterTheSolution', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);

    // The root node is the WORKSPACE (its display name, falling back to the folder); the structure
    // nests directly beneath it — the solution file gets no row of its own. The folder's contents
    // stay hidden until it is opened.
    expect(rowFor(model, 'root')?.kind).toBe('solution');
    expect(rowFor(model, 'root')?.depth).toBe(0);
    expect(labels(model)).toEqual(['root', 'Group', 'B']);
    expect(rowFor(model, 'Group')?.depth).toBe(1);
    expect(rowFor(model, 'Group')?.expanded).toBe(false);
  });

  it('rows_withASingleProjectInTheWorkspaceRoot_hoistsItsContentsUnderTheRoot', async () => {
    // A lone project living in the workspace root itself (a plain npm package, a single .csproj)
    // would only repeat the workspace's name — its contents render directly under the root row.
    project.model = {
      kind: 'node',
      root: '/root',
      solution: null,
      projects: [{ name: 'root', path: '/root/package.json' }],
      tree: [{ type: 'project', name: 'root', path: '/root/package.json' }],
      capabilities: sampleCapabilities(),
    };
    project.itemsByPath.set('/root/package.json', {
      projectPath: '/root/package.json',
      tree: [{ type: 'file', name: 'index.js', path: '/root/index.js' }],
    });
    const model: SolutionModel = build();
    await open(model);

    expect(labels(model)).toEqual(['root', 'index.js']);
    expect(rowFor(model, 'index.js')?.depth).toBe(1);
  });

  it('collapseEmptyFolders_runsAChainOfFoldersIntoOneRow', async () => {
    localStorage.removeItem('workspace.solution.collapseEmptyFolders');
    project.model = {
      kind: 'node',
      root: '/root',
      solution: null,
      projects: [{ name: 'root', path: '/root/package.json' }],
      tree: [{ type: 'project', name: 'root', path: '/root/package.json' }],
      capabilities: sampleCapabilities(),
    };
    project.itemsByPath.set('/root/package.json', {
      projectPath: '/root/package.json',
      tree: [
        {
          type: 'folder',
          name: 'com',
          path: '/root/com',
          children: [
            {
              type: 'folder',
              name: 'org',
              path: '/root/com/org',
              children: [{ type: 'file', name: 'Main.java', path: '/root/com/org/Main.java' }],
            },
          ],
        },
      ],
    });
    const model: SolutionModel = build();
    await open(model);
    expect(labels(model)).toEqual(['root', 'com']);

    model.toggleCollapseEmptyFolders();
    expect(labels(model)).toEqual(['root', 'com/org']);

    model.toggle(rowFor(model, 'com/org')!);
    expect(labels(model)).toEqual(['root', 'com/org', 'Main.java']);
    expect(rowFor(model, 'com/org')?.path).toBe('/root/com/org');

    model.toggleCollapseEmptyFolders();
    localStorage.removeItem('workspace.solution.collapseEmptyFolders');
  });

  describe('file nesting', () => {
    /**
     * Opens a lone project in the workspace root whose files are a partial class, a group of
     * extension files with no parent, and a file of its own.
     * @returns Returns the service, opened.
     */
    async function openPartials(): Promise<SolutionModel> {
      localStorage.removeItem('workspace.solution.nestFiles');
      project.model = {
        kind: 'dotnet',
        root: '/root',
        solution: null,
        projects: [{ name: 'root', path: '/root/Core.csproj' }],
        tree: [{ type: 'project', name: 'root', path: '/root/Core.csproj' }],
        capabilities: sampleCapabilities(),
      };
      project.itemsByPath.set('/root/Core.csproj', {
        projectPath: '/root/Core.csproj',
        tree: [
          {
            type: 'file',
            name: 'Enumeration.Comparable.cs',
            path: '/root/Enumeration.Comparable.cs',
          },
          { type: 'file', name: 'Enumeration.cs', path: '/root/Enumeration.cs' },
          { type: 'file', name: 'Enumeration.From.cs', path: '/root/Enumeration.From.cs' },
          { type: 'file', name: 'Extensions.Array.cs', path: '/root/Extensions.Array.cs' },
          { type: 'file', name: 'Extensions.String.cs', path: '/root/Extensions.String.cs' },
          { type: 'file', name: 'Program.cs', path: '/root/Program.cs' },
        ],
      });
      const model: SolutionModel = build();
      await open(model);
      return model;
    }

    afterEach((): void => {
      localStorage.removeItem('workspace.solution.nestFiles');
    });

    it('gathersAPartialClassUnderItsOwnFile_andLeavesFilesWithNoParent', async () => {
      const model: SolutionModel = await openPartials();

      expect(labels(model)).toEqual([
        'root',
        'Enumeration.cs',
        'Extensions.Array.cs',
        'Extensions.String.cs',
        'Program.cs',
      ]);
      expect(rowFor(model, 'Enumeration.cs')?.expandable).toBe(true);
      expect(rowFor(model, 'Enumeration.cs')?.expanded).toBe(false);
      expect(rowFor(model, 'Enumeration.cs')?.nestedPaths).toEqual([
        '/root/Enumeration.Comparable.cs',
        '/root/Enumeration.From.cs',
      ]);
      expect(rowFor(model, 'Program.cs')?.expandable).toBe(false);
    });

    it('toggle_showsTheNestedFilesOneLevelDeeper', async () => {
      const model: SolutionModel = await openPartials();

      model.toggle(rowFor(model, 'Enumeration.cs')!);

      expect(labels(model)).toEqual([
        'root',
        'Enumeration.cs',
        'Enumeration.Comparable.cs',
        'Enumeration.From.cs',
        'Extensions.Array.cs',
        'Extensions.String.cs',
        'Program.cs',
      ]);
      expect(rowFor(model, 'Enumeration.From.cs')?.depth).toBe(2);
      expect(rowFor(model, 'Enumeration.From.cs')?.expandable).toBe(false);
    });

    it('toggleNestFiles_off_listsEveryFileInTheFolder', async () => {
      const model: SolutionModel = await openPartials();

      model.toggleNestFiles();

      expect(model.nestsFiles()).toBe(false);
      expect(labels(model)).toEqual([
        'root',
        'Enumeration.Comparable.cs',
        'Enumeration.cs',
        'Enumeration.From.cs',
        'Extensions.Array.cs',
        'Extensions.String.cs',
        'Program.cs',
      ]);
      expect(rowFor(model, 'Enumeration.cs')?.expandable).toBe(false);
    });

    it('search_aMatchingNestedFile_showsBeneathItsParent', async () => {
      const model: SolutionModel = await openPartials();

      model.setQuery('comparable');
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 200);
      });

      expect(labels(model)).toEqual(['root', 'Enumeration.cs', 'Enumeration.Comparable.cs']);
      expect(rowFor(model, 'Enumeration.cs')?.expanded).toBe(true);
    });

    it('revealPath_aNestedFile_opensItsParent', async () => {
      const model: SolutionModel = await openPartials();

      expect(model.revealPath('/root/Enumeration.From.cs')).toBe(true);

      expect(rowFor(model, 'Enumeration.cs')?.expanded).toBe(true);
      expect(model.selectedKey()).toBe('file:/root/Enumeration.From.cs');
    });

    it('expandAll_opensTheFilesWithOthersNestedBeneathThem', async () => {
      const model: SolutionModel = await openPartials();

      model.expandAll();

      expect(rowFor(model, 'Enumeration.cs')?.expanded).toBe(true);
    });
  });

  it('rows_withASingleProjectInASubdirectory_keepsItsRow', async () => {
    project.model = {
      kind: 'node',
      root: '/root',
      solution: null,
      projects: [{ name: 'App', path: '/root/app/package.json' }],
      tree: [{ type: 'project', name: 'App', path: '/root/app/package.json' }],
      capabilities: sampleCapabilities(),
    };
    const model: SolutionModel = build();
    await open(model);

    expect(labels(model)).toEqual(['root', 'App']);
  });

  it('rootOpens_withModel_exposesTheCapabilitiesAndRunConfigurationsFromTheLoadedModel', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);

    // The capability descriptor rides the model over the ModelLoad channel, so the renderer exposes
    // exactly what the provider stamped on in the main process.
    expect(model.capabilities()?.actions).toEqual(['build', 'clean', 'rebuild']);
    expect(model.capabilities()?.buildConfigurations.map((c) => c.name)).toEqual([
      'Debug',
      'Release',
    ]);
    expect(model.capabilities()?.target?.label).toBe('Platform');
    expect(model.capabilities()?.debug).toBeNull();
  });

  it('rootOpens_withoutModel_hasNoCapabilities', async () => {
    project.model = null;
    const model: SolutionModel = build();
    await open(model);

    expect(model.capabilities()).toBeNull();
  });

  it('rootOpens_withoutSolution_namesTheRootAfterTheFolder', async () => {
    project.model = {
      kind: 'dotnet',
      root: '/path/to/MyApp',
      solution: null,
      projects: [],
      tree: [],
      capabilities: sampleCapabilities(),
    };
    const model: SolutionModel = build();
    root.set({ path: '/path/to/MyApp', name: 'MyApp', entries: [] });
    await settle();

    expect(rowFor(model, 'MyApp')?.kind).toBe('solution');
  });

  it('rootOpens_withoutModel_isEmpty', async () => {
    project.model = null;
    const model: SolutionModel = build();
    await open(model);

    expect(model.model()).toBeNull();
    expect(model.rows()).toEqual([]);
  });

  it('open_sweepsEveryProjectsContentsInTheBackground', async () => {
    project.model = sampleModel();
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    const model: SolutionModel = build();
    await open(model);

    expect([...project.itemRequests].sort()).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);
  });

  it('rootNode_whileContentsLoad_showsSpinnersOnlyForInFlightFetches_thenClears', async () => {
    project.model = sampleModel();
    project.deferItems = true;
    const model: SolutionModel = build();
    await open(model);

    // The background sweep fetches one project at a time: A (first in the model) is in flight, so it
    // and the folder and root above it spin; B merely waits in the queue — no spinner, and it stays
    // expandable so the user can pull it forward.
    expect(labels(model)).toEqual(['root', 'Group', 'B']);
    expect(rowFor(model, 'root')?.loading).toBe(true);
    expect(rowFor(model, 'Group')?.loading).toBe(true);
    expect(rowFor(model, 'B')?.loading).toBe(false);
    expect(rowFor(model, 'B')?.expandable).toBe(true);
    expect(project.itemRequests).toEqual(['/root/A/A.csproj']);

    project.resolveAll();
    await flush();
    // A settled, so the sweep moved on to B.
    expect(project.itemRequests).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);
    expect(rowFor(model, 'B')?.loading).toBe(true);

    project.resolveAll();
    await flush();
    expect(rowFor(model, 'root')?.loading).toBe(false);
    expect(rowFor(model, 'Group')?.loading).toBe(false);
    expect(rowFor(model, 'B')?.loading).toBe(false);
    expect(labels(model)).toEqual(['root', 'Group', 'B']);
  });

  it('rootNode_staysPendingAcrossTheWholeSweep_notJustWhileEachFetchIsInFlight', async () => {
    project.model = sampleModel();
    project.deferItems = true;
    // Both projects have contents to arrive with: `pending` clears on the items landing, not merely
    // on the fetch settling, so a fetch that resolved with nothing would leave the row pending.
    project.itemsByPath.set('/root/A/A.csproj', {
      projectPath: '/root/A/A.csproj',
      tree: [{ type: 'file', name: 'a.cs', path: '/root/A/a.cs' }],
    });
    project.itemsByPath.set('/root/B/B.csproj', {
      projectPath: '/root/B/B.csproj',
      tree: [{ type: 'file', name: 'b.cs', path: '/root/B/b.cs' }],
    });
    const model: SolutionModel = build();
    await open(model);

    // This is the difference between `pending` and `loading`, and the reason the tree used to flicker.
    // Projects are fetched one at a time, so B is NOT loading while it waits its turn — but it has not
    // arrived either, and a row that showed its finished state until its own turn came would resolve
    // and re-grey as the sweep passed over it. Everything is pending from the first render.
    expect(rowFor(model, 'root')?.pending).toBe(true);
    expect(rowFor(model, 'Group')?.pending).toBe(true);
    expect(rowFor(model, 'B')?.pending).toBe(true);
    expect(rowFor(model, 'B')?.loading).toBe(false);

    project.resolveAll();
    await flush();
    // A has arrived, so the root is still pending on B — which is now in flight as well as pending.
    expect(rowFor(model, 'root')?.pending).toBe(true);
    expect(rowFor(model, 'B')?.pending).toBe(true);

    project.resolveAll();
    await flush();
    // Everything arrived: the tree comes back as a whole.
    expect(rowFor(model, 'root')?.pending).toBe(false);
    expect(rowFor(model, 'Group')?.pending).toBe(false);
    expect(rowFor(model, 'B')?.pending).toBe(false);
  });

  it.each<[string, number | undefined, number]>([
    ['nothing declared', undefined, 1],
    ['a width of two', 2, 2],
    ['a width past the bound', 50, 8],
    ['a width that is not a whole number', 1.5, 1],
  ])(
    'sweep_withAProjectSystemDeclaring_%s_evaluatesThatManyAtOnce (#1600)',
    async (_name: string, declared: number | undefined, expected: number) => {
      const projects: { name: string; path: string }[] = Array.from(
        { length: 10 },
        (_: unknown, i: number): { name: string; path: string } => ({
          name: `P${i}`,
          path: `/root/P${i}/P${i}.csproj`,
        }),
      );
      project.model = {
        ...sampleModel(),
        projects,
        tree: projects.map((entry: { name: string; path: string }) => ({
          type: 'project' as const,
          ...entry,
        })),
        capabilities: { ...sampleCapabilities(), itemLoadConcurrency: declared },
      };
      project.deferItems = true;
      const model: SolutionModel = build();
      await open(model);

      expect(project.itemRequests).toHaveLength(expected);

      project.resolveAll();
      await flush();
      // Each that settles makes room for the next, keeping the width full.
      expect(project.itemRequests).toHaveLength(Math.min(expected * 2, projects.length));
    },
  );

  it('toggle_expandingAQueuedProject_fetchesItAheadOfTheBackgroundSweep', async () => {
    project.model = sampleModel();
    project.deferItems = true;
    project.itemsByPath.set('/root/B/B.csproj', {
      projectPath: '/root/B/B.csproj',
      tree: [{ type: 'file', name: 'b.cs', path: '/root/B/b.cs' }],
    });
    const model: SolutionModel = build();
    await open(model);
    // A's fetch is in flight and B is queued behind it.
    expect(project.itemRequests).toEqual(['/root/A/A.csproj']);

    model.toggle(rowFor(model, 'B')!);
    await flush();

    // B's fetch started immediately, without waiting for A to settle.
    expect(project.itemRequests).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);
    expect(rowFor(model, 'B')?.loading).toBe(true);

    project.resolveAll();
    await flush();
    expect(rowFor(model, 'B')?.loading).toBe(false);
    expect(labels(model)).toContain('b.cs');
  });

  it('treeChange_reloadsOnlyTheProjectsWhoseDirectoriesChanged', async () => {
    project.model = sampleModel();
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    project.itemsByPath.set('/root/B/B.csproj', {
      projectPath: '/root/B/B.csproj',
      tree: [{ type: 'file', name: 'b.cs', path: '/root/B/b.cs' }],
    });
    const model: SolutionModel = build();
    await open(model);
    const loadsAfterOpen: number = project.modelLoads;
    const requestsAfterOpen: number = project.itemRequests.length;

    treeChanged!({ root: '/root', directories: ['/root/A/Sub'], overflow: false });
    await waitForReloadDebounce();

    // The model re-parses, but only A — whose directory the burst touched — re-evaluates; B keeps
    // its cached contents without spawning another evaluation.
    expect(project.modelLoads).toBe(loadsAfterOpen + 1);
    expect(project.itemRequests.slice(requestsAfterOpen)).toEqual(['/root/A/A.csproj']);
    void model;
  });

  it('treeChange_whileAProjectEvaluates_clearsItsSpinner_reEvaluatesIt_andDrainsTheRest', async () => {
    project.model = sampleModel();
    project.deferItems = true;
    project.itemsByPath.set('/root/A/A.csproj', {
      projectPath: '/root/A/A.csproj',
      tree: [{ type: 'file', name: 'a.cs', path: '/root/A/a.cs' }],
    });
    project.itemsByPath.set('/root/B/B.csproj', {
      projectPath: '/root/B/B.csproj',
      tree: [{ type: 'file', name: 'b.cs', path: '/root/B/b.cs' }],
    });
    const model: SolutionModel = build();
    await open(model);
    expect(project.itemRequests).toEqual(['/root/A/A.csproj']);

    // An agent edits A while its evaluation is in flight: the reload supersedes that evaluation.
    treeChanged!({ root: '/root', directories: ['/root/A'], overflow: false });
    await waitForReloadDebounce();
    project.resolveAll();
    await flush();

    // A's superseded answer is discarded, but its spinner goes with it, and the reload's queue drains
    // (B starts) rather than stalling behind the worker of the older load.
    expect(rowFor(model, 'Group')?.loading).toBe(false);
    expect(project.itemRequests).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);

    project.resolveAll();
    await flush();
    // A is evaluated again for the newer load, since the change may have altered its contents.
    expect(project.itemRequests).toEqual([
      '/root/A/A.csproj',
      '/root/B/B.csproj',
      '/root/A/A.csproj',
    ]);

    project.resolveAll();
    await flush();
    expect(rowFor(model, 'root')?.loading).toBe(false);
    expect(rowFor(model, 'root')?.pending).toBe(false);
    expect(rowFor(model, 'B')?.pending).toBe(false);
  });

  it('treeChange_removingAProjectMidEvaluation_dropsItsSpinnerAndDoesNotEvaluateItAgain', async () => {
    project.model = sampleModel();
    project.deferItems = true;
    const model: SolutionModel = build();
    await open(model);
    expect(rowFor(model, 'root')?.loading).toBe(true);

    // A is renamed away (or removed from the solution) while it evaluates.
    project.model = {
      ...sampleModel(),
      projects: [{ name: 'B', path: '/root/B/B.csproj' }],
      tree: [{ type: 'project', name: 'B', path: '/root/B/B.csproj' }],
    };
    treeChanged!({ root: '/root', directories: ['/root/A'], overflow: false });
    await waitForReloadDebounce();

    // B waits its turn behind A's evaluation, so nothing in the new model is in flight.
    expect(rowFor(model, 'root')?.loading).toBe(false);

    project.resolveAll();
    await flush();
    project.resolveAll();
    await flush();
    expect(project.itemRequests).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);
    expect(rowFor(model, 'root')?.loading).toBe(false);
  });

  it('fetch_anEvaluationThatFails_clearsItsSpinner_andLetsItBeEvaluatedAgain', async () => {
    project.model = sampleModel();
    project.failingItems.add('/root/A/A.csproj');
    const model: SolutionModel = build();
    await open(model);
    expect(rowFor(model, 'root')?.loading).toBe(false);

    project.failingItems.clear();
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    treeChanged!({ root: '/root', directories: ['/root/A'], overflow: false });
    await waitForReloadDebounce();
    await flush();

    expect(
      project.itemRequests.filter((path: string): boolean => path === '/root/A/A.csproj'),
    ).toHaveLength(2);
    expect(rowFor(model, 'root')?.loading).toBe(false);
  });

  it('setActive_whileHidden_defersTheWatchDrivenReloadAndRunsItOnceOnReactivation', async () => {
    // A hidden view's reload can spawn a full project-system evaluation for a tree nobody can see;
    // the changes accumulate and the reload settles once when the view is shown again.
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);
    const loadsAfterOpen: number = project.modelLoads;

    model.setActive(false);
    treeChanged!({ root: '/root', directories: ['/root/A'], overflow: false });
    await waitForReloadDebounce();
    expect(project.modelLoads).toBe(loadsAfterOpen);

    model.setActive(true);
    await waitForReloadDebounce();
    expect(project.modelLoads).toBe(loadsAfterOpen + 1);
  });

  describe('reopening a solution (#1601)', () => {
    /**
     * Gets contents for project A listing one file.
     * @param file The file's name.
     * @returns Returns the contents.
     */
    function aListing(file: string): ProjectItems {
      return {
        projectPath: '/root/A/A.csproj',
        tree: [{ type: 'file', name: file, path: `/root/A/${file}` }],
      };
    }

    it('showsTheLastSessionsContentsAtOnce_thenTheFreshOnes', async () => {
      project.model = sampleModel();
      project.cached = [aListing('Old.cs')];
      project.itemsByPath.set('/root/A/A.csproj', aListing('New.cs'));
      project.deferItems = true;
      const model: SolutionModel = build();
      await open(model);
      model.toggle(rowFor(model, 'Group')!);
      model.toggle(rowFor(model, 'A')!);

      // Before any evaluation lands, A is usable and shows what it last held; B, with nothing cached,
      // waits as it always did.
      expect(rowFor(model, 'A')?.pending).toBe(false);
      expect(rowFor(model, 'B')?.pending).toBe(true);
      expect(labels(model)).toContain('Old.cs');
      // And A is evaluated afresh behind it.
      expect(project.itemRequests).toContain('/root/A/A.csproj');

      project.resolveAll();
      await flush();

      expect(labels(model)).toContain('New.cs');
      expect(labels(model)).not.toContain('Old.cs');
    });

    it('reEvaluatesTheLastSessionsContents_evenWhenAReloadCutsTheirFirstEvaluationShort', async () => {
      project.model = sampleModel();
      project.cached = [aListing('Old.cs')];
      project.itemsByPath.set('/root/A/A.csproj', aListing('New.cs'));
      project.deferItems = true;
      const model: SolutionModel = build();
      await open(model);
      model.toggle(rowFor(model, 'Group')!);
      model.toggle(rowFor(model, 'A')!);

      // A change elsewhere reloads mid-sweep, superseding A's first evaluation.
      treeChanged!({ root: '/root', directories: ['/root/B'], overflow: false });
      await waitForReloadDebounce();
      for (let round: number = 0; round < 4; round += 1) {
        project.resolveAll();
        await flush();
      }

      expect(labels(model)).toContain('New.cs');
      expect(labels(model)).not.toContain('Old.cs');
    });

    it.each<[string, (fake: FakeProject) => void]>([
      ['fails', (fake: FakeProject): void => void fake.failingItems.add('/root/A/A.csproj')],
      [
        'comesBackEmpty',
        (fake: FakeProject): void => void fake.itemsByPath.delete('/root/A/A.csproj'),
      ],
    ])(
      'dropsTheLastSessionsContents_whenTheEvaluation_%s',
      async (_name: string, arrange: (fake: FakeProject) => void) => {
        project.model = sampleModel();
        project.cached = [aListing('Old.cs')];
        arrange(project);
        const model: SolutionModel = build();
        await open(model);
        await flush();
        model.toggle(rowFor(model, 'Group')!);
        model.toggle(rowFor(model, 'A')!);

        expect(labels(model)).not.toContain('Old.cs');
      },
    );

    it('fetchesAProjectShowingTheLastSessionsContents_aheadOfTheSweep_whenExpanded', async () => {
      project.model = {
        ...sampleModel(),
        tree: [
          { type: 'project', name: 'A', path: '/root/A/A.csproj' },
          { type: 'project', name: 'B', path: '/root/B/B.csproj' },
        ],
      };
      project.cached = [{ projectPath: '/root/B/B.csproj', tree: [] }];
      project.deferItems = true;
      const model: SolutionModel = build();
      await open(model);
      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);

      model.toggle(rowFor(model, 'B')!);

      expect(project.itemRequests).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);
    });

    it('ignoresCachedContents_forAProjectTheSolutionNoLongerHas', async () => {
      project.model = sampleModel();
      project.cached = [{ projectPath: '/root/Gone/Gone.csproj', tree: [] }];
      project.deferItems = true;
      const model: SolutionModel = build();
      await open(model);

      expect(rowFor(model, 'B')?.pending).toBe(true);
      expect(labels(model)).not.toContain('Gone');
    });

    it('opensAsBefore_whenTheCacheCannotBeRead', async () => {
      project.model = sampleModel();
      project.cached = new Error('No cache');
      const model: SolutionModel = build();
      await open(model);

      expect(rowFor(model, 'B')).toBeDefined();
      expect([...project.itemRequests].sort()).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);
    });

    it('asksForEachProjectUnderTheRootItWasOpenedIn_soItsContentsAreKeptForThatRoot', async () => {
      project.model = sampleModel();
      const model: SolutionModel = build();
      await open(model);

      expect(project.itemRoots).toEqual(['/root', '/root']);
    });
  });

  it('toggle_expandingAProject_showsItsAlreadyLoadedContentsWithoutFetchingAgain', async () => {
    project.model = sampleModel();
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    const model: SolutionModel = build();
    await open(model);
    const requestsAfterOpen: number = project.itemRequests.length;

    // Reveal the folder that holds A, then expand A itself.
    model.toggle(rowFor(model, 'Group')!);
    model.toggle(rowFor(model, 'A')!);

    // A's contents appear with no further fetch; its sub-folder is collapsed so its file is hidden.
    expect(project.itemRequests.length).toBe(requestsAfterOpen);
    expect(labels(model)).toEqual(['root', 'Group', 'A', 'Sub', 'g.cs', 'B']);
  });

  it('rows_aFolderInsideAProject_carriesItsDirectoryWhileASolutionFolderCarriesNone', async () => {
    project.model = sampleModel();
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    const model: SolutionModel = build();
    await open(model);
    model.toggle(rowFor(model, 'Group')!);
    model.toggle(rowFor(model, 'A')!);

    // The two folder rows are indistinguishable on screen, and deliberately not in the model: only the
    // one standing for a real directory has a path for the panel's path commands to act on.
    expect(rowFor(model, 'Sub')!.path).toBe('/root/A/Sub');
    expect(rowFor(model, 'Group')!.path).toBeNull();
  });

  describe('creating files and folders', () => {
    it('creationDirectory_isAProjectsDirectory_aFoldersOwn_andAFilesParent', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      const model: SolutionModel = build();
      await open(model);
      model.toggle(rowFor(model, 'Group')!);
      model.toggle(rowFor(model, 'A')!);
      model.toggle(rowFor(model, 'Sub')!);

      expect(model.creationDirectory(rowFor(model, 'A')!)).toBe('/root/A');
      expect(model.creationDirectory(rowFor(model, 'Sub')!)).toBe('/root/A/Sub');
      expect(model.creationDirectory(rowFor(model, 'f.cs')!)).toBe('/root/A/Sub');
      // A solution folder is no directory, and this root holds more than one project.
      expect(model.creationDirectory(rowFor(model, 'Group')!)).toBeNull();
      expect(model.creationDirectory(rowFor(model, 'root')!)).toBeNull();
    });

    it('creationDirectory_ofTheRoot_isTheLoneProjectsDirectory_whenItsContentsShowThere', async () => {
      project.model = {
        kind: 'node',
        root: '/root',
        solution: null,
        projects: [{ name: 'root', path: '/root/package.json' }],
        tree: [{ type: 'project', name: 'root', path: '/root/package.json' }],
        capabilities: sampleCapabilities(),
      };
      const model: SolutionModel = build();
      await open(model);

      expect(model.creationDirectory(rowFor(model, 'root')!)).toBe('/root');
    });

    it('aCreatedFolder_shows_thoughItsProjectListsNothingInIt', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      const model: SolutionModel = build();
      await open(model);
      model.toggle(rowFor(model, 'Group')!);
      model.toggle(rowFor(model, 'A')!);
      const before: string[] = labels(model);

      model.noteCreatedFolder('/root/A/Models');

      expect(labels(model)).toHaveLength(before.length + 1);
      expect(rowFor(model, 'Models')).toMatchObject({
        kind: 'item-folder',
        path: '/root/A/Models',
        depth: rowFor(model, 'Sub')!.depth,
      });
    });

    it('aCreatedFolder_theProjectNowLists_isNotShownTwice', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      const model: SolutionModel = build();
      await open(model);
      model.toggle(rowFor(model, 'Group')!);
      model.toggle(rowFor(model, 'A')!);

      model.noteCreatedFolder('/root/A/Sub');

      expect(labels(model).filter((label: string): boolean => label === 'Sub')).toHaveLength(1);
    });

    it('aCreatedFolder_holdsTheFoldersCreatedInsideIt', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      const model: SolutionModel = build();
      await open(model);
      model.toggle(rowFor(model, 'Group')!);
      model.toggle(rowFor(model, 'A')!);
      model.noteCreatedFolder('/root/A/Models');
      model.noteCreatedFolder('/root/A/Models/Dto');

      model.toggle(rowFor(model, 'Models')!);

      expect(rowFor(model, 'Dto')?.depth).toBe(rowFor(model, 'Models')!.depth + 1);
    });

    it('forgetCreatedFolder_dropsIt_andThoseCreatedBeneathIt', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      const model: SolutionModel = build();
      await open(model);
      model.toggle(rowFor(model, 'Group')!);
      model.toggle(rowFor(model, 'A')!);
      model.noteCreatedFolder('/root/A/Models');
      model.noteCreatedFolder('/root/A/Models/Dto');
      model.noteCreatedFolder('/root/A/ModelsToo');
      model.toggle(rowFor(model, 'Models')!);

      model.forgetCreatedFolder('/root/A/Models');

      expect(rowFor(model, 'Models')).toBeUndefined();
      expect(rowFor(model, 'Dto')).toBeUndefined();
      expect(rowFor(model, 'ModelsToo')).toBeDefined();
    });

    it('renameCreatedFolder_keepsItShowingUnderItsNewName_withWhatWasCreatedInIt', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      const model: SolutionModel = build();
      await open(model);
      model.toggle(rowFor(model, 'Group')!);
      model.toggle(rowFor(model, 'A')!);
      model.noteCreatedFolder('/root/A/Models');
      model.noteCreatedFolder('/root/A/Models/Dto');

      model.renameCreatedFolder('/root/A/Models', '/root/A/Entities');
      // A folder the project lists itself, holding nothing created, adds nothing.
      model.renameCreatedFolder('/root/A/Sub', '/root/A/Other');
      model.toggle(rowFor(model, 'Entities')!);

      expect(rowFor(model, 'Models')).toBeUndefined();
      expect(rowFor(model, 'Entities')?.path).toBe('/root/A/Entities');
      expect(rowFor(model, 'Dto')?.path).toBe('/root/A/Entities/Dto');
      expect(rowFor(model, 'Other')).toBeUndefined();
    });

    it('aCreatedFolder_showsInASearchThatMatchesItsName', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      const model: SolutionModel = build();
      await open(model);
      model.noteCreatedFolder('/root/A/Models');

      model.setQuery('model');
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 200);
      });
      await settle();

      expect(rowFor(model, 'Models')?.path).toBe('/root/A/Models');
    });

    it('aCreatedFolder_goneFromDisk_stopsShowing_whenItsDirectoryChanges', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      const model: SolutionModel = build();
      await open(model);
      model.toggle(rowFor(model, 'Group')!);
      model.toggle(rowFor(model, 'A')!);
      model.noteCreatedFolder('/root/A/Models');
      model.noteCreatedFolder('/root/A/Kept');
      missing.add('/root/A/Models');

      treeChanged?.({ root: '/root', directories: ['/root/A'], overflow: false });
      await waitForReloadDebounce();
      await settle();

      expect(rowFor(model, 'Models')).toBeUndefined();
      expect(rowFor(model, 'Kept')).toBeDefined();
    });

    it('expand_opensARow_andLeavesAnOpenOneOpen', async () => {
      project.model = sampleModel();
      const model: SolutionModel = build();
      await open(model);

      model.expand(rowFor(model, 'Group')!);
      model.expand(rowFor(model, 'Group')!);

      expect(rowFor(model, 'Group')?.expanded).toBe(true);
    });
  });

  it('search_aMatchingFolderInsideAProject_keepsItsDirectory', async () => {
    project.model = sampleModel();
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    const model: SolutionModel = build();
    await open(model);
    model.toggle(rowFor(model, 'Group')!);
    model.toggle(rowFor(model, 'A')!);

    model.setQuery('f.cs');
    // setQuery is debounced, so the filtered rows are only rebuilt once the timer has run.
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 200);
    });
    await settle();

    // The filtered tree rebuilds its rows from scratch, so the path has to be carried there too.
    expect(rowFor(model, 'Sub')!.path).toBe('/root/A/Sub');
  });

  it('renameSolutionFolder_addressesTheFolderByItsLogicalPath', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);

    await model.renameSolutionFolder(rowFor(model, 'Group')!, 'Cluster');

    // The folder's own logical path, which is how the solution file names it — not a display name.
    expect(project.renames).toEqual([{ root: '/root', folderPath: '/Group', name: 'Cluster' }]);
  });

  it('renameSolutionFolder_keepsTheRenamedBranchExpanded', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);
    model.toggle(rowFor(model, 'Group')!);
    // The rename lands, and the reloaded model names the folder as the solution file now does.
    project.model = renamedModel();

    await model.renameSolutionFolder(rowFor(model, 'Group')!, 'Cluster');
    await settle();

    // A folder row's key is its logical path, so without a remap the branch the user just renamed
    // would collapse under them — the one place they were certainly looking.
    expect(labels(model)).toEqual(['root', 'Cluster', 'A', 'B']);
  });

  it('renameSolutionFolder_aRefusedRename_reportsItAndReloadsNothing', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);
    const loadsBefore: number = project.modelLoads;
    project.renameResult = { success: false, error: 'Nope.' };

    const result: ProjectOperationResult = await model.renameSolutionFolder(
      rowFor(model, 'Group')!,
      'Cluster',
    );

    expect(result).toEqual({ success: false, error: 'Nope.' });
    expect(project.modelLoads).toBe(loadsBefore);
    expect(labels(model)).toEqual(['root', 'Group', 'B']);
  });

  it('renameSolutionFolder_aRowThatIsNotASolutionFolder_isRefusedWithoutCallingOut', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);

    const result: ProjectOperationResult = await model.renameSolutionFolder(
      rowFor(model, 'B')!,
      'Anything',
    );

    expect(result.success).toBe(false);
    expect(project.renames).toEqual([]);
  });

  it('toggle_collapsingTheRoot_hidesEverything', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);

    model.toggle(rowFor(model, 'root')!);

    expect(labels(model)).toEqual(['root']);
  });

  it('revealPath_expandsTheChainToTheFileAndSelectsIt', async () => {
    project.model = sampleModel();
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    const model: SolutionModel = build();
    await open(model);

    const revealed: boolean = model.revealPath('/root/A/Sub/f.cs');

    // The solution folder, the project, and the item folder all expanded, so the file is visible.
    expect(revealed).toBe(true);
    expect(labels(model)).toEqual(['root', 'Group', 'A', 'Sub', 'f.cs', 'g.cs', 'B']);
    expect(model.selectedKey()).toBe('file:/root/A/Sub/f.cs');
  });

  it('revealPath_forAFileOutsideTheSolution_returnsFalseAndKeepsState', async () => {
    project.model = sampleModel();
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    const model: SolutionModel = build();
    await open(model);

    const revealed: boolean = model.revealPath('/elsewhere/x.cs');

    expect(revealed).toBe(false);
    expect(labels(model)).toEqual(['root', 'Group', 'B']);
    expect(model.selectedKey()).toBeNull();
  });

  it('owningProject_aFileInsideAProject_isThatProjectWithItsDirectory', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);

    expect(model.owningProject('/root/A/Sub/f.cs')).toEqual({
      name: 'A',
      path: '/root/A/A.csproj',
      directory: '/root/A',
    });
  });

  it('owningProject_aProjectNestedInAnother_ownsItsOwnFiles', async () => {
    project.model = {
      ...sampleModel(),
      projects: [
        { name: 'Outer', path: '/root/Outer/Outer.csproj' },
        { name: 'Inner', path: '/root/Outer/Inner/Inner.csproj' },
      ],
    };
    const model: SolutionModel = build();
    await open(model);

    // The deepest directory wins, whichever order the projects are listed in.
    expect(model.owningProject('/root/Outer/Inner/x.cs')?.name).toBe('Inner');
    expect(model.owningProject('/root/Outer/y.cs')?.name).toBe('Outer');
  });

  it('owningProject_aFileOutsideEveryProject_isNull', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);

    // A sibling directory sharing a name prefix ("/root/AB") is not inside "/root/A".
    expect(model.owningProject('/root/AB/x.cs')).toBeNull();
    expect(model.owningProject('/elsewhere/x.cs')).toBeNull();
  });

  it('owningProject_withoutAModel_isNull', async () => {
    const model: SolutionModel = build();
    await open(model);

    expect(model.owningProject('/root/A/x.cs')).toBeNull();
  });

  it('select_marksTheRowSelected', async () => {
    project.model = sampleModel();
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    const model: SolutionModel = build();
    await open(model);

    model.select('file:/root/A/g.cs');

    expect(model.selectedKey()).toBe('file:/root/A/g.cs');
  });

  it('treeChange_touchingSourceDirectories_reloadsTheModel', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);
    const loadsAfterOpen: number = project.modelLoads;

    treeChanged!({ root: '/root', directories: ['/root/A'], overflow: false });
    await waitForReloadDebounce();

    expect(project.modelLoads).toBe(loadsAfterOpen + 1);
    void model;
  });

  it('treeChange_confinedToGitAndStudioFolders_doesNotReloadTheModel', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);
    const loadsAfterOpen: number = project.modelLoads;

    // Git bookkeeping and settings persistence change no project structure: neither a commit nor a
    // dock-layout write may re-evaluate the solution.
    treeChanged!({
      root: '/root',
      directories: ['/root/.git', '/root/.git/refs/heads', '/root/.studio'],
      overflow: false,
    });
    await waitForReloadDebounce();

    expect(project.modelLoads).toBe(loadsAfterOpen);
    void model;
  });

  it('treeChange_overflowing_reloadsTheModel', async () => {
    project.model = sampleModel();
    const model: SolutionModel = build();
    await open(model);
    const loadsAfterOpen: number = project.modelLoads;

    // An overflow means a genuinely tree-wide change (the watcher drops build churn at the source),
    // so the structure may well have changed.
    treeChanged!({ root: '/root', directories: [], overflow: true });
    await waitForReloadDebounce();

    expect(project.modelLoads).toBe(loadsAfterOpen + 1);
    void model;
  });

  describe('re-evaluating only what a change can alter (#1602)', () => {
    /**
     * A model whose project system names the files besides a project's own that feed an evaluation.
     * @returns Returns the model.
     */
    function declaringModel(): ProjectModel {
      return {
        ...sampleModel(),
        capabilities: {
          ...sampleCapabilities(),
          evaluationInputs: ['Directory.Build.props', 'Directory.Build.targets', 'global.json'],
          importedInputs: ['*.props', '*.targets', '*.projitems'],
        },
      };
    }

    /**
     * Opens the sample solution with both projects' contents loaded, and forgets the requests the
     * opening sweep made.
     * @param model The model to open with.
     * @returns Returns the service under test.
     */
    async function opened(model: ProjectModel = declaringModel()): Promise<SolutionModel> {
      project.model = model;
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      project.itemsByPath.set('/root/B/B.csproj', {
        projectPath: '/root/B/B.csproj',
        tree: [{ type: 'file', name: 'b.cs', path: '/root/B/b.cs' }],
      });
      const solution: SolutionModel = build();
      await open(solution);
      project.itemRequests.length = 0;
      return solution;
    }

    /**
     * Reports changed entries as the watcher would, and waits for the reload they cause.
     * @param entries Each entry's path and what happened to it.
     * @returns Returns a promise that resolves once the reload has run.
     */
    async function change(entries: [string, DirectoryEntryChangeKind][]): Promise<void> {
      treeChanged!({
        root: '/root',
        directories: [
          ...new Set<string>(entries.map(([path]): string => path.replace(/\/[^/]*$/, ''))),
        ],
        overflow: false,
        entries: entries.map(([path, kind]) => ({ path, kind })),
      });
      await waitForReloadDebounce();
      await flush();
    }

    it('aContentOnlySave_reEvaluatesNothing', async () => {
      await opened();

      await change([['/root/A/Sub/f.cs', 'changed']]);
      // Saved by writing a copy and renaming it over a file the project already lists.
      await change([['/root/A/g.cs', 'added']]);

      expect(project.itemRequests).toEqual([]);
    });

    it('aFileAddedOrRemoved_reEvaluatesTheProjectItIsIn', async () => {
      await opened();

      await change([['/root/A/h.cs', 'added']]);
      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);

      await change([['/root/B/b.cs', 'removed']]);
      expect(project.itemRequests).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);
    });

    it('aFolderRemoved_reEvaluatesTheProjectListingFilesInIt', async () => {
      await opened();

      await change([['/root/A/Sub', 'removed']]);

      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);
    });

    it('aTemporaryFileThatCameAndWent_reEvaluatesNothing', async () => {
      await opened();

      await change([['/root/A/g.cs.1234.onix-save', 'removed']]);

      expect(project.itemRequests).toEqual([]);
    });

    it('aProjectFileEdited_reEvaluatesThatProjectOnly', async () => {
      await opened();

      await change([['/root/A/A.csproj', 'changed']]);

      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);
    });

    it('aPropsFileEdited_reEvaluatesTheProjectsBeneathIt', async () => {
      await opened();

      await change([['/root/Directory.Build.props', 'changed']]);
      expect([...project.itemRequests].sort()).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);

      project.itemRequests.length = 0;
      await change([['/root/B/Directory.Build.targets', 'changed']]);
      expect(project.itemRequests).toEqual(['/root/B/B.csproj']);
    });

    it('anImportEditedWhereNoProjectLies_reEvaluatesEveryProject', async () => {
      await opened();

      await change([['/root/build/common.props', 'changed']]);

      expect([...project.itemRequests].sort()).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);
    });

    it('aSharedProjectsItemsEdited_beside_aProject_reEvaluatesEveryProject', async () => {
      await opened();

      // Imported by hand, so possibly by B as well as by the project it sits beside.
      await change([['/root/A/Shared.projitems', 'changed']]);

      expect([...project.itemRequests].sort()).toEqual(['/root/A/A.csproj', '/root/B/B.csproj']);
    });

    it('aFolderTheProjectListsRenamedOverByAnother_reEvaluatesIt', async () => {
      await opened();

      // A generator writes its output beside the folder, then renames it over the old one.
      await change([['/root/A/Sub', 'added']]);

      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);
    });

    it('aRemoval_reportedInAnotherCase_stillMatches_whereDisksIgnoreCase', async () => {
      (window as unknown as { host?: unknown }).host = { platform: 'darwin' };
      try {
        await opened();

        await change([['/root/A/sub/F.CS', 'removed']]);

        expect(project.itemRequests).toEqual(['/root/A/A.csproj']);
      } finally {
        delete (window as unknown as { host?: unknown }).host;
      }
    });

    it('aSaveDuringAnotherProjectsEvaluation_stillLetsThatEvaluationLand', async () => {
      await opened();
      project.deferItems = true;
      project.itemsByPath.set('/root/A/A.csproj', {
        ...sampleItems(),
        tree: [...sampleItems().tree, { type: 'file', name: 'h.cs', path: '/root/A/h.cs' }],
      });

      // A file is added to A, and A's evaluation starts; before it lands, a file in B is saved.
      await change([['/root/A/h.cs', 'added']]);
      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);
      await change([['/root/B/b.cs', 'changed']]);
      project.resolveAll();
      await flush();
      project.resolveAll();
      await flush();

      const solution: SolutionModel = TestBed.inject(SolutionModel);
      solution.toggle(rowFor(solution, 'Group')!);
      solution.toggle(rowFor(solution, 'A')!);
      expect(labels(solution)).toContain('h.cs');
    });

    it('aLinkedFileFromElsewhereRemoved_reEvaluatesTheProjectLinkingIt', async () => {
      project.model = declaringModel();
      project.itemsByPath.set('/root/A/A.csproj', {
        projectPath: '/root/A/A.csproj',
        tree: [{ type: 'file', name: 'Shared.cs', path: '/root/Shared/Shared.cs' }],
      });
      project.itemsByPath.set('/root/B/B.csproj', {
        projectPath: '/root/B/B.csproj',
        tree: [{ type: 'file', name: 'b.cs', path: '/root/B/b.cs' }],
      });
      await open(build());
      project.itemRequests.length = 0;

      await change([['/root/Shared/Shared.cs', 'changed']]);
      expect(project.itemRequests).toEqual([]);

      await change([['/root/Shared/Shared.cs', 'removed']]);
      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);
    });

    it('aProjectSystemNamingNoInputs_reEvaluatesOnAnyChangeInTheProject_asBefore', async () => {
      await opened(sampleModel());

      await change([['/root/A/Sub/f.cs', 'changed']]);

      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);
    });

    it('aBurstThatDoesNotListItsEntries_goesByItsDirectories', async () => {
      await opened();

      treeChanged!({ root: '/root', directories: ['/root/A/Sub'], overflow: false });
      await waitForReloadDebounce();
      await flush();

      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);
    });
  });

  describe('a project that fails to load (#1602)', () => {
    it('showsAnError_stopsBeingPending_andLoadsOnRetry', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      project.failingItems.add('/root/B/B.csproj');
      const model: SolutionModel = build();
      await open(model);

      expect(rowFor(model, 'B')?.error).toEqual(expect.any(String));
      expect(rowFor(model, 'B')?.pending).toBe(false);
      expect(rowFor(model, 'root')?.pending).toBe(false);
      model.toggle(rowFor(model, 'Group')!);
      expect(rowFor(model, 'A')?.error).toBeNull();

      project.failingItems.clear();
      project.itemsByPath.set('/root/B/B.csproj', {
        projectPath: '/root/B/B.csproj',
        tree: [{ type: 'file', name: 'b.cs', path: '/root/B/b.cs' }],
      });
      model.retry(rowFor(model, 'B')!);
      await flush();

      expect(rowFor(model, 'B')?.error).toBeNull();
      model.toggle(rowFor(model, 'B')!);
      expect(labels(model)).toContain('b.cs');
    });

    it('anEvaluationThatGivesNothing_showsAnErrorToo', async () => {
      project.model = sampleModel();
      const model: SolutionModel = build();
      await open(model);

      expect(rowFor(model, 'B')?.error).toEqual(expect.any(String));
    });

    it('isNotEvaluatedAgain_byAChangeElsewhere', async () => {
      project.model = sampleModel();
      project.itemsByPath.set('/root/A/A.csproj', sampleItems());
      const model: SolutionModel = build();
      await open(model);
      project.itemRequests.length = 0;

      treeChanged!({ root: '/root', directories: ['/root/A'], overflow: false });
      await waitForReloadDebounce();
      await flush();

      expect(project.itemRequests).toEqual(['/root/A/A.csproj']);
      expect(rowFor(model, 'B')?.error).toEqual(expect.any(String));
    });
  });

  it('expandAll_duringTheSweep_endsFullyExpanded (#1602)', async () => {
    project.model = sampleModel();
    project.deferItems = true;
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    project.itemsByPath.set('/root/B/B.csproj', {
      projectPath: '/root/B/B.csproj',
      tree: [
        {
          type: 'folder',
          name: 'Deep',
          path: '/root/B/Deep',
          children: [{ type: 'file', name: 'd.cs', path: '/root/B/Deep/d.cs' }],
        },
      ],
    });
    const model: SolutionModel = build();
    await open(model);

    model.expandAll();
    project.resolveAll();
    await flush();
    project.resolveAll();
    await flush();

    expect(labels(model)).toEqual([
      'root',
      'Group',
      'A',
      'Sub',
      'f.cs',
      'g.cs',
      'B',
      'Deep',
      'd.cs',
    ]);
    expect(model.rows().every((row: SolutionRow): boolean => !row.expandable || row.expanded)).toBe(
      true,
    );

    // Once everything has arrived, a later re-evaluation no longer opens what was closed since.
    model.toggle(rowFor(model, 'Deep')!);
    treeChanged!({ root: '/root', directories: ['/root/B'], overflow: false });
    await waitForReloadDebounce();
    project.resolveAll();
    await flush();
    expect(rowFor(model, 'Deep')?.expanded).toBe(false);
  });

  it('expandAll_aProjectReEvaluatedWhileOthersStillLoad_keepsWhatWasClosedSince (#1602)', async () => {
    project.model = sampleModel();
    project.deferItems = true;
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    const model: SolutionModel = build();
    await open(model);
    model.expandAll();
    project.resolveAll();
    await flush();
    // A arrived and opened; B is still loading. The user closes A's folder.
    model.toggle(rowFor(model, 'Sub')!);

    treeChanged!({ root: '/root', directories: ['/root/A'], overflow: false });
    await waitForReloadDebounce();
    project.resolveAll();
    await flush();
    project.resolveAll();
    await flush();

    expect(rowFor(model, 'Sub')?.expanded).toBe(false);
  });

  it('searchCoverage_saysHowManyProjectsAreStillLoading_untilTheyAllArrive (#1602)', async () => {
    project.model = sampleModel();
    project.deferItems = true;
    project.itemsByPath.set('/root/A/A.csproj', sampleItems());
    project.itemsByPath.set('/root/B/B.csproj', {
      projectPath: '/root/B/B.csproj',
      tree: [{ type: 'file', name: 'b.cs', path: '/root/B/b.cs' }],
    });
    const model: SolutionModel = build();
    await open(model);
    expect(model.searchCoverage()).toBeNull();

    model.setQuery('cs');
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 200);
    });
    expect(model.searchCoverage()).toEqual({ pending: 2, total: 2 });

    project.resolveAll();
    await flush();
    expect(model.searchCoverage()).toEqual({ pending: 1, total: 2 });

    project.resolveAll();
    await flush();
    expect(model.searchCoverage()).toBeNull();
    expect(labels(model)).toContain('b.cs');
  });
});
