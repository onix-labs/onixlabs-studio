import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOCUMENT } from '@angular/common';
import { Component, Injector, signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ModalWindowHost } from '@shared/angular/components/modal-window-host/modal-window-host';
import { Log } from '@shared/angular/services/log/log';
import { ModalBackdrop } from '@shared/angular/services/modal-backdrop/modal-backdrop';
import { Settings } from '@shared/angular/services/settings/settings';
import type { InterfaceZoom } from '@shared/api/interface-zoom';
import {
  ModalWindowRequest,
  ModalWindows,
} from '@shared/angular/services/modal-windows/modal-windows';
import { FakeModalWindows } from '@shared/angular/services/modal-windows/modal-windows.fake';

import { isThemeProperty, Modal } from './modal';
import { ModalContent } from './modal-content';

/**
 * A host whose content is marked for window presentation.
 */
@Component({
  imports: [Modal, ModalContent],
  template: `
    <app-modal
      [open]="open()"
      [dismissable]="dismissable()"
      [expandable]="expandable()"
      [frameless]="frameless()"
      [width]="width()"
      [minWidth]="minWidth()"
      [maxWidth]="maxWidth()"
      [minHeight]="minHeight()"
      [maxHeight]="maxHeight()"
      ariaLabel="Windowed modal"
      (dismiss)="onDismiss()"
      (closed)="closedCount = closedCount + 1"
    >
      <ng-template appModalContent>
        <p class="modal-content">Body</p>
      </ng-template>
    </app-modal>
  `,
})
class WindowedHost {
  public readonly open: WritableSignal<boolean> = signal<boolean>(false);
  public readonly dismissable: WritableSignal<boolean> = signal<boolean>(true);
  public readonly expandable: WritableSignal<boolean> = signal<boolean>(false);
  public readonly frameless: WritableSignal<boolean> = signal<boolean>(false);
  public readonly width: WritableSignal<number | undefined> = signal<number | undefined>(26);
  public readonly minWidth: WritableSignal<number | undefined> = signal<number | undefined>(
    undefined,
  );
  public readonly maxWidth: WritableSignal<number | undefined> = signal<number | undefined>(
    undefined,
  );
  public readonly minHeight: WritableSignal<number | undefined> = signal<number | undefined>(
    undefined,
  );
  public readonly maxHeight: WritableSignal<number | undefined> = signal<number | undefined>(
    undefined,
  );
  public dismissed: number = 0;
  public closedCount: number = 0;

  public onDismiss(): void {
    this.dismissed += 1;
  }
}

