import { CdkMenuTrigger } from '@angular/cdk/menu';
import { Component, TemplateRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Icon } from '@shared/angular/icons/icon';

import { Menu, MenuItem } from './menu';
import { MENU_POSITIONS } from './menu-position';

/**
 * Hosts the menu with a trigger bound to its exposed panel and position, mirroring a real call site.
 */
@Component({
  imports: [Menu, CdkMenuTrigger],
  template: `
    <button
      type="button"
      [cdkMenuTriggerFor]="menu.panel() ?? null"
      [cdkMenuPosition]="menu.position()"
    >
      Open
    </button>
    <app-menu
      #menu
      [items]="items"
      placement="up-end"
      (selected)="chosen.push($event)"
      (actioned)="actioned.push($event.id)"
    />
  `,
})
class HostComponent {
  public items: readonly MenuItem[] = [
    { id: 'a', label: 'Alpha' },
    { id: 'b', label: 'Bravo', active: true },
  ];
  public readonly chosen: string[] = [];
  public readonly actioned: string[] = [];
}

describe('Menu', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let menu: Menu;

  /**
   * Opens the menu by clicking the host's trigger.
   */
  function open(): void {
    (fixture.nativeElement as HTMLElement).querySelector('button')?.click();
    fixture.detectChanges();
  }

  /**
   * Reads the rows rendered across every open panel, innermost last.
   * @returns Returns the rendered row elements.
   */
  function rows(): readonly HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>('.app-menu-panel__item'));
  }

  /**
   * Moves the pointer to the given client position.
   * @param x The horizontal position.
   * @param y The vertical position.
   */
  function move(x: number, y: number): void {
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }));
    fixture.detectChanges();
  }

  /**
   * Sends the pointer onto the given row, as the browser does when the pointer arrives over it.
   * @param row The row to hover.
   */
  function hover(row: HTMLElement): void {
    row.dispatchEvent(new MouseEvent('mouseenter'));
    fixture.detectChanges();
  }

  beforeEach(() => {
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
    menu = fixture.debugElement.query(By.directive(Menu)).componentInstance as Menu;
  });

  it('position_forPlacement_mapsToTheSharedPosition', () => {
    expect(menu.position()).toBe(MENU_POSITIONS['up-end']);
  });

  it('panel_afterRender_resolvesToATemplateForTheTrigger', () => {
    // The call site binds its trigger to this template ref; it must resolve after the view renders,
    // or cdkMenuTriggerFor has nothing to open.
    expect(menu.panel()).toBeInstanceOf(TemplateRef);
  });

  describe('rows', () => {
    it('render_aPlainRow_isAnOrdinaryMenuItemWithNoCheckbox', () => {
      open();

      expect(rows().map((row: HTMLElement): string | null => row.getAttribute('role'))).toEqual([
        'menuitem',
        'menuitem',
      ]);
      expect(document.querySelector('.app-menu-panel__item-check')).toBeNull();
    });

    it('render_aCheckedRow_isACheckboxCarryingItsState', () => {
      host.items = [
        { id: 'on', label: 'On', checked: true },
        { id: 'off', label: 'Off', checked: false },
      ];
      fixture.detectChanges();
      open();

      // The role and aria-checked matter as much as the box: a switch that only looks like one is
      // invisible to a screen reader.
      expect(rows().map((row: HTMLElement): string | null => row.getAttribute('role'))).toEqual([
        'menuitemcheckbox',
        'menuitemcheckbox',
      ]);
      expect(
        rows().map((row: HTMLElement): string | null => row.getAttribute('aria-checked')),
      ).toEqual(['true', 'false']);

      // `false` still draws a box — an unchecked switch is a switch — but only `true` fills it.
      const boxes: NodeListOf<Element> = document.querySelectorAll('.app-menu-panel__item-check');
      expect(boxes.length).toBe(2);
      expect(boxes[0].classList).toContain('app-menu-panel__item-check--checked');
      expect(boxes[1].classList).not.toContain('app-menu-panel__item-check--checked');
    });

    it('render_aShortcut_isTrailingTextOnly_hiddenFromTheAccessibleName', () => {
      // #1012: a hint names the chord; it binds nothing, and the row's name stays its label.
      host.items = [
        { id: 'copy', label: 'Copy', shortcut: '⌘C' },
        { id: 'plain', label: 'Plain' },
      ];
      fixture.detectChanges();
      open();

      const hints: NodeListOf<Element> = document.querySelectorAll(
        '.app-menu-panel__item-shortcut',
      );
      expect(hints.length).toBe(1);
      expect(hints[0].textContent?.trim()).toBe('⌘C');
      expect(hints[0].getAttribute('aria-hidden')).toBe('true');
      expect(rows()[0].lastElementChild).toBe(hints[0]);
    });

    it('render_aChord_isShownAsThePlatformWritesIt_unlessTheRowStatesAShortcut', () => {
      // Outside Electron the platform is `browser`, which writes chords as Windows does.
      host.items = [
        { id: 'delete', label: 'Delete', chord: 'Mod+Backspace' },
        { id: 'rename', label: 'Rename', chord: 'F2' },
        { id: 'copy', label: 'Copy', chord: 'Mod+C', shortcut: 'Copy key' },
      ];
      fixture.detectChanges();
      open();

      expect(
        Array.from(document.querySelectorAll('.app-menu-panel__item-shortcut')).map(
          (hint: Element): string => hint.textContent.trim(),
        ),
      ).toEqual(['Ctrl+Backspace', 'F2', 'Copy key']);
    });

    it('render_theReturnKey_isDrawnAsAnIcon_notTheEmojiCharacter', () => {
      // macOS renders ↩ as a colour emoji, so the hint draws the key as an icon in its place.
      host.items = [{ id: 'open', label: 'Open', shortcut: '⌘↩' }];
      fixture.detectChanges();
      open();

      const hint: Element | null = document.querySelector('.app-menu-panel__item-shortcut');
      expect(hint?.textContent.trim()).toBe('⌘');
      expect(hint?.querySelector('.ph-key-return')).not.toBeNull();
      expect(hint?.lastElementChild?.tagName).toBe('APP-ICON');
    });

    it('render_aRowWithChildren_opensThemAsANestedPanel', () => {
      host.items = [
        { id: 'options', label: 'Options', children: [{ id: 'nested', label: 'Nested' }] },
      ];
      fixture.detectChanges();
      open();

      expect(rows().map((row: HTMLElement): string => row.textContent?.trim() ?? '')).toEqual([
        'Options',
      ]);

      rows()[0].click();
      fixture.detectChanges();

      // The submenu renders through the same recursive surface template, so its rows are ordinary
      // rows of a second panel rather than anything the parent had to declare.
      expect(document.querySelectorAll('.app-menu-panel').length).toBe(2);
      expect(rows().map((row: HTMLElement): string => row.textContent?.trim() ?? '')).toEqual([
        'Options',
        'Nested',
      ]);
    });

    it('render_everyPanel_isAPopupRatherThanAnInlineMenu', () => {
      host.items = [
        { id: 'options', label: 'Options', children: [{ id: 'nested', label: 'Nested' }] },
      ];
      fixture.detectChanges();
      open();
      rows()[0].click();
      fixture.detectChanges();

      // Each level is instantiated by its own trigger's portal, which is what carries MENU_TRIGGER
      // and MENU_STACK into the `cdkMenu`. Reach one through a wrapper template instead and CDK
      // reads it as an inline menu: it builds its own stack, so nothing can dismiss it and it lays
      // out as a stretched strip. The class is the visible tell, so both levels are checked.
      const panels: NodeListOf<Element> = document.querySelectorAll('.app-menu-panel');
      expect(panels.length).toBe(2);
      panels.forEach((panel: Element): void => {
        expect(panel.classList.contains('cdk-menu-inline')).toBe(false);
      });
    });

    it('hover_aRowWithChildren_beforeThePointerMoves_doesNotOpenIt', () => {
      // #460: a panel that materialises under a stationary cursor makes the browser re-run its
      // hit-testing, and the row it lands on receives a `mouseenter` the user never performed. If that
      // row carries a submenu, clicking a section opens its first entry's submenu alongside it.
      host.items = [
        { id: 'options', label: 'Options', children: [{ id: 'nested', label: 'Nested' }] },
      ];
      fixture.detectChanges();
      open();

      hover(rows()[0]);

      expect(document.querySelectorAll('.app-menu-panel').length).toBe(1);
    });

    it('hover_aRowWithChildren_afterAMoveThatDidNotMove_doesNotOpenIt', () => {
      // The browser's own re-hit-test arrives as a `mousemove` at the position the cursor was already
      // resting at. Reading that as movement would defeat the guard entirely, so identical coordinates
      // are the baseline rather than a move.
      host.items = [
        { id: 'options', label: 'Options', children: [{ id: 'nested', label: 'Nested' }] },
      ];
      fixture.detectChanges();
      open();

      move(120, 80);
      move(120, 80);
      hover(rows()[0]);

      expect(document.querySelectorAll('.app-menu-panel').length).toBe(1);
    });

    it('hover_aRowWithChildren_afterThePointerMoves_opensItsSubmenu', () => {
      // Hover-opening is the wanted behaviour; only the phantom one is not. Once the user has moved,
      // every hover goes straight through.
      host.items = [
        { id: 'options', label: 'Options', children: [{ id: 'nested', label: 'Nested' }] },
      ];
      fixture.detectChanges();
      open();

      move(120, 80);
      move(140, 90);
      hover(rows()[0]);

      expect(document.querySelectorAll('.app-menu-panel').length).toBe(2);
      expect(rows().map((row: HTMLElement): string => row.textContent?.trim() ?? '')).toEqual([
        'Options',
        'Nested',
      ]);
    });

    it('select_aRowWithChildren_emitsNothing', () => {
      host.items = [
        { id: 'options', label: 'Options', children: [{ id: 'nested', label: 'Nested' }] },
      ];
      fixture.detectChanges();
      open();

      rows()[0].click();
      fixture.detectChanges();

      // Choosing a container opens it; only its leaves are actions.
      expect(host.chosen).toEqual([]);

      rows()[1].click();
      fixture.detectChanges();

      expect(host.chosen).toEqual(['nested']);
    });
  });

  describe('actions', () => {
    /**
     * Reads the trailing action buttons rendered across every open panel.
     * @returns Returns the rendered action buttons.
     */
    function actions(): readonly HTMLButtonElement[] {
      return Array.from(
        document.querySelectorAll<HTMLButtonElement>('.app-menu-panel__item-action'),
      );
    }

    it('render_aRowWithoutAnAction_drawsNoActionButton', () => {
      open();

      expect(actions()).toEqual([]);
    });

    it('render_aRowWithAnAction_namesTheButtonForItsRow', () => {
      host.items = [{ id: 'a', label: 'a.ts', action: { icon: Icon.CLOSE, label: 'Close' } }];
      fixture.detectChanges();
      open();

      expect(actions().map((a: HTMLButtonElement): string | null => a.ariaLabel)).toEqual([
        'Close a.ts',
      ]);
    });

    it('click_anAction_emitsItsRowWithoutSelectingItOrClosingTheMenu', () => {
      host.items = [
        { id: 'a', label: 'a.ts', action: { icon: Icon.CLOSE, label: 'Close' } },
        { id: 'b', label: 'b.ts', action: { icon: Icon.CLOSE, label: 'Close' } },
      ];
      fixture.detectChanges();
      open();

      actions()[1].click();
      fixture.detectChanges();

      expect(host.actioned).toEqual(['b']);
      expect(host.chosen).toEqual([]);
      // The menu stays open so the next row can be acted on in turn.
      expect(document.querySelectorAll('.app-menu-panel').length).toBe(1);
    });

    it('delete_onARowWithAnAction_emitsTheAction', () => {
      host.items = [{ id: 'a', label: 'a.ts', action: { icon: Icon.CLOSE, label: 'Close' } }];
      fixture.detectChanges();
      open();

      rows()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      fixture.detectChanges();

      expect(host.actioned).toEqual(['a']);
    });

    it('delete_onARowWithoutAnAction_emitsNothing', () => {
      open();

      rows()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      fixture.detectChanges();

      expect(host.actioned).toEqual([]);
    });
  });
});
