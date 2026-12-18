import { describe, expect, it } from 'vitest';
import { isWriteDenied, isWriteWithinRoots } from './confinement';

describe('isWriteDenied', () => {
  it('matchesADeniedSegmentWhateverItsCase_whereTheFileSystemIgnoresCase', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      expect(isWriteDenied('/ws/.ENV', ['.env'], '/ws', platform), platform).toBe(true);
      expect(isWriteDenied('/ws/Secrets/a', ['secrets'], '/ws', platform), platform).toBe(true);
    }
  });

  it('matchesCaseExactly_whereTheFileSystemDoesNot', () => {
    expect(isWriteDenied('/ws/.ENV', ['.env'], '/ws', 'linux')).toBe(false);
    expect(isWriteDenied('/ws/.env', ['.env'], '/ws', 'linux')).toBe(true);
  });

  it('deniesAnythingBeneathAnAbsoluteEntry_andNothingWithNoEntries', () => {
    expect(isWriteDenied('/ws/private/a', ['/ws/private'], '/ws')).toBe(true);
    expect(isWriteDenied('/ws/a', [], '/ws')).toBe(false);
    expect(isWriteDenied('/ws/a', [''], '/ws')).toBe(false);
  });
});

describe('isWriteWithinRoots', () => {
  it('resolvesARelativeTargetAgainstTheFirstRoot', () => {
    expect(isWriteWithinRoots('a/b.txt', ['/ws'])).toBe(true);
    expect(isWriteWithinRoots('../b.txt', ['/ws'])).toBe(false);
  });
});
