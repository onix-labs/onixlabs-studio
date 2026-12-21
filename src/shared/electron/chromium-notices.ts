import * as path from 'node:path';

/**
 * The file Electron installs with every application, crediting Chromium, Node.js, V8, FFmpeg and
 * everything they carry, each under its own licence.
 */
const CHROMIUM_NOTICES: string = 'LICENSES.chromium.html';

/**
 * Finds Chromium's notices, which Electron installs beside the application (#1614): in the bundle's
 * Resources folder on macOS, beside the executable on Windows and Linux, and beside `Electron.app`
 * when Studio runs from source on macOS.
 * @param execPath The running executable.
 * @param resourcesPath The application's resources folder.
 * @param exists Answers whether a file is there.
 * @returns Returns the file, or null when none of the places has it.
 */
export function chromiumNoticesPath(
  execPath: string,
  resourcesPath: string,
  exists: (file: string) => boolean,
): string | null {
  const executableFolder: string = path.dirname(execPath);
  const candidates: readonly string[] = [
    path.join(resourcesPath, CHROMIUM_NOTICES),
    path.join(executableFolder, CHROMIUM_NOTICES),
    path.join(executableFolder, '..', '..', '..', CHROMIUM_NOTICES),
  ];
  return candidates.find((candidate: string): boolean => exists(candidate)) ?? null;
}
