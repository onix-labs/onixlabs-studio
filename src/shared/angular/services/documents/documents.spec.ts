import { RetainedModelSlot } from './retained-model';
import { computed, Signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { FileInfo, FileSizeStamp, FileTooLarge, FileWriteResult } from '@shared/api/file-channels';
import type { TextEncoding } from '@shared/api/text-encodings';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { DockPanelPlaceholder } from '@shared/angular/components/dock-layout/dock-panel-placeholder/dock-panel-placeholder';
import { Icon } from '@shared/angular/icons/icon';
import { DockPanelRegistry } from '@shared/angular/services/dock-layout/dock-panel-registry';
import { FileSystem } from '../file-system/file-system';
import { Tab } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { TabCloser } from '@shared/angular/services/tab-closer/tab-closer';
import { provideUnsavedWork } from '@shared/angular/services/unsaved-work/unsaved-work';
import { FileConflicts } from '@shared/angular/services/file-conflicts/file-conflicts';
import { FileWatch } from '@shared/angular/services/file-watch/file-watch';
import { Settings, TextEditorSettings } from '@shared/angular/services/settings/settings';
import { vi } from 'vitest';
import {
  AUTO_SAVE_DELAY_MS,
  CodeDocument,
  Documents,
  effectiveViewToggles,
  SAVE_PREPARATION_TIMEOUT_MS,
} from './documents';
import type {
  EditorConfigProperties,
  EditorConfigResolution,
} from '@shared/api/editor-config-channels';
import { EditorConfigs } from '@shared/angular/services/editor-config/editor-configs';

/**
 * A sample file used by the open-from-info tests.
 */
const SAMPLE_FILE: FileInfo = {
  path: '/ws/main.ts',
  name: 'main.ts',
  extension: '.ts',
  content: 'export const x = 1;',
};

describe('Documents', () => {
  let documents: Documents;
  let tabs: Tabs;
  let closer: TabCloser;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideUnsavedWork(Documents)] });
    documents = TestBed.inject(Documents);
    tabs = TestBed.inject(Tabs);
    closer = TestBed.inject(TabCloser);
  });

  it('ensure_whenNoDocument_createsUntitledPlaintextDocument', () => {
    const tab: Tab = tabs.open('code');
    const document: CodeDocument = documents.ensure(tab.id);
    expect(document.fileName()).toBe('Untitled');
    expect(document.language()).toBe('plaintext');
    expect(document.filePath()).toBeNull();
    expect(document.dirty()).toBe(false);
  });

  describe('file associations (#1068)', () => {
    const FOO_FILE: FileInfo = {
      path: '/ws/data.foo',
      name: 'data.foo',
      extension: '.foo',
      content: '{}',
    };

    beforeEach((): void => {
      localStorage.clear();
      TestBed.inject(Settings).set('textEditor.fileAssociations', []);
      TestBed.tick();
    });

    afterEach((): void => {
      localStorage.clear();
    });

    it('openFileInfo_resolvesThroughTheUsersAssociations_byPath', () => {
      TestBed.inject(Settings).set('textEditor.fileAssociations', [
        { pattern: '/ws/data.foo', language: 'json' },
      ]);

      const tab: Tab = documents.openFileInfo(FOO_FILE, 'code');

      expect(documents.get(tab.id)?.language()).toBe('json');
    });

    it('changingTheAssociations_carriesTheNewLanguageIntoOpenFiles', () => {
      const tab: Tab = documents.openFileInfo(FOO_FILE, 'code');
      expect(documents.get(tab.id)?.language()).toBe('plaintext');

      TestBed.inject(Settings).set('textEditor.fileAssociations', [
        { pattern: '*.foo', language: 'json' },
      ]);
      TestBed.tick();
      expect(documents.get(tab.id)?.language()).toBe('json');

      TestBed.inject(Settings).set('textEditor.fileAssociations', []);
      TestBed.tick();
      expect(documents.get(tab.id)?.language()).toBe('plaintext');
    });

    it('changingTheAssociations_leavesALanguageChosenByHand', () => {
      const tab: Tab = documents.openFileInfo(FOO_FILE, 'code');
      documents.setLanguage(tab.id, 'yaml');

      TestBed.inject(Settings).set('textEditor.fileAssociations', [
        { pattern: '*.foo', language: 'json' },
      ]);
      TestBed.tick();

      expect(documents.get(tab.id)?.language()).toBe('yaml');
    });
  });

  it('ensure_whenCalledTwice_returnsSameDocument', () => {
    const tab: Tab = tabs.open('code');
    expect(documents.ensure(tab.id)).toBe(documents.ensure(tab.id));
  });

  it('ensure_whenDefaultNameGiven_namesTheNewDocument', () => {
    const tab: Tab = tabs.open('code');
    expect(documents.ensure(tab.id, 'New Document').fileName()).toBe('New Document');
  });

  it('closeViaTabCloser_whenDocumentClean_closesAndReleasesTheTab', async () => {
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);

    await closer.close(tab.id);

    expect(tabs.tabs().some((open: Tab): boolean => open.id === tab.id)).toBe(false);
    expect(documents.get(tab.id)).toBeUndefined();
  });

  it('closeViaTabCloser_whenDirtyAndDiscarded_closesTheTab', async () => {
    // Outside Electron the confirm-save dialog defaults to discarding, so the dirty tab closes.
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);
    documents.setContent(tab.id, 'changed');

    await closer.close(tab.id);

    expect(tabs.tabs().some((open: Tab): boolean => open.id === tab.id)).toBe(false);
  });

  it('closeViaTabCloser_whenDirtyAndCancelled_keepsTheTabOpen', async () => {
    vi.spyOn(TestBed.inject(FileSystem), 'confirmSave').mockResolvedValue('cancel');
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);
    documents.setContent(tab.id, 'changed');

    await closer.close(tab.id);

    expect(tabs.tabs().some((open: Tab): boolean => open.id === tab.id)).toBe(true);
    expect(documents.get(tab.id)).not.toBeUndefined();
  });

  it('setContent_whenContentDiffersFromOriginal_marksDocumentDirty', () => {
    const tab: Tab = tabs.open('code');
    const document: CodeDocument = documents.ensure(tab.id);
    documents.setContent(tab.id, 'changed');
    expect(document.dirty()).toBe(true);
  });

  it('setContent_whenContentDiffersFromOriginal_marksTabDirty', () => {
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);
    documents.setContent(tab.id, 'changed');
    expect(tabs.activeTab()?.dirty).toBe(true);
  });

  it('saveActive_whenUntitledOutsideElectron_returnsFalse', async () => {
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);
    documents.setContent(tab.id, 'changed');
    expect(await documents.saveActive()).toBe(false);
  });

  it('openFileInfo_whenFileNotOpen_opensSeededTab', () => {
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    expect(tab.type).toBe('code');
    expect(tab.title).toBe('main.ts');
    expect(documents.get(tab.id)?.content()).toBe(SAMPLE_FILE.content);
    expect(documents.get(tab.id)?.filePath()).toBe(SAMPLE_FILE.path);
    expect(documents.get(tab.id)?.dirty()).toBe(false);
  });

  it('openFileInfo_whenSamePathReopened_reusesTheSameTab', () => {
    const first: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    const second: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    expect(second.id).toBe(first.id);
    expect(tabs.tabs()).toHaveLength(1);
  });

  it('initialContentOf_whenFileOpened_returnsTheSeededContent', () => {
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'markdown');
    expect(documents.initialContentOf(tab.id)).toBe(SAMPLE_FILE.content);
  });

  it('initialContentOf_whenNoDocument_returnsEmptyString', () => {
    expect(documents.initialContentOf('absent')).toBe('');
  });

  it('initialContentOf_whenContentWasSetBeforeTheEditorMounts_returnsIt', () => {
    // The markdown editor seeds itself once from this and manages its own text thereafter, so it must
    // read the CURRENT content. Reading the last-saved content instead showed a document filled before
    // its view mounted — an agent opening a tab and writing into it — as blank until it was saved.
    const tab: Tab = tabs.open('markdown');
    documents.ensure(tab.id, 'Report');
    documents.setContent(tab.id, '# Findings\n');

    expect(documents.initialContentOf(tab.id)).toBe('# Findings\n');
  });

  it('aReadOnlyWellDocument_isNeverDirty_andIsNeverSaved (#1133)', async () => {
    // A language server's decompiled source: shown to read, never written back.
    documents.setOwningTab('workspace-tab');
    const id: string = documents.createWellDocument({ ...SAMPLE_FILE, readOnly: true });
    documents.setContent(id, 'changed');

    expect(documents.get(id)?.readOnly()).toBe(true);
    expect(documents.get(id)?.dirty()).toBe(false);
    expect(documents.dirtyDocuments()).toEqual([]);
    expect(await documents.save(id)).toBe(false);
    expect(await documents.saveAs(id)).toBe(false);
  });

  it('opening_aConfigFile_readsItsContent_toChooseItsLanguage (#1068)', () => {
    // `.config` says nothing certain, so the text decides: XML when it reads as XML.
    const xml: string = documents.createWellDocument({
      path: '/ws/settings.config',
      name: 'settings.config',
      extension: '.config',
      content: '<?xml version="1.0"?>\n<configuration />',
    });
    const ini: string = documents.createWellDocument({
      path: '/ws/other.config',
      name: 'other.config',
      extension: '.config',
      content: 'key = value',
    });
    const project: string = documents.createWellDocument({
      path: '/ws/App.csproj',
      name: 'App.csproj',
      extension: '.csproj',
      content: '<Project />',
    });

    expect(documents.get(xml)?.language()).toBe('xml');
    expect(documents.get(ini)?.language()).toBe('plaintext');
    expect(documents.get(project)?.language()).toBe('xml');
  });

  it('anOrdinaryWellDocument_isEditable', () => {
    const id: string = documents.createWellDocument(SAMPLE_FILE);

    expect(documents.get(id)?.readOnly()).toBe(false);
  });

  it('removeMissing_whenPanelStillPresent_keepsTheDocument', () => {
    const id: string = documents.createWellDocument(SAMPLE_FILE);

    documents.removeMissing(new Set<string>([id]));

    expect(documents.get(id)).not.toBeUndefined();
  });

  it('removeMissing_whenPanelGone_releasesTheDocument', () => {
    const id: string = documents.createWellDocument(SAMPLE_FILE);

    documents.removeMissing(new Set<string>(['some-other-panel']));

    expect(documents.get(id)).toBeUndefined();
  });

  it('aDocumentsEditorModel_isKeptWhileItIsOpen_andDisposedWhenItCloses', () => {
    const id: string = documents.createWellDocument(SAMPLE_FILE);
    const slot: RetainedModelSlot | null = documents.modelSlot(id);
    let disposed: boolean = false;
    slot!.model = {
      isDisposed: (): boolean => disposed,
      dispose: (): void => {
        disposed = true;
      },
    };

    // An editor made again (#1587) finds the same slot, with the model in it.
    expect(documents.modelSlot(id)).toBe(slot);
    expect(disposed).toBe(false);

    documents.removeMissing(new Set<string>());

    expect(disposed).toBe(true);
    expect(documents.modelSlot(id)).toBeNull();
  });

  it('dirtyDocuments_whenSomeDirty_listsOnlyThoseWithUnsavedChanges', () => {
    const clean: Tab = tabs.open('code');
    documents.ensure(clean.id);
    const modified: Tab = tabs.open('code');
    const modifiedDocument: CodeDocument = documents.ensure(modified.id);
    documents.setContent(modified.id, 'changed');

    const dirty: readonly { id: string; name: string }[] = documents.dirtyDocuments();

    expect(dirty.map((entry: { id: string }): string => entry.id)).toEqual([modified.id]);
    expect(dirty[0].name).toBe(modifiedDocument.fileName());
  });

  it('dirtyCount_tracksEditsAndMembership_soSurfacesGatingOnUnsavedWorkReDerive', () => {
    expect(documents.dirtyCount()).toBe(0);

    const first: Tab = tabs.open('code');
    documents.ensure(first.id);
    const second: Tab = tabs.open('code');
    documents.ensure(second.id);
    expect(documents.dirtyCount()).toBe(0);

    documents.setContent(first.id, 'changed');
    expect(documents.dirtyCount()).toBe(1);

    documents.setContent(second.id, 'also changed');
    expect(documents.dirtyCount()).toBe(2);

    // Editing back to the saved text is no longer unsaved work.
    documents.setContent(first.id, '');
    expect(documents.dirtyCount()).toBe(1);

    // A document leaving takes its unsaved work with it.
    documents.remove(second.id);
    expect(documents.dirtyCount()).toBe(0);
  });

  it('saveAll_whenNothingIsDirty_succeedsWithoutWritingAnything', async () => {
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);

    await expect(documents.saveAll()).resolves.toBe(true);
  });

  it('saveAll_whenADocumentHasNeverBeenSaved_reportsTheFailedSave', async () => {
    // Outside Electron the save dialog resolves to null, so an untitled document cannot be written.
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);
    documents.setContent(tab.id, 'changed');

    await expect(documents.saveAll()).resolves.toBe(false);
    expect(documents.dirtyCount()).toBe(1);
  });

  it('dirtyDocumentsFor_asAWorkspaceInstance_returnsItsWellDocsForTheOwningTab_andNoneForOthers', () => {
    // A per-workspace instance hosts every well document under its owning tab.
    documents.setOwningTab('workspace-tab');
    const wellId: string = documents.createWellDocument(SAMPLE_FILE);
    documents.setContent(wellId, 'changed');

    expect(
      documents.dirtyDocumentsFor('workspace-tab').map((d: { id: string }): string => d.id),
    ).toEqual([wellId]);
    expect(documents.dirtyDocumentsFor('another-tab')).toEqual([]);
  });

  it('dirtyDocumentsFor_asARootInstance_returnsOnlyTheDocumentWhoseIdMatchesTheTab', () => {
    // A root instance backs standalone editor tabs, where each document is its own tab.
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);
    documents.setContent(tab.id, 'changed');

    expect(documents.dirtyDocumentsFor(tab.id).map((d: { id: string }): string => d.id)).toEqual([
      tab.id,
    ]);
    expect(documents.dirtyDocumentsFor('another-tab')).toEqual([]);
  });

  it('dirtyDocumentsFor_asksForEditsNotYetReported_soClosingStillAsks (#1726)', () => {
    // Text in a markdown diagram's open source box, or typing inside the editor's debounce: a tab
    // closed straight after it must still count as edited, or the close drops it without asking.
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'markdown');
    const unregister: () => void = documents.registerPendingEdits(tab.id, (): void =>
      documents.setContent(tab.id, 'typed in the box'),
    );

    expect(documents.dirtyDocumentsFor(tab.id).map((d: { id: string }): string => d.id)).toEqual([
      tab.id,
    ]);
    unregister();
  });

  it('get_whenDocumentCreatedAfterFirstRead_reflectsTheNewDocument', () => {
    const tab: Tab = tabs.open('code');
    const resolved: Signal<CodeDocument | undefined> = computed((): CodeDocument | undefined =>
      documents.get(tab.id),
    );
    // The ribbon reads the active document before the code view has materialised it; the lookup must
    // re-run once the entry is created, not cache the absent document.
    expect(resolved()).toBeUndefined();
    const document: CodeDocument = documents.ensure(tab.id);
    expect(resolved()).toBe(document);
  });

  it('get_whenDocumentRemoved_reflectsTheRemoval', () => {
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);
    const resolved: Signal<CodeDocument | undefined> = computed((): CodeDocument | undefined =>
      documents.get(tab.id),
    );
    expect(resolved()).not.toBeUndefined();
    documents.remove(tab.id);
    expect(resolved()).toBeUndefined();
  });

  it('setLanguage_whenLanguageChanged_isReflectedByADocumentResolvingComputed', () => {
    const tab: Tab = tabs.open('code');
    documents.ensure(tab.id);
    const language: Signal<string> = computed(
      (): string => documents.get(tab.id)?.language() ?? 'none',
    );
    expect(language()).toBe('plaintext');
    documents.setLanguage(tab.id, 'typescript');
    expect(language()).toBe('typescript');
  });

  describe('relocate', () => {
    it('whenTheFileItselfIsRenamed_reboundsTheDocumentToTheNewPath', () => {
      // #718: a rename in the Explorer or by an agent left the open document on the old path, so
      // the well tab kept its old title and the next save recreated the old file.
      const id: string = documents.createWellDocument(SAMPLE_FILE);

      const moved: readonly string[] = documents.relocate('/ws/main.ts', '/ws/entry.ts');

      expect(moved).toEqual([id]);
      expect(documents.get(id)?.filePath()).toBe('/ws/entry.ts');
      expect(documents.get(id)?.fileName()).toBe('entry.ts');
      expect(documents.findIdByPath('/ws/entry.ts')).toBe(id);
      expect(documents.findIdByPath('/ws/main.ts')).toBeUndefined();
    });

    it('whenTheFileIsRenamed_followsItOnTheTopLevelTab', () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');

      documents.relocate('/ws/main.ts', '/ws/entry.ts');

      expect(tabs.tabs().find((candidate: Tab): boolean => candidate.id === tab.id)?.title).toBe(
        'entry.ts',
      );
    });

    it('whenTheFileIsRenamed_keepsItsContentAndDirtyState', () => {
      const id: string = documents.createWellDocument(SAMPLE_FILE);
      documents.setContent(id, 'edited');

      documents.relocate('/ws/main.ts', '/ws/entry.ts');

      expect(documents.get(id)?.content()).toBe('edited');
      expect(documents.get(id)?.dirty()).toBe(true);
    });

    it('whenAFolderIsRenamed_movesEveryOpenDocumentBeneathIt', () => {
      const inside: string = documents.createWellDocument({
        ...SAMPLE_FILE,
        path: '/ws/src/app/main.ts',
      });
      const deeper: string = documents.createWellDocument({
        ...SAMPLE_FILE,
        path: '/ws/src/app/lib/util.ts',
        name: 'util.ts',
      });
      const outside: string = documents.createWellDocument({
        ...SAMPLE_FILE,
        path: '/ws/src/other.ts',
        name: 'other.ts',
      });

      const moved: readonly string[] = documents.relocate('/ws/src/app', '/ws/src/core');

      expect(moved).toEqual([inside, deeper]);
      expect(documents.get(inside)?.filePath()).toBe('/ws/src/core/main.ts');
      expect(documents.get(deeper)?.filePath()).toBe('/ws/src/core/lib/util.ts');
      expect(documents.get(outside)?.filePath()).toBe('/ws/src/other.ts');
    });

    it('whenAFolderIsRenamed_leavesASiblingSharingThePrefixAlone', () => {
      // '/ws/src-old' starts with '/ws/src' but is not inside it.
      const sibling: string = documents.createWellDocument({
        ...SAMPLE_FILE,
        path: '/ws/src-old/main.ts',
      });

      const moved: readonly string[] = documents.relocate('/ws/src', '/ws/source');

      expect(moved).toEqual([]);
      expect(documents.get(sibling)?.filePath()).toBe('/ws/src-old/main.ts');
    });

    it('whenTheExtensionChanges_redetectsTheLanguage', () => {
      const id: string = documents.createWellDocument(SAMPLE_FILE);
      expect(documents.get(id)?.language()).toBe('typescript');

      documents.relocate('/ws/main.ts', '/ws/notes.md');

      expect(documents.get(id)?.language()).toBe('markdown');
    });

    it('whenTheExtensionIsKept_preservesALanguageChosenByHand', () => {
      // A folder rename, or a rename that keeps the extension, must not undo the user's syntax pick.
      const id: string = documents.createWellDocument(SAMPLE_FILE);
      documents.setLanguage(id, 'javascript');

      documents.relocate('/ws', '/workspace');

      expect(documents.get(id)?.filePath()).toBe('/workspace/main.ts');
      expect(documents.get(id)?.language()).toBe('javascript');
    });

    it('whenNoOpenDocumentIsAffected_returnsNothing', () => {
      documents.createWellDocument(SAMPLE_FILE);

      expect(documents.relocate('/ws/README.md', '/ws/READ.md')).toEqual([]);
    });

    it('whenAWellDocumentIsRenamed_retitlesItsDockPanel', () => {
      // A well document has no top-level tab; its dock panel is the tab whose title must follow.
      const registry: DockPanelRegistry = TestBed.inject(DockPanelRegistry);
      const id: string = documents.createWellDocument(SAMPLE_FILE);
      registry.register({
        id,
        title: 'main.ts',
        icon: Icon.CODE,
        role: 'document',
        component: DockPanelPlaceholder,
      });
      const title: Signal<string> = computed((): string => registry.get(id)?.title ?? 'none');
      expect(title()).toBe('main.ts');

      documents.relocate('/ws/main.ts', '/ws/entry.ts');

      expect(title()).toBe('entry.ts');
      expect(registry.get(id)?.icon).toBe(Icon.CODE);
    });

    it('whenAWellDocumentCrossesTheMarkdownBoundary_swapsItsPanelIcon', () => {
      const registry: DockPanelRegistry = TestBed.inject(DockPanelRegistry);
      const id: string = documents.createWellDocument(SAMPLE_FILE);
      registry.register({
        id,
        title: 'main.ts',
        icon: Icon.CODE,
        role: 'document',
        component: DockPanelPlaceholder,
      });

      documents.relocate('/ws/main.ts', '/ws/notes.md');

      expect(registry.get(id)?.title).toBe('notes.md');
      expect(registry.get(id)?.icon).toBe(Icon.MARKDOWN);
    });
  });
});

