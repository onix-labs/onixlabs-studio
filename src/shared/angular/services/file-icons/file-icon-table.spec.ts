import { Icon } from '@shared/angular/icons/icon';
import { FolderIconState } from './file-icon-set';
import { TableFileIconSet } from './file-icon-table';

/**
 * A closed folder inside the workspace.
 */
const CLOSED: FolderIconState = { expanded: false, root: false };

/**
 * An open folder inside the workspace.
 */
const OPEN: FolderIconState = { expanded: true, root: false };

/**
 * The workspace root, closed.
 */
const ROOT_CLOSED: FolderIconState = { expanded: false, root: true };

/**
 * The workspace root, open.
 */
const ROOT_OPEN: FolderIconState = { expanded: true, root: true };

describe('TableFileIconSet', () => {
  describe('files', () => {
    const set: TableFileIconSet = new TableFileIconSet({
      file: Icon.FILE,
      fileNames: new Map<string, Icon>([['package.json', Icon.PACKAGES]]),
      fileExtensions: new Map<string, Icon>([
        ['ts', Icon.FILE_TYPESCRIPT],
        ['spec.ts', Icon.TEST],
        ['json', Icon.FILE_JSON],
        ['gitignore', Icon.FILE_HIDDEN],
      ]),
    });

    it('fileIcon_whenTheWholeNameHasAnEntry_prefersItToTheExtension', () => {
      expect(set.fileIcon('package.json')).toBe(Icon.PACKAGES);
    });

    it('fileIcon_whenTheNameDiffersOnlyInCase_stillMatches', () => {
      expect(set.fileIcon('Package.JSON')).toBe(Icon.PACKAGES);
    });

    it('fileIcon_whenTheExtensionHasAnEntry_matchesIt', () => {
      expect(set.fileIcon('main.ts')).toBe(Icon.FILE_TYPESCRIPT);
    });

    it('fileIcon_whenTheExtensionDiffersOnlyInCase_stillMatches', () => {
      expect(set.fileIcon('MAIN.TS')).toBe(Icon.FILE_TYPESCRIPT);
    });

    it('fileIcon_whenALongerExtensionHasAnEntry_prefersTheLongest', () => {
      expect(set.fileIcon('app.spec.ts')).toBe(Icon.TEST);
    });

    it('fileIcon_whenOnlyTheLastPartOfAnExtensionHasAnEntry_matchesThatPart', () => {
      expect(set.fileIcon('app.component.ts')).toBe(Icon.FILE_TYPESCRIPT);
    });

    it('fileIcon_whenADotfileHasAnExtension_matchesIt', () => {
      expect(set.fileIcon('.eslintrc.json')).toBe(Icon.FILE_JSON);
    });

    it('fileIcon_whenADotfileIsNamedLikeAnExtension_matchesTheNameAfterTheDot', () => {
      expect(set.fileIcon('.gitignore')).toBe(Icon.FILE_HIDDEN);
    });

    it('fileIcon_whenNothingMatches_answersTheDefaultFile', () => {
      expect(set.fileIcon('Makefile')).toBe(Icon.FILE);
    });

    it('fileIcon_whenTheNameEndsWithADot_answersTheDefaultFile', () => {
      expect(set.fileIcon('notes.')).toBe(Icon.FILE);
    });

    it('fileIcon_whenTheNameIsLongerThanTheBound_skipsTheExtensions', () => {
      const name: string = `${'a'.repeat(300)}.ts`;

      expect(set.fileIcon(name)).toBe(Icon.FILE);
    });

    it('fileIcon_whenTheNameIsLongAndFullOfDots_answersPromptly', () => {
      const name: string = '.'.repeat(250);
      const started: number = performance.now();

      set.fileIcon(name);

      expect(performance.now() - started).toBeLessThan(50);
    });
  });

  describe('a table with nothing to say', () => {
    const set: TableFileIconSet = new TableFileIconSet({});

    it('fileIcon_whenTheTableIsEmpty_answersNothing', () => {
      expect(set.fileIcon('main.ts')).toBeUndefined();
    });

    it('folderIcon_whenTheTableIsEmpty_answersNothing', () => {
      expect(set.folderIcon('src', ROOT_OPEN)).toBeUndefined();
    });
  });

  describe('folders', () => {
    const set: TableFileIconSet = new TableFileIconSet({
      folder: Icon.DIRECTORY,
      folderExpanded: Icon.FOLDER_OPEN,
      folderNames: new Map<string, Icon>([
        ['src', Icon.CODE],
        ['tests', Icon.TEST],
      ]),
      folderNamesExpanded: new Map<string, Icon>([['src', Icon.FOLDER_PLUS]]),
    });

    it('folderIcon_whenClosedWithANamedEntry_answersIt', () => {
      expect(set.folderIcon('src', CLOSED)).toBe(Icon.CODE);
    });

    it('folderIcon_whenTheNameDiffersOnlyInCase_stillMatches', () => {
      expect(set.folderIcon('SRC', CLOSED)).toBe(Icon.CODE);
    });

    it('folderIcon_whenOpenWithAnOpenNamedEntry_prefersIt', () => {
      expect(set.folderIcon('src', OPEN)).toBe(Icon.FOLDER_PLUS);
    });

    it('folderIcon_whenOpenWithOnlyAClosedNamedEntry_fallsBackToIt', () => {
      expect(set.folderIcon('tests', OPEN)).toBe(Icon.TEST);
    });

    it('folderIcon_whenClosedAndUnnamed_answersTheDefaultFolder', () => {
      expect(set.folderIcon('docs', CLOSED)).toBe(Icon.DIRECTORY);
    });

    it('folderIcon_whenOpenAndUnnamed_answersTheDefaultOpenFolder', () => {
      expect(set.folderIcon('docs', OPEN)).toBe(Icon.FOLDER_OPEN);
    });

    it('folderIcon_whenTheRootHasNoEntriesOfItsOwn_drawsItAsAFolder', () => {
      expect(set.folderIcon('src', ROOT_OPEN)).toBe(Icon.FOLDER_OPEN);
    });
  });

  describe('a table with only a closed folder', () => {
    const set: TableFileIconSet = new TableFileIconSet({ folder: Icon.DIRECTORY });

    it('folderIcon_whenOpenWithNoOpenEntry_answersTheClosedFolder', () => {
      expect(set.folderIcon('docs', OPEN)).toBe(Icon.DIRECTORY);
    });
  });

  describe('the workspace root', () => {
    const set: TableFileIconSet = new TableFileIconSet({
      folder: Icon.DIRECTORY,
      folderNames: new Map<string, Icon>([['app', Icon.CODE]]),
      rootFolder: Icon.ROOT,
      rootFolderExpanded: Icon.FOLDER_OPEN,
      rootFolderNames: new Map<string, Icon>([['studio', Icon.PROJECT]]),
      rootFolderNamesExpanded: new Map<string, Icon>([['studio', Icon.PACKAGES]]),
    });

    it('folderIcon_whenTheRootIsClosed_answersTheRootFolder', () => {
      expect(set.folderIcon('work', ROOT_CLOSED)).toBe(Icon.ROOT);
    });

    it('folderIcon_whenTheRootIsOpen_answersTheOpenRootFolder', () => {
      expect(set.folderIcon('work', ROOT_OPEN)).toBe(Icon.FOLDER_OPEN);
    });

    it('folderIcon_whenTheRootHasANamedEntry_prefersIt', () => {
      expect(set.folderIcon('studio', ROOT_CLOSED)).toBe(Icon.PROJECT);
    });

    it('folderIcon_whenTheOpenRootHasAnOpenNamedEntry_prefersIt', () => {
      expect(set.folderIcon('studio', ROOT_OPEN)).toBe(Icon.PACKAGES);
    });

    it('folderIcon_whenTheRootSharesAFolderName_ignoresTheFolderEntry', () => {
      expect(set.folderIcon('app', ROOT_CLOSED)).toBe(Icon.ROOT);
    });

    it('folderIcon_whenAFolderSharesTheRootName_ignoresTheRootEntry', () => {
      expect(set.folderIcon('studio', CLOSED)).toBe(Icon.DIRECTORY);
    });
  });

  describe('a table with only a closed root', () => {
    const set: TableFileIconSet = new TableFileIconSet({ rootFolder: Icon.ROOT });

    it('folderIcon_whenTheRootIsOpenWithNoOpenEntry_answersTheClosedRoot', () => {
      expect(set.folderIcon('work', ROOT_OPEN)).toBe(Icon.ROOT);
    });
  });
});
