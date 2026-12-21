/**
 * Names a section of the About dialog (#1614), as its list of sections identifies it.
 */
export enum AboutSection {
  /**
   * The build itself: version, build date and commit, platform.
   */
  Overview = 'overview',

  /**
   * Studio's own licence, as its LICENSE file states it.
   */
  Licence = 'licence',

  /**
   * The runtimes Studio is built on: Electron, Chromium, Node.js, V8 and FFmpeg.
   */
  Components = 'components',

  /**
   * Everything else Studio ships that someone else wrote, with each licence.
   */
  ThirdParty = 'third-party',

  /**
   * The fonts and artwork Studio ships, with the credits their licences ask for.
   */
  Artwork = 'artwork',

  /**
   * The plugins installed, each under its own terms.
   */
  Plugins = 'plugins',
}

/**
 * Determines whether an identifier names a section of the About dialog.
 * @param id The identifier.
 * @returns Returns true when it does.
 */
export function isAboutSection(id: string): id is AboutSection {
  return Object.values<string>(AboutSection).includes(id);
}
