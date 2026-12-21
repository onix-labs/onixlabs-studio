import { inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import { Bridge } from '@shared/api/bridge';
import { ContributedGrammar, PluginChannel } from '@shared/api/plugin-channels';
import { Log } from '@shared/angular/services/log/log';

/**
 * The syntax grammars installed plugins contribute (#765), as the main process read and validated them
 * from their payloads. Asked for once and again after every change to what is installed, so an install
 * or a removal recolours open editors without a restart. Outside Electron there are none.
 */
@Service()
export class PluginGrammars {
  /**
   * Holds the generic transport, or undefined when running outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the grammars installed now.
   */
  private readonly installed: WritableSignal<readonly ContributedGrammar[]> = signal<
    readonly ContributedGrammar[]
  >([]);

  /**
   * Holds the grammars last set, as text, so a change that leaves them as they were sets nothing.
   */
  private lastText: string = '[]';

  /**
   * Counts the requests made, so a slow answer cannot replace a newer one.
   */
  private requests: number = 0;

  /**
   * Gets the grammars installed now, one per language.
   */
  public readonly grammars: Signal<readonly ContributedGrammar[]> = this.installed.asReadonly();

  /**
   * Initializes the service, asking for the grammars and asking again whenever a plugin changes.
   */
  public constructor() {
    void this.refresh();
    this.bridge?.on(PluginChannel.Changed, (): void => void this.refresh());
  }

  /**
   * Asks the main process for the installed grammars again.
   * @returns Returns a promise that resolves once they have been read.
   */
  public async refresh(): Promise<void> {
    if (this.bridge === undefined) {
      return;
    }
    const request: number = ++this.requests;
    let grammars: readonly ContributedGrammar[];
    try {
      const answer: unknown = await this.bridge.invoke<unknown>(PluginChannel.Grammars);
      // The main process validated every grammar it sends; anything but a list is no grammars.
      grammars = Array.isArray(answer) ? (answer as readonly ContributedGrammar[]) : [];
    } catch (error: unknown) {
      this.log.warn('PluginGrammars', 'Could not read the installed grammars', String(error));
      return;
    }
    const text: string = JSON.stringify(grammars);
    if (request !== this.requests || text === this.lastText) {
      return;
    }
    this.lastText = text;
    this.installed.set(grammars);
    this.log.info('PluginGrammars', `${grammars.length} plugin grammar(s) installed`);
  }
}
