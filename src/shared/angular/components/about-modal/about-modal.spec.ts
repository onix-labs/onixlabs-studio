import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { PluginSummary } from '@shared/api/plugin-channels';
import { BuildAssets } from '@shared/angular/services/build-assets/build-assets';
import { FakeBuildAssets } from '@shared/angular/services/build-assets/fake-build-assets';
import { Help } from '@shared/angular/services/help/help';
import { ModalWindows } from '@shared/angular/services/modal-windows/modal-windows';
import { FakeModalWindows } from '@shared/angular/services/modal-windows/modal-windows.fake';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { AboutModal } from './about-modal';

/**
 * Stands in for the plugin service: a catalogue revision, and no plugins.
 */
class FakePlugins {
  public readonly plugins: () => readonly PluginSummary[] = signal<readonly PluginSummary[]>([]);

  public catalogueRevision(): Promise<number | null> {
    return Promise.resolve(80);
  }
}

const LIST: unknown = {
  entries: [
    { name: 'Electron', version: '42.0.0', licence: 'MIT', scopes: ['component'], texts: ['MIT'] },
  ],
};

/**
 * Opens the dialog over a build with a licence list.
 * @returns Returns the fixture, the modal windows, the build's files and the help service.
 */
async function open(): Promise<{
  fixture: ComponentFixture<AboutModal>;
  windows: FakeModalWindows;
  assets: FakeBuildAssets;
  help: Help;
}> {
  const windows: FakeModalWindows = new FakeModalWindows();
  const assets: FakeBuildAssets = new FakeBuildAssets({ 'licences.json': LIST });
  TestBed.configureTestingModule({
    providers: [
      { provide: ModalWindows, useValue: windows },
      { provide: Plugins, useValue: new FakePlugins() },
      { provide: BuildAssets, useValue: assets },
    ],
  });
  const fixture: ComponentFixture<AboutModal> = TestBed.createComponent(AboutModal);
  const help: Help = TestBed.inject(Help);
  await help.showAbout();
  await fixture.whenStable();
  return { fixture, windows, assets, help };
}

/**
 * Chooses a section from the dialog's list.
 * @param fixture The dialog.
 * @param windows The modal windows, whose content host the dialog is drawn in.
 * @param id The section's identifier.
 */
async function choose(
  fixture: ComponentFixture<AboutModal>,
  windows: FakeModalWindows,
  id: string,
): Promise<void> {
  windows.contentHost?.querySelector<HTMLElement>(`[role="option"][data-list-id="${id}"]`)?.click();
  await fixture.whenStable();
}

/**
 * Reads which section the pane shows.
 * @param windows The modal windows.
 * @returns Returns the section's identifier.
 */
function shown(windows: FakeModalWindows): string | null {
  return (
    windows.contentHost
      ?.querySelector('.about__body')
      ?.getAttribute('data-testid')
      ?.replace('about-section-', '') ?? null
  );
}

describe('AboutModal', () => {
  // Parented, so it is centred over the window it was raised from and that window is dimmed (#1582).
  it('opensAResizableClosableWindowOverItsParent_onTheAboutSection', async () => {
    const { windows } = await open();

    expect(windows.requests[0]?.title).toBe('About ONIXLabs Studio');
    expect(windows.requests[0]?.parented).toBe(true);
    expect(windows.requests[0]?.resizable).toBe(true);
    expect(windows.requests[0]?.closable).toBe(true);
    expect(shown(windows)).toBe('overview');
  });

  it('listsEverySection_inOrder', async () => {
    const { windows } = await open();

    const labels: readonly string[] = Array.from(
      windows.contentHost?.querySelectorAll('[role="option"]') ?? [],
    ).map((option: Element): string => option.textContent?.trim() ?? '');
    expect(labels).toEqual([
      'About',
      'Licence',
      'Components',
      'Third-Party Software',
      'Fonts & Artwork',
      'Plugins',
    ]);
  });

  it('choosingASection_showsIt_underItsName', async () => {
    const { fixture, windows } = await open();

    await choose(fixture, windows, 'components');

    expect(shown(windows)).toBe('components');
    expect(windows.contentHost?.querySelector('.about__heading')?.textContent).toBe('Components');
  });

  it('theThirdPartyList_isReadOnlyWhenASectionThatShowsItIsFirstChosen', async () => {
    const { fixture, windows, assets } = await open();

    await choose(fixture, windows, 'licence');
    expect(assets.reads.has('licences.json')).toBe(false);

    await choose(fixture, windows, 'third-party');
    await choose(fixture, windows, 'artwork');
    await choose(fixture, windows, 'third-party');

    expect(assets.reads.get('licences.json')).toBe(1);
    expect(windows.contentHost?.querySelector('.third-party__name')?.textContent?.trim()).toBe(
      'Electron',
    );
  });

  it('closing_opensOnTheAboutSectionNextTime', async () => {
    const { fixture, windows, help } = await open();
    await choose(fixture, windows, 'plugins');

    windows.notifyClosed();
    await fixture.whenStable();
    await help.showAbout();
    await fixture.whenStable();

    expect(help.aboutOpen()).toBe(true);
    expect(shown(windows)).toBe('overview');
  });
});