describe('Modal', () => {
  let fixture: ComponentFixture<WindowedHost>;
  let component: WindowedHost;
  let host: HTMLElement;
  let windows: FakeModalWindows;
  let backdrop: ModalBackdrop;

  /**
   * States what the engine reports for the surface tokens the modal reads its opening colour from.
   *
   * Deliberately stated rather than set as an inline custom property and read back through the
   * cascade. A modal's opening colour is whatever the engine resolves those tokens to, and what a
   * headless engine makes of a custom property is its own business — jsdom resolves one here and on
   * every Linux container this was checked against, but not on the CI runner, where these tests
   * failed for want of a cascade rather than for anything the component did. Stating the resolved
   * value tests the part that is actually the component's contract: which tokens it consults, in what
   * order, and what it makes of each form a colour arrives in.
   *
   * @param values The resolved value to report per custom property; anything else falls through to
   * the real computed style.
   */
  function stateSurfaceColours(values: Readonly<Record<string, string>>): void {
    const real: (element: Element, pseudo?: string | null) => CSSStyleDeclaration =
      window.getComputedStyle.bind(window);
    const stated: (element: Element, pseudo?: string | null) => CSSStyleDeclaration = (
      element: Element,
      pseudo?: string | null,
    ): CSSStyleDeclaration => {
      // The engine is asked first and its answer used for everything not stated here — but an engine
      // that cannot compute a style at all (which is what the CI runner turned out to do, and what the
      // component itself guards against) must not decide the outcome of a test about the component.
      let computed: CSSStyleDeclaration | null = null;
      try {
        computed = real(element, pseudo);
      } catch {
        computed = null;
      }
      const read: (name: string) => string = (name: string): string =>
        values[name] ?? computed?.getPropertyValue(name) ?? '';
      if (computed === null) {
        return { getPropertyValue: read } as unknown as CSSStyleDeclaration;
      }
      return new Proxy(computed, {
        get(target: CSSStyleDeclaration, key: string | symbol): unknown {
          if (key === 'getPropertyValue') {
            return read;
          }
          const value: unknown = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
        },
      });
    };
    vi.spyOn(window, 'getComputedStyle').mockImplementation(stated);
    // The component calls the bare global. That is normally the same binding as `window`'s, but it
    // costs nothing to state both rather than depend on the environment holding them identical.
    if ((globalThis as unknown) !== (window as unknown)) {
      vi.spyOn(globalThis, 'getComputedStyle').mockImplementation(stated);
    }
  }

  /**
   * States the resolved panel colour, the token a modal prefers for its opening colour.
   * @param value The resolved colour.
   */
  function statePanelColour(value: string): void {
    stateSurfaceColours({ '--modal-panel-background-color': value });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    windows = new FakeModalWindows();
    await TestBed.configureTestingModule({
      imports: [WindowedHost],
      providers: [{ provide: ModalWindows, useValue: windows }],
    }).compileComponents();

    fixture = TestBed.createComponent(WindowedHost);
    component = fixture.componentInstance;
    host = fixture.nativeElement as HTMLElement;
    backdrop = TestBed.inject(ModalBackdrop);
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('open_whenTemplated_opensAWindowAndRendersContentThere', () => {
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests.length).toBe(1);
    // The modal renders nothing where it is declared; its content lives in the window.
    expect(host.querySelector('.modal-content')).toBeNull();
    expect(windows.contentHost?.querySelector('.modal-content')?.textContent).toContain('Body');
  });

  it('open_whenTemplated_raisesTheBackdropOverTheRaisingWindow', () => {
    component.open.set(true);
    fixture.detectChanges();

    expect(backdrop.raised()).toBe(true);
  });

  it('open_whenNoWindowOpens_emitsDismissRatherThanStranding', () => {
    windows.refuseOpen = true;
    component.open.set(true);
    fixture.detectChanges();

    // The open was attempted, refused, and reported back as a dismissal so the caller unsticks.
    expect(windows.requests.length).toBe(1);
    expect(windows.openWindows).toBe(0);
    expect(component.dismissed).toBe(1);
    expect(backdrop.raised()).toBe(false);
  });

  it('request_carriesTheModalsTitleWidthAndChrome', () => {
    component.open.set(true);
    fixture.detectChanges();

    const request: ModalWindowRequest = windows.requests[0];
    expect(request.title).toBe('Windowed modal');
    expect(request.width).toBeGreaterThan(0);
    expect(request.resizable).toBe(false);
    expect(request.closable).toBe(true);
    expect(request.parented).toBe(true);
  });

  it('request_whenFrameless_carriesTheFlagToTheWindow', () => {
    component.frameless.set(true);
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].frameless).toBe(true);
    // Frameless keeps its drag band, which is what sets it apart from a chromeless modal.
    expect(windows.requests[0].dragless).toBe(false);
  });

  it('request_whenNotStated_isNotFrameless', () => {
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].frameless).toBe(false);
  });

  it('request_whenBoundsAreStated_carriesThemAsTheWindowsResizeLimits', () => {
    component.minWidth.set(60);
    component.minHeight.set(37.5);
    component.maxWidth.set(64);
    component.maxHeight.set(45);
    component.open.set(true);
    fixture.detectChanges();

    const request: ModalWindowRequest = windows.requests[0];
    expect(request.minimum).toEqual({ width: 960, height: 600 });
    expect(request.maximum).toEqual({ width: 1024, height: 720 });
  });

  it('request_whenNoBoundsAreStated_leavesThemToTheWindowDefaults', () => {
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].minimum).toBeNull();
    expect(windows.requests[0].maximum).toBeNull();
  });

  it('request_whenAMaximumIsStated_holdsTheOpeningWidthWithinIt', () => {
    // Far wider than the maximum allows, and wider than the space available — the ceiling wins.
    component.width.set(200);
    component.maxWidth.set(40);
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].width).toBe(640);
  });

  it('request_whenAMinimumExceedsTheSpaceAvailable_theMinimumStillWins', () => {
    // A modal that cannot fit is better oversized than unusable.
    component.width.set(10);
    component.minWidth.set(120);
    component.minHeight.set(37.5);
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].width).toBe(1920);
  });

  it('request_carriesTheColourTheModalsPanelWillLandOn', () => {
    // The window paints this until its content arrives, so it opens on its own colour.
    statePanelColour('#1e2124');
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].background).toBe('#1e2124');
  });

  it('request_whenTheColourIsStatedInFractionalChannels_carriesItAsATriplet', () => {
    // What the engine hands back for a colour it worked out itself: the dark theme's panel surface
    // is a color-mix, and it resolves to this rather than to an rgb().
    statePanelColour('color(srgb 0.166667 0.186275 0.205882)');
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].background).toBe('#2b3034');
  });

  it('request_whenThePanelColourCannotBeResolved_fallsBackToTheBodyRatherThanNothing', () => {
    // The dark theme states the panel surface as a color-mix, which only a real engine works out;
    // whatever the panel colour turns out to be, a modal must still open on SOME colour.
    stateSurfaceColours({
      '--modal-panel-background-color': 'linear-gradient(red, blue)',
      '--body-background-color': '#212529',
    });
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].background).toBe('#212529');
  });

  it('request_whenNoSurfaceColourResolves_opensAnyway', () => {
    // The colour is a courtesy. An engine that resolves neither token must cost a modal its window.
    stateSurfaceColours({
      '--modal-panel-background-color': 'linear-gradient(red, blue)',
      '--body-background-color': 'linear-gradient(red, blue)',
    });
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].background).toBeNull();
    expect(windows.openWindows).toBe(1);
  });

  it('request_whenExpandable_asksForAResizableWindow', () => {
    component.expandable.set(true);
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].resizable).toBe(true);
  });

  it('request_whenNotDismissable_asksForAWindowThatCannotBeClosed', () => {
    component.dismissable.set(false);
    component.open.set(true);
    fixture.detectChanges();

    expect(windows.requests[0].closable).toBe(false);
  });

  it('backdropClick_whileOpen_dismissesTheModal', () => {
    component.open.set(true);
    fixture.detectChanges();

    backdrop.requestDismiss();
    fixture.detectChanges();

    expect(component.dismissed).toBe(1);
  });

  it('backdropClick_whenNotDismissable_leavesTheModalOpen', () => {
    component.dismissable.set(false);
    component.open.set(true);
    fixture.detectChanges();

    backdrop.requestDismiss();
    fixture.detectChanges();

    expect(component.dismissed).toBe(0);
    expect(windows.closed).toBe(0);
  });

  it('open_whenClosedByTheCaller_closesTheWindowAndLowersTheBackdrop', () => {
    component.open.set(true);
    fixture.detectChanges();

    component.open.set(false);
    fixture.detectChanges();

    expect(windows.closed).toBe(1);
    expect(backdrop.raised()).toBe(false);
  });

  it('windowClosed_whileStillOpen_emitsDismiss', () => {
    component.open.set(true);
    fixture.detectChanges();

    windows.notifyClosed();
    fixture.detectChanges();

    expect(component.dismissed).toBe(1);
  });

  it('windowClosed_afterTheCallerClosedIt_doesNotEmitDismissAgain', () => {
    component.open.set(true);
    fixture.detectChanges();

    component.open.set(false);
    fixture.detectChanges();

    expect(component.dismissed).toBe(0);
  });

  it('windowClosed_whateverClosedIt_emitsClosedOnceItHasGone', () => {
    // A caller opening another modal next waits for this: one opened while this window is still
    // closing is placed over it and closes with it.
    component.open.set(true);
    fixture.detectChanges();
    expect(component.closedCount).toBe(0);

    component.open.set(false);
    fixture.detectChanges();
    component.open.set(true);
    fixture.detectChanges();
    windows.notifyClosed();
    fixture.detectChanges();

    expect(component.closedCount).toBe(2);
  });

  describe('placed over another window (#1583)', () => {
    /**
     * Holds the name of the window the main process places the modal over.
     */
    const STAND_IN_NAME: string = 'studio-window-00000000-0000-4000-8000-000000000001';

    let standIn: Window;
    let standInBackdrop: ModalBackdrop;

    beforeEach(() => {
      // The welcome screen, standing in for the hidden main window that raises the modal: smaller
      // than the main window, and with a backdrop of its own.
      standIn = { name: STAND_IN_NAME, closed: false, innerWidth: 400, innerHeight: 300 } as Window;
      standInBackdrop = Injector.create({
        providers: [ModalBackdrop, { provide: DOCUMENT, useValue: { defaultView: standIn } }],
        parent: TestBed.inject(Injector),
      }).get(ModalBackdrop);
      windows.standInName = STAND_IN_NAME;
    });

    /**
     * Lets the main process's answer about where the modal sits arrive.
     */
    async function answered(): Promise<void> {
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 0);
      });
    }

    it('open_raisesTheBackdropOfTheWindowItSitsOver_notTheRaisingWindows', async () => {
      component.open.set(true);
      fixture.detectChanges();
      await answered();

      expect(standInBackdrop.raised()).toBe(true);
      expect(backdrop.raised()).toBe(false);
    });

    it('backdropClick_onTheWindowItSitsOver_dismissesTheModal', async () => {
      component.open.set(true);
      fixture.detectChanges();
      await answered();

      standInBackdrop.requestDismiss();

      expect(component.dismissed).toBe(1);
    });

    it('close_lowersTheBackdropOfTheWindowItSitsOver', async () => {
      component.open.set(true);
      fixture.detectChanges();
      await answered();

      component.open.set(false);
      fixture.detectChanges();

      expect(standInBackdrop.raised()).toBe(false);
      expect(backdrop.raised()).toBe(false);
    });

    it('open_whenExpandable_sizesTheWindowAgainstTheWindowItSitsOver', async () => {
      component.expandable.set(true);
      component.open.set(true);
      fixture.detectChanges();
      await answered();

      // 26rem is 416 pixels, more than 90% of the 400 across it sits over; a filling modal takes 80%
      // of the 300 down.
      expect(windows.fitted.at(-1)).toEqual({ width: 360, height: 240 });
    });

    it('open_whenMeasured_holdsTheWindowWithinTheWindowItSitsOver', async () => {
      vi.spyOn(ModalWindowHost.prototype, 'measure').mockReturnValue(500);
      component.open.set(true);
      fixture.detectChanges();
      await answered();

      // Content 500 tall is held to 90% of the 300 down, not of the hidden main window's height.
      expect(windows.fitted.at(-1)).toEqual({ width: 360, height: 270 });
    });

    it('open_whenTheWindowNamedIsNotKnown_staysOverTheRaisingWindow_andSaysSo', async () => {
      const unknown: string = 'studio-window-00000000-0000-4000-8000-000000000002';
      const debug: ReturnType<typeof vi.spyOn> = vi.spyOn(TestBed.inject(Log), 'debug');
      windows.standInName = unknown;
      component.open.set(true);
      fixture.detectChanges();
      await answered();

      expect(backdrop.raised()).toBe(true);
      expect(standInBackdrop.raised()).toBe(false);
      expect(debug).toHaveBeenCalledWith('Modal', expect.stringContaining(unknown));
    });

    it('open_fromAWindowWithoutFocus_dimsNothingUntilTheAnswer_thenOnlyTheWindowItSitsOver', async () => {
      // The raising window is hidden, or one the user is not in: dimming it first would flicker.
      vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      component.open.set(true);
      fixture.detectChanges();

      expect(backdrop.raised()).toBe(false);
      expect(standInBackdrop.raised()).toBe(false);

      await answered();

      expect(backdrop.raised()).toBe(false);
      expect(standInBackdrop.raised()).toBe(true);
    });

    it('open_fromAWindowWithoutFocus_whenItSitsOverThatWindow_dimsItOnceTheAnswerComes', async () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      windows.standInName = null;
      component.open.set(true);
      fixture.detectChanges();
      await answered();

      expect(backdrop.raised()).toBe(true);
      expect(standInBackdrop.raised()).toBe(false);
    });

    it('open_whenClosedBeforeTheAnswer_raisesNothing', async () => {
      component.open.set(true);
      fixture.detectChanges();
      component.open.set(false);
      fixture.detectChanges();
      await answered();

      expect(standInBackdrop.raised()).toBe(false);
      expect(backdrop.raised()).toBe(false);
    });
  });
});