describe('effectiveViewToggles', () => {
  it('followsTheSettingsUntilTheTabSetsItsOwn', () => {
    const settings: { wordWrap: boolean; showMinimap: boolean; showLineNumbers: boolean } = {
      wordWrap: false,
      showMinimap: true,
      showLineNumbers: true,
    };

    expect(effectiveViewToggles({}, settings)).toEqual({
      wordWrap: false,
      minimap: true,
      lineNumbers: true,
    });
    expect(effectiveViewToggles({ minimap: false }, settings)).toEqual({
      wordWrap: false,
      minimap: false,
      lineNumbers: true,
    });
  });
});

/**
 * The file as Studio's fake write leaves it.
 */
const OWN_WRITE: FileSizeStamp = { size: 60_000_000, modified: 1000 };

/**
 * The file grown past the large-file limit by something else.
 */
const SOMEONE_ELSES: FileTooLarge = {
  path: SAMPLE_FILE.path,
  tooLarge: true,
  stamp: { size: 70_000_000, modified: 2000 },
};

describe('Documents, with files on disk (#1236)', () => {
  let documents: Documents;
  let settings: Settings;
  let written: string[];
  let watchers: Map<string, (info: FileInfo) => void>;
  let removals: Map<string, () => void>;
  let outgrowths: Map<string, (answer: FileTooLarge) => void>;
  let watchCount: number;
  let foldersCreated: boolean[];

  beforeEach(() => {
    localStorage.removeItem('settings');
    written = [];
    watchers = new Map<string, (info: FileInfo) => void>();
    removals = new Map<string, () => void>();
    outgrowths = new Map<string, (answer: FileTooLarge) => void>();
    watchCount = 0;
    foldersCreated = [];
    TestBed.configureTestingModule({
      providers: [
        provideUnsavedWork(Documents),
        {
          provide: FileSystem,
          useValue: {
            write: (
              _path: string,
              content: string,
              _hasBom?: boolean,
              _encoding?: TextEncoding,
              createFolder?: boolean,
            ): Promise<FileWriteResult> => {
              written.push(content);
              foldersCreated.push(createFolder === true);
              return Promise.resolve({ success: true, stamp: OWN_WRITE });
            },
          },
        },
        {
          provide: FileWatch,
          useValue: {
            watch: (
              path: string,
              onChange: (info: FileInfo) => void,
              onRemove?: () => void,
              onTooLarge?: (answer: FileTooLarge) => void,
            ): (() => void) => {
              watchCount += 1;
              watchers.set(path, onChange);
              if (onRemove !== undefined) {
                removals.set(path, onRemove);
              }
              if (onTooLarge !== undefined) {
                outgrowths.set(path, onTooLarge);
              }
              return (): void => {
                watchers.delete(path);
                removals.delete(path);
              };
            },
          },
        },
      ],
    });
    documents = TestBed.inject(Documents);
    settings = TestBed.inject(Settings);
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.removeItem('settings');
  });

  it('aNewDocument_startsInDefaultLanguageForNewDocuments', () => {
    settings.set('textEditor.defaultLanguage', 'python');
    const tab: Tab = TestBed.inject(Tabs).open('code');

    expect(documents.ensure(tab.id).language()).toBe('python');
  });

  it('autoSaveAfterADelay_savesOnceTypingPauses_andNeverAnUntitledDocument', async () => {
    vi.useFakeTimers();
    settings.set('textEditor.autoSave', 'delay');
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    const untitled: Tab = TestBed.inject(Tabs).open('code');
    documents.ensure(untitled.id);

    documents.setContent(tab.id, 'a');
    documents.setContent(untitled.id, 'b');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS / 2);
    documents.setContent(tab.id, 'ab');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS / 2);
    expect(written).toEqual([]);

    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(written).toEqual(['ab']);
    expect(documents.get(tab.id)?.dirty()).toBe(false);
    expect(documents.get(untitled.id)?.dirty()).toBe(true);
  });

  it('autoSaveHeld_writesNothingAfterADelay_untilReleased (#1531)', async () => {
    vi.useFakeTimers();
    settings.set('textEditor.autoSave', 'delay');
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    documents.setContent(tab.id, 'typed');

    documents.holdAutoSave(tab.id, true);
    documents.setContent(tab.id, 'proposed');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS * 2);
    expect(written).toEqual([]);

    documents.holdAutoSave(tab.id, false);
    documents.setContent(tab.id, 'accepted');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(written).toEqual(['accepted']);
  });

  it('autoSaveWhenFocusChanges_savesTheDocumentLeft_andOnWindowBlur', async () => {
    settings.set('textEditor.autoSave', 'focus');
    const first: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    const second: Tab = documents.openFileInfo(
      { ...SAMPLE_FILE, path: '/ws/other.ts', name: 'other.ts' },
      'code',
    );

    documents.setActiveDocument(first.id);
    documents.setContent(first.id, 'first edit');
    documents.setActiveDocument(second.id);
    await Promise.resolve();
    expect(written).toEqual(['first edit']);

    documents.setContent(second.id, 'second edit');
    // Studio losing focus, not a move between its own windows (#1587): no window of it has focus after.
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    window.dispatchEvent(new Event('blur'));
    await new Promise<void>((resolve: () => void): void => void setTimeout(resolve, 0));
    await Promise.resolve();
    expect(written).toEqual(['first edit', 'second edit']);
  });

  it('autoSaveOff_neverSaves', async () => {
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    documents.setActiveDocument(tab.id);
    documents.setContent(tab.id, 'edit');
    documents.setActiveDocument(null);
    window.dispatchEvent(new Event('blur'));
    await Promise.resolve();

    expect(written).toEqual([]);
  });

  it('anUneditedDocument_followsReloadFilesChangedOnDisk', () => {
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    const conflicts: FileConflicts = TestBed.inject(FileConflicts);
    const change: (content: string) => void = (content: string): void =>
      watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content });

    // Silent, by default (#1588): the open copy simply follows the file.
    change('silent');
    expect(documents.get(tab.id)?.content()).toBe('silent');
    expect(documents.get(tab.id)?.dirty()).toBe(false);
    expect(conflicts.activeConflict()).toBeNull();

    // Ask: nothing changes until the user answers.
    settings.set('textEditor.reloadOnDiskChange', 'ask');
    change('asked');
    expect(documents.get(tab.id)?.content()).toBe('silent');
    expect(conflicts.activeConflict()).toMatchObject({ documentId: tab.id, unedited: true });
    conflicts.reload(tab.id);
    expect(documents.get(tab.id)?.content()).toBe('asked');

    settings.set('textEditor.reloadOnDiskChange', 'ignore');
    change('ignored');
    expect(documents.get(tab.id)?.content()).toBe('asked');
    expect(conflicts.activeConflict()).toBeNull();
  });

  it('typingNotYetReported_countsAsAnEdit_whenTheFileChangesOnDisk (#1616)', () => {
    // An editor that reports edits after a pause hands them over first, so the open copy is not
    // replaced from under the user's typing.
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'markdown');
    const unregister: () => void = documents.registerPendingEdits(tab.id, (): void =>
      documents.setContent(tab.id, 'typing in flight'),
    );

    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'theirs' });

    expect(documents.get(tab.id)?.content()).toBe('typing in flight');
    expect(TestBed.inject(FileConflicts).activeConflict()).toMatchObject({ documentId: tab.id });
    unregister();
  });

  it('ownSaveEchoingBack_doesNotAskTheEditorForPendingEdits (#1596)', () => {
    // Asking makes the markdown editor commit an open diagram's text, which closes it mid-typing; a
    // change that is no change has no reason to.
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'markdown');
    let asked: number = 0;
    const unregister: () => void = documents.registerPendingEdits(tab.id, (): void => {
      asked += 1;
    });

    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE });

    expect(asked).toBe(0);
    unregister();
  });

  it('registerPendingEdits_unregistered_isNoLongerAsked', () => {
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'markdown');
    let asked: number = 0;
    documents.registerPendingEdits(tab.id, (): void => void (asked += 1))();

    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'theirs' });

    expect(asked).toBe(0);
    expect(documents.get(tab.id)?.content()).toBe('theirs');
  });

  it('anEditedDocument_asks_underTheDefault', () => {
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    documents.setContent(tab.id, 'mine');

    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'theirs' });

    expect(documents.get(tab.id)?.content()).toBe('mine');
    expect(TestBed.inject(FileConflicts).activeConflict()).toMatchObject({ documentId: tab.id });
    expect(TestBed.inject(FileConflicts).activeConflict()?.unedited).toBeUndefined();
  });

  it('anEditedDocument_alwaysAsks_whateverTheSetting', () => {
    settings.set('textEditor.reloadOnDiskChange', 'silent');
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    documents.setContent(tab.id, 'mine');

    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'theirs' });

    expect(documents.get(tab.id)?.content()).toBe('mine');
    expect(TestBed.inject(FileConflicts).activeConflict()?.unedited).toBeUndefined();
  });

  it('typingStraightAfterASave_isNotAConflict_whenTheSaveEchoes (#1597)', async () => {
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    documents.setContent(tab.id, 'saved');
    await documents.save(tab.id);

    // The user types before the watcher reports Studio's own write.
    documents.setContent(tab.id, 'saved, then typed');
    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'saved' });

    expect(documents.get(tab.id)?.content()).toBe('saved, then typed');
    expect(TestBed.inject(FileConflicts).activeConflict()).toBeNull();
  });

  it('theFileGoingBackToAnEarlierSave_afterAReload_isAChange (#1597)', async () => {
    settings.set('textEditor.global.insertFinalNewline', true);
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'markdown');
    // A markdown document keeps the text it saves; only the file gains the final newline.
    documents.setLanguage(tab.id, 'markdown');
    documents.setContent(tab.id, 'saved');
    await documents.save(tab.id);
    expect(written).toEqual(['saved\n']);

    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'theirs' });
    documents.setContent(tab.id, 'theirs, then typed');
    // The earlier save's file, written back by something else (a checkout, say).
    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'saved\n' });

    expect(TestBed.inject(FileConflicts).activeConflict()).toMatchObject({ documentId: tab.id });
  });

  describe('a file deleted outside Studio (#1598)', () => {
    it('anUneditedDocument_staysOpen_withItsText_markedDeleted', () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');

      removals.get(SAMPLE_FILE.path)?.();

      const document: CodeDocument | undefined = documents.get(tab.id);
      expect(document?.deleted()).toBe(true);
      expect(document?.content()).toBe(SAMPLE_FILE.content);
      expect(document?.dirty()).toBe(false);
      expect(TestBed.inject(Tabs).get(tab.id)?.deleted).toBe(true);
    });

    it('anEditedDocument_keepsItsEdits_markedDeleted_andDropsAWaitingQuestion', () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
      documents.setContent(tab.id, 'mine');
      watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'theirs' });
      expect(TestBed.inject(FileConflicts).activeConflict()).not.toBeNull();

      removals.get(SAMPLE_FILE.path)?.();

      expect(documents.get(tab.id)?.deleted()).toBe(true);
      expect(documents.get(tab.id)?.content()).toBe('mine');
      expect(documents.get(tab.id)?.dirty()).toBe(true);
      expect(TestBed.inject(FileConflicts).activeConflict()).toBeNull();
    });

    it('saving_putsTheFileBack_andClearsTheMark', async () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
      documents.setContent(tab.id, 'mine');
      removals.get(SAMPLE_FILE.path)?.();
      const watchesBefore: number = watchCount;

      expect(await documents.save(tab.id)).toBe(true);

      expect(written).toEqual(['mine']);
      // With its folder, should that have gone too.
      expect(foldersCreated).toEqual([true]);
      expect(documents.get(tab.id)?.deleted()).toBe(false);
      expect(TestBed.inject(Tabs).get(tab.id)?.deleted).toBe(false);
      // Watched afresh: a watch on a folder that went with the file is gone with it.
      expect(watchCount).toBe(watchesBefore + 1);
    });

    it('autoSave_neverPutsTheFileBack', async () => {
      vi.useFakeTimers();
      settings.set('textEditor.autoSave', 'delay');
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
      removals.get(SAMPLE_FILE.path)?.();

      documents.setContent(tab.id, 'typed after the delete');
      await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS * 2);

      expect(written).toEqual([]);
      expect(documents.get(tab.id)?.deleted()).toBe(true);
    });

    it('theFileComingBack_clearsTheMark_andIsAChangeLikeAny', () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
      removals.get(SAMPLE_FILE.path)?.();

      watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'checked out again' });

      expect(documents.get(tab.id)?.deleted()).toBe(false);
      expect(TestBed.inject(Tabs).get(tab.id)?.deleted).toBe(false);
      // Unedited, it follows the file as Reload Files Changed on Disk says (silently, by default).
      expect(documents.get(tab.id)?.content()).toBe('checked out again');
    });

    it('theFileComingBack_toAnEditedDocument_asks', () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
      documents.setContent(tab.id, 'mine');
      removals.get(SAMPLE_FILE.path)?.();

      watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'theirs' });

      expect(documents.get(tab.id)?.deleted()).toBe(false);
      expect(documents.get(tab.id)?.content()).toBe('mine');
      expect(TestBed.inject(FileConflicts).activeConflict()).toMatchObject({ documentId: tab.id });
    });

    it('aWellDocument_isMarkedOnItsOwnSignal', () => {
      const id: string = documents.createWellDocument(SAMPLE_FILE);

      removals.get(SAMPLE_FILE.path)?.();

      expect(documents.get(id)?.deleted()).toBe(true);
    });

    it('aRenameInStudio_pointsAtTheFileAgain_andClearsTheMark', () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
      removals.get(SAMPLE_FILE.path)?.();

      documents.relocate(SAMPLE_FILE.path, '/ws/renamed.ts');

      expect(documents.get(tab.id)?.deleted()).toBe(false);
    });
  });

  describe('a file grown past the large-file limit (#1598)', () => {
    it('isMarked_andAutoSaveLeavesIt_soTheNewerFileIsNotWrittenOver', async () => {
      vi.useFakeTimers();
      settings.set('textEditor.autoSave', 'delay');
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');

      outgrowths.get(SAMPLE_FILE.path)?.(SOMEONE_ELSES);
      documents.setContent(tab.id, 'typed on');
      await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS * 2);

      expect(documents.get(tab.id)?.outgrown()).toBe(true);
      expect(written).toEqual([]);
    });

    it('aSaveTheUserAsksFor_writesIt_andClearsTheMark', async () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
      outgrowths.get(SAMPLE_FILE.path)?.(SOMEONE_ELSES);

      expect(await documents.save(tab.id)).toBe(true);

      expect(written).toEqual([SAMPLE_FILE.content]);
      expect(foldersCreated).toEqual([false]);
      expect(documents.get(tab.id)?.outgrown()).toBe(false);
    });

    it('studiosOwnSave_takingTheFilePastTheLimit_isNoChange', async () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
      documents.setContent(tab.id, 'a lot more text');
      await documents.save(tab.id);

      outgrowths.get(SAMPLE_FILE.path)?.({
        path: SAMPLE_FILE.path,
        tooLarge: true,
        stamp: OWN_WRITE,
      });

      expect(documents.get(tab.id)?.outgrown()).toBe(false);
      outgrowths.get(SAMPLE_FILE.path)?.(SOMEONE_ELSES);
      expect(documents.get(tab.id)?.outgrown()).toBe(true);
    });

    it('theFileReadableAgain_clearsTheMark', () => {
      const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
      outgrowths.get(SAMPLE_FILE.path)?.(SOMEONE_ELSES);

      watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'smaller again' });

      expect(documents.get(tab.id)?.outgrown()).toBe(false);
      expect(documents.get(tab.id)?.content()).toBe('smaller again');
    });
  });

  it('aPendingConflict_clears_whenTheFileComesBackIntoLine (#1597)', () => {
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'code');
    const conflicts: FileConflicts = TestBed.inject(FileConflicts);
    documents.setContent(tab.id, 'mine');

    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'theirs' });
    expect(conflicts.activeConflict()).toMatchObject({ documentId: tab.id });

    // Put back as it was opened.
    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE });
    expect(conflicts.activeConflict()).toBeNull();
    expect(documents.get(tab.id)?.content()).toBe('mine');

    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'theirs' });
    expect(conflicts.activeConflict()).toMatchObject({ documentId: tab.id });

    // Or made to match the open copy.
    watchers.get(SAMPLE_FILE.path)?.({ ...SAMPLE_FILE, content: 'mine' });
    expect(conflicts.activeConflict()).toBeNull();
    expect(documents.get(tab.id)?.content()).toBe('mine');
  });
});

