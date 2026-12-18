import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AddHostResult, ForgeHostAccount } from '@shared/api/forge-types';
import { PluginSummary } from '@shared/api/plugin-channels';
import { Forge } from '@shared/angular/services/forge/forge';
import { ModalWindows } from '@shared/angular/services/modal-windows/modal-windows';
import { FakeModalWindows } from '@shared/angular/services/modal-windows/modal-windows.fake';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { HostingProviderPage } from './hosting-provider-page';

/**
 * Builds a host's account.
 * @param host The host's name.
 * @param overrides Fields to vary in the account.
 * @returns Returns the account.
 */
function account(host: string, overrides: Partial<ForgeHostAccount> = {}): ForgeHostAccount {
  return {
    pluginId: 'onixlabs.github',
    provider: 'GitHub',
    host,
    authModes: ['cli', 'studio'],
    authMode: null,
    customHosts: true,
    status: {
      mode: null,
      authenticated: false,
      hasStoredToken: false,
      identity: null,
      detail: `Not signed in to ${host}.`,
    },
    ...overrides,
  };
}

/**
 * A recording stand-in for the forge client.
 */
class FakeForge {
  public hostsReads: number = 0;
  public readonly calls: unknown[][] = [];
  public listed: ForgeHostAccount[] = [account('github.com')];

  public hosts(): Promise<readonly ForgeHostAccount[]> {
    this.hostsReads += 1;
    return Promise.resolve([...this.listed]);
  }

  public addHost(pluginId: string, host: string): Promise<AddHostResult> {
    this.calls.push(['addHost', pluginId, host]);
    const added: ForgeHostAccount = account(host, { custom: true });
    this.listed.push(added);
    return Promise.resolve({ ok: true, account: added });
  }

  public removeHost(pluginId: string, host: string): Promise<boolean> {
    this.calls.push(['removeHost', pluginId, host]);
    this.listed = this.listed.filter(
      (candidate: ForgeHostAccount): boolean => candidate.host !== host,
    );
    return Promise.resolve(true);
  }
}

