import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AddHostResult, ForgeHostAccount } from '@shared/api/forge-types';
import { DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { Forge } from '@shared/angular/services/forge/forge';
import { ModalWindows } from '@shared/angular/services/modal-windows/modal-windows';
import { FakeModalWindows } from '@shared/angular/services/modal-windows/modal-windows.fake';
import { AddHostModal } from './add-host-modal';

/**
 * Builds the host the main process answers an Add with.
 * @param host The host's name.
 * @param pluginId The plugin serving it.
 * @returns Returns the account.
 */
function added(host: string, pluginId: string = 'onixlabs.github'): ForgeHostAccount {
  return {
    pluginId,
    provider: 'GitHub',
    host,
    authModes: ['cli', 'studio'],
    authMode: null,
    custom: true,
    customHosts: true,
    status: {
      mode: null,
      authenticated: false,
      hasStoredToken: false,
      identity: null,
      detail: `Not signed in to ${host}.`,
    },
  };
}

/**
 * A recording stand-in for the forge client's Add Host.
 */
class FakeForge {
  public readonly calls: unknown[][] = [];
  public refusal: AddHostResult | null = null;
  public failure: Error | null = null;
  public pending: (() => void) | null = null;
  public hold: boolean = false;

  public addHost(pluginId: string, host: string): Promise<AddHostResult> {
    this.calls.push(['addHost', pluginId, host]);
    if (this.failure !== null) {
      return Promise.reject(this.failure);
    }
    const result: AddHostResult = this.refusal ?? { ok: true, account: added(host, pluginId) };
    if (this.hold) {
      return new Promise<AddHostResult>((resolve: (value: AddHostResult) => void): void => {
        this.pending = (): void => resolve(result);
      });
    }
    return Promise.resolve(result);
  }
}

describe('AddHostModal', () => {
  let fixture: ComponentFixture<AddHostModal>;
  let forge: FakeForge;
  let windows: FakeModalWindows;
  let closed: number;
  let hosts: ForgeHostAccount[];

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
   * Types a server address.
   * @param text The text.
   */
  async function typeAddress(text: string): Promise<void> {
    const field: HTMLInputElement | null =
      inDialog('add-host-address')?.querySelector('input') ?? null;
    field!.value = text;
    field!.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }

  /**
   * Opens the dialog offering the given plugins.
   * @param plugins The plugins that may serve the host.
   */
  async function open(plugins: readonly DropdownOption[]): Promise<void> {
    fixture.componentRef.setInput('plugins', plugins);
    await fixture.whenStable();
  }

  beforeEach(async (): Promise<void> => {
    forge = new FakeForge();
    windows = new FakeModalWindows();
    closed = 0;
    hosts = [];
    await TestBed.configureTestingModule({
      imports: [AddHostModal],
      providers: [
        { provide: Forge, useValue: forge },
        { provide: ModalWindows, useValue: windows },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AddHostModal);
    fixture.componentInstance.closed.subscribe((): void => void (closed += 1));
    fixture.componentInstance.added.subscribe(
      (account: ForgeHostAccount): void => void hosts.push(account),
    );
    fixture.componentRef.setInput('plugins', []);
    await fixture.whenStable();
  });

  it('isClosed_whileNoPluginIsOffered', (): void => {
    expect(windows.openWindows).toBe(0);
  });

  it('asksOnlyForTheAddress_whenOnePluginQualifies', async (): Promise<void> => {
    await open([{ value: 'onixlabs.github', label: 'GitHub' }]);

    expect(windows.contentHost?.textContent).toContain('Add Host');
    expect(inDialog('add-host-address')).not.toBeNull();
    expect(inDialog('add-host-served-by')).toBeNull();
  });

  it('asksWhichPluginServesIt_whenSeveralQualify', async (): Promise<void> => {
    await open([
      { value: 'onixlabs.github', label: 'GitHub' },
      { value: 'example.forgejo', label: 'Forgejo' },
    ]);

    expect(inDialog('add-host-served-by')).not.toBeNull();
  });

  it('cannotAdd_untilAnAddressIsTyped', async (): Promise<void> => {
    await open([{ value: 'onixlabs.github', label: 'GitHub' }]);

    expect(button('add-host-confirm')?.disabled).toBe(true);
    await typeAddress('  ');
    expect(button('add-host-confirm')?.disabled).toBe(true);
    await typeAddress('github.example.com');
    expect(button('add-host-confirm')?.disabled).toBe(false);
  });

  it('add_addsTheTrimmedAddressForTheChosenPlugin_andHandsTheHostBack', async (): Promise<void> => {
    await open([
      { value: 'onixlabs.github', label: 'GitHub' },
      { value: 'example.forgejo', label: 'Forgejo' },
    ]);
    const select: HTMLSelectElement | null =
      inDialog('add-host-served-by')?.querySelector('select') ?? null;
    select!.value = 'example.forgejo';
    select!.dispatchEvent(new Event('change'));
    await typeAddress('  git.example.com ');

    button('add-host-confirm')?.click();
    await fixture.whenStable();

    expect(forge.calls).toEqual([['addHost', 'example.forgejo', 'git.example.com']]);
    expect(hosts.map((account: ForgeHostAccount): string => account.host)).toEqual([
      'git.example.com',
    ]);
  });

  /**
   * Adds the address typed, refused for a reason, and reads what the dialog says.
   * @param typed The address.
   * @param refusal The refusal the main process answers with.
   * @returns Returns the text of the dialog's error.
   */
  async function refusedWith(typed: string, refusal: AddHostResult): Promise<string> {
    await open([{ value: 'onixlabs.github', label: 'GitHub' }]);
    forge.refusal = refusal;
    await typeAddress(typed);

    button('add-host-confirm')?.click();
    await fixture.whenStable();

    return inDialog('add-host-error')?.textContent?.trim() ?? '';
  }

  it('add_saysWhatIsWrong_whenTheAddressIsNotAHost', async (): Promise<void> => {
    const said: string = await refusedWith('not a host', { ok: false, reason: 'not-a-host' });

    expect(hosts).toEqual([]);
    expect(said).toContain("not a host isn't a server address");
  });

  it('add_asksForHttps_whenTheAddressIsHttp', async (): Promise<void> => {
    expect(
      await refusedWith('http://git.example.com', { ok: false, reason: 'insecure' }),
    ).toContain('Use an https:// address');
  });

  it('add_asksForPunycode_whenTheNameIsNotAscii', async (): Promise<void> => {
    expect(await refusedWith('bücher.example.com', { ok: false, reason: 'unicode' })).toContain(
      'punycode',
    );
  });

  it('add_namesThePort_whenItIsOutOfRange', async (): Promise<void> => {
    expect(await refusedWith('git.example.com:0', { ok: false, reason: 'port' })).toContain(
      '1 to 65535',
    );
  });

  it('add_namesThePlugin_whenAnotherAlreadyServesTheHost', async (): Promise<void> => {
    expect(
      await refusedWith('git.example.com', {
        ok: false,
        reason: 'served-elsewhere',
        servedBy: 'Forgejo',
      }),
    ).toBe('git.example.com is already served by Forgejo.');
  });

  it('add_saysWhy_whenTheCallFailsOutright', async (): Promise<void> => {
    await open([{ value: 'onixlabs.github', label: 'GitHub' }]);
    forge.failure = new Error(
      "Error invoking remote method 'forge:add-host': Error: The hosts file could not be written.",
    );
    await typeAddress('git.example.com');

    button('add-host-confirm')?.click();
    await fixture.whenStable();

    expect(hosts).toEqual([]);
    expect(inDialog('add-host-error')?.textContent?.trim()).toBe(
      "That didn't work: The hosts file could not be written.",
    );
    expect(button('add-host-confirm')?.disabled).toBe(false);
  });

  it('escape_whileAnAddIsInFlight_isIgnored_andTheAddFinishes', async (): Promise<void> => {
    // Escape mid-Add must not leave the host added with no way into signing in to it.
    await open([{ value: 'onixlabs.github', label: 'GitHub' }]);
    forge.hold = true;
    await typeAddress('git.example.com');
    button('add-host-confirm')?.click();
    await fixture.whenStable();

    inDialog('add-host-address')
      ?.querySelector('input')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(closed).toBe(0);

    forge.pending?.();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(hosts.map((account: ForgeHostAccount): string => account.host)).toEqual([
      'git.example.com',
    ]);
  });

  it('windowClosedWhileAnAddIsInFlight_stillHandsTheHostBack', async (): Promise<void> => {
    await open([{ value: 'onixlabs.github', label: 'GitHub' }]);
    forge.hold = true;
    await typeAddress('git.example.com');
    button('add-host-confirm')?.click();
    await fixture.whenStable();

    windows.notifyClosed();
    forge.pending?.();
    await fixture.whenStable();

    expect(hosts.map((account: ForgeHostAccount): string => account.host)).toEqual([
      'git.example.com',
    ]);
  });

  it('cancel_closesWithoutAdding', async (): Promise<void> => {
    await open([{ value: 'onixlabs.github', label: 'GitHub' }]);
    await typeAddress('github.example.com');

    button('add-host-cancel')?.click();
    await fixture.whenStable();

    expect(forge.calls).toEqual([]);
    expect(closed).toBe(1);
  });
});
