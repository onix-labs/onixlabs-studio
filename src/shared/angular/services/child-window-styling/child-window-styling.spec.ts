import { TestBed } from '@angular/core/testing';

import { ChildWindowStyling } from './child-window-styling';

/**
 * A stand-in for a same-renderer child window: a real (detached) document for the service to style,
 * and the little else it touches on the window itself.
 */
class FakeChildWindow {
  public readonly document: Document = document.implementation.createHTMLDocument('child');
  public closed: boolean = false;
  public devicePixelRatio: number = 2;

  public matchMedia(): MediaQueryList {
    // The service watches the window's scale; this one never changes.
    return { addEventListener: (): void => undefined } as unknown as MediaQueryList;
  }
}

/**
 * Counts the `<style>` elements in a child document whose text is the given marker.
 * @param child The child to look in.
 * @param marker The stylesheet text to count.
 * @returns Returns how many copies of the stylesheet the child holds.
 */
function copiesOf(child: FakeChildWindow, marker: string): number {
  return [...child.document.head.querySelectorAll('style')].filter(
    (element: HTMLStyleElement): boolean => element.textContent === marker,
  ).length;
}

/**
 * Appends a stylesheet to this window's head, as Angular does for a newly created component, and
 * lets the head observer deliver it.
 * @param marker The stylesheet text.
 * @returns Returns the appended element, for removal afterwards.
 */
async function injectStyle(marker: string): Promise<HTMLStyleElement> {
  const element: HTMLStyleElement = document.createElement('style');
  element.textContent = marker;
  document.head.appendChild(element);
  await Promise.resolve();
  return element;
}

describe('ChildWindowStyling', () => {
  let styling: ChildWindowStyling;
  const injected: HTMLStyleElement[] = [];

  beforeEach(() => {
    TestBed.configureTestingModule({});
    styling = TestBed.inject(ChildWindowStyling);
  });

  afterEach(() => {
    for (const element of injected.splice(0)) {
      element.remove();
    }
    TestBed.resetTestingModule();
  });

  it('whenAStyleIsInjectedLater_mirrorsItIntoTheChild', async () => {
    const child: FakeChildWindow = new FakeChildWindow();
    styling.adopt(child as unknown as Window);

    injected.push(await injectStyle('.later {}'));

    expect(copiesOf(child, '.later {}')).toBe(1);
  });

  it('whenAnEarlierChildClosedWithoutRelease_stillMirrorsIntoTheOpenOne', async () => {
    const dead: FakeChildWindow = new FakeChildWindow();
    const open: FakeChildWindow = new FakeChildWindow();
    styling.adopt(dead as unknown as Window);
    styling.adopt(open as unknown as Window);
    dead.closed = true;

    injected.push(await injectStyle('.after-close {}'));

    expect(copiesOf(dead, '.after-close {}')).toBe(0);
    expect(copiesOf(open, '.after-close {}')).toBe(1);
  });

  it('whenStylingOneChildThrows_stillMirrorsIntoTheOthers', async () => {
    const broken: FakeChildWindow = new FakeChildWindow();
    const healthy: FakeChildWindow = new FakeChildWindow();
    styling.adopt(broken as unknown as Window);
    styling.adopt(healthy as unknown as Window);
    broken.document.head.appendChild = (): never => {
      throw new DOMException('Blocked a frame from accessing a destroyed window.', 'SecurityError');
    };

    injected.push(await injectStyle('.first {}'));
    injected.push(await injectStyle('.second {}'));

    expect(copiesOf(healthy, '.first {}')).toBe(1);
    expect(copiesOf(healthy, '.second {}')).toBe(1);
  });

  it('whenTheReleasedWindowRefusesAccessToItsDocument_doesNotReadIt', () => {
    const child: FakeChildWindow = new FakeChildWindow();
    styling.adopt(child as unknown as Window);
    Object.defineProperty(child, 'document', {
      get: (): never => {
        throw new DOMException(
          'Blocked a frame from accessing a destroyed window.',
          'SecurityError',
        );
      },
    });

    expect((): void => styling.release(child as unknown as Window)).not.toThrow();
  });

  it('whenAStrayErrorStylesOneChild_keepsStylingIt', async () => {
    const child: FakeChildWindow = new FakeChildWindow();
    styling.adopt(child as unknown as Window);
    const append: (node: Node) => Node = child.document.head.appendChild.bind(child.document.head);
    child.document.head.appendChild = (): never => {
      throw new TypeError('A one-off failure');
    };
    injected.push(await injectStyle('.failed {}'));
    child.document.head.appendChild = append as typeof child.document.head.appendChild;

    injected.push(await injectStyle('.recovered {}'));

    expect(copiesOf(child, '.recovered {}')).toBe(1);
  });

  it('whenADestroyedWindowRefusesItsScrollBarsRemoval_releasesWithoutThrowing', () => {
    const frame: HTMLIFrameElement = document.createElement('iframe');
    document.body.appendChild(frame);
    const view: Window | null = frame.contentWindow;
    if (view === null) {
      throw new Error('The frame has no window');
    }
    view.matchMedia = (): MediaQueryList =>
      ({ addEventListener: (): void => undefined }) as unknown as MediaQueryList;
    styling.adopt(view);
    view.removeEventListener = (): never => {
      throw new DOMException('Blocked a frame from accessing a destroyed window.', 'SecurityError');
    };

    try {
      expect((): void => styling.release(view)).not.toThrow();
    } finally {
      frame.remove();
    }
  });
});
