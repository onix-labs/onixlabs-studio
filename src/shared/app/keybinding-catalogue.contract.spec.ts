import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { AGENT_KEYBINDINGS } from '@features/agent/angular/agent-keybindings';
import { AI_MANAGER_KEYBINDINGS } from '@features/ai-manager/angular/ai-manager-keybindings';
import { API_EXPLORER_KEYBINDINGS } from '@features/api-explorer/angular/api-explorer-keybindings';
import { CODE_KEYBINDINGS } from '@features/code/angular/code-keybindings';
import { CONTAINERS_KEYBINDINGS } from '@features/containers/angular/containers-keybindings';
import { DATABASE_EXPLORER_KEYBINDINGS } from '@features/database-explorer/angular/database-explorer-keybindings';
import { IMAGE_KEYBINDINGS } from '@features/image/angular/image-keybindings';
import { MARKDOWN_KEYBINDINGS } from '@features/markdown/angular/markdown-keybindings';
import { SYSTEM_MONITOR_KEYBINDINGS } from '@features/system-monitor/angular/system-monitor-keybindings';
import { TERMINAL_KEYBINDINGS } from '@features/terminal/angular/terminal-keybindings';
import { WORKSPACE_KEYBINDINGS } from '@features/workspace/angular/workspace-keybindings';
import { APPLICATION_KEYBINDINGS } from '@shared/angular/services/app-menu/core-keybindings';
import {
  KeybindingCatalogueEntry,
  provideKeybindingCatalogue,
} from '@shared/angular/services/keybindings/keybinding-catalogue';
import { Keybindings, ResolvedBinding } from '@shared/angular/services/keybindings/keybindings';
import { EDITOR_KEYBINDINGS } from '@shared/angular/services/monaco/monaco-keybindings';
import { Studio } from '@shared/angular/services/studio/studio';

/**
 * Every catalogue entry Studio ships, keyed by the source file that declares it, so the completeness
 * check below can tell when a new catalogue was added without being listed here.
 */
const CATALOGUES: Readonly<Record<string, KeybindingCatalogueEntry>> = {
  'src/features/agent/angular/agent-keybindings.ts': AGENT_KEYBINDINGS,
  'src/features/ai-manager/angular/ai-manager-keybindings.ts': AI_MANAGER_KEYBINDINGS,
  'src/features/api-explorer/angular/api-explorer-keybindings.ts': API_EXPLORER_KEYBINDINGS,
  'src/features/code/angular/code-keybindings.ts': CODE_KEYBINDINGS,
  'src/features/containers/angular/containers-keybindings.ts': CONTAINERS_KEYBINDINGS,
  'src/features/database-explorer/angular/database-explorer-keybindings.ts':
    DATABASE_EXPLORER_KEYBINDINGS,
  'src/features/image/angular/image-keybindings.ts': IMAGE_KEYBINDINGS,
  'src/features/markdown/angular/markdown-keybindings.ts': MARKDOWN_KEYBINDINGS,
  'src/features/system-monitor/angular/system-monitor-keybindings.ts': SYSTEM_MONITOR_KEYBINDINGS,
  'src/features/terminal/angular/terminal-keybindings.ts': TERMINAL_KEYBINDINGS,
  'src/features/workspace/angular/workspace-keybindings.ts': WORKSPACE_KEYBINDINGS,
  'src/shared/angular/services/app-menu/core-keybindings.ts': APPLICATION_KEYBINDINGS,
  'src/shared/angular/services/monaco/monaco-keybindings.ts': EDITOR_KEYBINDINGS,
};

/**
 * The chords the platform's own editing commands own (⌘Z ⌘⇧Z ⌘X ⌘C ⌘V ⌘A, Ctrl elsewhere): the core
 * menu carries each once as a native role, and no catalogued command may default to one.
 */
const EDITING_CHORDS: readonly string[] = [
  'Mod+Z',
  'Mod+Shift+Z',
  'Mod+X',
  'Mod+C',
  'Mod+V',
  'Mod+A',
];

/**
 * Walks a directory tree for TypeScript sources, skipping specs.
 * @param directory The directory to walk.
 * @returns Returns the absolute paths of the sources found.
 */
function sourcesUnder(directory: string): readonly string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path: string = join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourcesUnder(path));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
      found.push(path);
    }
  }
  return found;
}

/**
 * Guards non-negotiable 5 at the source of every shortcut (#1036). Since every menu entry names a
 * catalogued `binding` rather than a fixed accelerator, a scan for `'CmdOrCtrl+C'` strings
 * (`editing-chords.contract.spec.ts`) no longer sees a feature claiming ⌘C: a catalogue default of
 * `Mod+C` would become that entry's menu accelerator and take copy from every text box on the tab.
 * Overrides are refused by `Keybindings.validateOverride`; defaults are checked here, on every
 * platform, macOS and Linux variants included.
 */
describe('keybinding catalogue editing chords (#1036)', () => {
  it('everyCatalogueStudioShips_isListedHere', () => {
    const root: string = process.cwd();
    const declaring: string[] = sourcesUnder(join(root, 'src'))
      .filter((path: string): boolean =>
        /:\s*KeybindingCatalogueEntry\s*=\s*\{/.test(readFileSync(path, 'utf8')),
      )
      .map((path: string): string => relative(root, path).split('\\').join('/'));

    expect(declaring.sort()).toEqual(Object.keys(CATALOGUES).sort());
  });

  it.each(['darwin', 'win32', 'linux'])(
    'noCatalogueDefault_isAnEditingChord_on_%s',
    (platform: string) => {
      TestBed.configureTestingModule({
        providers: [
          { provide: Studio, useValue: { platform } },
          ...Object.values(CATALOGUES).map(provideKeybindingCatalogue),
        ],
      });
      const keybindings: Keybindings = TestBed.inject(Keybindings);

      const offenders: string[] = keybindings
        .resolvedCatalogue()
        .filter((binding: ResolvedBinding): boolean =>
          binding.defaultChord
            .split(' ')
            .some((step: string): boolean => EDITING_CHORDS.includes(step)),
        )
        .map((binding: ResolvedBinding): string => `${binding.id} = ${binding.defaultChord}`);

      expect(keybindings.resolvedCatalogue().length).toBeGreaterThan(50);
      expect(offenders).toEqual([]);
    },
  );

  it('anOverride_neverTakesAnEditingChord_evenWhereItIsTheCommandsOwnView', () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: Studio, useValue: { platform: 'win32' } },
        provideKeybindingCatalogue(TERMINAL_KEYBINDINGS),
        provideKeybindingCatalogue(CODE_KEYBINDINGS),
      ],
    });
    const keybindings: Keybindings = TestBed.inject(Keybindings);

    for (const chord of EDITING_CHORDS) {
      expect(keybindings.validateOverride('code.save', chord), chord).not.toBeNull();
      expect(keybindings.validateOverride('terminal.find', chord), chord).not.toBeNull();
    }
  });
});
