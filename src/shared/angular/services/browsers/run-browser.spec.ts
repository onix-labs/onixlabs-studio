import { TestBed } from '@angular/core/testing';

import { Shell } from '@shared/angular/services/shell/shell';
import { TerminalBridge } from '@shared/angular/services/terminal-bridge/terminal-bridge';
import { RunBrowser } from './run-browser';

/**
 * A terminal client whose sessions' output the test writes.
 */
class FakeTerminals {
  /**
   * Holds each session's output listeners.
   */
  public readonly listeners: Map<string, Set<(data: string, seq: number) => void>> = new Map<
    string,
    Set<(data: string, seq: number) => void>
  >();

  /**
   * Subscribes to a session's output.
   * @param id The session.
   * @param listener The listener.
   * @returns Returns the unsubscriber.
   */
  public onDataFor(id: string, listener: (data: string, seq: number) => void): () => void {
    const set: Set<(data: string, seq: number) => void> =
      this.listeners.get(id) ?? new Set<(data: string, seq: number) => void>();
    set.add(listener);
    this.listeners.set(id, set);
    return (): void => void set.delete(listener);
  }

  /**
   * Prints to a session.
   * @param id The session.
   * @param data The output.
   */
  public print(id: string, data: string): void {
    for (const listener of [...(this.listeners.get(id) ?? [])]) {
      listener(data, 0);
    }
  }
}

/**
 * A shell client that records what it opens and answers whether an address listens.
 */
class FakeShell {
  /**
   * Holds each address opened, with its browser.
   */
  public readonly opened: string[] = [];

  /**
   * Holds whether addresses listen.
   */
  public listening: boolean = false;

  /**
   * Holds how many times an address was tried.
   */
  public tries: number = 0;

  public openExternal(url: string, origin: string, browser?: string): Promise<void> {
    this.opened.push(`${url} ${origin} ${browser ?? 'settings'}`);
    return Promise.resolve();
  }

  public isListening(): Promise<boolean> {
    this.tries += 1;
    return Promise.resolve(this.listening);
  }

  public listBrowsers(): Promise<readonly never[]> {
    return Promise.resolve([]);
  }
}

describe('RunBrowser', () => {
  let terminals: FakeTerminals;
  let shell: FakeShell;
  let runBrowser: RunBrowser;

  beforeEach((): void => {
    terminals = new FakeTerminals();
    shell = new FakeShell();
    TestBed.configureTestingModule({
      providers: [
        { provide: TerminalBridge, useValue: terminals },
        { provide: Shell, useValue: shell },
      ],
    });
    runBrowser = TestBed.inject(RunBrowser);
  });

  afterEach((): void => {
    vi.useRealTimers();
  });

  it('opensTheFirstLocalAddressPrinted_once_andStopsReading', () => {
    runBrowser.watch({ sessionId: 's', key: 'vite', openBrowser: 'printed', browser: 'firefox' });

    terminals.print('s', 'See https://vitejs.dev/guide\n');
    terminals.print(
      's',
      '  \u001b[32m➜\u001b[39m  Local:   \u001b[36mhttp://localhost:5173/\u001b[39m\n',
    );
    terminals.print('s', '  ➜  Local:   http://localhost:5174/\n');

    expect(shell.opened).toEqual(['http://localhost:5173/ studio firefox']);
    expect(terminals.listeners.get('s')?.size).toBe(0);
  });

  it('aRestart_doesNotOpenASecondTab_forTheSameAddress', () => {
    runBrowser.watch({ sessionId: 's', key: 'vite', openBrowser: 'printed' });
    terminals.print('s', 'Local: http://localhost:5173/\n');

    runBrowser.watch({ sessionId: 's', key: 'vite', openBrowser: 'printed' });
    terminals.print('s', 'Local: http://localhost:5173/\n');

    expect(shell.opened).toEqual(['http://localhost:5173/ studio settings']);
  });

  it('aRestartOnAnotherPort_orAnotherConfiguration_opensAgain', () => {
    runBrowser.watch({ sessionId: 'a', key: 'vite', openBrowser: 'printed' });
    terminals.print('a', 'Local: http://localhost:5173/\n');
    runBrowser.watch({ sessionId: 'a', key: 'vite', openBrowser: 'printed' });
    terminals.print('a', 'Local: http://localhost:5174/\n');
    runBrowser.watch({ sessionId: 'b', key: 'api', openBrowser: 'printed' });
    terminals.print('b', 'Now listening on: http://localhost:5174\n');

    expect(shell.opened).toEqual([
      'http://localhost:5173/ studio settings',
      'http://localhost:5174/ studio settings',
      'http://localhost:5174/ studio settings',
    ]);
  });

  it('aFixedAddress_opensWhenTheProgramPrintsAnAddressOnItsPort', () => {
    runBrowser.watch({ sessionId: 's', key: 'app', openBrowser: 'http://localhost:5173/admin' });

    terminals.print('s', 'Local: http://127.0.0.1:9999/\n');
    terminals.print('s', 'Local: http://127.0.0.1:5173/\n');

    expect(shell.opened).toEqual(['http://localhost:5173/admin studio settings']);
  });

  it('aFixedAddress_opensOnceItAcceptsConnections', async () => {
    vi.useFakeTimers();
    runBrowser.watch({ sessionId: 's', key: 'app', openBrowser: 'http://localhost:8080/' });

    await vi.advanceTimersByTimeAsync(2000);
    shell.listening = true;
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(5000);

    expect(shell.opened).toEqual(['http://localhost:8080/ studio settings']);
    expect(shell.tries).toBe(3);
  });

  it('stopping_endsTheWatch_beforeAnythingOpens', async () => {
    vi.useFakeTimers();
    const stop: () => void = runBrowser.watch({
      sessionId: 's',
      key: 'app',
      openBrowser: 'http://localhost:8080/',
    });

    stop();
    shell.listening = true;
    terminals.print('s', 'Local: http://localhost:8080/\n');
    await vi.advanceTimersByTimeAsync(5000);

    expect(shell.opened).toEqual([]);
    expect(shell.tries).toBe(0);
  });

  it('aFixedAddressElsewhere_opensAsTheRunStarts_asContentThatMayBeConfirmed', () => {
    runBrowser.watch({ sessionId: 's', key: 'app', openBrowser: 'https://staging.example.com/' });

    expect(shell.opened).toEqual(['https://staging.example.com/ content settings']);
  });
});
