import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_STARTUP_SETTINGS } from '@shared/api/startup-settings';
import { HostEnv } from '@shared/api/host';
import { Shell } from '@shared/angular/services/shell/shell';
import { AboutComponents } from './about-components';

/**
 * Stands in for the shell, answering whether Chromium's notices were found.
 */
class FakeShell {
  public opened: number = 0;

  public constructor(private readonly found: boolean) {}

  public openChromiumNotices(): Promise<boolean> {
    this.opened += 1;
    return Promise.resolve(this.found);
  }
}

/**
 * Installs a `window.host` for the test, as the preload would.
 */
function withHost(): void {
  const host: HostEnv = {
    platform: 'linux',
    arch: 'x64',
    versions: {
      studio: '2026.1.0',
      electron: '42.4.0',
      chromium: '140.0.7339.0',
      node: '24.16.0',
      v8: '14.0.365.4',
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
    packaged: false,
  };
  (window as unknown as { host?: HostEnv }).host = host;
}

/**
 * Renders the section over a shell that finds, or does not find, Chromium's notices.
 * @param found Whether the notices are installed.
 * @returns Returns the fixture and the shell.
 */
async function render(
  found: boolean = true,
): Promise<{ fixture: ComponentFixture<AboutComponents>; shell: FakeShell }> {
  withHost();
  const shell: FakeShell = new FakeShell(found);
  TestBed.configureTestingModule({ providers: [{ provide: Shell, useValue: shell }] });
  const fixture: ComponentFixture<AboutComponents> = TestBed.createComponent(AboutComponents);
  await fixture.whenStable();
  return { fixture, shell };
}

/**
 * Reads a runtime's version as the section shows it.
 * @param host The section.
 * @param name The runtime.
 * @returns Returns its version text.
 */
function versionOf(host: HTMLElement, name: string): string {
  return (
    host.querySelector(`[data-testid="about-component-${name}"] dd`)?.textContent?.trim() ?? ''
  );
}

describe('AboutComponents', () => {
  afterEach(() => {
    delete (window as unknown as { host?: HostEnv }).host;
  });

  it('listsEachRuntimeWithTheVersionRunning', async () => {
    const { fixture } = await render();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(versionOf(host, 'Electron')).toBe('42.4.0');
    expect(versionOf(host, 'Chromium')).toBe('140.0.7339.0');
    expect(versionOf(host, 'Node.js')).toBe('24.16.0');
    expect(versionOf(host, 'V8')).toBe('14.0.365.4');
  });

  it('ffmpeg_whichReportsNoVersion_isSaidToBePartOfChromium', async () => {
    const { fixture } = await render();

    expect(versionOf(fixture.nativeElement as HTMLElement, 'FFmpeg')).toBe('Part of Chromium');
  });

  it('openChromiumsNotices_asksTheShell', async () => {
    const { fixture, shell } = await render();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    host.querySelector<HTMLButtonElement>('[data-testid="about-chromium-notices"] button')?.click();
    await fixture.whenStable();

    expect(shell.opened).toBe(1);
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it('openChromiumsNotices_whenTheyAreNotInstalled_saysSo', async () => {
    const { fixture } = await render(false);
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    host.querySelector<HTMLButtonElement>('[data-testid="about-chromium-notices"] button')?.click();
    await fixture.whenStable();

    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Chromium's notices are not installed",
    );
  });
});
