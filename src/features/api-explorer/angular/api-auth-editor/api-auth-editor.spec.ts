import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Settings } from '@shared/angular/services/settings/settings';
import type { ApiOAuth2Outcome, ApiOAuth2Status, ResolvedOAuth2 } from '@shared/api/api-auth-types';
import type { ApiRequest, HttpAuth, HttpOutcome } from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { blankAuth } from '../api-workspace/api-request-scopes';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiAuthEditor } from './api-auth-editor';

/**
 * A stand-in engine that keeps one token.
 */
class FakeHttp {
  /**
   * Holds what the main process keeps.
   */
  public status: ApiOAuth2Status = { state: 'none', masked: '', refreshable: false };

  /**
   * Holds the OAuth 2.0 auths a token was got for.
   */
  public readonly got: ResolvedOAuth2[] = [];

  /**
   * Gets a token.
   * @param request The request.
   * @returns Returns the token's status.
   */
  public oauth2Token(request: { readonly signing?: unknown }): Promise<ApiOAuth2Outcome> {
    this.got.push(request.signing as ResolvedOAuth2);
    this.status = { state: 'valid', masked: '••••wxyz', refreshable: false };
    return Promise.resolve({ ok: true, status: this.status });
  }

  /**
   * Reports what is kept.
   * @returns Returns the status.
   */
  public oauth2Status(): Promise<ApiOAuth2Status> {
    return Promise.resolve(this.status);
  }

  /**
   * Forgets the token.
   * @returns Returns a promise resolving once forgotten.
   */
  public oauth2Forget(): Promise<void> {
    this.status = { state: 'none', masked: '', refreshable: false };
    return Promise.resolve();
  }

  /**
   * Sends nothing.
   * @returns Returns a failure.
   */
  public send(): Promise<HttpOutcome> {
    return Promise.resolve({
      kind: 'failure',
      id: '',
      message: 'no',
      cancelled: false,
      durationMs: 0,
    });
  }
}

describe('ApiAuthEditor (#1668)', () => {
  let fixture: ComponentFixture<ApiAuthEditor>;
  let workspace: ApiWorkspace;
  let http: FakeHttp;
  let request: ApiRequest;
  let changes: Record<string, string | boolean>[];

  /**
   * Shows an auth in the editor.
   * @param auth The auth.
   */
  async function show(auth: HttpAuth): Promise<void> {
    fixture.componentRef.setInput('auth', auth);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  /**
   * Finds the test ids of the editor's fields.
   * @returns Returns them, in order.
   */
  function fieldIds(): readonly string[] {
    return [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid^="auth-"]'),
    ].map((element: Element): string => element.getAttribute('data-testid') ?? '');
  }

  beforeEach(() => {
    globalThis.localStorage?.clear();
    http = new FakeHttp();
    TestBed.configureTestingModule({
      providers: [ApiWorkspace, { provide: ApiHttp, useValue: http }],
    });
    TestBed.inject(Settings).set('apiExplorer.sampleContent', false);
    workspace = TestBed.inject(ApiWorkspace);
    request = workspace.addRequest(workspace.addCollection('Shop').id, {
      url: 'https://api.test/',
    });
    fixture = TestBed.createComponent(ApiAuthEditor);
    fixture.componentRef.setInput('tokenTarget', { requestId: request.id });
    changes = [];
    fixture.componentInstance.fieldsChange.subscribe(
      (change: Record<string, string | boolean>): void => {
        changes.push(change);
      },
    );
  });

  afterEach(() => {
    globalThis.localStorage?.clear();
  });

  it('options_offerEveryScheme', async () => {
    await show({ kind: 'none' });

    const labels: readonly string[] = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll('option'),
    ].map((option: HTMLOptionElement): string => option.textContent?.trim() ?? '');

    expect(labels).toEqual(
      expect.arrayContaining(['OAuth 2.0', 'Digest', 'AWS Signature', 'OAuth 1.0']),
    );
  });

  it('oauth2_clientCredentials_showsOnlyTheFieldsThatGrantUses', async () => {
    await show({ ...blankAuth('oauth2'), grant: 'client-credentials' } as HttpAuth);

    expect(fieldIds()).toEqual([
      'auth-scheme',
      'auth-grant',
      'auth-tokenUrl',
      'auth-clientId',
      'auth-clientSecret',
      'auth-scope',
      'auth-client-auth',
    ]);
  });

  it('oauth2_password_asksForTheUsersCredentials', async () => {
    await show({ ...blankAuth('oauth2'), grant: 'password' } as HttpAuth);

    expect(fieldIds()).toEqual(expect.arrayContaining(['auth-username', 'auth-password']));
    expect(fieldIds()).not.toContain('auth-authUrl');
  });

  it('secretFields_areTypedIntoPasswordFields', async () => {
    await show(blankAuth('aws-sigv4'));

    const secret: Element | null = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="auth-secretAccessKey"]',
    );

    expect(secret?.tagName.toLowerCase()).toBe('app-password-field');
  });

  it('pkce_isReportedAsASwitch', async () => {
    await show(blankAuth('oauth2'));

    const box: HTMLInputElement = (fixture.nativeElement as HTMLElement).querySelector(
      'input[type="checkbox"]',
    )!;
    box.checked = false;
    box.dispatchEvent(new Event('change'));

    expect(changes).toEqual([{ pkce: false }]);
  });

  it('tokenRow_getsANewToken_andShowsItMasked', async () => {
    workspace.updateRequest(request.id, {
      auth: {
        ...blankAuth('oauth2'),
        grant: 'client-credentials',
        tokenUrl: 'https://t',
      } as HttpAuth,
    });
    await show(workspace.request(request.id)!.auth);
    const button: HTMLElement = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="oauth2-get-token"] button',
    )!;

    button.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const status: string =
      (fixture.nativeElement as HTMLElement)
        .querySelector('[data-testid="oauth2-token-status"]')
        ?.textContent?.trim() ?? '';
    expect([http.got.length, http.got[0]?.acquire, status]).toEqual([
      1,
      true,
      expect.stringContaining('••••wxyz'),
    ]);
  });

  it('inherit_ofOAuth2_offersTheTokenRow', async () => {
    fixture.componentRef.setInput('inheritsToken', true);
    fixture.componentRef.setInput('inheritedKind', 'OAuth 2.0');
    fixture.componentRef.setInput('inheritedFrom', 'Shop');

    await show({ kind: 'inherit' });

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[data-testid="oauth2-token"]'),
    ).not.toBeNull();
  });
});
