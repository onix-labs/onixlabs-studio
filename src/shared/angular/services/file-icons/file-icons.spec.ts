import { computed, Signal, signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Icon } from '@shared/angular/icons/icon';
import { FileIconSet } from './file-icon-set';
import { TableFileIconSet } from './file-icon-table';
import { FILE_ICON_THEME, FileIcons } from './file-icons';
import { THEME_ICON, UniformFileIconSet } from './file-icons.testing';

describe('FileIcons', () => {
  describe('with no theme', () => {
    let icons: FileIcons;

    beforeEach(() => {
      TestBed.configureTestingModule({});
      icons = TestBed.inject(FileIcons);
    });

    it('fileIcon_whenGivenAName_answersStudiosIcon', () => {
      expect(icons.fileIcon('main.ts')).toBe(Icon.FILE_TYPESCRIPT);
    });

    it('fileIcon_whenGivenAPath_matchesItsName', () => {
      expect(icons.fileIcon('/work/app/README.md')).toBe(Icon.FILE_MARKDOWN);
    });

    it('fileIcon_whenGivenAWindowsPath_matchesItsName', () => {
      expect(icons.fileIcon('C:\\work\\App\\App.csproj')).toBe(Icon.FILE_JSON);
    });

    it('fileIcon_whenAFolderOnThePathLooksLikeAFile_matchesOnlyTheName', () => {
      expect(icons.fileIcon('/work/site.css/Makefile')).toBe(Icon.FILE);
    });

    it('fileIcon_whenTheFileIsADotfileOnAPath_answersAHiddenFile', () => {
      expect(icons.fileIcon('/work/.gitignore')).toBe(Icon.FILE_HIDDEN);
    });

    it('folderIcon_whenTheRootOfAFileSystem_answersAFolder', () => {
      expect(icons.folderIcon('/', { expanded: false, root: true })).toBe(Icon.DIRECTORY);
    });

    it('folderIcon_whenTheRootOfAWindowsDrive_answersAFolder', () => {
      expect(icons.folderIcon('C:\\', { expanded: true, root: true })).toBe(Icon.FOLDER_OPEN);
    });

    it('folderIcon_whenClosed_answersAClosedFolder', () => {
      expect(icons.folderIcon('/work/src', { expanded: false, root: false })).toBe(Icon.DIRECTORY);
    });

    it('folderIcon_whenOpen_answersAnOpenFolder', () => {
      expect(icons.folderIcon('/work/src', { expanded: true, root: false })).toBe(Icon.FOLDER_OPEN);
    });

    it('folderIcon_whenTheWorkspaceRoot_answersAFolder', () => {
      expect(icons.folderIcon('/work', { expanded: false, root: true })).toBe(Icon.DIRECTORY);
    });
  });

  describe('with a theme', () => {
    let theme: WritableSignal<FileIconSet | undefined>;
    let icons: FileIcons;

    beforeEach(() => {
      theme = signal<FileIconSet | undefined>(new UniformFileIconSet());
      TestBed.configureTestingModule({
        providers: [{ provide: FILE_ICON_THEME, useValue: theme }],
      });
      icons = TestBed.inject(FileIcons);
    });

    it('fileIcon_whenTheThemeHasAnAnswer_prefersIt', () => {
      expect(icons.fileIcon('main.ts')).toBe(THEME_ICON);
    });

    it('folderIcon_whenTheThemeHasAnAnswer_prefersIt', () => {
      expect(icons.folderIcon('src', { expanded: true, root: false })).toBe(THEME_ICON);
    });

    it('fileIcon_whenTheThemeIsSilent_fallsBackToStudiosIcon', () => {
      theme.set(
        new TableFileIconSet({ fileExtensions: new Map<string, Icon>([['md', THEME_ICON]]) }),
      );

      expect(icons.fileIcon('main.ts')).toBe(Icon.FILE_TYPESCRIPT);
    });

    it('folderIcon_whenTheThemeIsSilent_fallsBackToStudiosIcon', () => {
      theme.set(
        new TableFileIconSet({ folderNames: new Map<string, Icon>([['src', THEME_ICON]]) }),
      );

      expect(icons.folderIcon('/work/docs', { expanded: true, root: false })).toBe(
        Icon.FOLDER_OPEN,
      );
    });

    it('fileIcon_whenGivenAPath_passesTheThemeOnlyTheName', () => {
      theme.set(
        new TableFileIconSet({ fileNames: new Map<string, Icon>([['makefile', THEME_ICON]]) }),
      );

      expect(icons.fileIcon('/work/app/Makefile')).toBe(THEME_ICON);
    });

    it('folderIcon_whenThePathEndsWithASeparator_passesTheThemeTheFolderName', () => {
      theme.set(
        new TableFileIconSet({ folderNames: new Map<string, Icon>([['src', THEME_ICON]]) }),
      );

      expect(icons.folderIcon('/work/src/', { expanded: false, root: false })).toBe(THEME_ICON);
    });

    it('folderIcon_whenGivenTheRootOfAFileSystem_passesTheThemeAnEmptyName', () => {
      const names: string[] = [];
      theme.set({
        fileIcon: (): undefined => undefined,
        folderIcon: (name: string): undefined => void names.push(name),
      });

      icons.folderIcon('/', { expanded: false, root: true });
      icons.folderIcon('C:\\', { expanded: false, root: true });

      expect(names).toEqual(['', 'C:']);
    });

    it('fileIcon_whenTheThemeChanges_redrawsWhatAsked', () => {
      const drawn: Signal<Icon> = computed((): Icon => icons.fileIcon('main.ts'));
      const before: Icon = drawn();

      theme.set(undefined);

      expect([before, drawn()]).toEqual([THEME_ICON, Icon.FILE_TYPESCRIPT]);
    });
  });
});
