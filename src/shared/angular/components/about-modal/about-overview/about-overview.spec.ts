import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_STARTUP_SETTINGS } from '@shared/api/startup-settings';
import { HostEnv } from '@shared/api/host';
import { BuildAssets } from '@shared/angular/services/build-assets/build-assets';
import { FakeBuildAssets } from '@shared/angular/services/build-assets/fake-build-assets';
import { Help } from '@shared/angular/services/help/help';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { AboutOverview } from './about-overview';

/**
 * Stands in for the plugin service's catalogue revision.
 */
class FakePlugins {
  public catalogueRevision(): Promise<number | null> {
    return Promise.resolve(80);
  }
}

/**
 * Installs a `window.host` for the test, as the preload would.
 */
function withHost(): void {
  const host: HostEnv = {
    platform: 'darwin',
    arch: 'arm64',
    versions: {
      studio: '2027.0.0',
      electron: '42.4.0',
      chromium: '140.0.0',
      node: '24.16.0',
      v8: '14.0.0',
    },
    homeDir: '/home/test',
    skipSetup: false,
    display: {
      gpuRendering: { recommendReducedEffects: false, description: '' },
      graphicsAcceleration: 'auto',
      hardwareAccelerationEnabled: true,
    },
    logFloor: 'trace',
    startupSettings: DEFAULT_STARTUP_SETTINGS,
    packaged: true,
  };
  (window as unknown as { host?: HostEnv }).host = host;
}

/**
 * Renders the section once the dialog has opened over a build holding the given files.
 * @param files The build's files.
 * @returns Returns the section's element.
 */
async function render(files: Readonly<Record<string, unknown>>): Promise<HTMLElement> {
  withHost();
  TestBed.configureTestingModule({
    providers: [
      { provide: Plugins, useValue: new FakePlugins() },
      { provide: BuildAssets, useValue: new FakeBuildAssets(files) },
    ],
  });
  await TestBed.inject(Help).showAbout();
  const fixture: ComponentFixture<AboutOverview> = TestBed.createComponent(AboutOverview);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

/**
 * Reads a fact as the section shows it.
 * @param host The section.
 * @param id The fact's test id.
 * @returns Returns its text, trimmed.
 */
function fact(host: HTMLElement, id: string): string {
  return host.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? '';
}

describe('AboutOverview', () => {
  afterEach(() => {
    delete (window as unknown as { host?: HostEnv }).host;
  });

  it('showsTheVersion_andTheCommitBuiltShortened', async () => {
    const host: HTMLElement = await render({
      'build-info.json': {
        commit: 'c213fe43c5a900d7c39a3ab540980298459d1868',
        date: '2026-11-30T22:41:35.000Z',
      },
    });

    expect(fact(host, 'about-version')).toBe('2027.0.0');
    expect(fact(host, 'about-commit')).toBe('c213fe43');
    expect(host.querySelector('[data-testid="about-commit"]')?.getAttribute('title')).toBe(
      'c213fe43c5a900d7c39a3ab540980298459d1868',
    );
    expect(fact(host, 'about-build-date')).toContain('2026');
  });

  it('aDevelopmentBuild_saysSo_andNamesNoCommit', async () => {
    const host: HTMLElement = await render({});

    expect(fact(host, 'about-build-date')).toBe('Development build');
    expect(fact(host, 'about-commit')).toBe('—');
  });

  it('showsThePlatform', async () => {
    const host: HTMLElement = await render({});

    expect(host.textContent).toContain('darwin arm64');
  });
});
