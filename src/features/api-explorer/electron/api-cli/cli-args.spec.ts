import { describe, expect, it } from 'vitest';
import { parseCliArgs, type CliCommand } from './cli-args';

describe('cli-args', () => {
  it('parseCliArgs_run_readsEveryOption', () => {
    const command: CliCommand = parseCliArgs([
      'run',
      'shop.api.json',
      '--env',
      'Staging',
      '--folder',
      'Orders',
      '--iterations',
      '3',
      '--data',
      'users.csv',
      '--delay',
      '250',
      '--bail',
      '--tag',
      'smoke',
      '--tag',
      'orders',
      '--junit',
      'out.xml',
      '--json',
      'out.json',
      '--html',
      'out.html',
      '--insecure',
      '--cacert',
      'ca.pem',
      '--timeout',
      '5',
      '--env-var',
      'A',
      '--env-var',
      'B',
      '--dotenv-file',
      'ci.env',
    ]);

    expect(command).toEqual({
      kind: 'run',
      options: {
        file: 'shop.api.json',
        env: 'Staging',
        folder: 'Orders',
        data: 'users.csv',
        iterations: 3,
        delayMs: 250,
        timeoutSeconds: 5,
        bail: true,
        insecure: true,
        tags: ['smoke', 'orders'],
        caPaths: ['ca.pem'],
        envVars: ['A', 'B'],
        dotenv: 'ci.env',
        reports: { junit: 'out.xml', json: 'out.json', html: 'out.html' },
      },
    });
  });

  it('parseCliArgs_run_withOnlyAFile_takesTheDefaults', () => {
    expect(parseCliArgs(['run', 'shop.api.json'])).toEqual({
      kind: 'run',
      options: {
        file: 'shop.api.json',
        iterations: 1,
        delayMs: 0,
        timeoutSeconds: 30,
        bail: false,
        insecure: false,
        tags: [],
        caPaths: [],
        envVars: [],
        reports: {},
      },
    });
  });

  it('parseCliArgs_dotenv_asksForTheFileBesideTheDocument', () => {
    const command: CliCommand = parseCliArgs(['run', 'a', '--dotenv']);

    expect(command.kind === 'run' ? command.options.dotenv : undefined).toBe('');
  });

  it.each([[[]], [['--help']], [['run', 'x', '-h']]])('parseCliArgs_%j_asksForHelp', (argv) => {
    expect(parseCliArgs(argv)).toEqual({ kind: 'help' });
  });

  it.each([
    [['go', 'x'], 'Unknown command "go"'],
    [['run'], 'Name one API document'],
    [['run', 'a', 'b'], 'Name one API document'],
    [['run', 'a', '--env'], '--env needs a value'],
    [['run', 'a', '--verbose'], 'Unknown option "--verbose"'],
    [['run', 'a', '--iterations', '0'], '--iterations takes a whole number from 1 to 1000'],
    [['run', 'a', '--delay', '1.5'], '--delay takes a whole number'],
    [['run', 'a', '--timeout', 'soon'], '--timeout takes a whole number'],
    [['run', 'a', '--env-var', 'studio_secret_token'], "--env-var can't name studio_secret_token"],
  ])('parseCliArgs_%j_isAMistake', (argv: string[], message: string) => {
    const command: CliCommand = parseCliArgs(argv);

    expect(command.kind).toBe('error');
    expect(command.kind === 'error' ? command.message : '').toContain(message);
  });
});
