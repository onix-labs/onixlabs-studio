/**
 * Says where a third-party entry ships: bundled into the renderer, copied into the app for the main
 * process, a component carried whole (Electron, ripgrep), or a font or artwork.
 */
export type LicenceScope = 'renderer' | 'app' | 'component' | 'artwork';

/**
 * Describes one thing Studio ships that someone else wrote, as `scripts/generate-licences.mjs` lists it
 * in `licences.json` (#1612). Names, licences and texts are the authors' own, and are never translated.
 */
export interface LicenceEntry {
  /**
   * Gets the package's or component's name.
   */
  readonly name: string;

  /**
   * Gets the version shipped, or null for a component with no single version.
   */
  readonly version: string | null;

  /**
   * Gets the licence Studio takes it under, as an SPDX expression, or `Various` for a component whose
   * parts each have their own.
   */
  readonly licence: string;

  /**
   * Gets the licences a dual-licensed package is offered under, when Studio chose one of them.
   */
  readonly offered: string | null;

  /**
   * Gets the URL of its source, or null when it states none.
   */
  readonly repository: string | null;

  /**
   * Gets the URL of its home page, or null when it states none.
   */
  readonly homepage: string | null;

  /**
   * Gets the one-line credit of a component, such as a font's attribution, or null for none.
   */
  readonly notice: string | null;

  /**
   * Gets where it ships.
   */
  readonly scopes: readonly LicenceScope[];

  /**
   * Gets its licence and notice texts, in full.
   */
  readonly texts: readonly string[];
}
