import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PathProbe, workspaceWritePath } from './workspace-write-paths';

describe('workspaceWritePath (#1167, second review of #1803)', () => {
  let parent: string;
  let root: string;

  beforeEach(() => {
    parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'workspace-write-paths-')));
    root = path.join(parent, 'workspace');
    mkdirSync(path.join(root, 'src'), { recursive: true });
    mkdirSync(path.join(parent, 'outside'));
  });

  afterEach(() => {
    rmSync(parent, { recursive: true, force: true });
  });

  it('aFolderInsideTheWorkspace_isAllowed_whetherOrNotItExistsYet', () => {
    expect(workspaceWritePath(root, path.join(root, 'src'))).toBe(path.join(root, 'src'));
    expect(workspaceWritePath(root, path.join(root, 'dist', 'cache'))).toBe(
      path.join(root, 'dist', 'cache'),
    );
  });

  it('aFolderOutsideTheWorkspace_isRefused_howeverNear', () => {
    expect(workspaceWritePath(root, path.join(parent, 'outside'))).toBeUndefined();
    expect(workspaceWritePath(root, parent)).toBeUndefined();
    expect(workspaceWritePath(root, '/')).toBeUndefined();
    expect(workspaceWritePath(root, 'src')).toBeUndefined();
  });

  it('attack_aCommittedLinkInTheWorkspaceLeadingOut_isRefused', () => {
    // `tools/cache -> ../../..`: written inside the workspace, leading anywhere.
    mkdirSync(path.join(root, 'tools'));
    symlinkSync('../../..', path.join(root, 'tools', 'cache'));

    expect(workspaceWritePath(root, path.join(root, 'tools', 'cache'))).toBeUndefined();
    expect(workspaceWritePath(root, path.join(root, 'tools', 'cache', '.ssh'))).toBeUndefined();
  });

  it('attack_aLinkToTheRoot_asVolumesMacintoshHDIs_isRefused', () => {
    // `/Volumes/Macintosh HD` is a link to `/` on every Mac; a link anywhere on the way is refused.
    symlinkSync('/', path.join(parent, 'Macintosh HD'));

    expect(
      workspaceWritePath(root, path.join(parent, 'Macintosh HD', root.slice(1), 'src')),
    ).toBeUndefined();
  });

  it('attack_aLinkReArmedAfterAcceptance_isRefusedAtTheNextRun', () => {
    // Accepted while it pointed inside; re-pointed outside since. Decided on the disk every time, and
    // any link on the way is refused, so it was never one the gate would be handed.
    symlinkSync(path.join(root, 'src'), path.join(root, 'cache'));
    const first: string | undefined = workspaceWritePath(root, path.join(root, 'cache'));
    unlinkSync(path.join(root, 'cache'));
    symlinkSync(path.join(parent, 'outside'), path.join(root, 'cache'));

    expect(first).toBeUndefined();
    expect(workspaceWritePath(root, path.join(root, 'cache'))).toBeUndefined();
  });

  it('attack_aSecondSpellingOfTheWorkspace_thatResolvesTheSame_isStillCheckedByIdentity', () => {
    // A firmlink (`/System/Volumes/Data/Users/me`) is not a link, so it resolves to itself; it passes
    // only if walking up from it reaches the workspace folder's own device and inode.
    const identities: Record<string, { dev: number; ino: number }> = {
      '/Users/me/ws': { dev: 1, ino: 10 },
      '/System/Volumes/Data/Users/me/ws': { dev: 1, ino: 10 },
      '/System/Volumes/Data/Users/me': { dev: 1, ino: 9 },
      '/System/Volumes/Data/Users/me/.ssh': { dev: 1, ino: 11 },
    };
    const probe: PathProbe = {
      paths: path.posix,
      realpath: (candidate: string): string => {
        if (identities[candidate] === undefined && !candidate.startsWith('/System')) {
          throw new Error('ENOENT');
        }
        return candidate;
      },
      identity: (candidate: string): { dev: number; ino: number } =>
        identities[candidate] ?? { dev: 1, ino: candidate.length },
    };

    expect(
      workspaceWritePath('/Users/me/ws', '/System/Volumes/Data/Users/me/.ssh', probe),
    ).toBeUndefined();
    expect(
      workspaceWritePath('/Users/me/ws', '/System/Volumes/Data/Users/me/ws/cache', probe),
    ).toBe('/System/Volumes/Data/Users/me/ws/cache');
  });

  describe('Windows spellings', () => {
    /**
     * Builds a probe for a Windows disk on which `C:\work\ws` is the workspace, and the operating system
     * resolves the other spellings to their plain form, as `realpathSync.native` does.
     * @returns Returns the probe.
     */
    function windows(): PathProbe {
      const plain: Record<string, string> = {
        'C:\\work\\ws': 'C:\\work\\ws',
        'C:\\work\\ws\\cache': 'C:\\work\\ws\\cache',
        'C:\\Users\\me\\.ssh': 'C:\\Users\\me\\.ssh',
        '\\\\?\\C:\\work\\ws\\cache': 'C:\\work\\ws\\cache',
        '\\\\localhost\\C$\\work\\ws\\cache': 'C:\\work\\ws\\cache',
        'C:\\work\\WORKSP~1\\cache': 'C:\\work\\ws\\cache',
        'C:\\work\\ws\\link': 'C:\\Users\\me',
        'C:\\work': 'C:\\work',
        'C:\\': 'C:\\',
      };
      return {
        paths: path.win32,
        realpath: (candidate: string): string => {
          const resolved: string | undefined = plain[candidate];
          if (resolved === undefined) {
            throw new Error('ENOENT');
          }
          return resolved;
        },
        identity: (candidate: string): { dev: number; ino: number } => ({
          dev: 1,
          ino: candidate === 'C:\\work\\ws' ? 10 : candidate.length + 100,
        }),
      };
    }

    it('aPlainPathInsideTheWorkspace_isAllowed', () => {
      expect(workspaceWritePath('C:\\work\\ws', 'C:\\work\\ws\\cache', windows())).toBe(
        'C:\\work\\ws\\cache',
      );
    });

    it.each([
      ['\\\\?\\C:\\work\\ws\\cache'],
      ['\\\\localhost\\C$\\work\\ws\\cache'],
      ['C:\\work\\WORKSP~1\\cache'],
      ['C:\\work\\ws\\link\\.ssh'],
      ['C:\\Users\\me\\.ssh'],
    ])('attack_%s_isRefused', (written: string) => {
      expect(workspaceWritePath('C:\\work\\ws', written, windows())).toBeUndefined();
    });
  });
});
