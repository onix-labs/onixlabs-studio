import { Component, EnvironmentInjector, createComponent, ComponentRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DockReveal } from './dock-reveal';
import { DockTabContext } from './dock-tab-context';
import { createDockTabRegistrar, DockTabRegistrar } from './dock-tab-registration';
import { TabDocks } from './tab-docks';

/**
 * Stands in for a tool view, registering its tab's dock as it is made.
 */
@Component({ selector: 'app-stub-dock-view', template: '' })
class StubDockView {
  /**
   * Holds the view's registrar.
   */
  private readonly registrar: DockTabRegistrar = createDockTabRegistrar();

  /**
   * Registers the view's dock under its tab.
   * @param tabId The tab's identifier.
   */
  public register(tabId: string): void {
    this.registrar.register(tabId);
  }
}

describe('createDockTabRegistrar', () => {
  it('aViewGoing_leavesTheRegistrationOfTheViewThatTookItsPlace_withTheSameDock', () => {
    const reveal: { isOpen: (panelId: string) => boolean } = {
      isOpen: (panelId: string): boolean => panelId === 'agent',
    };
    TestBed.configureTestingModule({
      providers: [DockTabContext, { provide: DockReveal, useValue: reveal }],
    });
    const make: () => ComponentRef<StubDockView> = (): ComponentRef<StubDockView> => {
      const view: ComponentRef<StubDockView> = createComponent(StubDockView, {
        environmentInjector: TestBed.inject(EnvironmentInjector),
      });
      view.instance.register('tab-1');
      return view;
    };
    const docks: TabDocks = TestBed.inject(TabDocks);

    // The tab's dock is kept as it moves to another window (#1587): the view made there registers the
    // same dock before the old view goes.
    const old: ComponentRef<StubDockView> = make();
    make();
    old.destroy();

    expect(docks.isOpen('tab-1', 'agent')).toBe(true);
  });
});
