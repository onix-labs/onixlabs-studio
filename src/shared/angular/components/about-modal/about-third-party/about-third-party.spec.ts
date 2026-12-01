import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { BuildAssets } from '@shared/angular/services/build-assets/build-assets';
import { FakeBuildAssets } from '@shared/angular/services/build-assets/fake-build-assets';
import { Licences } from '@shared/angular/services/licences/licences';
import { Shell } from '@shared/angular/services/shell/shell';
import { AboutThirdParty } from './about-third-party';

/**
 * Stands in for the shell, recording the links opened.
 */
class FakeShell {
  public readonly opened: string[] = [];

  public openExternal(url: string): Promise<void> {
    this.opened.push(url);
    return Promise.resolve();
  }
}

const LIST: unknown = {
  entries: [
    {
      name: 'Electron',
      version: '42.11.18',
      licence: 'MIT',
      repository: 'https://github.com/electron/electron',
      homepage: 'https://www.electronjs.org',
      scopes: ['component'],
      texts: ['Copyright (c) Electron contributors'],
    },
    {
      name: 'dompurify',
      version: '3.4.17',
      licence: 'Apache-2.0',
      offered: '(MPL-2.0 OR Apache-2.0)',
      repository: 'https://github.com/cure53/DOMPurify',
      homepage: 'https://github.com/cure53/DOMPurify',
      scopes: ['renderer'],
      texts: ['Apache License 2.0 text', 'A second notice'],
    },
    {
      name: 'katex',
      version: '0.16.22',
      licence: 'MIT',
      repository: null,
      homepage: null,
      scopes: ['renderer'],
      texts: ['The MIT License (MIT) Copyright (c) 2013-2020 Khan Academy'],
    },
  ],
};

/**
 * Renders the section over a build holding the given files, with the list read.
 * @param files The build's files.
 * @returns Returns the fixture and the shell.
 */
async function render(
  files: Readonly<Record<string, unknown>> = { 'licences.json': LIST },
): Promise<{ fixture: ComponentFixture<AboutThirdParty>; shell: FakeShell }> {
  const shell: FakeShell = new FakeShell();
  TestBed.configureTestingModule({
    providers: [
      { provide: BuildAssets, useValue: new FakeBuildAssets(files) },
      { provide: Shell, useValue: shell },
    ],
  });
  await TestBed.inject(Licences).load();
  const fixture: ComponentFixture<AboutThirdParty> = TestBed.createComponent(AboutThirdParty);
  await fixture.whenStable();
  return { fixture, shell };
}

/**
 * Names the rows the table shows.
 * @param host The section.
 * @returns Returns each row's dependency.
 */
function rowNames(host: HTMLElement): readonly string[] {
  return Array.from(host.querySelectorAll('.table-row .third-party__name')).map(
    (cell: Element): string => cell.textContent?.trim() ?? '',
  );
}

/**
 * Types into the search.
 * @param fixture The section.
 * @param text The search.
 */
async function search(fixture: ComponentFixture<AboutThirdParty>, text: string): Promise<void> {
  const input: HTMLInputElement | null = (fixture.nativeElement as HTMLElement).querySelector(
    '[data-testid="about-third-party-search"] input',
  );
  if (input === null) {
    throw new Error('The search field is not there.');
  }
  input.value = text;
  input.dispatchEvent(new Event('input'));
  await fixture.whenStable();
}

describe('AboutThirdParty', () => {
  it('listsEveryEntry_withItsVersionAndLicence', async () => {
    const { fixture } = await render();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(rowNames(host)).toEqual(['Electron', 'dompurify', 'katex']);
    expect(host.querySelector('.table-row .third-party__version')?.textContent?.trim()).toBe(
      '42.11.18',
    );
    expect(host.querySelector('[data-testid="about-third-party-count"]')?.textContent?.trim()).toBe(
      '3 of 3',
    );
  });

  it('theSearch_narrowsTheTable', async () => {
    const { fixture } = await render();

    await search(fixture, 'apache');

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(rowNames(host)).toEqual(['dompurify']);
    expect(host.querySelector('[data-testid="about-third-party-count"]')?.textContent?.trim()).toBe(
      '1 of 3',
    );
  });

  it('aSearchMatchingNothing_saysSo', async () => {
    const { fixture } = await render();

    await search(fixture, 'no such package');

    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'Nothing matches this search.',
    );
  });

  it('choosingARow_showsItsLicenceTextsInFull', async () => {
    const { fixture } = await render();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    host.querySelectorAll<HTMLElement>('.table-row')[1].click();
    await fixture.whenStable();

    const text: HTMLElement | null = host.querySelector('[data-testid="about-third-party-text"]');
    expect(text?.querySelector('pre')?.textContent).toBe(
      'Apache License 2.0 text\n\nA second notice',
    );
    expect(text?.textContent).toContain('offered as (MPL-2.0 OR Apache-2.0)');
  });

  it('beforeARowIsChosen_saysHowToReadALicence', async () => {
    const { fixture } = await render();

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[data-testid="about-third-party-text"]')
        ?.textContent,
    ).toContain('Choose a row to read its licence.');
  });

  it('aRowsLinks_openItsSourceAndHomePage_withoutChoosingIt', async () => {
    const { fixture, shell } = await render();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    const links: NodeListOf<HTMLButtonElement> = host
      .querySelectorAll('.table-row')[0]
      .querySelectorAll('.third-party__link');
    links.forEach((link: HTMLButtonElement): void => link.click());
    await fixture.whenStable();

    expect(shell.opened).toEqual([
      'https://github.com/electron/electron',
      'https://www.electronjs.org',
    ]);
    expect(host.querySelector('.table-row--selected')).toBeNull();
  });

  it('aHomePageThatIsTheSource_isLinkedOnce', async () => {
    const { fixture } = await render();

    const row: Element = (fixture.nativeElement as HTMLElement).querySelectorAll('.table-row')[1];
    expect(row.querySelectorAll('.third-party__link')).toHaveLength(1);
  });

  it('whenTheBuildHasNoList_saysWhereTheNoticesAre', async () => {
    const { fixture } = await render({});

    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="about-licences-unavailable"]',
      )?.textContent,
    ).toContain('THIRD-PARTY-NOTICES.txt');
  });
});
