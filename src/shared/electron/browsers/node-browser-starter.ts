import type { ChildProcess } from 'node:child_process';
import { launchStudioOwned } from '../process/launch';

/**
 * Starts a browser on the real machine: directly, never through a shell, detached from Studio so it
 * outlives it, and with nothing of its output kept.
 * @param executable The program.
 * @param args Its arguments, the last of them the address.
 * @returns Returns a promise of whether the program started.
 */
export function startBrowser(executable: string, args: readonly string[]): Promise<boolean> {
  return new Promise<boolean>((resolve: (started: boolean) => void): void => {
    let child: ChildProcess;
    try {
      child = launchStudioOwned('browser').spawn(executable, [...args], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
    } catch {
      resolve(false);
      return;
    }
    child.once('error', (): void => resolve(false));
    child.once('spawn', (): void => {
      child.unref();
      resolve(true);
    });
  });
}
