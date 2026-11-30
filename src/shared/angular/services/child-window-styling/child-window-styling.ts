import { inject, OnDestroy, Service } from '@angular/core';
import { applyDevicePixel, trackDevicePixel } from '@shared/angular/services/display/device-pixel';
import { Log } from '@shared/angular/services/log/log';
import { OverlayScrollbars } from '@shared/angular/services/overlay-scrollbars/overlay-scrollbars';

import { isSecurityError } from './is-security-error';

/**
 * Holds the document-root attributes mirrored into child windows, so their stylesheets resolve the
 * same theme and rendering policy as the opener's, and their text the same language (a child opens on
 * `about:blank`, which has none).
 */
const MIRRORED_ROOT_ATTRIBUTES: readonly string[] = [
  'lang',
  'data-theme-mode',
  'data-platform',
  'data-corners',
  'data-reduced-gpu',
  'data-reduced-motion',
  'data-scrollbars',
  'data-colour-blind-safe',
  'data-focus-ring',
  'style',
];

/**
 * Keeps same-renderer child windows — pop-out panel windows and modal windows alike — looking like
 * the window that opened them.
 *
 * A child window is opened on `about:blank`, so it starts with no styling of its own. This service
 * clones the application's stylesheets into it and copies the document-root theme attributes
 * (mode, accent variables, corner policy) across, then keeps both mirrors live: head mutations are
 * observed, so styles Angular injects for lazily-created components arrive in every open child, and
 * root-attribute changes (a theme switch, a new accent) are re-applied. Its scroll areas get the same
 * overlay scroll bars as the opener's.
 */
@Service()
export class ChildWindowStyling implements OnDestroy {
  /**
   * Holds the styled children, each with the document it was adopted with. The document is kept
   * because a window that has been destroyed refuses access to its members, `document` included,
   * and releasing it still has to find the scroll bars drawn over that document.
   */
  private readonly children: Map<Window, Document> = new Map<Window, Document>();

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the overlay scroll bars, drawn over each child's scroll areas as over the opener's.
   */
  private readonly scrollbars: OverlayScrollbars = inject(OverlayScrollbars);

  /**
   * Holds the observer mirroring theme attributes from this document's root into the children, or
   * null until the first child is adopted.
   */
  private rootObserver: MutationObserver | null = null;

  /**
   * Holds the observer mirroring newly-injected stylesheets into the children, or null until the
   * first child is adopted.
   */
  private headObserver: MutationObserver | null = null;

  /**
   * Styles a child window and keeps it in step with the opener until it is released.
   * @param child The child window to style.
   */
  public adopt(child: Window): void {
    const doc: Document = child.document;
    for (const node of document.querySelectorAll('link[rel="stylesheet"], style')) {
      doc.head.appendChild(this.cloneStyleNode(node, doc));
    }
    this.applyRootAttributes(doc);
    trackDevicePixel(child);
    this.scrollbars.attach(doc);
    this.children.set(child, doc);
    this.ensureObservers();
    this.log.trace('ChildWindowStyling', 'Adopted child window for styling', this.children.size);
  }

  /**
   * Stops mirroring into a child window. Unknown windows are ignored.
   * @param child The child window to release.
   */
  public release(child: Window): void {
    const doc: Document | undefined = this.children.get(child);
    if (doc === undefined) {
      return;
    }
    this.children.delete(child);
    try {
      this.scrollbars.detach(doc);
    } catch (error: unknown) {
      // Removing the scroll bars' listeners from a destroyed window throws, but the listeners and
      // bars went with the window. Anything else is a real fault, so it still escapes.
      if (!isSecurityError(error)) {
        throw error;
      }
    }
  }

  /**
   * Appends a stylesheet of the opener's own — a `<style>` element holding structural styles the
   * child needs but the application does not — to a child document.
   * @param doc The child document to extend.
   * @param css The stylesheet text to append.
   */
  public appendStyles(doc: Document, css: string): void {
    const element: HTMLStyleElement = doc.createElement('style');
    element.textContent = css;
    doc.head.appendChild(element);
  }

  /**
   * Clones a style or stylesheet-link node for a child document.
   * @param node The node to clone.
   * @param doc The destination document.
   * @returns Returns the clone.
   */
  private cloneStyleNode(node: Element, doc: Document): Node {
    const clone: Element = node.cloneNode(true) as Element;
    const href: string | null = node.getAttribute('href');
    if (clone.tagName === 'LINK' && href !== null) {
      clone.setAttribute('href', new URL(href, document.baseURI).href);
    }
    return doc.importNode(clone, true);
  }

  /**
   * Applies the opener's document-root theme attributes to the given document.
   * @param doc The document to update.
   */
  private applyRootAttributes(doc: Document): void {
    for (const name of MIRRORED_ROOT_ATTRIBUTES) {
      const value: string | null = document.documentElement.getAttribute(name);
      if (value === null) {
        doc.documentElement.removeAttribute(name);
      } else {
        doc.documentElement.setAttribute(name, value);
      }
    }
    // The mirrored `style` carries the opener's device pixel, which is wrong for a child on a display
    // with a different scale; the child's own is stated over it.
    if (doc.defaultView !== null) {
      applyDevicePixel(doc.defaultView);
    }
  }

  /**
   * Installs the live mirroring observers once.
   */
  private ensureObservers(): void {
    if (this.rootObserver !== null) {
      return;
    }
    this.rootObserver = new MutationObserver((): void => {
      this.forEachChild((doc: Document): void => {
        this.applyRootAttributes(doc);
      });
    });
    this.rootObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [...MIRRORED_ROOT_ATTRIBUTES],
    });

    this.headObserver = new MutationObserver((mutations: MutationRecord[]): void => {
      for (const mutation of mutations) {
        for (const added of mutation.addedNodes) {
          if (
            added instanceof Element &&
            (added.tagName === 'STYLE' ||
              (added.tagName === 'LINK' && added.getAttribute('rel') === 'stylesheet'))
          ) {
            this.forEachChild((doc: Document): void => {
              doc.head.appendChild(this.cloneStyleNode(added, doc));
            });
          }
        }
      }
    });
    this.headObserver.observe(document.head, { childList: true });
  }

  /**
   * Runs a mirroring step against every open child's document.
   *
   * A child that closed without being released is dropped rather than written to. Each child is
   * also isolated from the others: a step that throws for one is logged and the rest still run, so
   * a single dead window can never stop styles reaching the windows still open after it. A child
   * that refuses access (a SecurityError, which a destroyed window raises) is dropped as well.
   * @param apply The step to run against each child's document.
   */
  private forEachChild(apply: (doc: Document) => void): void {
    for (const [child, doc] of [...this.children]) {
      if (child.closed) {
        this.release(child);
        continue;
      }
      try {
        apply(doc);
      } catch (error: unknown) {
        this.log.warn('ChildWindowStyling', 'Failed to style a child window', error);
        if (isSecurityError(error)) {
          this.release(child);
        }
      }
    }
  }

  /**
   * Stops mirroring into every child.
   */
  public ngOnDestroy(): void {
    this.children.clear();
    this.rootObserver?.disconnect();
    this.headObserver?.disconnect();
  }
}
