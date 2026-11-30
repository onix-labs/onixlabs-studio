import { describe, expect, it } from 'vitest';
import type {
  LspServerSettingDescriptor,
  LspServerSettingValue,
  LspServerSummary,
} from '@shared/api/lsp-channels';
import {
  ManifestLanguageServer,
  ManifestResult,
  parsePluginManifest,
} from '@shared/api/plugin-manifest';
import {
  CodeLensKind,
  CodeLensServerSwitch,
  CodeLensServerSwitchChange,
  codeLensKind,
  codeLensServerSwitchChanges,
  codeLensServerSwitches,
  CodeLensSwitches,
  isCodeLensServerSwitch,
  showsCodeLensKind,
} from './code-lens-kinds';

/**
 * Every switch on, as the defaults are.
 */
const ALL_ON: CodeLensSwitches = {
  codeLens: true,
  codeLensReferences: true,
  codeLensImplementations: true,
  codeLensTests: true,
  codeLensOther: true,
};

/**
 * Builds a switch a server declares.
 * @param section The setting's section.
 * @param fallback The server's own default.
 * @param fields The lens fields, if any.
 * @returns Returns the setting.
 */
function declared(
  section: string,
  fallback: boolean,
  fields: Partial<LspServerSettingDescriptor> = {},
): LspServerSettingDescriptor {
  return { section, label: section, description: section, default: fallback, ...fields };
}

/**
 * Servers as the registry lists them, declaring their lens switches as the built-in ones do.
 */
const SERVERS: readonly LspServerSummary[] = [
  {
    id: 'csharp',
    displayName: 'Roslyn',
    languages: ['csharp'],
    priority: 100,
    settings: [
      declared('csharp|code_lens.dotnet_enable_references_code_lens', true, {
        lensKind: 'references',
      }),
      declared('csharp|code_lens.dotnet_enable_tests_code_lens', true, { lensKind: 'tests' }),
      declared('projects.dotnet_enable_automatic_restore', true),
    ],
  },
  {
    id: 'typescript',
    displayName: 'TypeScript',
    languages: ['typescript', 'javascript'],
    priority: 100,
    settings: [
      declared('typescript.referencesCodeLens.enabled', false, { lensKind: 'references' }),
      declared('javascript.referencesCodeLens.enabled', false, {
        lensKind: 'references',
        lensLanguage: 'javascript',
      }),
    ],
  },
  {
    id: 'go',
    displayName: 'gopls',
    languages: ['go', 'go.mod'],
    priority: 100,
    settings: [declared('gopls.codelenses.test', false, { lensKind: 'tests' })],
  },
];

describe('codeLensKind (#1215)', () => {
  it.each<[string, string, CodeLensKind]>([
    ['roslyn.client.peekReferences', '3 references', 'references'],
    ['dotnet.test.run', 'Run All Tests', 'tests'],
    ['dotnet.test.run', 'Debug Test', 'tests'],
    ['java.show.references', '2 references', 'references'],
    ['java.show.implementations', '1 implementation', 'implementations'],
    ['gopls.run_tests', 'run test', 'tests'],
    ['gopls.generate', 'run go generate', 'other'],
    ['gopls.tidy', 'Run go mod tidy', 'other'],
    ['editor.action.showReferences', '4 references', 'references'],
    ['editor.action.showReferences', '1 implementation', 'implementations'],
    ['rust-analyzer.showReferences', '2 implementations', 'implementations'],
    ['rust-analyzer.runSingle', '▶︎ Run Test', 'tests'],
    ['rust-analyzer.runSingle', '▶︎ Run Doctest', 'tests'],
    ['rust-analyzer.runSingle', '▶︎ Run', 'other'],
    ['rust-analyzer.debugSingle', 'Debug', 'tests'],
    ['', '2 references', 'references'],
    ['jumpToSchema', 'package.json', 'other'],
  ])('%s titled %s is %s', (command: string, title: string, kind: CodeLensKind) => {
    expect(codeLensKind(command, title)).toBe(kind);
  });
});

describe('showsCodeLensKind (#1215)', () => {
  it('showsAKind_whenItAndTheMasterSwitchAreOn', () => {
    expect(showsCodeLensKind(ALL_ON, 'tests')).toBe(true);
    expect(showsCodeLensKind({ ...ALL_ON, codeLensTests: false }, 'tests')).toBe(false);
    expect(showsCodeLensKind({ ...ALL_ON, codeLensTests: false }, 'references')).toBe(true);
  });

  it('showsNothing_whenTheMasterSwitchIsOff', () => {
    for (const kind of ['references', 'implementations', 'tests', 'other'] as const) {
      expect(showsCodeLensKind({ ...ALL_ON, codeLens: false }, kind)).toBe(false);
    }
  });
});

