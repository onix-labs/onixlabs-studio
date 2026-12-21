import { inject, Service } from '@angular/core';
import { OPEN_PRINTED_ADDRESS } from '@shared/api/studio';
import { Log } from '@shared/angular/services/log/log';
import { Shell } from '@shared/angular/services/shell/shell';
import { TerminalBridge } from '@shared/angular/services/terminal-bridge/terminal-bridge';
import { localAddressIn, portOf, PrintedAddressScanner } from './printed-address';

/**
 * Holds how often a run's fixed address is tried while its program starts.
 */
const POLL_INTERVAL_MS: number = 1000;

/**
 * Holds how many times a fixed address is tried before the run's browser gives up on it: two minutes,
 * longer than any dev server takes to start.
 */
const MAX_POLLS: number = 120;

/**
 * Describes a run whose address opens in a browser once its program is up.
 */
export interface RunBrowserRequest {
  /**
   * Gets the terminal session the program runs in, whose output is read.
   */
  readonly sessionId: string;

  /**
   * Gets what identifies the configuration across its runs (its workspace and its own identifier), so a
   * restart does not open a second tab.
   */
  readonly key: string;

  /**
   * Gets what opens: `printed` for the first address on this computer the program prints, or a fixed
   * address.
   */
  readonly openBrowser: string;

  /**
   * Gets the browser it opens in, or undefined to follow Settings › Browser.
   */
  readonly browser?: string;
}

/**
 * Opens a run's address in a browser once its program is up (#1060): the address it prints, or the one
 * its configuration names once the program prints an address on the same port or the address accepts
 * connections, whichever comes first. A fixed address that is not on this computer has nothing to wait
 * on, so it opens as the run starts.
 *
 * A configuration opens its address once a session: restarting it, which is a reload rather than a new
 * visit, does not open a second tab for the address already opened. Studio cannot see the browser's
 * tabs, so a tab the user closed is not opened again until Studio restarts, or the address changes.
 */
@Service()
export class RunBrowser {
  /**
   * Holds the terminal client, whose output each run's address is read from.
   */
  private readonly terminals: TerminalBridge = inject(TerminalBridge);

  /**
   * Holds the shell client, which opens the address and tries a fixed one.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the address each configuration opened this session, by its key.
   */
  private readonly opened: Map<string, string> = new Map<string, string>();

  /**
   * Watches a run for its address and opens it once.
   * @param request The run.
   * @returns Returns a function that stops watching, called when the run ends.
   */
  public watch(request: RunBrowserRequest): () => void {
    const fixed: string | undefined =
      request.openBrowser === OPEN_PRINTED_ADDRESS ? undefined : request.openBrowser;
    const scanner: PrintedAddressScanner = new PrintedAddressScanner();
    let finished: boolean = false;
    let unsubscribe: () => void = (): void => undefined;

    const finish: () => void = (): void => {
      finished = true;
      unsubscribe();
    };
    const open: (address: string) => void = (address: string): void => {
      if (finished) {
        return;
      }
      finish();
      this.openOnce(request, address);
    };

    if (fixed !== undefined && localAddressIn(fixed) === undefined) {
      open(fixed);
      return finish;
    }
    const fixedPort: number | undefined = fixed === undefined ? undefined : portOf(fixed);
    unsubscribe = this.terminals.onDataFor(request.sessionId, (data: string): void => {
      const printed: string | undefined = scanner.feed(data);
      if (printed === undefined) {
        return;
      }
      if (fixed === undefined) {
        open(printed);
      } else if (portOf(printed) === fixedPort) {
        open(fixed);
      }
    });
    if (fixed !== undefined) {
      void this.pollUntilListening(fixed, (): boolean => finished, open);
    }
    return finish;
  }

  /**
   * Tries a fixed address until it accepts connections, the run's watch ends, or Studio gives up.
   * @param address The address.
   * @param isFinished Answers whether the run's watch has ended.
   * @param open Opens the address.
   * @returns Returns a promise that resolves once trying is over.
   */
  private async pollUntilListening(
    address: string,
    isFinished: () => boolean,
    open: (address: string) => void,
  ): Promise<void> {
    for (let attempt: number = 0; attempt < MAX_POLLS; attempt += 1) {
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, POLL_INTERVAL_MS);
      });
      if (isFinished()) {
        return;
      }
      if (await this.shell.isListening(address)) {
        open(address);
        return;
      }
    }
  }

  /**
   * Opens a run's address, unless its configuration opened that address already this session.
   * @param request The run.
   * @param address The address.
   */
  private openOnce(request: RunBrowserRequest, address: string): void {
    if (this.opened.get(request.key) === address) {
      this.log.info(
        'RunBrowser',
        'Address already opened this session; not opening it again',
        address,
      );
      return;
    }
    this.opened.set(request.key, address);
    this.log.info('RunBrowser', 'Opening the run address', address, request.browser ?? 'settings');
    // An address on this computer is the run's own server, so it opens as Studio's own link. Any
    // other is whatever a (possibly committed, possibly cloned) configuration names, so Confirm Before
    // Opening External Links treats it as content.
    const origin: 'studio' | 'content' =
      localAddressIn(address) === undefined ? 'content' : 'studio';
    void this.shell.openExternal(address, origin, request.browser);
  }
}