describe('Documents, in an encoding (#1236)', () => {
  let documents: Documents;
  let writes: { content: string; hasBom: boolean; encoding: TextEncoding }[];
  let writeResult: FileWriteResult;
  let reads: { path: string; encoding: TextEncoding | undefined }[];
  let onDisk: FileInfo | null;
  let notified: string[];

  beforeEach(() => {
    localStorage.removeItem('settings');
    writes = [];
    reads = [];
    notified = [];
    writeResult = { success: true, path: SAMPLE_FILE.path };
    onDisk = null;
    TestBed.configureTestingModule({
      providers: [
        provideUnsavedWork(Documents),
        {
          provide: FileSystem,
          useValue: {
            write: (
              _path: string,
              content: string,
              hasBom: boolean,
              encoding: TextEncoding,
            ): Promise<FileWriteResult> => {
              writes.push({ content, hasBom, encoding });
              return Promise.resolve(writeResult);
            },
            read: (path: string, encoding?: TextEncoding): Promise<FileInfo | null> => {
              reads.push({ path, encoding });
              return Promise.resolve(onDisk);
            },
          },
        },
        {
          provide: FileWatch,
          useValue: { watch: (): (() => void) => (): void => undefined },
        },
        {
          provide: Notifications,
          useValue: {
            notify: (request: { readonly title: string }): void =>
              void notified.push(request.title),
          },
        },
      ],
    });
    documents = TestBed.inject(Documents);
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  it('savesAFileInTheEncodingItWasReadIn', async () => {
    const tab: Tab = documents.openFileInfo(
      { ...SAMPLE_FILE, encoding: 'utf16le', hasBom: true },
      'code',
    );
    documents.setContent(tab.id, 'changed');

    expect(await documents.save(tab.id)).toBe(true);
    expect(writes).toEqual([{ content: 'changed', hasBom: true, encoding: 'utf16le' }]);
  });

  it('save_includesTypingNotYetReported (#1608)', async () => {
    // A save straight after a keystroke, before the markdown editor's pause has run out.
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'markdown');
    const unregister: () => void = documents.registerPendingEdits(tab.id, (): void =>
      documents.setContent(tab.id, 'typed just now'),
    );

    expect(await documents.save(tab.id)).toBe(true);
    expect(writes.map((write: { content: string }): string => write.content)).toEqual([
      'typed just now',
    ]);
    unregister();
  });

  it('saveAll_savesADocumentWhoseOnlyEditIsTypingNotYetReported (#1608)', async () => {
    const tab: Tab = documents.openFileInfo(SAMPLE_FILE, 'markdown');
    const unregister: () => void = documents.registerPendingEdits(tab.id, (): void =>
      documents.setContent(tab.id, 'typed just now'),
    );

    expect(await documents.saveAll()).toBe(true);
    expect(writes.map((write: { content: string }): string => write.content)).toEqual([
      'typed just now',
    ]);
    unregister();
  });

  it('aNewDocument_startsInDefaultEncoding_withAByteOrderMarkForUtf16', () => {
    TestBed.inject(Settings).set('textEditor.defaultEncoding', 'utf16be');
    const tab: Tab = TestBed.inject(Tabs).open('code');

    const document: CodeDocument = documents.ensure(tab.id);
    expect(document.encoding()).toBe('utf16be');
    expect(document.hasBom()).toBe(true);
  });

  it('saveWithEncoding_switchesTheEncoding_andKeepsTheOldOneWhenTheSaveFails', async () => {
    const tab: Tab = documents.openFileInfo({ ...SAMPLE_FILE, encoding: 'utf8' }, 'code');

    expect(await documents.saveWithEncoding(tab.id, 'windows1252')).toBe(true);
    expect(writes[0]).toEqual({
      content: SAMPLE_FILE.content,
      hasBom: false,
      encoding: 'windows1252',
    });
    expect(documents.get(tab.id)?.encoding()).toBe('windows1252');

    writeResult = { success: false, error: 'The text cannot be saved in ISO 8859-1: “€”' };
    expect(await documents.saveWithEncoding(tab.id, 'iso88591')).toBe(false);
    expect(documents.get(tab.id)?.encoding()).toBe('windows1252');
    // A failed save says why, rather than failing silently.
    expect(notified).toEqual(["main.ts wasn't saved"]);
  });

  it('reopenWithEncoding_readsTheFileAgainInIt_andGivesUpTheEdits', async () => {
    const tab: Tab = documents.openFileInfo({ ...SAMPLE_FILE, encoding: 'utf8' }, 'code');
    documents.setContent(tab.id, 'unsaved');
    onDisk = { ...SAMPLE_FILE, content: 'naÃ¯ve', encoding: 'iso88591', hasBom: false };

    expect(await documents.reopenWithEncoding(tab.id, 'iso88591')).toBe(true);

    expect(reads).toEqual([{ path: SAMPLE_FILE.path, encoding: 'iso88591' }]);
    const document: CodeDocument | undefined = documents.get(tab.id);
    expect(document?.content()).toBe('naÃ¯ve');
    expect(document?.dirty()).toBe(false);
    expect(document?.encoding()).toBe('iso88591');
  });

  it('reopenWithEncoding_asksTheEditorForPendingEditsFirst (#1596)', async () => {
    const tab: Tab = documents.openFileInfo({ ...SAMPLE_FILE, encoding: 'utf8' }, 'markdown');
    let asked: number = 0;
    const unregister: () => void = documents.registerPendingEdits(tab.id, (): void => {
      asked += 1;
    });
    onDisk = { ...SAMPLE_FILE, content: 'naÃ¯ve', encoding: 'iso88591', hasBom: false };

    await documents.reopenWithEncoding(tab.id, 'iso88591');

    expect(asked).toBe(1);
    expect(documents.get(tab.id)?.content()).toBe('naÃ¯ve');
    unregister();
  });
});

describe('Documents, under an .editorconfig (#1049)', () => {
  let documents: Documents;
  let resolution: EditorConfigResolution;
  let writes: { content: string; hasBom: boolean; encoding: TextEncoding }[];
  let onChange: (() => void) | undefined;
  let onDisk: ((info: FileInfo) => void) | undefined;
  let conflicts: number;

  beforeEach(() => {
    localStorage.removeItem('settings');
    resolution = { properties: {}, candidates: ['/ws/.editorconfig'] };
    writes = [];
    onChange = undefined;
    onDisk = undefined;
    conflicts = 0;
    TestBed.configureTestingModule({
      providers: [
        provideUnsavedWork(Documents),
        {
          provide: FileSystem,
          useValue: {
            write: (
              path: string,
              content: string,
              hasBom: boolean,
              encoding: TextEncoding,
            ): Promise<FileWriteResult> => {
              writes.push({ content, hasBom, encoding });
              return Promise.resolve({ success: true, path });
            },
            saveDialog: (): Promise<string> => Promise.resolve('/ws/new.ts'),
          },
        },
        {
          provide: FileWatch,
          useValue: {
            watch: (_path: string, callback: (info: FileInfo) => void): (() => void) => {
              onDisk = callback;
              return (): void => undefined;
            },
          },
        },
        {
          provide: FileConflicts,
          useValue: {
            changedOnDisk: (): void => void (conflicts += 1),
            raise: (): void => void (conflicts += 1),
            clear: (): void => undefined,
          },
        },
        {
          provide: EditorConfigs,
          useValue: {
            resolve: (): Promise<EditorConfigResolution> => Promise.resolve(resolution),
            watch: (_candidates: readonly string[], callback: () => void): (() => void) => {
              onChange = callback;
              return (): void => undefined;
            },
          },
        },
      ],
    });
    documents = TestBed.inject(Documents);
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  /**
   * Opens a file and lets EditorConfig answer.
   * @param properties What EditorConfig says.
   * @param file The file.
   * @returns Returns the tab.
   */
  async function open(
    properties: EditorConfigProperties,
    file: FileInfo = SAMPLE_FILE,
  ): Promise<Tab> {
    resolution = { properties, candidates: ['/ws/.editorconfig'] };
    const tab: Tab = documents.openFileInfo(file, 'code');
    await Promise.resolve();
    await Promise.resolve();
    return tab;
  }

  it('saveSettings_applyWhereNoEditorConfigSpeaks', async () => {
    TestBed.inject(Settings).set('textEditor.global.trimTrailingWhitespace', true);
    TestBed.inject(Settings).set('textEditor.global.insertFinalNewline', true);
    const tab: Tab = await open({});
    documents.setContent(tab.id, 'a  \nb');

    await documents.save(tab.id);

    expect(writes.at(-1)?.content).toBe('a\nb\n');
  });

  it('saveSettings_giveWayToWhatAnEditorConfigStates', async () => {
    TestBed.inject(Settings).set('textEditor.global.trimTrailingWhitespace', true);
    const tab: Tab = await open({ trimTrailingWhitespace: false });
    documents.setContent(tab.id, 'a  ');

    await documents.save(tab.id);

    expect(writes.at(-1)?.content).toBe('a  ');
  });

  it('autoSaveAfterADelay_leavesTheTextAlone_evenWhereAnEditorConfigTrims', async () => {
    vi.useFakeTimers();
    TestBed.inject(Settings).set('textEditor.autoSave', 'delay');
    const prepared: string[] = [];
    const tab: Tab = await open({ trimTrailingWhitespace: true, insertFinalNewline: true });
    TestBed.inject(Settings).set('textEditor.global.formatOnSave', 'whole');
    documents.registerSavePreparer(tab.id, (): Promise<void> => {
      prepared.push(tab.id);
      return Promise.resolve();
    });

    documents.setContent(tab.id, 'typing ');
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);

    expect(writes.at(-1)?.content).toBe('typing ');
    expect(documents.get(tab.id)?.content()).toBe('typing ');
    expect(prepared).toEqual([]);
    vi.useRealTimers();
  });

  it('autoSaveOnFocusChange_appliesTheRules', async () => {
    TestBed.inject(Settings).set('textEditor.autoSave', 'focus');
    const tab: Tab = await open({ trimTrailingWhitespace: true });
    documents.setContent(tab.id, 'a ');
    documents.setActiveDocument(tab.id);

    documents.setActiveDocument(null);
    await vi.waitFor((): void => expect(writes.at(-1)?.content).toBe('a'));
  });

  it('formatOnSave_runsTheEditorBeforeWriting_withTheSavedText', async () => {
    TestBed.inject(Settings).set('textEditor.global.formatOnSave', 'changed');
    const tab: Tab = await open({});
    documents.setContent(tab.id, 'messy');
    const seen: string[] = [];
    documents.registerSavePreparer(
      tab.id,
      (settings: TextEditorSettings, savedContent: string): Promise<void> => {
        seen.push(settings.formatOnSave, savedContent);
        documents.setContent(tab.id, 'tidy');
        return Promise.resolve();
      },
    );

    await documents.save(tab.id);

    expect(seen).toEqual(['changed', SAMPLE_FILE.content]);
    expect(writes.at(-1)?.content).toBe('tidy');
  });

  it('formatOnSave_whenOff_leavesTheEditorAlone', async () => {
    const tab: Tab = await open({});
    let prepared: boolean = false;
    documents.registerSavePreparer(tab.id, (): Promise<void> => {
      prepared = true;
      return Promise.resolve();
    });

    await documents.save(tab.id);

    expect(prepared).toBe(false);
  });

  it('formatOnSave_whenTheFormatterFails_stillSaves', async () => {
    TestBed.inject(Settings).set('textEditor.global.formatOnSave', 'whole');
    const tab: Tab = await open({});
    documents.setContent(tab.id, 'edit');
    documents.registerSavePreparer(tab.id, (): Promise<void> =>
      Promise.reject(new Error('no formatter')),
    );

    expect(await documents.save(tab.id)).toBe(true);
    expect(writes.at(-1)?.content).toBe('edit');
  });

  it('formatOnSave_whenTheFormatterHangs_savesOnceTheWaitIsOver', async () => {
    vi.useFakeTimers();
    TestBed.inject(Settings).set('textEditor.global.formatOnSave', 'whole');
    const tab: Tab = await open({});
    documents.setContent(tab.id, 'edit');
    documents.registerSavePreparer(
      tab.id,
      (): Promise<void> => new Promise<void>((): void => undefined),
    );

    const saved: Promise<boolean> = documents.save(tab.id);
    await vi.advanceTimersByTimeAsync(SAVE_PREPARATION_TIMEOUT_MS);

    expect(await saved).toBe(true);
    expect(writes.at(-1)?.content).toBe('edit');
    vi.useRealTimers();
  });

  it('addByteOrderMark_marksANewUtf8FileWhenFirstSaved', async () => {
    TestBed.inject(Settings).set('textEditor.global.addByteOrderMark', true);
    resolution = { properties: {}, candidates: [] };
    const tab: Tab = TestBed.inject(Tabs).open('code');
    documents.ensure(tab.id);

    await documents.saveAs(tab.id);

    expect(writes.at(-1)?.hasBom).toBe(true);
  });

  it('addByteOrderMark_leavesAnExistingFileAlone', async () => {
    TestBed.inject(Settings).set('textEditor.global.addByteOrderMark', true);
    const tab: Tab = await open({});

    await documents.saveAs(tab.id);

    expect(writes.at(-1)?.hasBom).toBe(false);
  });

  it('addByteOrderMark_givesWayToACharsetInAnEditorConfig', async () => {
    TestBed.inject(Settings).set('textEditor.global.addByteOrderMark', true);
    resolution = { properties: { charset: 'utf-8' }, candidates: [] };
    const tab: Tab = TestBed.inject(Tabs).open('code');
    documents.ensure(tab.id);

    await documents.saveAs(tab.id);

    expect(writes.at(-1)?.hasBom).toBe(false);
  });

  it('writesExactlyWhatItsaysOnSave', async () => {
    const tab: Tab = await open({
      endOfLine: 'crlf',
      trimTrailingWhitespace: true,
      insertFinalNewline: true,
    });
    documents.setContent(tab.id, 'a  \nb');

    await documents.save(tab.id);

    expect(writes[0].content).toBe('a\r\nb\r\n');
    expect(documents.get(tab.id)?.content()).toBe('a\r\nb\r\n');
    expect(documents.get(tab.id)?.dirty()).toBe(false);
  });

  it('changesNothingWithNoEditorConfig', async () => {
    const tab: Tab = await open({});
    documents.setContent(tab.id, 'a  ');

    await documents.save(tab.id);

    expect(writes[0].content).toBe('a  ');
    expect(documents.get(tab.id)?.editorConfig()).toBeNull();
  });

  it('exposesWhatItSaysToTheEditor', async () => {
    const tab: Tab = await open({ indentStyle: 'tab' });

    expect(documents.get(tab.id)?.editorConfig()).toEqual({ indentStyle: 'tab' });
  });

  it('appliesAChangedEditorConfigToAnOpenDocument', async () => {
    const tab: Tab = await open({ indentStyle: 'tab' });

    resolution = { properties: { indentStyle: 'space' }, candidates: [] };
    onChange?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(documents.get(tab.id)?.editorConfig()).toEqual({ indentStyle: 'space' });
  });

  it('savesInTheCharset_andGoesBackWhenItIsTakenAway', async () => {
    const tab: Tab = await open({ charset: 'latin1' });
    documents.setContent(tab.id, 'changed');

    await documents.save(tab.id);
    expect(writes[0]).toMatchObject({ encoding: 'iso88591', hasBom: false });

    resolution = { properties: {}, candidates: [] };
    onChange?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(documents.get(tab.id)?.encoding()).toBe('utf8');
  });

  it('readsUtf8BomAsAByteOrderMark', async () => {
    const tab: Tab = await open({ charset: 'utf-8-bom' });

    expect(documents.get(tab.id)?.hasBom()).toBe(true);
  });

  it('keepsAMarkdownDocumentsTextAndCharset_followingOnlyTheWhitespaceRules', async () => {
    const tab: Tab = await open(
      { trimTrailingWhitespace: true, insertFinalNewline: true, charset: 'latin1' },
      { ...SAMPLE_FILE, path: '/ws/a.md', name: 'a.md' },
    );
    documents.setLanguage(tab.id, 'markdown');
    resolution = {
      properties: { trimTrailingWhitespace: true, insertFinalNewline: true, charset: 'latin1' },
      candidates: [],
    };
    onChange?.();
    await Promise.resolve();
    await Promise.resolve();
    documents.setContent(tab.id, 'a  ');

    await documents.save(tab.id);

    expect(writes[0]).toMatchObject({ content: 'a\n', encoding: 'utf8' });
    expect(documents.get(tab.id)?.content()).toBe('a  ');
    expect(documents.get(tab.id)?.dirty()).toBe(false);

    onDisk?.({ ...SAMPLE_FILE, path: '/ws/a.md', content: 'a\n' });
    expect(conflicts).toBe(0);
  });
});
