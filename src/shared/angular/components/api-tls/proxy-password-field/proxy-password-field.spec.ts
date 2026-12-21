import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiPassphraseStatus } from '@shared/api/api-client-channels';
import { ApiCertificates } from '@shared/angular/services/api-certificates/api-certificates';
import { ProxyPasswordField } from './proxy-password-field';

/**
 * Exposes the field's protected actions to the test.
 */
interface FieldActions {
  readonly draft: { set(value: string): void; (): string };
  save(): Promise<void>;
  forget(): Promise<void>;
}

describe('ProxyPasswordField', () => {
  const key: string = 'socks5://ann@p.test:1080';
  let fixture: ComponentFixture<ProxyPasswordField>;
  let kept: Set<string>;
  let given: [string, string][];

  beforeEach(async () => {
    globalThis.localStorage?.clear();
    TestBed.configureTestingModule({});
    kept = new Set<string>();
    given = [];
    const secrets: ApiCertificates = TestBed.inject(ApiCertificates);
    vi.spyOn(secrets, 'proxyPasswordStatus').mockImplementation(
      (keys: readonly string[]): Promise<ApiPassphraseStatus> =>
        Promise.resolve({
          persistent: true,
          kept: keys.filter((candidate: string): boolean => kept.has(candidate)),
        }),
    );
    vi.spyOn(secrets, 'setProxyPassword').mockImplementation(
      (proxy: string, password: string): Promise<'stored'> => {
        given.push([proxy, password]);
        kept.add(proxy);
        return Promise.resolve('stored');
      },
    );
    vi.spyOn(secrets, 'forgetProxyPassword').mockImplementation((proxy: string): Promise<void> => {
      kept.delete(proxy);
      return Promise.resolve();
    });
    fixture = TestBed.createComponent(ProxyPasswordField);
    fixture.componentRef.setInput('proxyKey', key);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  /**
   * Reads what the field shows.
   * @returns Returns its text.
   */
  function text(): string {
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  /**
   * Gets the field's actions.
   * @returns Returns them.
   */
  function actions(): FieldActions {
    return fixture.componentInstance as unknown as FieldActions;
  }

  it('save_handsThePasswordToMain_andClearsTheField', async () => {
    actions().draft.set('hunter2');

    await actions().save();
    fixture.detectChanges();

    expect(given).toEqual([[key, 'hunter2']]);
    expect(actions().draft()).toBe('');
    expect(text()).toContain('Password saved.');
    expect(text()).not.toContain('hunter2');
  });

  it('forget_hasMainForgetIt', async () => {
    kept.add(key);

    await actions().forget();
    fixture.detectChanges();

    expect(kept.has(key)).toBe(false);
    expect(text()).not.toContain('Password saved.');
  });

  it('withoutAProxyOrUsername_asksForThemFirst_andKeepsNothing', async () => {
    fixture.componentRef.setInput('proxyKey', null);
    fixture.detectChanges();
    actions().draft.set('hunter2');

    await actions().save();

    expect(given).toEqual([]);
    expect(text()).toContain('address and a username first');
  });
});
