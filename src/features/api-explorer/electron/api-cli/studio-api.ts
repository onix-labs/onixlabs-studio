// The entry point of `studio-api` (#1670), the API Explorer's command-line runner for CI. Bundled on
// its own, QuickJS and all, to `dist-electron/electron/studio-api.js` (`npm run build:api-cli`), and
// run by Node 20 or later — no Electron:
//
//   node studio-api.js run orders.api.json --env Staging --junit results.xml
//
// `$localize` is installed first: the shared request model names its scopes in the interface's
// language, and this runs outside Angular.

import '@angular/localize/init';
import { lstat, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { argv, cwd, env, exit, stderr, stdout } from 'node:process';
import type { ApiScriptOutcome, ApiScriptRun } from '@shared/api/api-scripts';
import { createApiTransport } from '@shared/electron/contributions/api-client/api-client-transport';
import { readCertificateFile } from '@shared/electron/contributions/api-client/api-client-tls';
import {
  DEFAULT_SANDBOX_LIMITS,
  runScriptInSandbox,
} from '@shared/electron/contributions/api-client/api-script-sandbox';
import type { Stats } from 'node:fs';
import { EXIT_UNUSABLE, main, type CliFileFacts } from './cli-main';
import { loadQuickJs } from './quickjs-module';

/**
 * Ends the program once what it printed has been written out: a pipe a CI system reads may still be
 * taking the summary when the run is done.
 * @param code The exit code.
 */
function finish(code: number): void {
  stdout.write('', (): void => {
    exit(code);
  });
}

main(argv.slice(2), {
  readText: (path: string): Promise<string> => readFile(path, 'utf8'),
  sizeOf: async (path: string): Promise<number> => (await stat(path)).size,
  facts: async (path: string): Promise<CliFileFacts> => {
    const found: Stats = await lstat(path);
    return {
      kind: found.isSymbolicLink() ? 'link' : found.isFile() ? 'file' : 'other',
      size: found.size,
      realPath: await realpath(path),
    };
  },
  realPath: (path: string): Promise<string> => realpath(path),
  writeText: (path: string, text: string): Promise<void> => writeFile(path, text, 'utf8'),
  print: (line: string): void => {
    stdout.write(`${line}\n`);
  },
  printError: (line: string): void => {
    stderr.write(`${line}\n`);
  },
  env,
  cwd: cwd(),
  // No proxy is asked of the system: a collection names its own, or the request goes directly.
  transport: createApiTransport((): Promise<string> => Promise.resolve('DIRECT'), {
    read: readCertificateFile,
    passphrase: (): Promise<string | undefined> => Promise.resolve(undefined),
  }),
  runScript: (run: ApiScriptRun): Promise<ApiScriptOutcome> =>
    runScriptInSandbox(run, DEFAULT_SANDBOX_LIMITS, loadQuickJs),
}).then(
  (code: number): void => {
    finish(code);
  },
  (error: unknown): void => {
    stderr.write(
      `The run stopped: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    finish(EXIT_UNUSABLE);
  },
);
