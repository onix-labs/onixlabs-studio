import { describe, expect, it } from 'vitest';
import { BuildInfo, DEVELOPMENT_BUILD, parseBuildInfo } from './build-info';

describe('parseBuildInfo', () => {
  it('aWellFormedFile_isReadWhole', () => {
    const info: BuildInfo = parseBuildInfo({
      commit: 'c213fe43c5a900d7c39a3ab540980298459d1868',
      date: '2026-11-30T22:41:35.000Z',
    });

    expect(info).toEqual({
      commit: 'c213fe43c5a900d7c39a3ab540980298459d1868',
      date: '2026-11-30T22:41:35.000Z',
    });
  });

  it('noFile_readsAsADevelopmentBuild', () => {
    expect(parseBuildInfo(undefined)).toEqual(DEVELOPMENT_BUILD);
  });

  it('aBuildThatCouldNotSayItsCommit_keepsItsDate', () => {
    const info: BuildInfo = parseBuildInfo({ commit: null, date: '2026-11-30T22:41:35.000Z' });

    expect(info.commit).toBeNull();
    expect(info.date).toBe('2026-11-30T22:41:35.000Z');
  });

  it('malformedFields_readAsUnknown', () => {
    expect(parseBuildInfo({ commit: 'not a hash', date: 'yesterday' })).toEqual(DEVELOPMENT_BUILD);
  });
});
