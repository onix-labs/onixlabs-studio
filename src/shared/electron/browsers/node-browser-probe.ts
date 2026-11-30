import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { launchStudioOwned } from '../process/launch';
import type { BrowserProbe } from './browser-detection';

/**
 * Holds how long the registry read may take before detection goes on without it.
 */
const REGISTRY_TIMEOUT_MS: number = 5000;

/**
 * Builds the probe that reads the real machine for browser detection.
 * @param searchPath The `PATH` executables are looked for on.
 * @returns Returns the probe.
 */
export function nodeBrowserProbe(searchPath: string): BrowserProbe {
  return {
    exists: async (target: string): Promise<boolean> => {
      try {
        await fs.access(target);
        return true;
      } catch {
        return false;
      }
    },
    readDirectory: async (folder: string): Promise<readonly string[]> => {
      try {
        return await fs.readdir(folder);
      } catch {
        return [];
      }
    },
    readText: async (file: string): Promise<string | undefined> => {
      try {
        return await fs.readFile(file, 'utf8');
      } catch {
        return undefined;
      }
    },
    queryRegistry: async (key: string): Promise<string> => {
      try {
        const run: (
          file: string,
          args: readonly string[],
          options: { readonly windowsHide: boolean; readonly timeout: number },
        ) => Promise<{ stdout: string }> = promisify(launchStudioOwned('browser').execFile);
        const { stdout }: { stdout: string } = await run('reg', ['query', key, '/s'], {
          windowsHide: true,
          timeout: REGISTRY_TIMEOUT_MS,
        });
        return stdout;
      } catch {
        // A key that is not there (no browser registered for the user, say) exits non-zero.
        return '';
      }
    },
    findOnPath: async (name: string): Promise<string | undefined> => {
      for (const folder of searchPath.split(path.delimiter)) {
        if (folder.length === 0) {
          continue;
        }
        const candidate: string = path.join(folder, name);
        try {
          await fs.access(candidate, fs.constants.X_OK);
          return candidate;
        } catch {
          // Not in this folder; the next one may have it.
        }
      }
      return undefined;
    },
  };
}
