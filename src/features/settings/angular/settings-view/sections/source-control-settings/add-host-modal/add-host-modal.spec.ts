import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ForgeHostAccount } from '@shared/api/forge-types';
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
  public refuse: boolean = false;

  public addHost(pluginId: string, host: string): Promise<ForgeHostAccount | null> {
    this.calls.push(['addHost', pluginId, host]);
    return Promise.resolve(this.refuse ? null : added(host, pluginId));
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

  it('add_saysWhy_whenTheAddressIsRefused', async (): Promise<void> => {
    await open([{ value: 'onixlabs.github', label: 'GitHub' }]);
    forge.refuse = true;
    await typeAddress('not a host');

    button('add-host-confirm')?.click();
    await fixture.whenStable();

    expect(hosts).toEqual([]);
    expect(inDialog('add-host-error')?.textContent).toContain(
      'not a host is not a server address Studio can use.',
    );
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
