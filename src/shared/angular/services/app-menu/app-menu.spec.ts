import { TestBed } from '@angular/core/testing';

import { MenuChannel } from '@shared/api/menu-channels';
import { AppMenuSection } from '@shared/api/menu-types';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { provideKeybindingCatalogue } from '@shared/angular/services/keybindings/keybinding-catalogue';
import { AppMenu } from './app-menu';
import { MENU_SEPARATOR, MenuContribution, MenuEntry } from './app-menu-model';
import { EDITING_ROLE_EVENT } from './editing-role';

/**
 * Orders a contribution ahead of another, as the core's leading sections are ordered ahead of a
 * feature's.
 */
const CORE_PRIORITY: number = 0;

/**
 * Orders a contribution behind the core's, as a feature's sections are.
 */
const FEATURE_PRIORITY: number = 500;

describe('AppMenu', () => {
  let menu: AppMenu;

  /**
   * Reads a merged section's entries by id.
   * @param id The section id.
   * @returns Returns the section's entries.
   */
  function itemsOf(id: string): readonly MenuEntry[] {
    return (
      menu.sections().find((section: MenuContribution): boolean => section.id === id)?.items ?? []
    );
  }

  /**
   * Reads a merged section's entry labels by id, so a test can state the whole menu it expects.
   * @param id The section id.
   * @returns Returns the labels, with separators shown as a rule.
   */
  function labelsOf(id: string): readonly string[] {
    return itemsOf(id).map((entry: MenuEntry): string =>
      entry.kind === 'separator' ? '---' : (entry.label ?? ''),
    );
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideKeybindingCatalogue({
          view: 'Application',
          global: true,
          bindings: [{ id: 'app.closeTab', description: 'Close Tab', chord: 'Mod+W' }],
        }),
        provideKeybindingCatalogue({
          view: 'Code Editor',
          bindings: [
            { id: 'code.save', description: 'Save', chord: 'Mod+S' },
            { id: 'code.print', description: 'Print', chord: 'Mod+P' },
          ],
        }),
      ],
    });
    menu = TestBed.inject(AppMenu);
  });

  afterEach(() => {
    // Overrides persist through the Settings store into localStorage, which outlives each test.
    window.localStorage.removeItem('settings');
  });

  /**
   * Builds a key press with the Ctrl-based `Mod` used off macOS, where the tests run.
   * @param key The event key.
   * @returns Returns the keyboard event.
   */
  function modEvent(key: string): KeyboardEvent {
    return new KeyboardEvent('keydown', { key, ctrlKey: true });
  }

  it('sections_whenIdsMatch_foldsTheContributionIntoTheExistingSection', () => {
    menu.contribute(
      'core',
      [{ id: 'file', label: 'File', items: [{ id: 'core.open', label: 'Open' }] }],
      CORE_PRIORITY,
    );
    menu.contribute(
      'feature',
      [{ id: 'file', label: 'File', items: [{ id: 'feature.save', label: 'Save' }] }],
      FEATURE_PRIORITY,
    );

    expect(menu.sections().length).toBe(1);
    expect(labelsOf('file')).toEqual(['Open', 'Save']);
  });

  it('sections_whenAFeatureClaimsTheSameChord_replacesTheCoreEntry', () => {
    // The core carries Undo as the native role, which suits a plain text box; a code tab needs its own
    // model-level undo, and claiming the chord must take it rather than leave both entries live.
    menu.contribute(
      'core',
      [
        {
          id: 'edit',
          label: 'Edit',
          items: [
            { id: 'core.edit.undo', label: 'Undo', accelerator: 'CmdOrCtrl+Z', role: 'undo' },
            { id: 'core.edit.paste', label: 'Paste', accelerator: 'CmdOrCtrl+V', role: 'paste' },
          ],
        },
      ],
      CORE_PRIORITY,
    );
    menu.contribute(
      'feature',
      [
        {
          id: 'edit',
          label: 'Edit',
          items: [{ id: 'code.undo', label: 'Undo', accelerator: 'CmdOrCtrl+Z' }],
        },
      ],
      FEATURE_PRIORITY,
    );

    // Paste is untouched, so it still reaches whatever holds focus; Undo is the feature's alone.
    expect(labelsOf('edit')).toEqual(['Paste', 'Undo']);
    expect(itemsOf('edit')[1].id).toBe('code.undo');
  });

  it('sections_whenNoFeatureClaimsTheChord_keepsTheCoreRole', () => {
    menu.contribute(
      'core',
      [
        {
          id: 'edit',
          label: 'Edit',
          items: [
            { id: 'core.edit.paste', label: 'Paste', accelerator: 'CmdOrCtrl+V', role: 'paste' },
          ],
        },
      ],
      CORE_PRIORITY,
    );
    menu.contribute(
      'feature',
      [{ id: 'edit', label: 'Edit', items: [{ id: 'code.find', label: 'Find' }] }],
      FEATURE_PRIORITY,
    );

    expect(itemsOf('edit')[0].role).toBe('paste');
  });

  it('sections_whenAChordIsClaimedInASubmenu_leavesTheTopLevelEntryAlone', () => {
    menu.contribute(
      'core',
      [
        {
          id: 'edit',
          label: 'Edit',
          items: [{ id: 'core.edit.paste', label: 'Paste', accelerator: 'CmdOrCtrl+V' }],
        },
      ],
      CORE_PRIORITY,
    );
    menu.contribute(
      'feature',
      [
        {
          id: 'edit',
          label: 'Edit',
          items: [
            {
              id: 'feature.more',
              label: 'More',
              items: [{ id: 'feature.buried', label: 'Buried', accelerator: 'CmdOrCtrl+V' }],
            },
          ],
        },
      ],
      FEATURE_PRIORITY,
    );

    expect(labelsOf('edit')).toEqual(['Paste', 'More']);
  });

  it('sections_whenASectionEndsWithASeparator_trimsIt', () => {
    // The core ends a section with a separator to leave room for a feature; nothing follows here.
    menu.contribute(
      'core',
      [
        {
          id: 'edit',
          label: 'Edit',
          items: [{ id: 'core.edit.cut', label: 'Cut' }, MENU_SEPARATOR],
        },
      ],
      CORE_PRIORITY,
    );

    expect(labelsOf('edit')).toEqual(['Cut']);
  });

  it('sections_whenContributionsMeetAtSeparators_collapsesTheRun', () => {
    menu.contribute(
      'core',
      [{ id: 'file', label: 'File', items: [{ id: 'core.open', label: 'Open' }, MENU_SEPARATOR] }],
      CORE_PRIORITY,
    );
    menu.contribute(
      'feature',
      [
        {
          id: 'file',
          label: 'File',
          items: [MENU_SEPARATOR, { id: 'feature.save', label: 'Save' }],
        },
      ],
      FEATURE_PRIORITY,
    );

    expect(labelsOf('file')).toEqual(['Open', '---', 'Save']);
  });

  it('sections_whenAClaimStrandsASeparator_dropsIt', () => {
    // Removing the entries a separator divided must not leave the rule behind.
    menu.contribute(
      'core',
      [
        {
          id: 'edit',
          label: 'Edit',
          items: [
            { id: 'core.edit.undo', label: 'Undo', accelerator: 'CmdOrCtrl+Z' },
            MENU_SEPARATOR,
            { id: 'core.edit.cut', label: 'Cut', accelerator: 'CmdOrCtrl+X' },
          ],
        },
      ],
      CORE_PRIORITY,
    );
    menu.contribute(
      'feature',
      [
        {
          id: 'edit',
          label: 'Edit',
          items: [
            { id: 'f.undo', label: 'Undo', accelerator: 'CmdOrCtrl+Z' },
            { id: 'f.cut', label: 'Cut', accelerator: 'CmdOrCtrl+X' },
          ],
        },
      ],
      FEATURE_PRIORITY,
    );

    expect(labelsOf('edit')).toEqual(['Undo', 'Cut']);
  });

  it('dispatch_whenTheCommandHasAHandler_runsIt', () => {
    let ran: number = 0;
    menu.contribute(
      'core',
      [
        {
          id: 'file',
          label: 'File',
          items: [{ id: 'core.open', label: 'Open', run: (): void => void (ran += 1) }],
        },
      ],
      CORE_PRIORITY,
    );
    TestBed.tick();

    menu.dispatch('core.open');

    expect(ran).toBe(1);
  });

  it('clearOwner_whenTheOwnerLeaves_dropsItsSections', () => {
    menu.contribute(
      'feature',
      [{ id: 'code', label: 'Code', items: [{ id: 'code.run', label: 'Run' }] }],
      FEATURE_PRIORITY,
    );
    expect(menu.sections().length).toBe(1);

    menu.clearOwner('feature');

    expect(menu.sections().length).toBe(0);
  });

  it('sections_whenAnEntryNamesACataloguedCommand_showsItsEffectiveChord', () => {
    menu.contribute(
      'feature',
      [
        {
          id: 'file',
          label: 'File',
          items: [{ id: 'code.save', label: 'Save', binding: 'code.save' }],
        },
      ],
      FEATURE_PRIORITY,
    );
    expect(itemsOf('file')[0].accelerator).toBe('CmdOrCtrl+S');

    TestBed.inject(Keybindings).setOverride('code.save', 'Mod+Alt+S');

    expect(itemsOf('file')[0].accelerator).toBe('CmdOrCtrl+Alt+S');
  });

  it('sections_whenAnOverrideMovesOntoAnotherEntrysChord_keepsBothRowsAndOneShortcut', () => {
    // Moving Print onto ⌘W must not take Close Tab out of the menu, nor leave two items bound to it.
    menu.contribute(
      'core',
      [
        {
          id: 'file',
          label: 'File',
          items: [{ id: 'core.file.closeTab', label: 'Close Tab', binding: 'app.closeTab' }],
        },
      ],
      CORE_PRIORITY,
    );
    menu.contribute(
      'feature',
      [
        {
          id: 'file',
          label: 'File',
          items: [{ id: 'code.print', label: 'Print', binding: 'code.print' }],
        },
      ],
      FEATURE_PRIORITY,
    );

    TestBed.inject(Keybindings).setOverride('code.print', 'Mod+W');

    expect(labelsOf('file')).toEqual(['Close Tab', 'Print']);
    expect(itemsOf('file')[0].accelerator).toBeUndefined();
    expect(itemsOf('file')[1].accelerator).toBe('CmdOrCtrl+W');
  });

  it('dispatchChord_runsTheEnabledEntryShowingTheChord', () => {
    let closed: number = 0;
    let printed: number = 0;
    menu.contribute(
      'core',
      [
        {
          id: 'file',
          label: 'File',
          items: [
            {
              id: 'core.file.closeTab',
              label: 'Close Tab',
              binding: 'app.closeTab',
              run: (): void => void (closed += 1),
            },
            {
              id: 'code.print',
              label: 'Print',
              binding: 'code.print',
              enabled: false,
              run: (): void => void (printed += 1),
            },
          ],
        },
      ],
      CORE_PRIORITY,
    );
    TestBed.tick();

    expect(menu.dispatchChord(modEvent('w'))).toBe(true);
    // A disabled command leaves its chord to the platform, and an unbound chord runs nothing.
    expect(menu.dispatchChord(modEvent('p'))).toBe(false);
    expect(menu.dispatchChord(modEvent('q'))).toBe(false);
    expect(closed).toBe(1);
    expect(printed).toBe(0);
  });

  it('runsChord_answersAsDispatchChordWould_withoutRunningAnything (#1726)', () => {
    let ran: number = 0;
    menu.contribute(
      'core',
      [
        {
          id: 'file',
          label: 'File',
          items: [
            {
              id: 'core.file.closeTab',
              label: 'Close Tab',
              binding: 'app.closeTab',
              run: (): void => void (ran += 1),
            },
            {
              id: 'code.print',
              label: 'Print',
              binding: 'code.print',
              servedInEditor: true,
              run: (): void => void (ran += 1),
            },
          ],
        },
      ],
      CORE_PRIORITY,
    );
    TestBed.tick();

    expect(menu.runsChord(modEvent('w'))).toBe(true);
    // An entry the editor serves, and a chord nothing holds, are not the window's to run.
    expect(menu.runsChord(modEvent('p'))).toBe(false);
    expect(menu.runsChord(modEvent('q'))).toBe(false);
    const release: () => void = menu.suspendShortcuts();
    expect(menu.runsChord(modEvent('w'))).toBe(false);
    release();
    expect(ran).toBe(0);
  });

  it('dispatchChord_anEntryTheEditorServes_isShownButNeverRunFromTheKeyboard (#1036)', () => {
    // Format Document is Ctrl+Shift+I on Linux; typed in a terminal docked in the code tab it must
    // reach the terminal, not format the document.
    let ran: number = 0;
    menu.contribute(
      'feature',
      [
        {
          id: 'file',
          label: 'File',
          items: [
            {
              id: 'code.print',
              label: 'Print',
              binding: 'code.print',
              servedInEditor: true,
              run: (): void => void (ran += 1),
            },
          ],
        },
      ],
      FEATURE_PRIORITY,
    );
    TestBed.tick();

    expect(itemsOf('file')[0].accelerator).toBe('CmdOrCtrl+P');
    expect(menu.dispatchChord(modEvent('p'))).toBe(false);
    expect(ran).toBe(0);
  });

  it('dispatchChord_whenAnEditorAlreadyActedOnThePress_runsNothing (#1036)', () => {
    // ProseMirror bolds on Ctrl+B and prevents the default without stopping the event; the menu's
    // Bold on the same chord would undo it.
    let closed: number = 0;
    menu.contribute(
      'core',
      [
        {
          id: 'file',
          label: 'File',
          items: [
            {
              id: 'core.file.closeTab',
              label: 'Close Tab',
              binding: 'app.closeTab',
              run: (): void => void (closed += 1),
            },
          ],
        },
      ],
      CORE_PRIORITY,
    );
    TestBed.tick();
    const handled: KeyboardEvent = new KeyboardEvent('keydown', {
      key: 'w',
      ctrlKey: true,
      cancelable: true,
    });
    handled.preventDefault();

    expect(menu.dispatchChord(handled)).toBe(false);
    expect(closed).toBe(0);
  });
});