describe('codeLensServerSwitches (#1537)', () => {
  it('gathersEachDeclaredSwitch_forItsLanguage', () => {
    expect(codeLensServerSwitches(SERVERS)).toEqual([
      {
        serverId: 'csharp',
        section: 'csharp|code_lens.dotnet_enable_references_code_lens',
        language: 'csharp',
        kind: 'references',
        serverDefault: true,
        on: true,
        off: false,
      },
      {
        serverId: 'csharp',
        section: 'csharp|code_lens.dotnet_enable_tests_code_lens',
        language: 'csharp',
        kind: 'tests',
        serverDefault: true,
        on: true,
        off: false,
      },
      {
        serverId: 'typescript',
        section: 'typescript.referencesCodeLens.enabled',
        language: 'typescript',
        kind: 'references',
        serverDefault: false,
        on: true,
        off: false,
      },
      {
        serverId: 'typescript',
        section: 'javascript.referencesCodeLens.enabled',
        language: 'javascript',
        kind: 'references',
        serverDefault: false,
        on: true,
        off: false,
      },
      {
        serverId: 'go',
        section: 'gopls.codelenses.test',
        language: 'go',
        kind: 'tests',
        serverDefault: false,
        on: true,
        off: false,
      },
    ]);
  });

  it('leavesOutASettingThatIsNotASwitch', () => {
    const server: LspServerSummary = {
      id: 'odd',
      displayName: 'Odd',
      languages: ['odd'],
      priority: 1,
      settings: [
        { ...declared('odd.lens', false, { lensKind: 'tests' }), default: 'off' },
        { ...declared('odd.other', true, { lensKind: 'other' }), options: [] },
      ],
    };

    expect(codeLensServerSwitches([server])).toEqual([]);
  });
});

describe('codeLensServerSwitchChanges (#1215)', () => {
  /**
   * The switches the servers above declare.
   */
  const switches: readonly CodeLensServerSwitch[] = codeLensServerSwitches(SERVERS);

  it('storesOnlyWhatDiffersFromEachServersDefault', () => {
    const stored: Map<string, LspServerSettingValue> = new Map<string, LspServerSettingValue>();

    const changes: CodeLensServerSwitchChange[] = codeLensServerSwitchChanges(
      switches,
      (): CodeLensSwitches => ALL_ON,
      (serverId: string, section: string): LspServerSettingValue | undefined =>
        stored.get(`${serverId}|${section}`),
    );

    // Roslyn shows both by default; TypeScript and gopls show theirs only when asked.
    expect(changes).toEqual([
      { serverId: 'typescript', section: 'typescript.referencesCodeLens.enabled', value: true },
      { serverId: 'typescript', section: 'javascript.referencesCodeLens.enabled', value: true },
      { serverId: 'go', section: 'gopls.codelenses.test', value: true },
    ]);
  });

  it('followsEachLanguagesOwnSwitches', () => {
    const changes: CodeLensServerSwitchChange[] = codeLensServerSwitchChanges(
      switches,
      (language: string): CodeLensSwitches =>
        language === 'csharp' ? { ...ALL_ON, codeLensReferences: false } : ALL_ON,
      (serverId: string): LspServerSettingValue | undefined =>
        serverId === 'csharp' ? undefined : true,
    );

    expect(changes).toEqual([
      {
        serverId: 'csharp',
        section: 'csharp|code_lens.dotnet_enable_references_code_lens',
        value: false,
      },
    ]);
  });

  it('clearsAStoredValue_backToTheServersDefault', () => {
    const changes: CodeLensServerSwitchChange[] = codeLensServerSwitchChanges(
      switches.filter((entry: CodeLensServerSwitch): boolean => entry.serverId === 'csharp'),
      (): CodeLensSwitches => ALL_ON,
      (serverId: string, section: string): LspServerSettingValue | undefined =>
        section === 'csharp|code_lens.dotnet_enable_tests_code_lens' ? false : undefined,
    );

    expect(changes).toEqual([
      {
        serverId: 'csharp',
        section: 'csharp|code_lens.dotnet_enable_tests_code_lens',
        value: null,
      },
    ]);
  });

  it('isNothing_onceInStep', () => {
    const changes: CodeLensServerSwitchChange[] = codeLensServerSwitchChanges(
      switches,
      (): CodeLensSwitches => ({ ...ALL_ON, codeLens: false }),
      (serverId: string): LspServerSettingValue | undefined =>
        serverId === 'csharp' ? false : undefined,
    );

    expect(changes).toEqual([]);
  });
});

