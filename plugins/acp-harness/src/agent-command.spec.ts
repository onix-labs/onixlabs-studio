import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findProgram, resolveAgentCommand, splitCommandLine } from './agent-command';

describe('splitCommandLine', () => {
  it('splitsOnWhitespace', () => {
    expect(splitCommandLine('gemini  --experimental-acp', 'darwin')).toEqual([
      'gemini',
      '--experimental-acp',
    ]);
  });

  it('keepsQuotedWhitespaceInOneWord', () => {
    expect(splitCommandLine(`"/Applications/My Agent/agent" 'a b' c`, 'darwin')).toEqual([
      '/Applications/My Agent/agent',
      'a b',
      'c',
    ]);
  });

  it('escapesWithABackslashOutsideWindows_andKeepsItOnWindows', () => {
    expect(splitCommandLine('my\\ agent acp', 'linux')).toEqual(['my agent', 'acp']);
    expect(splitCommandLine('C:\\Tools\\agent.exe acp', 'win32')).toEqual([
      'C:\\Tools\\agent.exe',
      'acp',
    ]);
  });

  it('keepsAnEmptyQuotedWord', () => {
    expect(splitCommandLine('agent ""', 'darwin')).toEqual(['agent', '']);
  });

  it('refusesAnUnclosedQuote', () => {
    expect(splitCommandLine('agent "acp', 'darwin')).toBeNull();
  });

  it('splitsALongAdversarialLineInLinearTime', () => {
    const line: string = `${'a "b" '.repeat(20_000)}'`;
    const started: number = performance.now();
    splitCommandLine(line, 'darwin');
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('finding and resolving the agent', () => {
  let bin: string;

  beforeEach((): void => {
    bin = mkdtempSync(join(tmpdir(), 'acp-bin-'));
    for (const name of ['gemini', 'goose', 'my-agent']) {
      writeFileSync(join(bin, name), '#!/bin/sh\n');
      chmodSync(join(bin, name), 0o755);
    }
  });

  afterEach((): void => {
    rmSync(bin, { recursive: true, force: true });
  });

  it('findsAProgramOnThePath', () => {
    expect(findProgram('goose', { PATH: `/nowhere:${bin}` }, 'darwin')).toBe(join(bin, 'goose'));
    expect(findProgram('missing', { PATH: bin }, 'darwin')).toBeUndefined();
  });

  it('takesAnAbsolutePathAsGiven_andRefusesARelativeOne', () => {
    expect(findProgram(join(bin, 'goose'), { PATH: '' }, 'darwin')).toBe(join(bin, 'goose'));
    expect(findProgram('./goose', { PATH: bin }, 'darwin')).toBeUndefined();
  });

  it('runsTheKindsOwnAgent_whenNoCommandIsSet', () => {
    expect(resolveAgentCommand('gemini-cli', undefined, { PATH: bin }, 'darwin')).toEqual({
      command: join(bin, 'gemini'),
      args: ['--experimental-acp'],
      line: 'gemini --experimental-acp',
      name: 'Gemini CLI',
    });
    expect(resolveAgentCommand('goose', '  ', { PATH: bin }, 'darwin')).toMatchObject({
      command: join(bin, 'goose'),
      args: ['acp'],
    });
  });

  it('runsTheConnectionsOwnCommand_overTheKinds', () => {
    expect(resolveAgentCommand('goose', 'my-agent --acp', { PATH: bin }, 'darwin')).toEqual({
      command: join(bin, 'my-agent'),
      args: ['--acp'],
      line: 'my-agent --acp',
      name: 'my-agent',
    });
  });

  it('saysHowToInstallAKnownAgent_neverInstallingIt', () => {
    const result: unknown = resolveAgentCommand('gemini-cli', null, { PATH: '/nowhere' }, 'darwin');
    expect(result).toEqual({
      error: expect.stringContaining(
        'Gemini CLI was not found: there is no `gemini` on your PATH. Install it',
      ) as unknown,
    });
  });

  it('asksForACommand_whenTheKindHasNone', () => {
    expect(resolveAgentCommand('acp-agent', '', { PATH: bin }, 'darwin')).toEqual({
      error: expect.stringContaining('no agent command') as unknown,
    });
    expect(resolveAgentCommand('toString', '', { PATH: bin }, 'darwin')).toEqual({
      error: expect.stringContaining('no agent command') as unknown,
    });
  });

  it('refusesACommandWithAnUnclosedQuote', () => {
    expect(resolveAgentCommand('acp-agent', '"my-agent', { PATH: bin }, 'darwin')).toEqual({
      error: expect.stringContaining('unclosed quote') as unknown,
    });
  });

  it('skipsARelativePathEntry', () => {
    expect(findProgram('goose', { PATH: `.:bin:${bin}` }, 'darwin')).toBe(join(bin, 'goose'));
    expect(findProgram('goose', { PATH: 'relative' }, 'darwin')).toBeUndefined();
  });

  it('refusesACommandTooLongOrWithControlCharacters', () => {
    expect(
      resolveAgentCommand('acp-agent', 'goose acp\nrm -rf ~', { PATH: bin }, 'darwin'),
    ).toEqual({
      error: expect.stringContaining('too long') as unknown,
    });
    expect(resolveAgentCommand('acp-agent', 'a'.repeat(5000), { PATH: bin }, 'darwin')).toEqual({
      error: expect.stringContaining('too long') as unknown,
    });
  });
});

describe('finding a program on Windows', () => {
  let bin: string;

  beforeEach((): void => {
    bin = mkdtempSync(join(tmpdir(), 'acp-winbin-'));
    writeFileSync(join(bin, 'gemini'), '#!/bin/sh\n');
    writeFileSync(join(bin, 'gemini.cmd'), '@echo off\n');
  });

  afterEach((): void => {
    rmSync(bin, { recursive: true, force: true });
  });

  it('takesTheExecutableShim_neverTheBareScriptBesideIt', () => {
    expect(findProgram('gemini', { PATH: bin, PATHEXT: '.exe;.cmd' }, 'win32')).toBe(
      join(bin, 'gemini.cmd'),
    );
  });

  it('takesAProgramNamedWithItsExtension_asNamed', () => {
    expect(findProgram('gemini.cmd', { PATH: bin, PATHEXT: '.exe;.cmd' }, 'win32')).toBe(
      join(bin, 'gemini.cmd'),
    );
  });
});