describe('HostingProviderPage', () => {
  let fixture: ComponentFixture<HostingProviderPage>;
  let forge: FakeForge;
  let windows: FakeModalWindows;
  let installedPlugins: WritableSignal<readonly PluginSummary[]>;

  /**
   * Gets the page's rendered element.
   * @returns Returns it.
   */
  function page(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  /**
   * Presses a button on the page.
   * @param selector Selects the button's host element.
   */
  async function press(selector: string): Promise<void> {
    page().querySelector<HTMLButtonElement>(`${selector} button`)?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  /**
   * Creates the page for a plugin and lets its first read finish.
   * @param pluginId The plugin.
   */
  async function open(pluginId: string = 'onixlabs.github'): Promise<void> {
    fixture = TestBed.createComponent(HostingProviderPage);
    fixture.componentRef.setInput('pluginId', pluginId);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async (): Promise<void> => {
    forge = new FakeForge();
    windows = new FakeModalWindows();
    installedPlugins = signal<readonly PluginSummary[]>([]);
    await TestBed.configureTestingModule({
      imports: [HostingProviderPage],
      providers: [
        { provide: Forge, useValue: forge },
        { provide: ModalWindows, useValue: windows },
        { provide: Plugins, useValue: { plugins: installedPlugins } },
      ],
    }).compileComponents();
  });

  it('listsThePluginsHosts_withTheirStatus_andOneManageEach', async (): Promise<void> => {
    forge.listed = [
      account('github.com'),
      account('git.example.com', { pluginId: 'example.forgejo', provider: 'Forgejo' }),
    ];

    await open();

    expect(page().querySelector('[data-testid="hosting-host-github.com"]')).not.toBeNull();
    expect(page().textContent).toContain('Not signed in to github.com.');
    // Another plugin's hosts are on its own page.
    expect(page().textContent).not.toContain('git.example.com');
    expect(page().querySelectorAll('[data-testid="hosting-manage"]')).toHaveLength(1);
  });

  it('offersRemove_onlyOnHostsTheUserAdded', async (): Promise<void> => {
    forge.listed = [account('github.com'), account('github.example.com', { custom: true })];

    await open();

    const removable: readonly string[] = [
      ...page().querySelectorAll('[data-testid="hosting-remove"] button'),
    ].map((element: Element): string => element.getAttribute('aria-label') ?? '');
    expect(removable).toEqual(['Remove github.example.com']);
  });

  it('remove_removesTheHost_andReadsTheListAgain', async (): Promise<void> => {
    forge.listed = [account('github.com'), account('github.example.com', { custom: true })];
    await open();

    await press('[data-testid="hosting-remove"]');

    expect(forge.calls).toEqual([['removeHost', 'onixlabs.github', 'github.example.com']]);
    expect(page().textContent).not.toContain('github.example.com');
  });

  it('offersAddHost_onlyWhenThePluginAcceptsHosts', async (): Promise<void> => {
    forge.listed = [account('github.com', { customHosts: false })];

    await open();

    expect(page().querySelector('[data-testid="add-host"]')).toBeNull();
  });

  it('manage_opensManageAccountForTheHost', async (): Promise<void> => {
    await open();

    await press('[data-testid="hosting-manage"]');

    expect(windows.contentHost?.textContent).toContain('Manage Account');
    expect(windows.contentHost?.textContent).toContain('GitHub · github.com');
  });

  it('addHost_carriesStraightOnIntoManageAccountForTheNewHost', async (): Promise<void> => {
    // A new host always needs signing in, so Add leads straight there.
    await open();
    await press('[data-testid="add-host"]');
    expect(windows.contentHost?.textContent).toContain('Server Address');

    const field: HTMLInputElement | null =
      windows.contentHost?.querySelector<HTMLInputElement>(
        '[data-testid="add-host-address"] input',
      ) ?? null;
    field!.value = 'github.example.com';
    field!.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    windows.contentHost
      ?.querySelector<HTMLButtonElement>('[data-testid="add-host-confirm"] button')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(forge.calls).toEqual([['addHost', 'onixlabs.github', 'github.example.com']]);
    expect(page().querySelector('[data-testid="hosting-host-github.example.com"]')).not.toBeNull();
    expect(windows.contentHost?.textContent).toContain('Manage Account');
    expect(windows.contentHost?.textContent).toContain('GitHub · github.example.com');
  });

  it('putsRemoveBeforeManage_soManageLinesUpAtTheEdge', async (): Promise<void> => {
    forge.listed = [account('github.com'), account('github.example.com', { custom: true })];

    await open();

    const buttons: readonly string[] = [
      ...page().querySelectorAll('[data-testid="hosting-host-github.example.com"] button'),
    ].map((element: Element): string => element.textContent?.trim() ?? '');
    expect(buttons).toEqual(['Remove', 'Manage']);
  });

  it('addHost_keepsWhatWasTyped_whenTheHostsAreReadAgainWhileItIsOpen', async (): Promise<void> => {
    // The dialog's fields start afresh when it is handed a new list of plugins; a re-read of the
    // hosts (a plugin installed elsewhere) must not hand it one.
    await open();
    await press('[data-testid="add-host"]');
    const field: HTMLInputElement | null =
      windows.contentHost?.querySelector<HTMLInputElement>(
        '[data-testid="add-host-address"] input',
      ) ?? null;
    field!.value = 'github.example.com';
    field!.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    installedPlugins.set([
      {
        id: 'onixlabs.github',
        name: 'GitHub',
        description: '',
        state: 'installed',
        version: '0.1.0',
        contributions: [{ slot: 'hosting', id: 'onixlabs.github' }],
      } as unknown as PluginSummary,
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(forge.hostsReads).toBe(2);
    expect(
      windows.contentHost?.querySelector<HTMLInputElement>('[data-testid="add-host-address"] input')
        ?.value,
    ).toBe('github.example.com');
  });

  it('readsAgain_whenAHostingPluginIsInstalledWhileOpen', async (): Promise<void> => {
    // The settings tab stays mounted, so an install from the Plugin Manager must reach it.
    await open();

    installedPlugins.set([
      {
        id: 'onixlabs.github',
        name: 'GitHub',
        description: '',
        state: 'installed',
        version: '0.1.0',
        contributions: [{ slot: 'hosting', id: 'onixlabs.github' }],
      } as unknown as PluginSummary,
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(forge.hostsReads).toBe(2);
  });
});