describe('a lens setting offered as a choice (#1537)', () => {
  /**
   * jdtls's implementation lenses, a choice it reads rather than a switch.
   */
  const java: LspServerSummary = {
    id: 'java',
    displayName: 'jdtls',
    languages: ['java'],
    priority: 100,
    settings: [
      {
        ...declared('java.implementationCodeLens', false),
        default: 'none',
        options: [
          { value: 'none', label: 'Off' },
          { value: 'types', label: 'Types' },
          { value: 'all', label: 'Types and methods' },
        ],
        lensKind: 'implementations',
        lensValues: { on: 'all', off: 'none' },
      },
    ],
  };

  it('isSetToItsOnAndOffValues', () => {
    const switches: readonly CodeLensServerSwitch[] = codeLensServerSwitches([java]);

    expect(
      codeLensServerSwitchChanges(
        switches,
        (): CodeLensSwitches => ALL_ON,
        (): undefined => undefined,
      ),
    ).toEqual([{ serverId: 'java', section: 'java.implementationCodeLens', value: 'all' }]);
    expect(
      codeLensServerSwitchChanges(
        switches,
        (): CodeLensSwitches => ({ ...ALL_ON, codeLensImplementations: false }),
        (): LspServerSettingValue => 'all',
      ),
    ).toEqual([{ serverId: 'java', section: 'java.implementationCodeLens', value: null }]);
    expect(isCodeLensServerSwitch(java.settings![0])).toBe(true);
  });

  it('isLeftOnItsPage_withoutValuesAmongItsChoices', () => {
    const setting: LspServerSettingDescriptor = {
      ...java.settings![0],
      lensValues: { on: 'everything', off: 'none' },
    };

    expect(codeLensServerSwitches([{ ...java, settings: [setting] }])).toEqual([]);
    expect(isCodeLensServerSwitch(setting)).toBe(false);
  });
});

describe("a plugin's lens switch (#1537)", () => {
  /**
   * Builds a plugin's manifest whose server declares a test-lens switch, as a third party would write
   * it: core knows nothing of the server or its settings.
   * @returns Returns the parsed manifest's server.
   */
  function pluginServer(): ManifestLanguageServer {
    const result: ManifestResult = parsePluginManifest({
      id: 'acme.zig',
      name: 'Zig',
      version: '1.0.0',
      apiVersion: '1.33.0',
      description: 'Zig support.',
      provision: {
        kind: 'archive',
        downloads: {
          'darwin-arm64': {
            url: 'https://example.com/zls-aarch64-macos.tar.xz',
            sha256: '79b08069f29833383650515a31f260a60a81224b31fdb9fa21a56c1ead032a6e',
            archive: 'tar.gz',
            executablePath: 'zls',
          },
        },
      },
      contributes: {
        languageServers: [
          {
            id: 'zls',
            displayName: 'Zig Language Server',
            languages: ['zig'],
            priority: 100,
            command: { kind: 'executable' },
            settings: [
              {
                section: 'zls.enable_test_lenses',
                label: 'Test Lenses',
                description: 'Show Run Test above each test.',
                default: false,
                lensKind: 'tests',
              },
              {
                section: 'zls.enable_snippets',
                label: 'Snippets',
                description: 'Offer snippets.',
                default: true,
              },
            ],
          },
        ],
      },
    });
    expect(result.errors).toEqual([]);
    const server: ManifestLanguageServer | undefined =
      result.manifest?.contributes.languageServers?.[0];
    expect(server).toBeDefined();
    return server!;
  }

  /**
   * Lists the plugin's server as the registry does: its settings passed through as declared.
   * @returns Returns the catalogue.
   */
  function catalogue(): readonly LspServerSummary[] {
    const server: ManifestLanguageServer = pluginServer();
    return [
      {
        id: server.id,
        displayName: server.displayName,
        languages: server.languages,
        priority: server.priority,
        settings: server.settings,
      },
    ];
  }

  it('followsTheTestsSwitch_forItsLanguage', () => {
    const switches: readonly CodeLensServerSwitch[] = codeLensServerSwitches(catalogue());
    const none: () => undefined = (): undefined => undefined;

    expect(codeLensServerSwitchChanges(switches, (): CodeLensSwitches => ALL_ON, none)).toEqual([
      { serverId: 'zls', section: 'zls.enable_test_lenses', value: true },
    ]);
    expect(
      codeLensServerSwitchChanges(
        switches,
        (language: string): CodeLensSwitches =>
          language === 'zig' ? { ...ALL_ON, codeLensTests: false } : ALL_ON,
        (): LspServerSettingValue => true,
      ),
    ).toEqual([{ serverId: 'zls', section: 'zls.enable_test_lenses', value: null }]);
  });

  it('isTakenOffTheServersPage_whileItsOtherSettingsStay', () => {
    const settings: readonly LspServerSettingDescriptor[] = catalogue()[0]?.settings ?? [];

    expect(
      settings.map((setting: LspServerSettingDescriptor): boolean =>
        isCodeLensServerSwitch(setting),
      ),
    ).toEqual([true, false]);
  });
});
