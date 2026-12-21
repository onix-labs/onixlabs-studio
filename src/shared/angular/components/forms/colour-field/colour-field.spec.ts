import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ColourField } from './colour-field';

describe('ColourField', () => {
  let component: ColourField;
  let fixture: ComponentFixture<ColourField>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ColourField],
    }).compileComponents();

    fixture = TestBed.createComponent(ColourField);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => {
    fixture.destroy();
  });

  /**
   * Gets the field's button.
   * @returns Returns the button.
   */
  function button(): HTMLButtonElement {
    return (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button')!;
  }

  /**
   * Gets the open picker's element, from the overlay container.
   * @returns Returns the picker, or null when none is open.
   */
  function picker(): HTMLElement | null {
    return document.querySelector<HTMLElement>('app-colour-picker');
  }

  it('render_whenItHasAColour_showsTheColour', () => {
    fixture.componentRef.setInput('value', '#ff0000');
    fixture.detectChanges();

    expect(button().textContent?.trim()).toBe('#ff0000');
    expect(button().classList.contains('colour-field--unset')).toBe(false);
  });

  it('render_whenItHasNoColour_showsThePlaceholderAndTheUnsetLabel', () => {
    fixture.componentRef.setInput('placeholder', '#00ff00');
    fixture.componentRef.setInput('unsetLabel', 'Theme');
    fixture.detectChanges();

    expect(button().textContent?.trim()).toBe('Theme');
    expect(button().classList.contains('colour-field--unset')).toBe(true);
    const swatch: HTMLElement = button().querySelector<HTMLElement>('.colour-field__swatch')!;
    expect(swatch.style.background).toBe('rgb(0, 255, 0)');
  });

  /**
   * Clicks one of the open picker's buttons.
   * @param label The button's text.
   */
  function clickPicker(label: string): void {
    const target: HTMLElement | undefined = [
      ...picker()!.querySelectorAll<HTMLElement>('button'),
    ].find((candidate: HTMLElement): boolean => candidate.textContent?.trim() === label);
    target?.click();
    fixture.detectChanges();
  }

  it('open_thenApply_setsTheColourAsOpaqueHex', () => {
    fixture.componentRef.setInput('value', '#336699');
    fixture.detectChanges();
    button().click();
    fixture.detectChanges();
    expect(picker()).not.toBeNull();

    clickPicker('Apply');

    expect(component.value()).toBe('#336699');
    expect(picker()).toBeNull();
  });

  it('open_whenItHasNoColour_startsFromThePlaceholder', () => {
    fixture.componentRef.setInput('placeholder', '#00ff00');
    fixture.detectChanges();
    button().click();
    fixture.detectChanges();

    clickPicker('Apply');

    expect(component.value()).toBe('#00ff00');
  });

  it('open_thenCancel_leavesTheColour', () => {
    fixture.componentRef.setInput('value', '#336699');
    fixture.detectChanges();
    button().click();
    fixture.detectChanges();

    clickPicker('Cancel');

    expect(component.value()).toBe('#336699');
    expect(picker()).toBeNull();
  });

  it('render_namesTheFieldWithWhatItHolds_andSaysWhenThePickerIsOpen', () => {
    fixture.componentRef.setInput('ariaLabel', 'Keywords in C#');
    fixture.componentRef.setInput('unsetLabel', 'Theme');
    fixture.detectChanges();
    expect(button().getAttribute('aria-label')).toBe('Keywords in C#, Theme');
    expect(button().getAttribute('aria-expanded')).toBe('false');

    fixture.componentRef.setInput('value', '#ff0000');
    fixture.detectChanges();
    expect(button().getAttribute('aria-label')).toBe('Keywords in C#, #ff0000');

    button().click();
    fixture.detectChanges();
    expect(button().getAttribute('aria-expanded')).toBe('true');
    clickPicker('Cancel');
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('open_whenDisabled_opensNothing', () => {
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    button().click();
    fixture.detectChanges();

    expect(picker()).toBeNull();
  });
});
