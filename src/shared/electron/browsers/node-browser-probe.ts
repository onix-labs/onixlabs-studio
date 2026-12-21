import * as fs from 'node:fs/promises';
import * as os from 'node:os';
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
    exportRegistry: async (key: string): Promise<string> => {
      // `reg query` prints in the console's code page, which garbles a path outside it (a user's
      // folder named in another script), so the key is exported to a file, which is UTF-16.
      let folder: string | undefined;
      try {
        folder = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-browsers-'));
        const file: string = path.join(folder, 'browsers.reg');
        const run: (
          program: string,
          args: readonly string[],
          options: { readonly windowsHide: boolean; readonly timeout: number },
        ) => Promise<unknown> = promisify(launchStudioOwned('browser').execFile);
        await run('reg', ['export', key, file, '/y'], {
          windowsHide: true,
          timeout: REGISTRY_TIMEOUT_MS,
        });
        return decodeRegistryExport(await fs.readFile(file));
      } catch {
        // A key that is not there (no browser registered for the user, say) exits non-zero.
        return '';
      } finally {
        if (folder !== undefined) {
          await fs.rm(folder, { recursive: true, force: true });
        }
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

/**
 * Decodes a `.reg` export: UTF-16 little-endian with its byte-order mark, as `reg export` writes it, or
 * UTF-8 without one.
 * @param bytes The file's bytes.
 * @returns Returns its text.
 */
export function decodeRegistryExport(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  return new TextDecoder('utf-8').decode(bytes);
}
