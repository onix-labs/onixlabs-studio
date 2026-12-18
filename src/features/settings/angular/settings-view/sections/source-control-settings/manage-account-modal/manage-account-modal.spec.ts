import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ForgeAuthStatus, ForgeHostAccount } from '@shared/api/forge-types';
import { HostingAuthMode } from '@shared/api/hosting-protocol';
import { Forge } from '@shared/angular/services/forge/forge';
import { ModalWindows } from '@shared/angular/services/modal-windows/modal-windows';
import { FakeModalWindows } from '@shared/angular/services/modal-windows/modal-windows.fake';
import { ManageAccountModal } from './manage-account-modal';

/**
 * Builds a host's account.
 * @param status Fields to vary in its status, from signed out.
 * @param overrides Fields to vary in the account.
 * @returns Returns the account.
 */
function account(
  status: Partial<ForgeAuthStatus> = {},
  overrides: Partial<ForgeHostAccount> = {},
): ForgeHostAccount {
  return {
    pluginId: 'onixlabs.github',
    provider: 'GitHub',
    host: 'github.com',
    authModes: ['cli', 'studio'],
    authMode: null,
    status: {
      mode: null,
      authenticated: false,
      hasStoredToken: false,
      identity: null,
      detail: 'Not signed in to github.com.',
      ...status,
    },
    ...overrides,
  };
}

/**
 * A recording stand-in for the forge client. There is deliberately no way to read a token back from
 * it — that is the seam's whole point, and the fake keeps it honest.
 */
class FakeForge {
  public readonly calls: unknown[][] = [];
  public listed: readonly ForgeHostAccount[] = [account()];
  public next: ForgeHostAccount | null = account();

  public hosts(): Promise<readonly ForgeHostAccount[]> {
    this.calls.push(['hosts']);
    return Promise.resolve(this.listed);
  }

  public setAuthMode(
    pluginId: string,
    host: string,
    mode: HostingAuthMode | null,
  ): Promise<ForgeHostAccount | null> {
    this.calls.push(['setAuthMode', pluginId, host, mode]);
    return Promise.resolve(this.next);
  }

  public failure: Error | null = null;

  public setToken(pluginId: string, host: string, token: string): Promise<ForgeHostAccount | null> {
    this.calls.push(['setToken', pluginId, host, token]);
    return this.failure === null ? Promise.resolve(this.next) : Promise.reject(this.failure);
  }

  public clearToken(pluginId: string, host: string): Promise<ForgeHostAccount | null> {
    this.calls.push(['clearToken', pluginId, host]);
    return Promise.resolve(this.next);
  }
}

