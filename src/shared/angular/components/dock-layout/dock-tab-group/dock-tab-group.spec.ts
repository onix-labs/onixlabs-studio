import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, Signal, signal, TemplateRef, viewChild, WritableSignal } from '@angular/core';
import { Mock, MockInstance, vi } from 'vitest';
import { DOCK_BLUEPRINT } from '../../../services/dock-layout/dock-blueprint';
import { TEST_DOCK_BLUEPRINT } from '../../../services/dock-layout/dock-test-blueprint';
import { DockDrag } from '../../../services/dock-layout/dock-drag';
import { DockFloating } from '../../../services/dock-layout/dock-floating';
import { mkLane, mkStack, StackNode } from '../../../services/dock-layout/dock-node';
import { DockPanelAvailability } from '../../../services/dock-layout/dock-panel-availability';
import { DockPanelRegistry } from '../../../services/dock-layout/dock-panel-registry';
import { DockState } from '../../../services/dock-layout/dock-state';
import { DockGeometry } from '../../../services/dock-layout/dock-geometry';
import { Icon } from '@shared/angular/icons/icon';
import { DockPanelPlaceholder } from '../dock-panel-placeholder/dock-panel-placeholder';
import { findStackOfPanel } from '../../../services/dock-layout/dock-tree';
import { PopoutPanels } from '../../../services/dock-layout/popout-panels';
import { DockTabGroup } from './dock-tab-group';

/**
 * Holds a header a panel brings for its group's title bar.
 */
@Component({
  template: '<ng-template #header><span class="probe-header">Agent header</span></ng-template>',
})
class HeaderHost {
  public readonly header: Signal<TemplateRef<void>> =
    viewChild.required<TemplateRef<void>>('header');
}

