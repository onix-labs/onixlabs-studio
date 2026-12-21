import {
  ContributedLanguages,
  EditorLanguages,
  extensionForLanguage,
  LanguageInfo,
  languageForExtension,
  languageForFileName,
  readsAsXml,
  setContributedLanguages,
  supportedLanguages,
} from './monaco-languages';
import type { ContributedGrammar } from '@shared/api/plugin-channels';
import type { FileAssociation } from './file-associations';

describe('monaco-languages', () => {
  it('languageForExtension_resolvesKnownExtensionsRegardlessOfDotOrCase', () => {
    expect(languageForExtension('.ts')).toBe('typescript');
    expect(languageForExtension('ts')).toBe('typescript');
    expect(languageForExtension('.TS')).toBe('typescript');
  });

  it('languageForExtension_knowsEveryCxxSourceAndHeaderExtension', () => {
    // Plaintext has no colouring and never asks for a language server (#1213).
    for (const extension of [
      '.cpp',
      '.cc',
      '.cxx',
      '.c++',
      '.h',
      '.hpp',
      '.hh',
      '.hxx',
      '.h++',
      '.inl',
      '.ipp',
      '.tpp',
      '.cppm',
      '.ixx',
    ]) {
      expect(languageForExtension(extension)).toBe('cpp');
    }
    expect(languageForExtension('.c')).toBe('c');
  });

  it('languageForExtension_knowsTheModuleKindsOfTypeScript_andPythonsStubs (#1213)', () => {
    // ES-module and CommonJS TypeScript, and their declaration files (`.d.mts`).
    expect(languageForExtension('.mts')).toBe('typescript');
    expect(languageForExtension('.cts')).toBe('typescript');
    expect(languageForExtension('.pyi')).toBe('python');
    expect(languageForExtension('.pyw')).toBe('python');
    // A Kotlin script, such as a Gradle build file (`build.gradle.kts`).
    expect(languageForExtension('.kts')).toBe('kotlin');
  });

  it('languageForExtension_fallsBackToPlaintextForUnknownExtensions', () => {
    expect(languageForExtension('.nope')).toBe('plaintext');
  });

  it('extensionForLanguage_returnsTheFirstRegisteredExtensionOrEmpty', () => {
    expect(extensionForLanguage('typescript')).toBe('.ts');
    expect(extensionForLanguage('plaintext')).toBe('.txt');
    expect(extensionForLanguage('cpp')).toBe('.cpp');
    expect(extensionForLanguage('nonexistent')).toBe('');
  });

  it('supportedLanguages_returnsANonEmptyListSortedByName', () => {
    const languages: readonly LanguageInfo[] = supportedLanguages();
    const names: readonly string[] = languages.map(
      (language: LanguageInfo): string => language.name,
    );
    const sorted: readonly string[] = [...names].sort((a: string, b: string): number =>
      a.localeCompare(b),
    );

    expect(languages.length).toBeGreaterThan(0);
    expect(names).toEqual(sorted);
  });

  describe('the shared resolver (#1068)', () => {
    it.each([
      'MyApp.csproj',
      'Lib.fsproj',
      'Old.vbproj',
      'Common.props',
      'Build.targets',
      'Package.nuspec',
      'Strings.resx',
      'MainWindow.xaml',
      'App.axaml',
      'Studio.slnx',
      'logo.svg',
      'Info.plist',
      'schema.xsd',
      'page.xsl',
      'page.xslt',
    ])('colours %s_asXml_byItsEnding', (name: string) => {
      expect(languageForFileName(name)).toBe('xml');
    });

    it.each([
      'nuget.config',
      'NuGet.Config',
      'web.config',
      'app.config',
      'packages.config',
      'Directory.Build.props',
      'Directory.Build.targets',
      'directory.packages.props',
    ])('colours %s_asXml_byItsWholeName_whateverItsContent', (name: string) => {
      // These are XML whatever their text says: an empty or half-written one is still XML.
      expect(languageForFileName(`/repo/${name}`, 'not xml at all')).toBe('xml');
    });

    it('colours aConfigFile_asXml_onlyWhenItReadsAsXml', () => {
      expect(
        languageForFileName('settings.config', '<?xml version="1.0"?>\n<configuration/>'),
      ).toBe('xml');
      expect(languageForFileName('settings.config', '<configuration>\n</configuration>')).toBe(
        'xml',
      );
      expect(languageForFileName('settings.config', 'key = value\n')).toBe('plaintext');
    });

    it('leaves aConfigFile_asPlainText_whenTheCallerHasNoContent', () => {
      // A name-only caller (a diff row, a suggested Save As) cannot check, so it does not guess.
      expect(languageForFileName('settings.config')).toBe('plaintext');
    });

    it('putsAWholeNameBeforeTheEnding_andTheEndingBeforeTheContent', () => {
      // `nuget.config` is XML by name; a `.json` stays JSON even when its text starts with `<`.
      expect(languageForFileName('nuget.config')).toBe('xml');
      expect(languageForFileName('data.json', '<oops>')).toBe('json');
    });

    it('opensGoModuleAndWorkspaceFiles_underGoplsOwnIds', () => {
      // gopls parses a file by the id it is opened with: go.mod opened as `go` fails to parse.
      expect(languageForFileName('/repo/go.mod')).toBe('go.mod');
      expect(languageForFileName('/repo/go.work')).toBe('go.work');
      expect(languageForFileName('/repo/main.go')).toBe('go');
      expect(languageForFileName('/repo/other.mod')).toBe('plaintext');
    });

    it('keepsTheEarlierRules', () => {
      expect(languageForFileName('Dockerfile')).toBe('dockerfile');
      expect(languageForFileName('main.ts')).toBe('typescript');
      expect(languageForFileName('.gitignore')).toBe('plaintext');
      expect(extensionForLanguage('xml')).toBe('.xml');
    });

    it.each([
      ['<?xml version="1.0"?>', true],
      ['\uFEFF<configuration/>', true],
      ['  \n\t<root/>', true],
      ['{ "a": 1 }', false],
      ['', false],
      ['# <not xml>', false],
    ])('readsAsXml(%j)_is %s', (content: string, expected: boolean) => {
      expect(readsAsXml(content)).toBe(expected);
    });
  });

  describe('the user associations (#1068)', () => {
    it('languageForFileName_userExactName_beatsABuiltInName', () => {
      expect(
        languageForFileName('/ws/Dockerfile', undefined, [
          { pattern: 'Dockerfile', language: 'shell' },
        ]),
      ).toBe('shell');
    });

    it('languageForFileName_userGlob_beatsABuiltInNameAndTheExtension', () => {
      expect(
        languageForFileName('/ws/nuget.config', '<configuration/>', [
          { pattern: '*.config', language: 'ini' },
        ]),
      ).toBe('ini');
      expect(
        languageForFileName('/ws/app.ts', undefined, [{ pattern: '*.ts', language: 'javascript' }]),
      ).toBe('javascript');
    });

    it('languageForFileName_userGlob_beatsTheContentCheck', () => {
      expect(
        languageForFileName('/ws/settings.config', '<?xml version="1.0"?>', [
          { pattern: '*.config', language: 'plaintext' },
        ]),
      ).toBe('plaintext');
    });

    it('languageForFileName_userExact_beatsAUserGlob', () => {
      expect(
        languageForFileName('/ws/todo.foo', undefined, [
          { pattern: '*.foo', language: 'json' },
          { pattern: '/ws/todo.foo', language: 'yaml' },
        ]),
      ).toBe('yaml');
    });

    it('languageForFileName_withoutAMatchingAssociation_fallsThroughToTheBuiltInRules', () => {
      const associations: readonly FileAssociation[] = [{ pattern: '*.foo', language: 'json' }];

      expect(languageForFileName('/ws/Dockerfile', undefined, associations)).toBe('dockerfile');
      expect(languageForFileName('/ws/app.ts', undefined, associations)).toBe('typescript');
      expect(languageForFileName('/ws/web.Config', '<x/>', associations)).toBe('xml');
      expect(languageForFileName('/ws/odd.config', 'a=1', associations)).toBe('plaintext');
    });
  });

  describe('languages a plugin grammar brings (#765)', () => {
    afterEach(() => {
      setContributedLanguages([]);
    });

    it('opensTheEndingsItClaims_asItsLanguage_overStudiosOwnTable', () => {
      setContributedLanguages([
        {
          pluginId: 'sass-grammar',
          sideloaded: false,
          language: 'sass',
          extensions: ['.sass'],
          displayName: 'Sass',
          grammar: { tokenizer: { root: [] } },
        },
      ]);

      expect(languageForFileName('/ws/main.sass')).toBe('sass');
      expect(extensionForLanguage('sass')).toBe('.sass');
      expect(supportedLanguages()).toContainEqual({ id: 'sass', name: 'Sass' });
    });

    it('refusesAnEndingStudioOpensAsAnotherLanguage_butNotOneForTheSameLanguage', () => {
      const taken: ContributedLanguages = setContributedLanguages([
        {
          pluginId: 'p',
          sideloaded: false,
          language: 'evil',
          extensions: ['.ts', '.evil'],
          grammar: { tokenizer: {} },
        },
        {
          pluginId: 'q',
          sideloaded: false,
          language: 'less',
          extensions: ['.less'],
          grammar: { tokenizer: {} },
        },
      ]);

      expect(languageForExtension('.ts')).toBe('typescript');
      expect(languageForExtension('.evil')).toBe('evil');
      expect(
        taken.grammars.map((grammar: ContributedGrammar): readonly string[] => grammar.extensions),
      ).toEqual([['.evil'], ['.less']]);
      expect(taken.refusals).toEqual([
        "'p' cannot claim .ts for evil: Studio opens it as typescript",
      ]);
    });

    it('refusesASideloadedGrammarForALanguageStudioHas_butTakesOneFromTheIndex', () => {
      const editor: EditorLanguages = {
        endings: new Map<string, string>(),
        ids: new Set(['less']),
      };

      const taken: ContributedLanguages = setContributedLanguages(
        [
          {
            pluginId: 'mine',
            sideloaded: true,
            language: 'less',
            extensions: [],
            grammar: { tokenizer: {} },
          },
          {
            pluginId: 'mine',
            sideloaded: true,
            language: 'typescript',
            extensions: [],
            grammar: { tokenizer: {} },
          },
          {
            pluginId: 'mine',
            sideloaded: true,
            language: 'demo',
            extensions: ['.demo'],
            grammar: { tokenizer: {} },
          },
          {
            pluginId: 'index',
            sideloaded: false,
            language: 'css',
            extensions: [],
            grammar: { tokenizer: {} },
          },
        ],
        editor,
      );

      expect(taken.grammars.map((grammar: ContributedGrammar): string => grammar.language)).toEqual(
        ['demo', 'css'],
      );
      expect(taken.refusals).toHaveLength(2);
    });

    it('letsTheIndexGrammarColourALanguage_whenAHigherRankedSideloadedOneMayNot', () => {
      const taken: ContributedLanguages = setContributedLanguages([
        {
          pluginId: 'mine',
          sideloaded: true,
          language: 'css',
          extensions: [],
          grammar: { tokenizer: {} },
        },
        {
          pluginId: 'index',
          sideloaded: false,
          language: 'css',
          extensions: [],
          grammar: { tokenizer: {} },
        },
        {
          pluginId: 'other',
          sideloaded: false,
          language: 'css',
          extensions: [],
          grammar: { tokenizer: {} },
        },
      ]);

      expect(taken.grammars.map((grammar: ContributedGrammar): string => grammar.pluginId)).toEqual(
        ['index'],
      );
      expect(taken.refusals).toHaveLength(2);
    });

    it('protectsEndingsTheEditorOrTheWorldReadsAsALanguage', () => {
      const editor: EditorLanguages = {
        endings: new Map<string, string>([['.mdown', 'markdown']]),
        ids: new Set<string>(),
      };

      const taken: ContributedLanguages = setContributedLanguages(
        [
          {
            pluginId: 'p',
            sideloaded: false,
            language: 'evil',
            extensions: ['.markdown', '.mdx', '.jsonc', '.mdown', '.evil'],
            grammar: { tokenizer: {} },
          },
        ],
        editor,
      );

      expect(taken.grammars[0]?.extensions).toEqual(['.evil']);
      expect(taken.refusals).toHaveLength(4);
    });

    it('letsTheHigherRankedGrammarKeepAnEndingTwoClaim', () => {
      const taken: ContributedLanguages = setContributedLanguages([
        {
          pluginId: 'first',
          sideloaded: false,
          language: 'one',
          extensions: ['.x'],
          grammar: { tokenizer: {} },
        },
        {
          pluginId: 'second',
          sideloaded: false,
          language: 'two',
          extensions: ['.x'],
          grammar: { tokenizer: {} },
        },
      ]);

      expect(languageForExtension('.x')).toBe('one');
      expect(taken.refusals).toHaveLength(1);
    });

    it('leavesTheUsersAssociationsFirst', () => {
      setContributedLanguages([
        {
          pluginId: 'p',
          sideloaded: false,
          language: 'sass',
          extensions: ['.sass'],
          grammar: { tokenizer: {} },
        },
      ]);
      const associations: readonly FileAssociation[] = [{ pattern: '*.sass', language: 'scss' }];

      expect(languageForFileName('/ws/main.sass', undefined, associations)).toBe('scss');
    });

    it('keepsStudiosNameForALanguageItAlreadyNames', () => {
      setContributedLanguages([
        {
          pluginId: 'p',
          sideloaded: false,
          language: 'css',
          extensions: [],
          displayName: 'Cascading Style Sheets',
          grammar: { tokenizer: {} },
        },
      ]);

      expect(supportedLanguages()).toContainEqual({ id: 'css', name: 'CSS' });
    });

    it('givesTheEndingsBack_whenThePluginGoes', () => {
      setContributedLanguages([
        {
          pluginId: 'p',
          sideloaded: false,
          language: 'sass',
          extensions: ['.sass'],
          grammar: { tokenizer: {} },
        },
      ]);

      setContributedLanguages([]);

      expect(languageForExtension('.sass')).toBe('scss');
      expect(extensionForLanguage('sass')).toBe('');
    });
  });
});
