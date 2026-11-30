/**
 * Describes Studio's own licence, as its `LICENSE` file states it.
 */
export interface StudioLicence {
  /**
   * Gets the licence's name, from the file's heading: `MIT License`, or
   * `Apache License, Version 2.0, January 2004`.
   */
  readonly title: string;

  /**
   * Gets the file's copyright lines, such as `Copyright (c) 2026 ONIXLabs`, without the blank template
   * an Apache licence's appendix carries.
   */
  readonly copyright: readonly string[];

  /**
   * Gets the file's whole text.
   */
  readonly text: string;
}

/**
 * Matches a copyright line.
 */
const COPYRIGHT_LINE: RegExp = /^copyright\b/i;

/**
 * Reads a licence file's name and copyright lines out of its text, so what the dialog says follows the
 * file when the licence changes (#1611).
 * @param text The file's text.
 * @returns Returns the licence.
 */
export function describeLicence(text: string): StudioLicence {
  const lines: readonly string[] = text
    .split(/\r?\n/)
    .map((line: string): string => line.trim())
    .filter(Boolean);
  const [first = '', second = ''] = lines;
  // Apache's heading spans two lines: the name, then its version and date.
  const title: string = /^version\b/i.test(second) ? `${first}, ${second}` : first;
  const copyright: readonly string[] = lines.filter(
    // The appendix's `Copyright [yyyy] [name of copyright owner]` is a template, not a holder.
    (line: string): boolean => COPYRIGHT_LINE.test(line) && !line.includes('['),
  );
  return { title, copyright, text: text.trim() };
}
