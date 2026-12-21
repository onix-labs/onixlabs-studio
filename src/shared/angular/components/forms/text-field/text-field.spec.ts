import { ComponentFixture, TestBed } from '@angular/core/testing';

import {
  TextField,
  TextFieldCompleter,
  TextFieldCompletions,
  TextFieldVariant,
} from './text-field';

describe('TextField', () => {
  let component: TextField;
  let fixture: ComponentFixture<TextField>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TextField],
    }).compileComponents();

    fixture = TestBed.createComponent(TextField);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('value_whenInputTyped_updatesTheModelOnEachKeystroke', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const input: HTMLInputElement | null = element.querySelector<HTMLInputElement>('input');
    if (input !== null) {
      input.value = 'JetBrains Mono';
      input.dispatchEvent(new Event('input'));
    }

    expect(component.value()).toBe('JetBrains Mono');
  });

  it('enter_andEscape_areOfferedAsOutputs_ratherThanLeftToTheCaller', () => {
    const control: HTMLInputElement = (fixture.nativeElement as HTMLElement).querySelector(
      'input',
    )!;
    let committed: number = 0;
    let abandoned: number = 0;
    component.enter.subscribe((): void => void (committed += 1));
    component.escape.subscribe((): void => void (abandoned += 1));

    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(committed).toBe(1);
    expect(abandoned).toBe(1);
  });

  it.each(['shiftKey', 'ctrlKey', 'metaKey', 'altKey'])(
    'enter_andEscape_withModifier_%s_areNotRaised_asKeydownEnterNeverWas',
    (modifier: string) => {
      const control: HTMLInputElement = (fixture.nativeElement as HTMLElement).querySelector(
        'input',
      )!;
      let committed: number = 0;
      let abandoned: number = 0;
      component.enter.subscribe((): void => void (committed += 1));
      component.escape.subscribe((): void => void (abandoned += 1));

      control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', [modifier]: true }));
      control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', [modifier]: true }));

      expect(committed).toBe(0);
      expect(abandoned).toBe(0);
    },
  );

  it('enter_withModifier_stillBubbles_toThePagesOwnChordBindings', () => {
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const control: HTMLInputElement = host.querySelector('input')!;
    let bubbled: number = 0;
    host.addEventListener('keydown', (): void => void (bubbled += 1));

    control.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }),
    );

    expect(bubbled).toBe(1);
  });

  it('enter_andEscape_whileAnInputMethodComposes_belongToTheInputMethod', () => {
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const control: HTMLInputElement = host.querySelector('input')!;
    let committed: number = 0;
    let bubbled: number = 0;
    component.enter.subscribe((): void => void (committed += 1));
    host.addEventListener('keydown', (): void => void (bubbled += 1));

    control.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
    );
    control.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }),
    );

    expect(committed).toBe(0);
    expect(bubbled).toBe(0);
  });

  it('variant_none_dropsTheFieldsOwnBoxSoItFillsWhatFramesIt', () => {
    fixture.componentRef.setInput('variant', 'none');
    fixture.detectChanges();

    // A grid cell already draws the box; a second one inside it reads as a form rather than a grid.
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.classList.contains('text-field--seamless')).toBe(true);
  });

  it('search_wearsItsGlyph_andNamesItself', () => {
    fixture.componentRef.setInput('kind', 'search');
    fixture.componentRef.setInput('ariaLabel', 'Filter the tree');
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.text-field__glyph')).not.toBeNull();
    expect(host.querySelector('input')?.getAttribute('aria-label')).toBe('Filter the tree');
  });

  it('floating_rendersALabelTiedToTheControl', () => {
    fixture.componentRef.setInput('variant', 'floating');
    fixture.componentRef.setInput('label', 'Summary');
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const label: HTMLLabelElement = host.querySelector<HTMLLabelElement>('label')!;
    expect(label.textContent?.trim()).toBe('Summary');
    expect(label.htmlFor).not.toBe('');
    expect(label.htmlFor).toBe(host.querySelector('input')!.id);
  });

  it('floating_withNoPlaceholder_stillCarriesOne', () => {
    fixture.componentRef.setInput('variant', 'floating');
    fixture.detectChanges();

    // The stylesheet tells an empty field from a filled one by whether the placeholder is showing.
    const input: HTMLInputElement = (fixture.nativeElement as HTMLElement).querySelector('input')!;
    expect(input.getAttribute('placeholder')).toBe(' ');
  });

  it('floating_withAPlaceholder_keepsIt', () => {
    fixture.componentRef.setInput('variant', 'floating');
    fixture.componentRef.setInput('placeholder', 'Click to expand');
    fixture.detectChanges();

    const input: HTMLInputElement = (fixture.nativeElement as HTMLElement).querySelector('input')!;
    expect(input.getAttribute('placeholder')).toBe('Click to expand');
  });

  it.each(['outline', 'none', 'inline'] as const)(
    'variant_%s_rendersNoFloatingLabel_andKeepsItsPlaceholder',
    (variant: TextFieldVariant) => {
      fixture.componentRef.setInput('variant', variant);
      fixture.componentRef.setInput('label', 'Summary');
      fixture.componentRef.setInput('placeholder', 'Click to expand');
      fixture.detectChanges();

      const host: HTMLElement = fixture.nativeElement as HTMLElement;
      expect(host.querySelector('label')).toBeNull();
      expect(host.querySelector('input')?.getAttribute('placeholder')).toBe('Click to expand');
    },
  );

  describe('completion (#1667)', () => {
    /**
     * Offers two names after `{{`.
     * @param value The text.
     * @param caret The caret.
     * @returns Returns the suggestions.
     */
    const completer: TextFieldCompleter = (
      value: string,
      caret: number,
    ): TextFieldCompletions | null =>
      value.slice(0, caret).endsWith('{{')
        ? {
            from: caret,
            items: [
              { label: 'host', insert: 'host}}', detail: 'From the environment Dev' },
              { label: 'token', insert: 'token}}' },
            ],
          }
        : null;

    /**
     * Types a value into the field with the caret at its end.
     * @param text The value.
     * @returns Returns the control.
     */
    function type(text: string): HTMLInputElement {
      const input: HTMLInputElement = (fixture.nativeElement as HTMLElement).querySelector(
        'input',
      )!;
      input.value = text;
      input.setSelectionRange(text.length, text.length);
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      return input;
    }

    /**
     * Gets the suggestions shown.
     * @returns Returns their labels.
     */
    function shown(): string[] {
      return [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll('.text-field__completion-label'),
      ].map((item: Element): string => item.textContent ?? '');
    }

    beforeEach(() => {
      fixture.componentRef.setInput('completer', completer);
      fixture.detectChanges();
    });

    it('completer_offersItsSuggestions_whereItSays', () => {
      const input: HTMLInputElement = type('https://{{');

      expect(shown()).toEqual(['host', 'token']);
      expect(input.getAttribute('aria-expanded')).toBe('true');
      expect(type('https://').getAttribute('aria-expanded')).toBe('false');
      expect(shown()).toEqual([]);
    });

    it('enter_takesTheHighlightedSuggestion_ratherThanCommitting', () => {
      let committed: number = 0;
      component.enter.subscribe((): void => void (committed += 1));
      const input: HTMLInputElement = type('a{{');

      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      fixture.detectChanges();

      expect(component.value()).toBe('a{{token}}');
      expect(committed).toBe(0);
      expect(shown()).toEqual([]);
    });

    it('escape_closesTheList_ratherThanAbandoning', () => {
      let abandoned: number = 0;
      component.escape.subscribe((): void => void (abandoned += 1));
      const input: HTMLInputElement = type('{{');

      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      fixture.detectChanges();

      expect(shown()).toEqual([]);
      expect(abandoned).toBe(0);
    });

    it('aPress_onASuggestion_takesIt', () => {
      type('{{');

      (fixture.nativeElement as HTMLElement)
        .querySelectorAll('.text-field__completion')[0]
        .dispatchEvent(new MouseEvent('mousedown', { cancelable: true }));

      expect(component.value()).toBe('{{host}}');
    });

    it('selection_reportsWhatIsSelected_orNull', () => {
      const input: HTMLInputElement = type('https://api.test');

      expect(component.selection()).toBeNull();
      input.setSelectionRange(8, 16);
      expect(component.selection()).toEqual({ start: 8, end: 16 });
    });
  });
});
