import { isWorktreeFolder } from './worktree-folders';

describe('isWorktreeFolder (#1677)', () => {
  it('namesStudiosAndClaudeCodesWorktreeFolders_whateverTheCase', () => {
    expect(isWorktreeFolder('.studio', 'worktrees')).toBe(true);
    expect(isWorktreeFolder('.claude', 'Worktrees')).toBe(true);
  });

  it('namesNoOtherFolder', () => {
    expect(isWorktreeFolder('src', 'worktrees')).toBe(false);
    expect(isWorktreeFolder('.studio', 'workspace.json')).toBe(false);
    expect(isWorktreeFolder(undefined, 'worktrees')).toBe(false);
  });
});