describe('ManageAccountModal', () => {
  let fixture: ComponentFixture<ManageAccountModal>;
  let forge: FakeForge;
  let windows: FakeModalWindows;
  let closed: number;
  let changed: ForgeHostAccount[];

  /**
   * Finds an element in the dialog.
   * @param testId The element's test id.
   * @returns Returns the element, or null when the dialog is closed or lacks it.
   */
  function inDialog(testId: string): HTMLElement | null {
    return windows.contentHost?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null;
  }

  /**
   * Gets one of the dialog's buttons.
   * @param testId The button's test id.
   * @returns Returns the button element, or null.
   */
  function button(testId: string): HTMLButtonElement | null {
    return inDialog(testId)?.querySelector('button') ?? null;
  }

  /**
   * Presses one of the dialog's buttons and lets what it starts finish.
   * @param testId The button's test id.
   */
  async function press(testId: string): Promise<void> {
    button(testId)?.click();
    await fixture.whenStable();
  }

  /**
   * Types into the token field.
   * @param text The text.
   */
  async function typeToken(text: string): Promise<void> {
    const field: HTMLInputElement | null =
      inDialog('manage-account-token')?.querySelector('input') ?? null;
    field!.value = text;
    field!.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }

  /**
   * Chooses a way of signing in.
   * @param value The dropdown value.
   */
  async function choose(value: string): Promise<void> {
    const select: HTMLSelectElement | null =
      inDialog('manage-account-sign-in')?.querySelector('select') ?? null;
    select!.value = value;
    select!.dispatchEvent(new Event('change'));
    await fixture.whenStable();
  }

  /**
   * Opens the dialog on a host.
   * @param host The host.
   */
  async function open(host: ForgeHostAccount): Promise<void> {
    fixture.componentRef.setInput('account', host);
    await fixture.whenStable();
  }

  beforeEach(async (): Promise<void> => {
    forge = new FakeForge();
    windows = new FakeModalWindows();
    closed = 0;
    changed = [];
    await TestBed.configureTestingModule({
      imports: [ManageAccountModal],
      providers: [
        { provide: Forge, useValue: forge },
        { provide: ModalWindows, useValue: windows },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ManageAccountModal);
    fixture.componentInstance.closed.subscribe((): void => void (closed += 1));
    fixture.componentInstance.changed.subscribe(
      (next: ForgeHostAccount): void => void changed.push(next),
    );
    fixture.componentRef.setInput('account', null);
    await fixture.whenStable();
  });

  it('isClosed_whileNoHostIsGiven', (): void => {
    expect(windows.openWindows).toBe(0);
  });

  it('opens_namingTheHostAndWhatItSays', async (): Promise<void> => {
    await open(account({ detail: 'Signed in as matthew.', authenticated: true }));

    expect(windows.contentHost?.textContent).toContain('Manage Account');
    expect(inDialog('manage-account-host')?.textContent).toContain('GitHub · github.com');
    expect(inDialog('manage-account-status')?.textContent).toContain('Signed in as matthew.');
  });

  it('offersAutomaticThenEachModeThePluginDeclares_inPlainWords', async (): Promise<void> => {
    await open(account());

    const labels: readonly string[] = [
      ...(inDialog('manage-account-sign-in')?.querySelectorAll('option') ?? []),
    ].map((option: HTMLOptionElement): string => option.textContent?.trim() ?? '');

    expect(labels).toEqual(['Automatic', 'Command Line', 'Token']);
  });

  it('hidesSignInWith_whenThePluginHasOneWay', async (): Promise<void> => {
    await open(account({}, { authModes: ['studio'] }));

    expect(inDialog('manage-account-sign-in')).toBeNull();
    expect(inDialog('manage-account-token')).not.toBeNull();
  });

  it('hidesTheToken_whenCommandLineIsChosen', async (): Promise<void> => {
    await open(account());

    await choose('cli');

    expect(inDialog('manage-account-token')).toBeNull();
    expect(inDialog('manage-account-explanation')?.textContent).toContain(
      "login of the host's command-line tool",
    );
  });

  it('hidesTheTokenAndClear_whenThePluginTakesNone', async (): Promise<void> => {
    await open(account({}, { authModes: ['cli'] }));

    expect(inDialog('manage-account-token')).toBeNull();
    expect(inDialog('manage-account-clear')).toBeNull();
  });

  it('putsTheButtonsInTheRuledOrder', async (): Promise<void> => {
    // Save (solid), Recheck (ghost), Clear (red ghost), Cancel (borderless), as ruled in the outline
    // button pass.
    await open(account());

    const labels: readonly string[] = [...(windows.contentHost?.querySelectorAll('button') ?? [])]
      .map((element: HTMLButtonElement): string => element.textContent?.trim() ?? '')
      .filter((label: string): boolean => ['Save', 'Recheck', 'Clear', 'Cancel'].includes(label));

    expect(labels).toEqual(['Save', 'Recheck', 'Clear', 'Cancel']);
  });

  it('cannotSave_untilSomethingChanges', async (): Promise<void> => {
    await open(account());

    expect(button('manage-account-save')?.disabled).toBe(true);
    await typeToken('   ');
    expect(button('manage-account-save')?.disabled).toBe(true);
    await typeToken('ghp_token');
    expect(button('manage-account-save')?.disabled).toBe(false);
  });

  it('save_storesTheToken_andClosesOnceTheHostAcceptsIt', async (): Promise<void> => {
    await open(account());
    forge.next = account({ authenticated: true, mode: 'studio', hasStoredToken: true });
    await typeToken('ghp_token');

    await press('manage-account-save');

    expect(forge.calls).toEqual([['setToken', 'onixlabs.github', 'github.com', 'ghp_token']]);
    expect(changed.at(-1)?.status.authenticated).toBe(true);
    expect(closed).toBe(1);
  });

  it('save_staysOpenSayingWhy_whenTheHostRefuses', async (): Promise<void> => {
    // A mistyped token is seen where it was typed, not discovered later on the page.
    await open(account());
    forge.next = account({ hasStoredToken: true, detail: 'github.com refused the token.' });
    await typeToken('ghp_wrong');

    await press('manage-account-save');

    expect(closed).toBe(0);
    expect(inDialog('manage-account-status')?.textContent).toContain('refused the token');
    // The draft is emptied either way: a stored token has no business staying in a field.
    expect(inDialog('manage-account-token')?.querySelector('input')!.value).toBe('');
  });

  it('save_sendsTheChoice_andNullForAutomatic', async (): Promise<void> => {
    await open(account({}, { authMode: 'cli' }));
    forge.next = account({ authenticated: true, mode: 'cli' });

    await choose('automatic');
    await press('manage-account-save');

    expect(forge.calls).toEqual([['setAuthMode', 'onixlabs.github', 'github.com', null]]);
  });

  it('save_appliesTheChoiceBeforeTheToken', async (): Promise<void> => {
    await open(account());
    forge.next = account({ authenticated: true, mode: 'studio' }, { authMode: 'studio' });

    await choose('studio');
    await typeToken('ghp_token');
    await press('manage-account-save');

    expect(forge.calls).toEqual([
      ['setAuthMode', 'onixlabs.github', 'github.com', 'studio'],
      ['setToken', 'onixlabs.github', 'github.com', 'ghp_token'],
    ]);
  });

  it('cannotClear_withoutAStoredToken', async (): Promise<void> => {
    // A command-line login is not clearable from here — that is the tool's own business.
    await open(account({ authenticated: true, mode: 'cli', hasStoredToken: false }));

    expect(button('manage-account-clear')?.disabled).toBe(true);
  });

  it('clear_deletesTheStoredToken_andShowsWhatIsLeft', async (): Promise<void> => {
    await open(account({ authenticated: true, mode: 'studio', hasStoredToken: true }));
    forge.next = account({
      authenticated: true,
      mode: 'cli',
      hasStoredToken: false,
      detail: 'Signed in with gh as matthew.',
    });

    await press('manage-account-clear');

    expect(forge.calls).toEqual([['clearToken', 'onixlabs.github', 'github.com']]);
    expect(inDialog('manage-account-status')?.textContent).toContain('Signed in with gh');
    expect(closed).toBe(0);
  });

  it('recheck_asksTheHostAgain_andShowsTheAnswer', async (): Promise<void> => {
    await open(account());
    forge.listed = [account({ authenticated: true, detail: 'Signed in as matthew.' })];

    await press('manage-account-recheck');

    expect(forge.calls).toEqual([['hosts']]);
    expect(inDialog('manage-account-status')?.textContent).toContain('Signed in as matthew.');
    expect(changed).toHaveLength(1);
  });

  it('closes_whenThePluginNoLongerServesTheHost', async (): Promise<void> => {
    await open(account());
    forge.listed = [];

    await press('manage-account-recheck');

    expect(closed).toBe(1);
  });

  it('cancel_closesWithoutChangingAnything', async (): Promise<void> => {
    await open(account());
    await typeToken('ghp_token');

    await press('manage-account-cancel');

    expect(forge.calls).toEqual([]);
    expect(closed).toBe(1);
  });

  it('reopeningAfterCancel_showsAnEmptyTokenField', async (): Promise<void> => {
    const host: ForgeHostAccount = account();
    await open(host);
    await typeToken('ghp_token');
    await press('manage-account-cancel');
    fixture.componentRef.setInput('account', null);
    await fixture.whenStable();

    await open(host);

    expect(inDialog('manage-account-token')?.querySelector('input')!.value).toBe('');
  });

  it('save_whenTheCallFailsOutright_saysWhy_andEmptiesTheToken', async (): Promise<void> => {
    // Secure storage can be unavailable (a Linux desktop without a keyring): say so where the token
    // was typed, rather than nothing happening.
    await open(account());
    forge.failure = new Error(
      "Error invoking remote method 'forge:set-token': Error: Secure storage is not available.",
    );
    await typeToken('ghp_token');

    await press('manage-account-save');

    expect(inDialog('manage-account-status')?.textContent?.trim()).toBe(
      "That didn't work: Secure storage is not available.",
    );
    expect(inDialog('manage-account-token')?.querySelector('input')!.value).toBe('');
    expect(closed).toBe(0);
    expect(button('manage-account-save')?.disabled).toBe(true);
  });

  it('recheck_afterAFailure_showsTheHostsOwnStatusAgain', async (): Promise<void> => {
    await open(account());
    forge.failure = new Error('Secure storage is not available.');
    await typeToken('ghp_token');
    await press('manage-account-save');
    forge.listed = [account({ authenticated: true, detail: 'Signed in as matthew.' })];

    await press('manage-account-recheck');

    expect(inDialog('manage-account-status')?.textContent).toContain('Signed in as matthew.');
  });
});