describe('AppMenu over the bridge', () => {
  let sent: unknown[][];

  beforeEach(() => {
    sent = [];
    const bridge: unknown = {
      send: (...message: unknown[]): void => void sent.push(message),
      on: (): (() => void) => (): void => undefined,
    };
    Object.defineProperty(window, 'bridge', { value: bridge, configurable: true });
  });

  afterEach(() => {
    Reflect.deleteProperty(window, 'bridge');
  });

  it('setMenu_carriesTheApplicationMenuGroupToTheMainProcess', () => {
    // The main process moves About and Settings into macOS's application menu by this field (#1406),
    // so it has to survive the handlers being stripped.
    const menu: AppMenu = TestBed.inject(AppMenu);
    menu.contribute(
      'core',
      [
        {
          id: 'help',
          label: 'Help',
          items: [
            { id: 'about', label: 'About', applicationMenu: 'about', run: (): void => undefined },
          ],
        },
      ],
      CORE_PRIORITY,
    );
    TestBed.tick();

    const sections: readonly AppMenuSection[] = sent.at(-1)?.[1] as readonly AppMenuSection[];
    expect(sections[0]?.items[0]).toEqual({
      id: 'about',
      label: 'About',
      applicationMenu: 'about',
    });
  });
});

describe('AppMenu editing roles (#1606)', () => {
  let sent: unknown[][];
  let menu: AppMenu;

  beforeEach(() => {
    sent = [];
    const bridge: unknown = {
      send: (...message: unknown[]): void => void sent.push(message),
      on: (): (() => void) => (): void => undefined,
    };
    Object.defineProperty(window, 'bridge', { value: bridge, configurable: true });
    menu = TestBed.inject(AppMenu);
    menu.contribute(
      'core',
      [
        {
          id: 'edit',
          label: 'Edit',
          items: [
            { id: 'core.edit.undo', label: 'Undo', accelerator: 'CmdOrCtrl+Z', role: 'undo' },
            { id: 'core.edit.paste', label: 'Paste', accelerator: 'CmdOrCtrl+V', role: 'paste' },
          ],
        },
      ],
      CORE_PRIORITY,
    );
    TestBed.tick();
  });

  afterEach(() => {
    Reflect.deleteProperty(window, 'bridge');
  });

  /**
   * Lists the roles asked of the main process.
   * @returns Returns the roles.
   */
  function rolesRun(): unknown[] {
    return sent
      .filter((message: unknown[]): boolean => message[0] === MenuChannel.RunRole)
      .map((message: unknown[]): unknown => message[1]);
  }

  it('undo_takenByTheFocusedElement_runsNoRole', () => {
    const field: HTMLElement = document.body.appendChild(document.createElement('textarea'));
    field.focus();
    field.addEventListener(EDITING_ROLE_EVENT, (event: Event): void => event.preventDefault());

    menu.dispatch('core.edit.undo');

    expect(rolesRun()).toEqual([]);
    field.remove();
  });

  it('undo_leftAlone_runsThePlatformsRole', () => {
    menu.dispatch('core.edit.undo');

    expect(rolesRun()).toEqual(['undo']);
  });

  it('paste_isNeverOffered_andRunsItsRole', () => {
    let offered: number = 0;
    const count: () => void = (): void => {
      offered += 1;
    };
    document.addEventListener(EDITING_ROLE_EVENT, count);

    menu.dispatch('core.edit.paste');

    document.removeEventListener(EDITING_ROLE_EVENT, count);
    expect(offered).toBe(0);
    expect(rolesRun()).toEqual(['paste']);
  });
});
