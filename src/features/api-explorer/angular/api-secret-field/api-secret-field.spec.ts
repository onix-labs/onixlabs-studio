import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ApiSecrets, ApiSecretState } from '../api-secrets/api-secrets';
import { ApiSecretField } from './api-secret-field';

/**
 * A stand-in for the secrets kept on this computer.
 */
class FakeSecrets {
  /**
   * Holds the values kept, by key.
   */
  public readonly kept: Map<string, string> = new Map<string, string>();

  /**
   * Holds whether the main process has said what is kept.
   */
  public readonly checked: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Gets whether a value is kept across launches.
   */
  public readonly persistent: WritableSignal<boolean | null> = signal<boolean | null>(true);

  /**
   * Holds the keys read.
   */
  public readonly reads: string[] = [];

  /**
   * Says what is known of a secret.
   * @param key The key.
   * @returns Returns its state.
   */
  public state(key: string): ApiSecretState {
    if (!this.checked()) {
      return 'unknown';
    }
    return this.kept.has(key) ? 'kept' : 'missing';
  }

  /**
   * Keeps a value.
   * @param key The key.
   * @param value The value.
   * @returns Returns true.
   */
  public store(key: string, value: string): Promise<boolean> {
    this.kept.set(key, value);
    return Promise.resolve(true);
  }

  /**
   * Reads values.
   * @param keys The keys.
   * @returns Returns those kept.
   */
  public read(keys: readonly string[]): Promise<ReadonlyMap<string, string>> {
    this.reads.push(...keys);
    return Promise.resolve(
      new Map<string, string>(
        keys.flatMap((key: string): [string, string][] => {
          const value: string | undefined = this.kept.get(key);
          return value === undefined ? [] : [[key, value]];
        }),
      ),
    );
  }
}

describe('ApiSecretField', () => {
  let fixture: ComponentFixture<ApiSecretField>;
  let secrets: FakeSecrets;

  /**
   * Gets the field's input.
   * @returns Returns it.
   */
  function input(): HTMLInputElement {
    return (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input')!;
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    secrets = new FakeSecrets();
    await TestBed.configureTestingModule({
      imports: [ApiSecretField],
      providers: [{ provide: ApiSecrets, useValue: secrets }],
    }).compileComponents();
    fixture = TestBed.createComponent(ApiSecretField);
    fixture.componentRef.setInput('secretKey', 'global/g');
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('render_isMaskedAndEmpty_andSaysWhenTheSecretIsMissingHere', () => {
    expect(input().type).toBe('password');
    expect(input().value).toBe('');
    expect(input().placeholder).toContain('Not on this computer');
    expect(secrets.reads).toEqual([]);
  });

  it('render_whenKept_saysSo_withoutReadingTheValue', () => {
    secrets.kept.set('global/g', 'v');
    secrets.checked.set(false);
    fixture.detectChanges();
    secrets.checked.set(true);
    fixture.detectChanges();

    expect(input().placeholder).toBe('Kept on this computer');
    expect(input().value).toBe('');
    expect(secrets.reads).toEqual([]);
  });

  it('typing_keepsTheValueOnceTypingPauses', async () => {
    input().value = 'typed';
    input().dispatchEvent(new Event('input'));

    expect(secrets.kept.has('global/g')).toBe(false);
    await vi.advanceTimersByTimeAsync(500);

    expect(secrets.kept.get('global/g')).toBe('typed');
  });

  it('reveal_readsTheValueAndShowsIt_andHidingLetsItGo', async () => {
    secrets.kept.set('global/g', 'kept-value');
    const reveal: HTMLElement = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      '[data-testid="secret-field-reveal"] button',
    )!;

    reveal.click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    expect(input().type).toBe('text');
    expect(input().value).toBe('kept-value');

    reveal.click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    expect(input().type).toBe('password');
    expect(input().value).toBe('');
  });
});
