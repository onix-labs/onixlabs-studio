import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { BuildAssets } from '@shared/angular/services/build-assets/build-assets';
import { FakeBuildAssets } from '@shared/angular/services/build-assets/fake-build-assets';
import { Licences } from '@shared/angular/services/licences/licences';
import { AboutArtwork } from './about-artwork';

const LIST: unknown = {
  entries: [
    { name: 'Electron', version: '42.0.0', licence: 'MIT', scopes: ['component'], texts: ['MIT'] },
    {
      name: 'Hero Patterns',
      version: null,
      licence: 'CC-BY-4.0',
      homepage: 'https://heropatterns.com',
      notice:
        'The workspace background textures are Hero Patterns by Steve Schoger (https://heropatterns.com).',
      scopes: ['artwork'],
      texts: ['credit'],
    },
    {
      name: 'KaTeX fonts',
      version: '0.16.22',
      licence: 'OFL-1.1',
      notice: 'The KaTeX_* math fonts are licensed under the SIL Open Font License, Version 1.1.',
      scopes: ['artwork'],
      texts: ['OFL'],
    },
  ],
};

/**
 * Renders the section with the list read.
 * @param files The build's files.
 * @returns Returns the section's element.
 */
async function render(
  files: Readonly<Record<string, unknown>> = { 'licences.json': LIST },
): Promise<HTMLElement> {
  TestBed.configureTestingModule({
    providers: [{ provide: BuildAssets, useValue: new FakeBuildAssets(files) }],
  });
  await TestBed.inject(Licences).load();
  const fixture: ComponentFixture<AboutArtwork> = TestBed.createComponent(AboutArtwork);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('AboutArtwork', () => {
  it('listsTheFontsAndArtworkOnly', async () => {
    const host: HTMLElement = await render();

    const names: readonly string[] = Array.from(host.querySelectorAll('.artwork__name')).map(
      (name: Element): string => name.textContent?.trim() ?? '',
    );
    expect(names).toEqual(['Hero Patterns', 'KaTeX fonts']);
  });

  // CC BY asks that the credit reach the user (#1613): the dialog shows it word for word.
  it('showsEachCreditAsTheBuildRecordedIt', async () => {
    const host: HTMLElement = await render();

    const entries: NodeListOf<Element> = host.querySelectorAll(
      '[data-testid="about-artwork-entry"]',
    );
    expect(entries[0].querySelector('.artwork__credit')?.textContent).toBe(
      'The workspace background textures are Hero Patterns by Steve Schoger (https://heropatterns.com).',
    );
    expect(entries[0].querySelector('.artwork__licence')?.textContent).toBe('CC-BY-4.0');
    expect(entries[1].querySelector('.artwork__licence')?.textContent).toBe('OFL-1.1');
  });

  it('whenTheBuildHasNoList_saysWhereTheCreditsAre', async () => {
    const host: HTMLElement = await render({});

    expect(host.textContent).toContain('THIRD-PARTY-NOTICES.txt');
  });
});
