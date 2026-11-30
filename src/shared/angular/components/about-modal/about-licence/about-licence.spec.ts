import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { STUDIO_LICENCE_TEXT } from '@shared/angular/services/help/studio-licence-text';
import { AboutLicence } from './about-licence';

/**
 * Reads the lines of the repository's LICENSE, trimmed, without the blank ones.
 * @returns Returns the lines.
 */
function licenceLines(): readonly string[] {
  return STUDIO_LICENCE_TEXT.split(/\r?\n/)
    .map((line: string): string => line.trim())
    .filter(Boolean);
}

/**
 * Renders the section.
 * @returns Returns its element.
 */
async function render(): Promise<HTMLElement> {
  const fixture: ComponentFixture<AboutLicence> = TestBed.createComponent(AboutLicence);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

/**
 * Reads the text of the elements a test id marks.
 * @param host The section.
 * @param id The test id.
 * @returns Returns their texts, trimmed.
 */
function textsOf(host: HTMLElement, id: string): readonly string[] {
  return Array.from(host.querySelectorAll(`[data-testid="${id}"]`)).map(
    (element: Element): string => element.textContent?.trim() ?? '',
  );
}

describe('AboutLicence', () => {
  // The issue's test: what the dialog says of Studio's licence is what LICENSE says, so the dialog
  // follows the file when the licence changes (#1611).
  it('theLicenceNamed_isTheOneLicenseIsHeadedWith', async () => {
    const host: HTMLElement = await render();

    expect(textsOf(host, 'about-licence-title')[0]).toContain(licenceLines()[0]);
  });

  it('theCopyrightHolderShown_isTheOneLicenseNames', async () => {
    const host: HTMLElement = await render();

    const holders: readonly string[] = licenceLines().filter((line: string): boolean =>
      /^copyright\b/i.test(line),
    );
    expect(holders.length).toBeGreaterThan(0);
    expect(textsOf(host, 'about-licence-copyright')).toEqual(
      holders.filter((line: string): boolean => !line.includes('[')),
    );
  });

  it('showsLicenseWhole_warrantyDisclaimerAndAll', async () => {
    const host: HTMLElement = await render();

    expect(textsOf(host, 'about-licence-text')[0]).toBe(STUDIO_LICENCE_TEXT.trim());
  });
});
