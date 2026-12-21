import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PasswordField } from './password-field';

describe('PasswordField', () => {
  let component: PasswordField;
  let fixture: ComponentFixture<PasswordField>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PasswordField],
    }).compileComponents();

    fixture = TestBed.createComponent(PasswordField);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('render_whenShown_masksTheInput', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const input: HTMLInputElement | null = element.querySelector<HTMLInputElement>('input');

    expect(input?.type).toBe('password');
  });

  it('value_whenInput_updatesTheModel', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const input: HTMLInputElement | null = element.querySelector<HTMLInputElement>('input');
    if (input !== null) {
      input.value = 'sk-ant-secret';
      input.dispatchEvent(new Event('input'));
    }

    expect(component.value()).toBe('sk-ant-secret');
  });

  it('floating_namesTheField_withALabelTiedToIt', async () => {
    fixture.componentRef.setInput('label', 'Passphrase');
    await fixture.whenStable();

    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const label: HTMLLabelElement | null = element.querySelector('label');
    expect(element.classList.contains('password-field--floating')).toBe(true);
    expect(label?.textContent).toBe('Passphrase');
    expect(label?.htmlFor).toBe(element.querySelector('input')?.id);
  });

  it('plain_hasNoLabel', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('label')).toBeNull();
    expect(element.classList.contains('password-field--floating')).toBe(false);
  });

  it('revealable_offersAButtonThatShowsAndHidesWhatWasTyped', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('app-button')).toBeNull();

    fixture.componentRef.setInput('revealable', true);
    fixture.detectChanges();
    const toggle: HTMLButtonElement = element.querySelector('app-button button')!;
    toggle.click();
    fixture.detectChanges();

    expect(element.querySelector('input')?.type).toBe('text');

    toggle.click();
    fixture.detectChanges();

    expect(element.querySelector('input')?.type).toBe('password');
  });

  it('enter_isRaised_unlessAModifierIsHeld', () => {
    let committed: number = 0;
    component.enter.subscribe((): void => void (committed += 1));
    const input: HTMLInputElement = (fixture.nativeElement as HTMLElement).querySelector('input')!;

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));

    expect(committed).toBe(1);
  });
});