describe('DockTabGroup', () => {
  let component: DockTabGroup;
  let fixture: ComponentFixture<DockTabGroup>;
  let floating: DockFloating;
  let drag: DockDrag;
  let availability: DockPanelAvailability;

  /**
   * Renders the group for the given stack, registering it with the state so mutations resolve.
   * @param stack The stack to render.
   */
  function render(stack: StackNode): void {
    fixture.componentRef.setInput('stack', stack);
    fixture.detectChanges();
  }

  /**
   * Opens the title bar's Undock menu and lists its entries.
   */
  function openUndock(): HTMLButtonElement[] {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    element.querySelector<HTMLButtonElement>('button[aria-label="Undock"]')?.click();
    fixture.detectChanges();
    const panels: HTMLElement[] = [...document.querySelectorAll<HTMLElement>('.app-menu-panel')];
    return [...(panels.at(-1)?.querySelectorAll<HTMLButtonElement>('.app-menu-panel__item') ?? [])];
  }

  /**
   * Chooses an entry of the title bar's Undock menu by its label.
   */
  function chooseUndock(label: string): void {
    openUndock()
      .find((item: HTMLButtonElement): boolean => item.textContent?.trim() === label)
      ?.click();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    // The test dock keeps its layout under a key; each test starts from the dock's own layout.
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [DockTabGroup],
      providers: [{ provide: DOCK_BLUEPRINT, useValue: TEST_DOCK_BLUEPRINT }],
    }).compileComponents();

    fixture = TestBed.createComponent(DockTabGroup);
    component = fixture.componentInstance;
    floating = TestBed.inject(DockFloating);
    drag = TestBed.inject(DockDrag);
    availability = TestBed.inject(DockPanelAvailability);
  });

  describe('a tab drop, in a group holding a panel that is not shown', () => {
    /**
     * Drops a tab.
     * @param panelId The panel whose tab it is.
     * @param previousIndex Where it was among the tabs shown.
     * @param currentIndex Where it is dropped among them.
     * @param elsewhere Whether it comes from another group.
     */
    function drop(
      panelId: string,
      previousIndex: number,
      currentIndex: number,
      elsewhere: boolean = false,
    ): void {
      const container: object = {};
      (component as unknown as { onDrop(event: unknown): void }).onDrop({
        item: { data: panelId },
        previousIndex,
        currentIndex,
        container,
        previousContainer: elsewhere ? {} : container,
      });
    }

    it('reorders_byTheTabsShown', () => {
      const dock: DockState = TestBed.inject(DockState);
      const group: StackNode = findStackOfPanel(dock.layout(), 'output')!;
      for (const id of group.panels.filter((other: string): boolean => other !== 'output')) {
        dock.removeFromLayout(id);
      }
      for (const id of ['problems', 'errors']) {
        dock.removeFromLayout(id);
        dock.tabInto(group.id, id);
      }
      availability.set({ problems: false });
      const held: () => readonly string[] = (): readonly string[] =>
        findStackOfPanel(dock.layout(), 'output')!.panels;
      expect(held()).toEqual(['output', 'problems', 'errors']);

      render(findStackOfPanel(dock.layout(), 'output')!);
      drop('output', 0, 1);
      expect(held()).toEqual(['problems', 'errors', 'output']);

      render(findStackOfPanel(dock.layout(), 'output')!);
      drop('output', 1, 0);
      expect(held()).toEqual(['problems', 'output', 'errors']);
    });

    it('takesATabFromElsewhere_whereItWasDropped', () => {
      const move: MockInstance<DockState['movePanel']> = vi
        .spyOn(TestBed.inject(DockState), 'movePanel')
        .mockReturnValue();
      availability.set({ problems: false });
      const group: StackNode = mkStack('tool', ['output', 'problems', 'errors']);
      render(group);

      drop('solution', 0, 1, true);
      drop('solution', 0, 2, true);

      expect(move.mock.calls).toEqual([
        ['solution', group.id, 2],
        ['solution', group.id, 3],
      ]);
    });
  });

  describe('tab fill during a splitter drag', () => {
    /**
     * Reaches the component's resize handling, which jsdom (no layout, no observer) cannot drive.
     * @returns Returns the handle.
     */
    function internals(): {
      naturalTabsExtent: number | null;
      onStripResized: (entries: readonly ResizeObserverEntry[]) => void;
    } {
      return component as unknown as {
        naturalTabsExtent: number | null;
        onStripResized: (entries: readonly ResizeObserverEntry[]) => void;
      };
    }

    /**
     * Builds the entry a resize observer reports for a strip of a width.
     * @param width The strip's width.
     * @returns Returns the entries.
     */
    function resized(width: number): readonly ResizeObserverEntry[] {
      return [
        {
          borderBoxSize: [{ inlineSize: width, blockSize: 24 }],
          contentRect: { width } as DOMRectReadOnly,
        } as unknown as ResizeObserverEntry,
      ];
    }

    /**
     * Gets whether the group shows its tabs filling the strip.
     * @returns Returns true when filling.
     */
    function filling(): boolean {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).classList.contains('dock-tab-group--tabs-fill');
    }

    it('snapsMidDrag_fromTheReportedWidth_againstTheTabsRememberedReach', () => {
      // The perf deferral (#560) stopped measuring mid-drag, so the tab never snapped until release.
      render(mkStack('tool', ['output', 'errors']));
      const geometry: DockGeometry = TestBed.inject(DockGeometry);
      internals().naturalTabsExtent = 200;
      geometry.beginInteractiveResize();

      internals().onStripResized(resized(240));
      expect(filling()).toBe(false);
      internals().onStripResized(resized(214)); // within 16px of the tabs' end
      expect(filling()).toBe(true);
      internals().onStripResized(resized(260)); // and back out again
      expect(filling()).toBe(false);

      geometry.endInteractiveResize();
    });

    it('beforeAnyMeasurement_waitsForRelease_ratherThanGuessing', () => {
      render(mkStack('tool', ['output', 'errors']));
      const geometry: DockGeometry = TestBed.inject(DockGeometry);
      internals().naturalTabsExtent = null;
      const before: boolean = filling();
      geometry.beginInteractiveResize();

      internals().onStripResized(resized(10));
      internals().onStripResized(resized(5000));

      // Nothing remembered to compare against: the fill is left alone until the release measures it.
      expect(filling()).toBe(before);
      geometry.endInteractiveResize();
    });

    it('resizedToNothingMidDrag_keepsTheFill', () => {
      render(mkStack('tool', ['output', 'errors']));
      const geometry: DockGeometry = TestBed.inject(DockGeometry);
      internals().naturalTabsExtent = 200;
      geometry.beginInteractiveResize();

      internals().onStripResized(resized(240));
      internals().onStripResized(resized(0));

      expect(filling()).toBe(false);
      geometry.endInteractiveResize();
    });
  });

  describe('tab fill while the view is hidden', () => {
    /**
     * Lays the strip out at a width with its last tab ending at a position, as a real layout would.
     * @param stripWidth The strip's width; zero for a strip in a hidden view.
     * @param lastTabRight Where the last tab ends, measured from the strip's start.
     */
    function layOut(stripWidth: number, lastTabRight: number): void {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ): DOMRect {
        return (
          this.classList.contains('dock-tab')
            ? { left: 0, right: lastTabRight, width: lastTabRight }
            : { left: 0, right: stripWidth, width: stripWidth }
        ) as DOMRect;
      });
    }

    /**
     * Runs the group's fill measurement, as its resize observer does.
     */
    function measure(): void {
      (component as unknown as { measureTabsFill: () => void }).measureTabsFill();
    }

    /**
     * Gets whether the group shows its tabs filling the strip.
     * @returns Returns true when filling.
     */
    function filling(): boolean {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).classList.contains('dock-tab-group--tabs-fill');
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('measure_whenTheViewIsHidden_keepsTheContentSizedTabs', () => {
      // Switching workspace tabs hid this view with display: none, which measured as "the tabs reach
      // the end": the strip flipped to fill and painted stretched as the tab came back.
      render(mkStack('tool', ['output', 'errors']));
      layOut(600, 180);
      measure();
      expect(filling()).toBe(false);

      layOut(0, 0);
      measure();
      expect(filling()).toBe(false);
    });

    it('measure_whenTheViewIsHidden_keepsTheFilledTabs', () => {
      render(mkStack('tool', ['output', 'errors']));
      layOut(190, 180);
      measure();
      expect(filling()).toBe(true);

      layOut(0, 0);
      measure();
      expect(filling()).toBe(true);
    });
  });

  it('should create', () => {
    render(mkStack('tool', ['output']));
    expect(component).toBeTruthy();
  });

  it('render_whenToolRole_showsATitleBar', () => {
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.dock-tab-group__title')).not.toBeNull();
  });

  it('render_whenDocumentRole_omitsTheTitleBar', () => {
    render(mkStack('document', ['doc1']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.dock-tab-group__title')).toBeNull();
  });

  it('render_whenEmptyStack_rendersBlankWithNoContent', () => {
    render(mkStack('document', []));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.dock-tab-group__empty')).toBeNull();
    expect(element.querySelector('.dock-tab-group__tabstrip')).toBeNull();
    expect(element.querySelector('.dock-tab-group__body')).toBeNull();
  });

  it('render_passesOverAPanelWhoseBackingIsAbsent_withoutTouchingTheStack', () => {
    // A layout names what the user wants at best. What this workspace can actually show is a
    // rendering question, so the tab goes and the stack keeps naming it.
    const stack: StackNode = mkStack('tool', ['output', 'errors']);
    availability.set({ output: false });
    render(stack);

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const labels: readonly string[] = [...element.querySelectorAll('.dock-tab__label')].map(
      (label: Element): string => label.textContent?.trim() ?? '',
    );
    expect(labels).toEqual(['Error List']);
    expect(stack.panels).toEqual(['output', 'errors']);
  });

  it('render_whenTheActivePanelsBackingIsAbsent_fallsToTheFirstItCanShow', () => {
    availability.set({ output: false });
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.dock-tab-group__title-text')?.textContent).toContain(
      'Error List',
    );
    expect(element.querySelector('.dock-tab--active')?.textContent).toContain('Error List');
  });

  it('render_whenNoPanelCanBeShown_rendersNothing', () => {
    availability.set({ output: false, errors: false });
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.dock-tab-group__tabstrip')).toBeNull();
    expect(element.querySelector('.dock-tab-group__body')).toBeNull();
  });

  it('undockMenu_float_floatsTheActivePanel', () => {
    render(mkStack('tool', ['output', 'errors']));

    chooseUndock('Float');

    expect(floating.floats().some((window): boolean => window.panelId === 'output')).toBe(true);
  });

  it('titleBar_showsTheUndockMenu_thenAutoHide_thenClose (#1816)', () => {
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const labels: (string | null)[] = [
      ...element.querySelectorAll<HTMLButtonElement>('.dock-tab-group__title-buttons button'),
    ].map((button: HTMLButtonElement): string | null => button.getAttribute('aria-label'));
    expect(labels).toEqual(['Undock', 'Auto Hide', 'Close']);
  });

  it('undockMenu_listsFloat_andBothWindowActions (#1816)', () => {
    render(mkStack('tool', ['output', 'errors']));

    const labels: string[] = openUndock().map(
      (item: HTMLButtonElement): string => item.textContent?.trim() ?? '',
    );

    expect(labels).toEqual(['Float', 'Open Panel in New Window', 'Open Group in New Window']);
  });

  it('undockMenu_windowActions_areDisabled_whereTheViewCannotOpenWindows (#1816)', () => {
    render(mkStack('tool', ['output', 'errors']));

    const disabled: boolean[] = openUndock().map(
      (item: HTMLButtonElement): boolean =>
        item.getAttribute('aria-disabled') === 'true' || item.disabled,
    );

    expect(disabled).toEqual([false, true, true]);
  });

  it('undockMenu_windowActions_reachThePopOutSeam (#1816)', () => {
    const popouts: PopoutPanels = TestBed.inject(PopoutPanels);
    const panel: Mock = vi.fn();
    const group: Mock = vi.fn();
    popouts.register(panel);
    popouts.registerGroup(group);
    const stack: StackNode = mkStack('tool', ['output', 'errors']);
    render(stack);

    chooseUndock('Open Panel in New Window');
    chooseUndock('Open Group in New Window');

    expect(panel).toHaveBeenCalledWith('output');
    expect(group).toHaveBeenCalledWith(stack.id);
  });

  it('startDrag_whenTitleBarPressedAndDragged_startsACompassDragForTheActivePanel', () => {
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const title: HTMLElement | null = element.querySelector<HTMLElement>('.dock-tab-group__title');
    title?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 60 }));

    expect(drag.panel()?.id).toBe('output');

    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('titleBar_whenAnotherPanelStandsInForTheActiveOne_actsOnTheOneItShows', () => {
    availability.set({ output: false });
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const title: HTMLElement | null = element.querySelector<HTMLElement>('.dock-tab-group__title');
    title?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 60 }));
    expect(drag.panel()?.id).toBe('errors');
    document.dispatchEvent(new MouseEvent('mouseup'));

    chooseUndock('Float');
    expect(floating.floats().some((window): boolean => window.panelId === 'output')).toBe(false);
  });

  it('startGroupDrag_whenTabRailPressedAndDragged_startsACompassDragForTheWholeGroup', () => {
    // The group must be the one the layout holds: a group drag moves a stack of the live tree.
    const stack: StackNode = findStackOfPanel(TestBed.inject(DockState).layout(), 'output')!;
    render(stack);

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const rail: HTMLElement | null = element.querySelector<HTMLElement>(
      '.dock-tab-group__tabstrip',
    );
    rail?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 60 }));

    expect(drag.subject()).toEqual(
      expect.objectContaining({ kind: 'group', stackId: stack.id, count: stack.panels.length }),
    );

    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('startGroupDrag_whenTheStackIsNotInTheLayout_startsNothing', () => {
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const rail: HTMLElement | null = element.querySelector<HTMLElement>(
      '.dock-tab-group__tabstrip',
    );
    rail?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 60 }));

    expect(drag.active()).toBe(false);

    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('startGroupDrag_whenATabIsPressed_leavesTheTabsOwnDragToTheDropList', () => {
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const tab: HTMLElement | null = element.querySelector<HTMLElement>('.dock-tab');
    tab?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 60 }));

    expect(drag.active()).toBe(false);

    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('render_drawsNoToolStripOfItsOwn_forADocumentOrAToolPanel (#882)', () => {
    // The dock once drew a strip of placeholder buttons for any panel without one of its own. A panel
    // with tools now draws its own strip in its body; one without shows none, rather than inert
    // buttons.
    const registry: DockPanelRegistry = TestBed.inject(DockPanelRegistry);
    registry.register({
      id: 'plain-doc',
      title: 'File',
      icon: Icon.CODE,
      role: 'document',
      component: DockPanelPlaceholder,
    });
    registry.register({
      id: 'plain-tool',
      title: 'Tool',
      icon: Icon.CODE,
      role: 'tool',
      component: DockPanelPlaceholder,
    });

    for (const stack of [mkStack('document', ['plain-doc']), mkStack('tool', ['plain-tool'])]) {
      render(stack);
      const element: HTMLElement = fixture.nativeElement as HTMLElement;
      expect(element.querySelector('[class*="tool-strip"]')).toBeNull();
    }
  });

  it('closeAll_whenCloseAllClicked_closesEveryDocumentInTheWellInTabOrder', () => {
    const registry: DockPanelRegistry = TestBed.inject(DockPanelRegistry);
    for (const id of ['doc-a', 'doc-b']) {
      registry.register({
        id,
        title: id,
        icon: Icon.CODE,
        role: 'document',
        component: DockPanelPlaceholder,
      });
    }
    const closeAll: MockInstance = vi
      .spyOn(TestBed.inject(DockState), 'requestCloseAll')
      .mockResolvedValue();
    render(mkStack('document', ['doc-a', 'doc-b']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    element.querySelector<HTMLButtonElement>('button[aria-label="Close All"]')?.click();

    expect(closeAll).toHaveBeenCalledWith(['doc-a', 'doc-b']);
  });

  it('close_whenADocumentListRowsCloseClicked_closesThatDocument', () => {
    const registry: DockPanelRegistry = TestBed.inject(DockPanelRegistry);
    for (const id of ['doc-a', 'doc-b']) {
      registry.register({
        id,
        title: id,
        icon: Icon.CODE,
        role: 'document',
        component: DockPanelPlaceholder,
      });
    }
    const close: MockInstance = vi
      .spyOn(TestBed.inject(DockState), 'requestClose')
      .mockResolvedValue(true);
    render(mkStack('document', ['doc-a', 'doc-b']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    element.querySelector<HTMLButtonElement>('button[aria-label="Documents"]')?.click();
    fixture.detectChanges();
    document.querySelector<HTMLButtonElement>('button[aria-label="Close doc-b"]')?.click();

    expect(close).toHaveBeenCalledWith('doc-b');
  });

  it('aPreviewedDocumentsTab_isMarked_untilItIsKept_andADoubleClickKeepsIt', () => {
    const previewed: WritableSignal<boolean> = signal<boolean>(true);
    const registry: DockPanelRegistry = TestBed.inject(DockPanelRegistry);
    registry.register({
      id: 'doc-preview',
      title: 'preview.ts',
      icon: Icon.CODE,
      role: 'document',
      component: DockPanelPlaceholder,
      preview: previewed,
      keep: (): void => previewed.set(false),
    });
    registry.register({
      id: 'doc-kept',
      title: 'kept.ts',
      icon: Icon.CODE,
      role: 'document',
      component: DockPanelPlaceholder,
    });
    render(mkStack('document', ['doc-preview', 'doc-kept']));
    const tabs: HTMLElement[] = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.dock-tab'),
    );
    expect(
      tabs.map((tab: HTMLElement): boolean => tab.classList.contains('dock-tab--preview')),
    ).toEqual([true, false]);

    // A document that is never a preview takes a double click as nothing at all.
    tabs[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    tabs[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    fixture.detectChanges();

    expect(previewed()).toBe(false);
    expect(tabs[0].classList.contains('dock-tab--preview')).toBe(false);
  });

  describe('a document tab’s context menu', () => {
    let state: DockState;

    beforeEach(() => {
      const registry: DockPanelRegistry = TestBed.inject(DockPanelRegistry);
      for (const id of ['doc-a', 'doc-b', 'doc-c']) {
        registry.register({
          id,
          title: id,
          icon: Icon.CODE,
          role: 'document',
          component: DockPanelPlaceholder,
        });
      }
      state = TestBed.inject(DockState);
    });

    afterEach(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });

    /**
     * Right-clicks a tab and returns the menu's rows.
     * @param label The tab's label.
     * @returns Returns the rows' buttons.
     */
    function openMenuOn(label: string): HTMLElement[] {
      const tab: HTMLElement | undefined = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.dock-tab'),
      ).find((element: HTMLElement): boolean => element.textContent.includes(label));
      tab?.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
      fixture.detectChanges();
      return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    }

    /**
     * Chooses a row of the open menu by its label.
     * @param rows The menu's rows.
     * @param label The row's label.
     */
    function choose(rows: HTMLElement[], label: string): void {
      rows.find((row: HTMLElement): boolean => row.textContent.trim() === label)?.click();
    }

    it('offersTheCloseAndSplitCommands_inOrder', () => {
      render(mkStack('document', ['doc-a', 'doc-b']));

      const labels: string[] = openMenuOn('doc-a').map((row: HTMLElement): string =>
        row.textContent.trim(),
      );

      expect(labels).toEqual([
        'Close',
        'Close All',
        'Close All But This',
        'Split to Top',
        'Split to Bottom',
        'Split to Left',
        'Split to Right',
      ]);
    });

    it('closeAllButThis_closesTheOtherTabs_inTabOrder', () => {
      const closeAll: MockInstance = vi.spyOn(state, 'requestCloseAll').mockResolvedValue();
      render(mkStack('document', ['doc-a', 'doc-b', 'doc-c']));

      choose(openMenuOn('doc-b'), 'Close All But This');

      expect(closeAll).toHaveBeenCalledWith(['doc-a', 'doc-c']);
    });

    it('close_closesTheTabItWasOpenedOn_notTheActiveOne', () => {
      const close: MockInstance = vi.spyOn(state, 'requestClose').mockResolvedValue(true);
      render(mkStack('document', ['doc-a', 'doc-b']));

      choose(openMenuOn('doc-b'), 'Close');

      expect(close).toHaveBeenCalledWith('doc-b');
    });

    it('splitToRight_splitsThatTabOutToTheRight', () => {
      const split: MockInstance = vi.spyOn(state, 'splitPanelOut').mockReturnValue(undefined);
      render(mkStack('document', ['doc-a', 'doc-b']));

      choose(openMenuOn('doc-b'), 'Split to Right');

      expect(split).toHaveBeenCalledWith('doc-b', 'right');
    });

    it('aWellsOnlyTab_cannotBeSplitOut_orHaveOthersClosed', () => {
      render(mkStack('document', ['doc-a']));

      const disabled: string[] = openMenuOn('doc-a')
        .filter((row: HTMLElement): boolean => row.getAttribute('aria-disabled') === 'true')
        .map((row: HTMLElement): string => row.textContent.trim());

      expect(disabled).toEqual([
        'Close All But This',
        'Split to Top',
        'Split to Bottom',
        'Split to Left',
        'Split to Right',
      ]);
    });
  });

  it('render_whenToolRole_omitsTheCloseAllButton', () => {
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('button[aria-label="Close All"]')).toBeNull();
  });

  it('render_whenStackHasAnActivePanel_marksTheActiveTab', () => {
    render(mkStack('tool', ['output', 'errors']));

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const tabs: NodeListOf<HTMLElement> = element.querySelectorAll<HTMLElement>('.dock-tab');
    expect(tabs.length).toBe(2);
    expect(tabs[0].classList.contains('dock-tab--active')).toBe(true);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  });
  describe('a locked group (#1689)', () => {
    it('render_showsNoneOfTheDocksButtons', () => {
      render(mkLane({ panels: ['output', 'errors'] }));

      const element: HTMLElement = fixture.nativeElement as HTMLElement;
      for (const label of ['Undock', 'Auto Hide', 'Close']) {
        expect(element.querySelector(`button[aria-label="${label}"]`)).toBeNull();
      }
      expect(element.querySelectorAll('.dock-tab').length).toBe(2);
    });

    it('startDrag_whenTitleBarPressedAndDragged_startsNoDrag', () => {
      render(mkLane({ panels: ['output'] }));

      const element: HTMLElement = fixture.nativeElement as HTMLElement;
      element
        .querySelector<HTMLElement>('.dock-tab-group__title')
        ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 60 }));

      expect(drag.panel()).toBeNull();
      document.dispatchEvent(new MouseEvent('mouseup'));
    });
  });

  it('render_whenThePanelBringsAHeader_showsItInPlaceOfTheTitle', () => {
    render(mkStack('tool', ['output']));
    const host: ComponentFixture<HeaderHost> = TestBed.createComponent(HeaderHost);
    host.detectChanges();
    const registry: DockPanelRegistry = TestBed.inject(DockPanelRegistry);
    registry.register({ ...registry.get('output')!, header: host.componentInstance.header() });
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.dock-tab-group__title .probe-header')?.textContent).toBe(
      'Agent header',
    );
    expect(element.querySelector('.dock-tab-group__title-text')).toBeNull();
  });
});
