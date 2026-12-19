import { ComponentFixture, TestBed } from '@angular/core/testing';

import { Tab, TAB_TYPE_METADATA, TabType } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { TitleStripTabMenu } from './title-strip-tab-menu';

describe('TitleStripTabMenu', () => {
  let component: TitleStripTabMenu;
  let fixture: ComponentFixture<TitleStripTabMenu>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TitleStripTabMenu],
    }).compileComponents();

    fixture = TestBed.createComponent(TitleStripTabMenu);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => {
    localStorage.clear();
  });

  /**
   * Reads the menu's groups from the component: its rows live in a template the CDK only instantiates
   * once the menu is open, so the DOM shows nothing until then.
   * @returns Returns the groups the menu would render.
   */
  function groups(): readonly { readonly label: string; readonly tabs: readonly Tab[] }[] {
    return (
      component as unknown as {
        groups: () => readonly { readonly label: string; readonly tabs: readonly Tab[] }[];
      }
    ).groups();
  }

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('groups_listEveryTabType_soNoOpenTabIsUnreachable', () => {
    // The menu is how a tab is reached once the strip overflows, so a type with no heading here is a
    // tab that cannot be got back to. Every type is opened and expected to land in some group.
    const tabs: Tabs = TestBed.inject(Tabs);
    const types: readonly TabType[] = Object.keys(TAB_TYPE_METADATA) as readonly TabType[];
    for (const type of types) {
      tabs.open(type);
    }
    fixture.detectChanges();

    const listed: number = groups().reduce(
      (total: number, group: { readonly tabs: readonly Tab[] }): number =>
        total + group.tabs.length,
      0,
    );
    expect(listed).toBe(types.length);
  });

  it('groups_listOnlyItsOwnWindowsTabs (#1587)', () => {
    const tabs: Tabs = TestBed.inject(Tabs);
    tabs.open('code');
    tabs.open('terminal', undefined, { windowId: 'w2' });
    fixture.detectChanges();

    const listed: readonly string[] = groups().flatMap(
      (group: { readonly tabs: readonly Tab[] }): string[] =>
        group.tabs.map((tab: Tab): string => tab.type),
    );
    expect(listed).toEqual(['code']);
  });

  it('groups_gatherTheSingletonToolViewsUnderOneToolsHeading', () => {
    const tabs: Tabs = TestBed.inject(Tabs);
    const tools: readonly TabType[] = [
      'containers',
      'model-manager',
      'system-monitor',
      'mission-control',
      'settings',
    ];
    for (const type of tools) {
      tabs.open(type);
    }
    tabs.open('terminal');
    fixture.detectChanges();

    // One heading over five rows, rather than five headings over one row each.
    const labels: string[] = groups().map(
      (group: { readonly label: string }): string => group.label,
    );
    expect(labels).toEqual(['Terminals', 'Tools']);
    expect(
      groups().find((group: { readonly label: string }): boolean => group.label === 'Tools')?.tabs,
    ).toHaveLength(tools.length);
  });

  it('toggle_hidesATabFromTheStrip_andShowsItAgain_leavingTheMenuOpen', async () => {
    const tabs: Tabs = TestBed.inject(Tabs);
    const code: Tab = tabs.open('code');
    tabs.open('terminal');
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.title-strip-tab-menu__trigger')
      ?.click();
    await fixture.whenStable();

    /**
     * Finds the open menu's show/hide button for the tab.
     * @returns Returns the button, or null when the menu is not open.
     */
    function toggle(): HTMLButtonElement | null {
      return document.querySelector<HTMLButtonElement>(
        `[data-testid="tab-menu-toggle-${code.id}"]`,
      );
    }

    expect(toggle()?.getAttribute('aria-pressed')).toBe('false');
    toggle()?.click();
    await fixture.whenStable();
    expect(tabs.get(code.id)?.hidden).toBe(true);
    expect(toggle()?.getAttribute('aria-pressed')).toBe('true');

    toggle()?.click();
    await fixture.whenStable();
    expect(tabs.get(code.id)?.hidden).toBe(false);
  });

  it('toggle_isDisabledOnTheLastTabTheStripKeeps', async () => {
    const tabs: Tabs = TestBed.inject(Tabs);
    const code: Tab = tabs.open('code');
    const terminal: Tab = tabs.open('terminal');
    tabs.setHidden(code.id, true);
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.title-strip-tab-menu__trigger')
      ?.click();
    await fixture.whenStable();

    const toggle: HTMLButtonElement | null = document.querySelector<HTMLButtonElement>(
      `[data-testid="tab-menu-toggle-${terminal.id}"]`,
    );
    expect(toggle?.disabled).toBe(true);
  });

  it('trigger_isAlwaysThePlainTabListChevron', () => {
    // The menu is a tab list and nothing else. It once doubled as the agent-requests inbox, turning
    // the chevron into an accent bell and nesting inline answer buttons under each tab; that
    // surfacing was removed, so the trigger has one appearance and one label.
    fixture.detectChanges();

    const trigger: HTMLElement | null = (fixture.nativeElement as HTMLElement).querySelector(
      '.title-strip-tab-menu__trigger',
    );
    expect(trigger?.getAttribute('aria-label')).toBe('Open tabs');
    expect(trigger?.classList).not.toContain('title-strip-tab-menu__trigger--alert');
  });
});
