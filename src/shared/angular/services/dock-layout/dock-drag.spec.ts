import { TestBed } from '@angular/core/testing';
import { DOCK_BLUEPRINT } from './dock-blueprint';
import { TEST_DOCK_BLUEPRINT } from './dock-test-blueprint';
import { DockDrag } from './dock-drag';
import { DockNode, StackNode } from './dock-node';
import { DockPanel } from './dock-panel';
import { DockPanelAvailability } from './dock-panel-availability';
import { DockPanelRegistry } from './dock-panel-registry';
import { DockState } from './dock-state';
import { findStackOfPanel, firstStackOfRole } from './dock-tree';

describe('DockDrag', () => {
  let drag: DockDrag;
  let state: DockState;

  /**
   * Resolves the stack holding a panel in the seeded layout.
   * @param panelId The identifier of a panel in the layout.
   * @returns Returns the stack holding it.
   */
  function stackOf(panelId: string): StackNode {
    const layout: DockNode = state.layout();
    const stack: StackNode | null = findStackOfPanel(layout, panelId);
    expect(stack).not.toBeNull();
    return stack!;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [{ provide: DOCK_BLUEPRINT, useValue: TEST_DOCK_BLUEPRINT }],
    });
    drag = TestBed.inject(DockDrag);
    state = TestBed.inject(DockState);
  });

  it('active_whenIdle_isFalse', () => {
    expect(drag.active()).toBe(false);
    expect(drag.panel()).toBeNull();
  });

  it('begin_whenPressMovesPastTheThreshold_activatesTheDragAndEnablesEdgeGuides', () => {
    drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
    // A press alone arms but does not activate the drag.
    expect(drag.active()).toBe(false);

    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));

    expect(drag.active()).toBe(true);
    expect(drag.panel()?.id).toBe('output');
    expect(drag.showEdges()).toBe(true);
    expect(drag.ghost()).not.toBeNull();

    document.dispatchEvent(new MouseEvent('mouseup'));
    expect(drag.active()).toBe(false);
  });

  it('begin_whenPressDoesNotMove_neverActivates', () => {
    drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));

    document.dispatchEvent(new MouseEvent('mouseup'));

    expect(drag.active()).toBe(false);
  });

  it('begin_whenStartingADocumentPanel_disablesEdgeGuides', () => {
    drag.begin('doc1', new MouseEvent('mousedown', { clientX: 50, clientY: 50 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 90, clientY: 90 }));

    expect(drag.showEdges()).toBe(false);

    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('begin_whenAlreadyDragging_isIgnored', () => {
    drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));
    const panel: DockPanel | null = drag.panel();

    drag.begin('solution', new MouseEvent('mousedown'));

    expect(drag.panel()).toBe(panel);
    expect(drag.panel()?.id).toBe('output');
    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('begin_whenPanelUnknown_doesNotActivate', () => {
    drag.begin('absent', new MouseEvent('mousedown'));

    expect(drag.active()).toBe(false);
  });

  it('beginGroup_whenPressMovesPastTheThreshold_dragsTheWholeGroup', () => {
    const stack: StackNode = stackOf('output');

    drag.beginGroup(stack.id, new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));

    expect(drag.active()).toBe(true);
    expect(drag.subject()).toEqual({
      kind: 'group',
      stackId: stack.id,
      role: 'tool',
      panel: expect.objectContaining({ id: 'output' }) as DockPanel,
      count: 3,
    });
    // The ghost is labelled by the active tab, with the tabs riding along counted after it.
    expect(drag.title()).toBe('Output +2');
    expect(drag.showEdges()).toBe(true);

    document.dispatchEvent(new MouseEvent('mouseup'));
    expect(drag.active()).toBe(false);
  });

  it('beginGroup_whenSomePanelsCannotBeShown_namesAndCountsOnlyTheRest', () => {
    TestBed.inject(DockPanelAvailability).set({ output: false });

    drag.beginGroup(
      stackOf('output').id,
      new MouseEvent('mousedown', { clientX: 100, clientY: 100 }),
    );
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));

    expect(drag.panel()?.id).not.toBe('output');
    expect(drag.title()).toMatch(/ \+1$/);

    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('beginGroup_whenTheGroupIsEmpty_neverActivates', () => {
    const well: StackNode | null = firstStackOfRole(state.layout(), 'document');

    drag.beginGroup(well?.id ?? '', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));

    expect(well?.panels).toEqual([]);
    expect(drag.active()).toBe(false);

    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('beginGroup_whenTheStackIsUnknown_neverActivates', () => {
    drag.beginGroup('absent', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));

    expect(drag.active()).toBe(false);

    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('beginGroup_whenReleasedOverNoTarget_leavesTheGroupWhereItIs', () => {
    const stack: StackNode = stackOf('output');
    const before: DockNode = state.layout();
    let offered: number = 0;
    drag.registerExternalDrop((): boolean => {
      offered++;
      return true;
    });

    drag.beginGroup(stack.id, new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));
    document.dispatchEvent(new MouseEvent('mouseup', { screenX: 2000, screenY: 300 }));

    // A whole group has nowhere to float or tear out to, so a void drop is simply not a move.
    expect(offered).toBe(0);
    expect(state.layout()).toBe(before);
    expect(drag.active()).toBe(false);
  });

  it('registerExternalDrop_whenReleaseHitsNoDockTarget_offersTheDropWithTheReleaseEvent', () => {
    const taken: { id: string; screenX: number }[] = [];
    drag.registerExternalDrop((panel: DockPanel, event: MouseEvent): boolean => {
      taken.push({ id: panel.id, screenX: event.screenX });
      return true;
    });
    drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));

    document.dispatchEvent(new MouseEvent('mouseup', { screenX: 2000, screenY: 300 }));

    expect(taken).toEqual([{ id: 'output', screenX: 2000 }]);
    expect(drag.active()).toBe(false);
  });

  it('registerExternalDrop_whenThePressNeverBecameADrag_isNotConsulted', () => {
    let offered: number = 0;
    drag.registerExternalDrop((): boolean => {
      offered++;
      return true;
    });
    drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));

    document.dispatchEvent(new MouseEvent('mouseup'));

    expect(offered).toBe(0);
  });

  it('registerExternalDrop_disposer_removesTheHandlerUnlessReplaced', () => {
    let offered: number = 0;
    const dispose: () => void = drag.registerExternalDrop((): boolean => {
      offered++;
      return true;
    });
    dispose();
    drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));
    document.dispatchEvent(new MouseEvent('mouseup'));

    expect(offered).toBe(0);
  });

  describe('across windows (#1817)', () => {
    /**
     * Waits for the next frame, by when a drag has processed the moves held back since the last one.
     */
    function frame(): Promise<void> {
      return new Promise<void>((resolve: () => void): void => {
        requestAnimationFrame((): void => resolve());
      });
    }

    it('aToolPanelDraggedOutsideTheWindow_isReportedWithItsScreenPoint_andWhenItComesBack', async () => {
      const heard: [string | null, number, number][] = [];
      drag.registerExternalHover((panel: DockPanel | null, x: number, y: number): void => {
        heard.push([panel?.id ?? null, x, y]);
      });
      drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));
      await frame();

      document.dispatchEvent(
        new MouseEvent('mousemove', { clientX: -40, clientY: 140, screenX: 900, screenY: 300 }),
      );
      await frame();
      expect(heard).toEqual([['output', 900, 300]]);
      expect(drag.compass()).toBeNull();
      expect(drag.preview()).toBeNull();

      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));
      await frame();
      expect(heard.at(-1)).toEqual([null, 0, 0]);

      document.dispatchEvent(new MouseEvent('mouseup'));
    });

    it('aReleaseOutsideTheWindow_endsTheReport_afterTheDropIsOffered', () => {
      const order: string[] = [];
      drag.registerExternalHover((panel: DockPanel | null): void => {
        order.push(panel === null ? 'left' : 'over');
      });
      drag.registerExternalDrop((): boolean => {
        order.push('drop');
        return true;
      });
      drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: -40, clientY: 140 }));

      document.dispatchEvent(new MouseEvent('mouseup', { clientX: -40, clientY: 140 }));

      expect(order).toEqual(['over', 'drop', 'left']);
    });

    it('withNoOneToHear_aDragOutsideTheWindow_resolvesAsItAlwaysHas', () => {
      drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));

      document.dispatchEvent(new MouseEvent('mousemove', { clientX: -40, clientY: 140 }));

      expect(drag.active()).toBe(true);
      document.dispatchEvent(new MouseEvent('mouseup'));
    });

    it('aDocumentPanelDraggedOutside_isNotReported', () => {
      const heard: (string | null)[] = [];
      drag.registerExternalHover((panel: DockPanel | null): void => {
        heard.push(panel?.id ?? null);
      });
      drag.begin('doc1', new MouseEvent('mousedown', { clientX: 50, clientY: 50 }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 90, clientY: 90 }));

      document.dispatchEvent(new MouseEvent('mousemove', { clientX: -40, clientY: 90 }));

      expect(heard).toEqual([]);
      document.dispatchEvent(new MouseEvent('mouseup'));
    });

    it('hoverForeign_showsTheDragHere_withoutAGhost', () => {
      const panel: DockPanel = {
        ...drag.panel(),
        id: 'outside',
        title: 'Outside',
        role: 'tool',
      } as DockPanel;

      drag.hoverForeign(panel, 10, 10);

      expect(drag.active()).toBe(true);
      expect(drag.panel()?.id).toBe('outside');
      expect(drag.showEdges()).toBe(true);
      expect(drag.ghost()).toBeNull();
    });

    it('endForeign_returnsTheTargetAndStopsShowingTheDrag', () => {
      const panel: DockPanel = { id: 'outside', title: 'Outside', role: 'tool' } as DockPanel;
      drag.hoverForeign(panel, 10, 10);
      // The pointer sits over the left application edge's band.
      Object.assign(drag, {
        currentTarget: { kind: 'edge', side: 'left' },
      });

      expect(drag.endForeign()).toEqual({ kind: 'edge', side: 'left' });
      expect(drag.active()).toBe(false);
      expect(drag.endForeign()).toBeNull();
    });

    it('hoverForeign_isIgnored_whileThisDockHasADragOfItsOwn', () => {
      drag.begin('output', new MouseEvent('mousedown', { clientX: 100, clientY: 100 }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 140 }));

      drag.hoverForeign({ id: 'outside', title: 'Outside', role: 'tool' } as DockPanel, 10, 10);

      expect(drag.panel()?.id).toBe('output');
      expect(drag.endForeign()).toBeNull();
      document.dispatchEvent(new MouseEvent('mouseup'));
    });

    it('applyForeign_docksAPanelFromAnotherWindowAtItsTarget', () => {
      const registry: DockPanelRegistry = TestBed.inject(DockPanelRegistry);
      const panel: DockPanel = registry.get('output')!;
      state.removeFromLayout('output');
      const target: StackNode = stackOf('errors');

      drag.applyForeign(panel, { kind: 'tab', stackId: target.id });

      expect(stackOf('output').id).toBe(target.id);
    });
  });
});
