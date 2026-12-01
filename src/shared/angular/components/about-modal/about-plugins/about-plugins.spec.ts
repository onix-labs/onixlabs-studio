import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { PluginSummary } from '@shared/api/plugin-channels';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { AboutPlugins } from './about-plugins';

/**
 * Builds a plugin summary.
 * @param overrides The fields the test cares about.
 * @returns Returns the summary.
 */
function aPlugin(overrides: Partial<PluginSummary>): PluginSummary {
  return {
    id: 'demo',
    name: 'Demo',
    description: '',
    state: 'installed',
    contributions: [],
    version: '1.0.0',
    detail: null,
    installedVersion: '1.0.0',
    origin: null,
    ...overrides,
  };
}

/**
 * Renders the section over a fixed list of plugins.
 * @param plugins The plugins known.
 * @returns Returns the section's element.
 */
async function render(plugins: readonly PluginSummary[]): Promise<HTMLElement> {
  TestBed.configureTestingModule({
    providers: [{ provide: Plugins, useValue: { plugins: signal(plugins) } }],
  });
  const fixture: ComponentFixture<AboutPlugins> = TestBed.createComponent(AboutPlugins);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

/**
 * Reads each listed plugin's row: its name, version and licence.
 * @param host The section.
 * @returns Returns each row's cells, separated by spaces.
 */
function rows(host: HTMLElement): readonly string[] {
  return Array.from(host.querySelectorAll('[data-testid="about-plugin"]')).map(
    (row: Element): string =>
      Array.from(row.querySelectorAll('.plugins__name, .plugins__version, .plugins__licence'))
        .map((cell: Element): string => cell.textContent?.trim() ?? '')
        .join(' '),
  );
}

describe('AboutPlugins', () => {
  it('saysPluginsAreInstalledSeparatelyUnderTheirOwnTerms', async () => {
    const host: HTMLElement = await render([]);

    expect(host.querySelector('[data-testid="about-plugins-terms"]')?.textContent).toContain(
      'installed separately, under their own terms',
    );
  });

  it('listsTheInstalledPluginsByName_withTheirLicences', async () => {
    const host: HTMLElement = await render([
      aPlugin({ id: 'rust', name: 'Rust Analyzer', licence: 'MIT OR Apache-2.0' }),
      aPlugin({ id: 'git', name: 'Git', licence: 'MIT', installedVersion: '0.11.0' }),
      aPlugin({ id: 'go', name: 'Go', state: 'available', installedVersion: null }),
    ]);

    expect(rows(host)).toEqual(['Git 0.11.0 MIT', 'Rust Analyzer 1.0.0 MIT OR Apache-2.0']);
  });

  it('aPluginStatingNoLicence_saysSo', async () => {
    const host: HTMLElement = await render([aPlugin({})]);

    expect(rows(host)).toEqual(['Demo 1.0.0 Licence not stated']);
  });

  it('withNothingInstalled_saysSo', async () => {
    const host: HTMLElement = await render([]);

    expect(host.textContent).toContain('No plugins are installed.');
  });
});