/**
 * A host whose dialog collects a name — a checkbox first, then the field the dialog is for, then
 * its buttons — so where the opening focus lands can be observed.
 */
@Component({
  imports: [Modal, ModalContent],
  template: `
    <app-modal [open]="open()" ariaLabel="Name prompt">
      <ng-template appModalContent>
        <label><input type="checkbox" class="probe-option" /> Option</label>
        <input type="text" class="probe-name" value="README.md" />
        <input type="text" class="probe-second" value="other" />
        <button type="button" class="probe-cancel">Cancel</button>
      </ng-template>
    </app-modal>
  `,
})
class PromptHost {
  public readonly open: WritableSignal<boolean> = signal<boolean>(false);
}

/**
 * A host presenting a freestanding surface with a search field — the welcome screen's shape.
 */
@Component({
  imports: [Modal, ModalContent],
  template: `
    <app-modal [open]="open()" [freestanding]="true" ariaLabel="Welcome">
      <ng-template appModalContent>
        <input type="search" class="probe-search" />
      </ng-template>
    </app-modal>
  `,
})
class SurfaceHost {
  public readonly open: WritableSignal<boolean> = signal<boolean>(false);
}

/**
 * A host whose dialog only confirms — buttons and no field.
 */
@Component({
  imports: [Modal, ModalContent],
  template: `
    <app-modal [open]="open()" ariaLabel="Confirm">
      <ng-template appModalContent>
        <button type="button" class="probe-cancel">Cancel</button>
        <button type="button" class="probe-confirm">Delete</button>
      </ng-template>
    </app-modal>
  `,
})
class ConfirmHost {
  public readonly open: WritableSignal<boolean> = signal<boolean>(false);
}

