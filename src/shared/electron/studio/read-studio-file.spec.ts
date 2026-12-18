import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_STUDIO_FILE_BYTES, readStudioFile } from './read-studio-file';

describe('readStudioFile (#1167)', () => {
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'read-studio-file-')));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('read_aPlainFile_isRead', () => {
    mkdirSync(join(root, '.studio'));
    writeFileSync(join(root, '.studio', 'workspace.json'), '{"version":1}');

    expect(readStudioFile(root, 'workspace.json')).toEqual({
      kind: 'read',
      text: '{"version":1}',
    });
  });

  it('read_noFileOrNoFolder_isMissing', () => {
    expect(readStudioFile(root, 'workspace.json')).toEqual({ kind: 'missing' });
    mkdirSync(join(root, '.studio'));
    expect(readStudioFile(root, 'workspace.json')).toEqual({ kind: 'missing' });
  });

  it('attack_aFileThatIsALinkToAnEndlessDevice_isNotRead', () => {
    // Review of #1803: a committed `.studio/workspace.json -> /dev/zero` ate the main process's memory.
    mkdirSync(join(root, '.studio'));
    symlinkSync('/dev/zero', join(root, '.studio', 'workspace.json'));

    expect(readStudioFile(root, 'workspace.json')).toEqual({ kind: 'refused' });
  });

  it('attack_aStudioFolderThatIsALink_isNotFollowed', () => {
    mkdirSync(join(root, 'elsewhere'));
    writeFileSync(join(root, 'elsewhere', 'workspace.json'), '{}');
    symlinkSync(join(root, 'elsewhere'), join(root, '.studio'));

    expect(readStudioFile(root, 'workspace.json')).toEqual({ kind: 'refused' });
  });

  it('attack_anOversizedFile_orAFolder_isNotRead', () => {
    mkdirSync(join(root, '.studio', 'workspace.json'), { recursive: true });
    expect(readStudioFile(root, 'workspace.json')).toEqual({ kind: 'refused' });

    writeFileSync(
      join(root, '.studio', 'workspace.user.json'),
      ' '.repeat(MAX_STUDIO_FILE_BYTES + 1),
    );
    expect(readStudioFile(root, 'workspace.user.json')).toEqual({ kind: 'refused' });
  });

  it('read_aRelativeRoot_isRefused', () => {
    expect(readStudioFile('relative', 'workspace.json')).toEqual({ kind: 'refused' });
  });
});
