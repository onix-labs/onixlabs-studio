import { DOCUMENT } from '@angular/common';
import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ModalBackdrop } from './modal-backdrop';
import { ModalBackdrops, WindowBackdrop } from './modal-backdrops';

/**
 * Holds the name a Studio window, pop-out or modal window is opened with.
 */
const CHILD_NAME: string = 'studio-window-00000000-0000-4000-8000-000000000001';

/**
 * Builds a stand-in for a window, as far as the registry looks at one.
 * @param name The name it was opened with.
 * @returns Returns the window.
 */
function windowNamed(name: string): Window {
  return { name, closed: false } as Window;
}

describe('ModalBackdrops', () => {
  let backdrops: ModalBackdrops;

  beforeEach(() => {
    backdrops = TestBed.inject(ModalBackdrops);
  });

  /**
   * Creates the backdrop a window's view provides, alongside that window's document, and lets it go
   * again as the view would.
   * @param view The window.
   * @returns Returns the backdrop and the injector holding it.
   */
  function provideFor(view: Window): { backdrop: ModalBackdrop; injector: Injector } {
    const injector: Injector = Injector.create({
      providers: [ModalBackdrop, { provide: DOCUMENT, useValue: { defaultView: view } }],
      parent: TestBed.inject(Injector),
    });
    return { backdrop: injector.get(ModalBackdrop), injector };
  }

  it('named_aWindowWhoseBackdropIsProvided_findsItAndItsBackdrop', () => {
    const view: Window = windowNamed(CHILD_NAME);
    const { backdrop } = provideFor(view);

    const found: WindowBackdrop | null = backdrops.named(CHILD_NAME);

    expect(found?.view).toBe(view);
    expect(found?.backdrop).toBe(backdrop);
  });

  it('named_aWindowNobodyOpened_findsNothing', () => {
    provideFor(windowNamed(CHILD_NAME));

    expect(backdrops.named('studio-window-00000000-0000-4000-8000-000000000002')).toBeNull();
  });

  it('named_nothing_neverFindsTheFirstWindow', () => {
    // The first window has no name; an empty name must not find it.
    provideFor(windowNamed(''));

    expect(backdrops.named('')).toBeNull();
  });

  it('named_aClosedWindow_findsNothing', () => {
    const view: Window = { name: CHILD_NAME, closed: true } as Window;
    provideFor(view);

    expect(backdrops.named(CHILD_NAME)).toBeNull();
  });

  it('named_onceTheViewProvidingTheBackdropIsGone_findsNothing', () => {
    const { injector } = provideFor(windowNamed(CHILD_NAME));

    (injector as unknown as { destroy(): void }).destroy();

    expect(backdrops.named(CHILD_NAME)).toBeNull();
  });

  it('register_disposingAReplacedBackdrop_keepsItsReplacement', () => {
    const view: Window = windowNamed(CHILD_NAME);
    const { backdrop: first } = provideFor(view);
    const unregister: () => void = backdrops.register(view, first);
    const { backdrop: second } = provideFor(view);

    unregister();

    expect(backdrops.named(CHILD_NAME)?.backdrop).toBe(second);
  });
});
