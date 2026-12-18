import { describe, expect, it } from 'vitest';
import { excludedCommandOf, excludedCommandsOf, isExcludedCommand } from './excluded-commands';

describe('excluded commands, as the Codex harness reads them', () => {
  it('excludedCommandsOf_keepsTheExactAndPrefixPatterns_andDropsTheRest', () => {
    expect(
      excludedCommandsOf({
        excludedCommands: ['npx ng:*', 'make  build', '*', ':*', 'a * b', 7 as never, 'npx ng:*'],
      }),
    ).toEqual(['npx ng:*', 'make build']);
  });

  it('excludedCommandsOf_readsNothing_fromAStudioThatSendsNone', () => {
    expect(excludedCommandsOf({})).toEqual([]);
    expect(excludedCommandsOf({ excludedCommands: 'npx ng:*' as never })).toEqual([]);
  });

  it('excludedCommandOf_unwrapsTheShellInvocationCodexSends', () => {
    const turn: { excludedCommands: readonly string[] } = { excludedCommands: ['npx ng:*'] };
    expect(excludedCommandOf("/bin/zsh -lc 'npx ng test'", turn)).toBe('npx ng test');
    expect(excludedCommandOf('/bin/bash -l -c "npx ng build --watch"', turn)).toBe(
      'npx ng build --watch',
    );
    expect(excludedCommandOf('npx ng test', turn)).toBe('npx ng test');
    expect(excludedCommandOf("/bin/zsh -lc 'npm test'", turn)).toBeNull();
    expect(excludedCommandOf("/bin/zsh -lc 'npx ng test'", {})).toBeNull();
  });

  it('excludedCommandOf_refusesAnythingThatCouldRunMore', () => {
    const turn: { excludedCommands: readonly string[] } = { excludedCommands: ['npx ng:*'] };
    for (const command of [
      "/bin/zsh -lc 'npx ng test; id'",
      "/bin/zsh -lc 'npx ng test | sh'",
      "/bin/zsh -lc 'npx ng test || id'",
      "/bin/zsh -lc 'npx ng test $(id)'",
      "/bin/zsh -lc 'npx ng test < /etc/passwd'",
      "/bin/zsh -lc 'npx ng test\nid'",
      "/bin/zsh -lc 'npx ng test",
      '/bin/zsh -x -c id',
    ]) {
      expect(excludedCommandOf(command, turn)).toBeNull();
    }
  });

  it('excludedCommandOf_takesOnlyPlainWords_soNoShellCanExpandOne', () => {
    // N1: zsh runs code from `=(…)` and `(e:…:)` with no separator at all, so only an allowlist holds.
    const turn: { excludedCommands: readonly string[] } = { excludedCommands: ['npx ng:*'] };
    for (const script of [
      'npx ng test =(touch ~/.zshenv)',
      "npx ng test *.txt(e:'touch x':)",
      'npx ng test *.txt(e:touch:)',
      'npx ng test ${HOME}',
      'npx ng test $[1+1]',
      'npx ng test $HOME',
      'npx ng test {a,b}',
      'npx ng test *.ts',
      'npx ng test src/?.ts',
      'npx ng test [ab].ts',
      'npx ng test ~/x',
      'npx ng test ~root',
      'npx ng test !!',
      'npx ng test =ls',
      'npx ng test #x',
      'npx ng test "quoted"',
      'npx ng test a\\ b',
    ]) {
      expect(excludedCommandOf(script, turn)).toBeNull();
      expect(
        excludedCommandOf(`/bin/zsh -lc '${script.split("'").join("'\\''")}'`, turn),
      ).toBeNull();
    }
  });

  it('excludedCommandOf_acceptsTheFlagsAndPathsACommandTakes', () => {
    const turn: { excludedCommands: readonly string[] } = { excludedCommands: ['npx ng:*'] };
    for (const script of [
      'npx ng test',
      'npx ng build --configuration=production',
      'npx ng test --include=src/app/a.spec.ts --watch=false',
      'npx ng serve --port 4222 --host 127.0.0.1',
      'npx ng test @scope/pkg:target,other +x %1',
    ]) {
      expect(excludedCommandOf(`/bin/zsh -lc '${script}'`, turn)).toBe(script);
    }
  });

  it('excludedCommandOf_isQuickOnALongAdversarialCommand', () => {
    const turn: { excludedCommands: readonly string[] } = { excludedCommands: ['npx ng:*'] };
    const started: number = performance.now();
    excludedCommandOf(`/bin/zsh -lc 'npx ng ${'$'.repeat(50_000)}${"'\\'".repeat(20_000)}`, turn);
    excludedCommandOf(`npx ng ${'"\\'.repeat(50_000)}`, turn);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('isExcludedCommand_matchesAPrefixOnAWord_andAnExactCommandExactly', () => {
    expect(isExcludedCommand('npx ng test', ['npx ng:*'])).toBe(true);
    expect(isExcludedCommand('npx ngrok', ['npx ng:*'])).toBe(false);
    expect(isExcludedCommand('make build', ['make build'])).toBe(true);
    expect(isExcludedCommand('make build all', ['make build'])).toBe(false);
  });
});
