import { Icon } from '@shared/angular/icons/icon';
import { BuiltInFileIcons } from './built-in-file-icons';

describe('BuiltInFileIcons', () => {
  const icons: BuiltInFileIcons = new BuiltInFileIcons();

  it.each([
    ['main.ts', Icon.FILE_TYPESCRIPT],
    ['index.js', Icon.FILE_JAVASCRIPT],
    ['build.mjs', Icon.FILE_JAVASCRIPT],
    ['config.cjs', Icon.FILE_JAVASCRIPT],
    ['package.json', Icon.FILE_JSON],
    ['README.md', Icon.FILE_MARKDOWN],
    ['styles.scss', Icon.FILE_STYLESHEET],
    ['theme.sass', Icon.FILE_STYLESHEET],
    ['site.less', Icon.FILE_STYLESHEET],
    ['site.css', Icon.FILE_STYLESHEET],
    ['index.html', Icon.FILE_HTML],
    ['App.csproj', Icon.FILE_JSON],
    ['Directory.Build.props', Icon.FILE_JSON],
    ['Build.targets', Icon.FILE_JSON],
    ['App.config.xml', Icon.FILE_JSON],
  ])('fileIcon_when%s_answersItsTypeIcon', (name: string, expected: Icon) => {
    expect(icons.fileIcon(name)).toBe(expected);
  });

  it('fileIcon_whenTheExtensionIsUpperCase_answersItsTypeIcon', () => {
    expect(icons.fileIcon('NOTES.MD')).toBe(Icon.FILE_MARKDOWN);
  });

  it('fileIcon_whenTheExtensionIsUnknown_answersAPlainFile', () => {
    expect(icons.fileIcon('Program.cs')).toBe(Icon.FILE);
  });

  it('fileIcon_whenThereIsNoExtension_answersAPlainFile', () => {
    expect(icons.fileIcon('Makefile')).toBe(Icon.FILE);
  });

  it('fileIcon_whenADotfileHasNoKnownExtension_answersAHiddenFile', () => {
    expect(icons.fileIcon('.gitignore')).toBe(Icon.FILE_HIDDEN);
  });

  it('fileIcon_whenADotfileHasAnUnknownExtension_answersAHiddenFile', () => {
    expect(icons.fileIcon('.env.local')).toBe(Icon.FILE_HIDDEN);
  });

  it('fileIcon_whenADotfileHasAKnownExtension_answersItsTypeIcon', () => {
    expect(icons.fileIcon('.eslintrc.json')).toBe(Icon.FILE_JSON);
  });

  it('folderIcon_whenClosed_answersAClosedFolder', () => {
    expect(icons.folderIcon('src', { expanded: false, root: false })).toBe(Icon.DIRECTORY);
  });

  it('folderIcon_whenOpen_answersAnOpenFolder', () => {
    expect(icons.folderIcon('src', { expanded: true, root: false })).toBe(Icon.FOLDER_OPEN);
  });

  it('folderIcon_whenTheRootIsClosed_answersAClosedFolder', () => {
    expect(icons.folderIcon('studio', { expanded: false, root: true })).toBe(Icon.DIRECTORY);
  });

  it('folderIcon_whenTheRootIsOpen_answersAnOpenFolder', () => {
    expect(icons.folderIcon('studio', { expanded: true, root: true })).toBe(Icon.FOLDER_OPEN);
  });
});