describe('Modal opening focus', () => {
  let windows: FakeModalWindows;
  let frames: FrameRequestCallback[];

  beforeEach(async () => {
    windows = new FakeModalWindows();
    frames = [];
    // The modal defers focus by a frame of the dialog's own window; the fake's window is this one.
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(
      (callback: FrameRequestCallback): number => frames.push(callback),
    );
    await TestBed.configureTestingModule({
      imports: [PromptHost, SurfaceHost, ConfirmHost],
      providers: [{ provide: ModalWindows, useValue: windows }],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Runs every frame callback queued so far, as the window's next frame would.
   */
  function nextFrame(): void {
    const pending: FrameRequestCallback[] = frames.splice(0);
    for (const callback of pending) {
      callback(0);
    }
  }

  it('open_whenTheDialogHasATextField_focusesItAndSelectsItsValue', () => {
    // A rename prompt that opens without focus has to be found with the mouse before it can be
    // answered, and its prefilled name has to be cleared by hand before a new one can be typed.
    const fixture: ComponentFixture<PromptHost> = TestBed.createComponent(PromptHost);
    fixture.detectChanges();
    fixture.componentInstance.open.set(true);
    fixture.detectChanges();

    nextFrame();

    const name: HTMLInputElement | null | undefined =
      windows.contentHost?.querySelector<HTMLInputElement>('.probe-name');
    expect(document.activeElement).toBe(name);
    expect(name?.selectionStart).toBe(0);
    expect(name?.selectionEnd).toBe('README.md'.length);
  });

  it('open_whenTheDialogOnlyConfirms_favoursNoButton', () => {
    const fixture: ComponentFixture<ConfirmHost> = TestBed.createComponent(ConfirmHost);
    fixture.detectChanges();
    fixture.componentInstance.open.set(true);
    fixture.detectChanges();

    nextFrame();

    expect(windows.contentHost?.contains(document.activeElement)).toBe(false);
  });

  it('open_whenTheModalIsFreestanding_leavesFocusAlone', () => {
    // The welcome screen is a surface in its own right, not a prompt; landing in its search box on
    // launch would put an accent ring where nothing was asked for.
    const fixture: ComponentFixture<SurfaceHost> = TestBed.createComponent(SurfaceHost);
    fixture.detectChanges();
    fixture.componentInstance.open.set(true);
    fixture.detectChanges();

    nextFrame();

    expect(document.activeElement?.classList.contains('probe-search') ?? false).toBe(false);
  });

  it.each<[InterfaceZoom, number]>([
    [100, 448],
    [200, 360],
  ])(
    'request_whenFreestandingAt %s%%_holdsItToTheDisplayInCssPixels (%s wide)',
    (zoom: InterfaceZoom, width: number) => {
      // The display is measured in screen pixels: 800 of them hold 400 CSS pixels at 200%, of which
      // the modal takes at most 90%.
      vi.spyOn(window.screen, 'availWidth', 'get').mockReturnValue(800);
      vi.spyOn(window.screen, 'availHeight', 'get').mockReturnValue(600);
      TestBed.inject(Settings).assign('accessibility.interfaceZoom', zoom);
      const fixture: ComponentFixture<SurfaceHost> = TestBed.createComponent(SurfaceHost);
      fixture.detectChanges();
      fixture.componentInstance.open.set(true);
      fixture.detectChanges();

      expect(windows.requests[0].width).toBe(width);
      localStorage.clear();
    },
  );

  it('open_whenClosedBeforeTheFrame_focusesNothing', () => {
    const fixture: ComponentFixture<PromptHost> = TestBed.createComponent(PromptHost);
    fixture.detectChanges();
    fixture.componentInstance.open.set(true);
    fixture.detectChanges();
    fixture.componentInstance.open.set(false);
    fixture.detectChanges();

    expect((): void => nextFrame()).not.toThrow();
    expect(document.activeElement?.classList.contains('probe-name') ?? false).toBe(false);
  });
});

describe('isThemeProperty', () => {
  it('carriesTheCallSitesTheming_butNotTheWindowsOwnInset', () => {
    // The welcome screen is a dragless modal window; a confirmation it raises must keep its own drag
    // inset, or its title sits under the window controls.
    expect(isThemeProperty('--modal-panel-padding')).toBe(true);
    expect(isThemeProperty('--accent-color')).toBe(true);
    expect(isThemeProperty('--modal-window-drag-height')).toBe(false);
    expect(isThemeProperty('color')).toBe(false);
  });
});
