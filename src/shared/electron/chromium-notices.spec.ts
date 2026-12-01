import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { chromiumNoticesPath } from './chromium-notices';

/**
 * Answers for a file system holding only the given files.
 * @param files The files there.
 * @returns Returns the check.
 */
function holding(...files: readonly string[]): (file: string) => boolean {
  return (file: string): boolean => files.includes(path.normalize(file));
}

describe('chromiumNoticesPath', () => {
  it('packagedOnMacOS_findsTheFileInTheResourcesFolder', () => {
    const resources: string = '/Applications/Studio.app/Contents/Resources';
    const notices: string = path.join(resources, 'LICENSES.chromium.html');

    expect(
      chromiumNoticesPath(
        '/Applications/Studio.app/Contents/MacOS/Studio',
        resources,
        holding(notices),
      ),
    ).toBe(notices);
  });

  it('packagedOnWindowsOrLinux_findsTheFileBesideTheExecutable', () => {
    const notices: string = path.join('/opt/studio', 'LICENSES.chromium.html');

    expect(
      chromiumNoticesPath('/opt/studio/studio', '/opt/studio/resources', holding(notices)),
    ).toBe(notices);
  });

  it('fromSourceOnMacOS_findsTheFileBesideElectronApp', () => {
    const dist: string = '/repo/node_modules/electron/dist';
    const notices: string = path.join(dist, 'LICENSES.chromium.html');

    expect(
      chromiumNoticesPath(
        `${dist}/Electron.app/Contents/MacOS/Electron`,
        `${dist}/Electron.app/Contents/Resources`,
        holding(notices),
      ),
    ).toBe(notices);
  });

  it('whenNoPlaceHasIt_returnsNull', () => {
    expect(
      chromiumNoticesPath('/opt/studio/studio', '/opt/studio/resources', holding()),
    ).toBeNull();
  });
});
