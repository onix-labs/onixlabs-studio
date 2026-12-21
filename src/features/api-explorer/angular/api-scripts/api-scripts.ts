import { inject, Service, Signal, signal, WritableSignal } from '@angular/core';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Log } from '@shared/angular/services/log/log';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import { ApiRequest } from '@shared/api/api-client-types';
import {
  ApiScriptOutcome,
  ApiScriptPhase,
  ApiScriptRun,
  ApiTestReport,
  clip,
} from '@shared/api/api-scripts';
import { ApiHttp } from '../api-http/api-http';
import { hasScript, scriptFingerprint, scriptOf } from './api-script-runs';

/**
 * The most scripts remembered as allowed; the oldest are dropped first.
 */
const MAX_ALLOWED_SCRIPTS: number = 1000;

/**
 * The most of a script a question shows, in characters.
 */
const MAX_SHOWN_SCRIPT_CHARS: number = 1500;

/**
 * The phases, in the order a send runs them.
 */
const PHASES: readonly ApiScriptPhase[] = ['pre', 'post'];

/**
 * Defines what a send knows of the document a request's scripts are in, for deciding whether they
 * may run.
 */
export interface ApiScriptDocument {
  /**
   * Gets the name answers about this document are remembered by: its path, or a name of its own while
   * it is untitled.
   */
  readonly key: string;

  /**
   * Gets whether the document came from a file, so what it says may be anyone's.
   */
  readonly fromFile: boolean;

  /**
   * Gets whether the request was written by someone other than the user: the agent, an import, or a
   * paste.
   */
  readonly distrusted: boolean;

  /**
   * Gets the other requests in the document that came with it and that no one else has written since,
   * whose scripts an answer about the whole document covers.
   */
  readonly fileRequests: () => readonly ApiRequest[];
}

/**
 * Specifies whether a request's scripts may run for a send: there are none, they may, the user said
 * no, they are too long to show in a question and the user hasn't read them in the Scripts tab, or
 * the agent asked for the send and the user hasn't allowed them.
 */
export type ApiScriptGate = 'none' | 'run' | 'declined' | 'unread' | 'refused';

/**
 * Owns a tab's request scripts (#1669): who wrote each, whether it may run, running it in the main
 * process's sandbox, and the results of the last send of each request.
 *
 * A script runs code, and a document can come from anyone, so a script runs without asking only when
 * the user wrote it in its editor in this tab, or allowed it before. A document opened from a file
 * asks once about all its scripts. A script the agent wrote, or one an import or a paste brought,
 * asks on its own, showing it, and only the user's Send can allow it: the agent's send is refused
 * until they have. An answer is remembered for the document and the script's exact text, so a script
 * changed since asks again.
 *
 * Provided by the API Explorer view, so it lives exactly as long as the tab.
 */
@Service()
export class ApiScripts {
  /**
   * Holds the request engine client, which runs scripts in main.
   */
  private readonly http: ApiHttp = inject(ApiHttp);

  /**
   * Holds the file system, whose question asks before a script runs.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the answers kept across launches.
   */
  private readonly remembered: RememberedState = inject(RememberedState);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the scripts the user wrote in their editor in this tab, by request and phase.
   */
  private readonly own: Map<string, string> = new Map<string, string>();

  /**
   * Holds the scripts the user has had in front of them in the Scripts tab, by request and phase:
   * a script too long for a question is allowed only once it has been shown there in full.
   */
  private readonly read: Map<string, string> = new Map<string, string>();

  /**
   * Holds the last send's results, by request id.
   */
  private readonly reportsSignal: WritableSignal<ReadonlyMap<string, ApiTestReport>> = signal<
    ReadonlyMap<string, ApiTestReport>
  >(new Map<string, ApiTestReport>());

  /**
   * Gets the last send's results, by request id.
   */
  public readonly reports: Signal<ReadonlyMap<string, ApiTestReport>> =
    this.reportsSignal.asReadonly();

  /**
   * Records a script the user wrote in its editor: it is theirs, and runs without asking. Editing a
   * script is reading it, so one that came from elsewhere is the user's once they have changed it.
   * @param requestId The request.
   * @param phase When the script runs.
   * @param script The script as it now reads.
   */
  public authored(requestId: string, phase: ApiScriptPhase, script: string): void {
    this.own.set(this.ownKey(requestId, phase), script);
  }

  /**
   * Records that a script was shown in full in the request's Scripts tab.
   * @param requestId The request.
   * @param phase When the script runs.
   * @param script The script as shown.
   */
  public shown(requestId: string, phase: ApiScriptPhase, script: string): void {
    this.read.set(this.ownKey(requestId, phase), script);
  }

  /**
   * Determines whether a request's script is the user's own: what they last wrote in its editor.
   * @param request The request.
   * @param phase When the script runs.
   * @returns Returns true when it is.
   */
  public isOwn(request: ApiRequest, phase: ApiScriptPhase): boolean {
    return this.own.get(this.ownKey(request.id, phase)) === scriptOf(request, phase);
  }

  /**
   * Records a send's results against its request.
   * @param requestId The request.
   * @param report The results, or undefined to clear them.
   */
  public setReport(requestId: string, report: ApiTestReport | undefined): void {
    this.reportsSignal.update(
      (reports: ReadonlyMap<string, ApiTestReport>): ReadonlyMap<string, ApiTestReport> => {
        const next: Map<string, ApiTestReport> = new Map<string, ApiTestReport>(reports);
        if (report === undefined) {
          next.delete(requestId);
        } else {
          next.set(requestId, report);
        }
        return next;
      },
    );
  }

  /**
   * Decides whether a request's scripts may run for a send, asking the user when it is theirs to say.
   * @param request The request.
   * @param document What the send knows of the document.
   * @param origin Who asked for the send.
   * @returns Returns a promise resolving the decision.
   */
  public async gate(
    request: ApiRequest,
    document: ApiScriptDocument,
    origin: 'user' | 'agent',
  ): Promise<ApiScriptGate> {
    const phases: readonly ApiScriptPhase[] = PHASES.filter((phase: ApiScriptPhase): boolean =>
      hasScript(request, phase),
    );
    if (phases.length === 0) {
      return 'none';
    }
    const unallowed: readonly ApiScriptPhase[] = await this.unallowed(
      request,
      phases,
      document.key,
    );
    if (unallowed.length === 0) {
      // The user's own scripts are remembered for the document, so saving it and opening it again
      // doesn't ask about what they wrote.
      await this.allow(document.key, [request]);
      return 'run';
    }
    if (origin === 'agent') {
      this.log.warn('api-explorer.scripts', 'Agent send refused: scripts not yet allowed', {
        id: request.id,
      });
      return 'refused';
    }
    const whole: boolean = document.fromFile && !document.distrusted;
    if (!whole && !this.readable(request, unallowed)) {
      this.log.info('api-explorer.scripts', 'Scripts too long to ask about, and not yet read', {
        id: request.id,
      });
      return 'unread';
    }
    const allowed: boolean = whole
      ? await this.askAboutDocument(document)
      : await this.askAboutRequest(request, unallowed, document.key);
    this.log.info('api-explorer.scripts', 'Asked whether scripts may run', {
      id: request.id,
      document: document.fromFile && !document.distrusted,
      allowed,
    });
    return allowed ? 'run' : 'declined';
  }

  /**
   * Runs one script, or checks a response's assertions, in the main process's sandbox.
   * @param run The run.
   * @returns Returns a promise resolving what it came to.
   */
  public run(run: ApiScriptRun): Promise<ApiScriptOutcome> {
    return this.http.runScript(run);
  }

  /**
   * Gets the answers allowing scripts to run, remembered across launches, so a Save As can carry them
   * to the document's new path.
   * @returns Returns their keys: the document's, the request's and the script's fingerprint.
   */
  public allowedScripts(): WritableSignal<readonly string[]> {
    return this.remembered.acrossLaunches<readonly string[]>('apiExplorer.allowedScripts', []);
  }

  /**
   * Finds the phases whose script is neither the user's own nor allowed before.
   * @param request The request.
   * @param phases The phases that have a script.
   * @param key The document's key.
   * @returns Returns a promise resolving the phases.
   */
  private async unallowed(
    request: ApiRequest,
    phases: readonly ApiScriptPhase[],
    key: string,
  ): Promise<readonly ApiScriptPhase[]> {
    const remembered: ReadonlySet<string> = new Set<string>(this.allowedScripts()());
    const found: ApiScriptPhase[] = [];
    for (const phase of phases) {
      const script: string = scriptOf(request, phase);
      if (this.own.get(this.ownKey(request.id, phase)) === script) {
        continue;
      }
      if (!remembered.has(await this.allowKey(key, request.id, phase, script))) {
        found.push(phase);
      }
    }
    return found;
  }

  /**
   * Determines whether the scripts a question would ask about can be read in full: each fits in the
   * question, or was shown in full in the request's Scripts tab as it reads now. A question that
   * showed part of a script would allow what the user never saw.
   * @param request The request.
   * @param phases The phases asked about.
   * @returns Returns true when they can.
   */
  private readable(request: ApiRequest, phases: readonly ApiScriptPhase[]): boolean {
    return phases.every((phase: ApiScriptPhase): boolean => {
      const script: string = scriptOf(request, phase);
      return (
        script.length <= MAX_SHOWN_SCRIPT_CHARS ||
        this.read.get(this.ownKey(request.id, phase)) === script
      );
    });
  }

  /**
   * Asks once whether a document's scripts may run, and remembers the answer for every script it came
   * with.
   * @param document The document.
   * @returns Returns a promise resolving true when they may.
   */
  private async askAboutDocument(document: ApiScriptDocument): Promise<boolean> {
    const allowed: boolean = await this.fileSystem.confirmDestructive({
      title: $localize`:Title of the question before the scripts in an API document opened from a file first run:Run This Document's Scripts`,
      message: $localize`:Question before the scripts in an API document opened from a file first run:This document has scripts that run when its requests are sent. Run them?`,
      detail: $localize`:Detail of the question before the scripts in an API document first run:Scripts run in a sandbox with no access to your files, other programs or the network, but they can change what a request sends and read its response. Only run scripts from a document you trust.`,
      confirmLabel: $localize`:Button that lets the scripts in an API document run:Run Scripts`,
    });
    if (allowed) {
      await this.allow(document.key, document.fileRequests());
    }
    return allowed;
  }

  /**
   * Asks whether one request's scripts, written by someone other than the user, may run, showing
   * them, and remembers the answer for exactly these scripts.
   * @param request The request.
   * @param phases The phases whose script hasn't been allowed.
   * @param key The document's key.
   * @returns Returns a promise resolving true when they may.
   */
  private async askAboutRequest(
    request: ApiRequest,
    phases: readonly ApiScriptPhase[],
    key: string,
  ): Promise<boolean> {
    const shown: string = phases
      .map((phase: ApiScriptPhase): string => {
        const heading: string =
          phase === 'pre'
            ? $localize`:Heading of a request's pre-request script, shown in a question:Pre-request script:`
            : $localize`:Heading of a request's post-response script, shown in a question:Post-response script:`;
        const script: string = scriptOf(request, phase);
        const more: number = script.length - MAX_SHOWN_SCRIPT_CHARS;
        return more <= 0
          ? `${heading}\n${script}`
          : `${heading}\n${clip(script, MAX_SHOWN_SCRIPT_CHARS)}\n${$localize`:After the start of a long script in a question; the placeholder is how many characters are not shown:(${more}:count: more characters, which you've read in the Scripts tab)`}`;
      })
      .join('\n\n');
    const name: string = request.name;
    const allowed: boolean = await this.fileSystem.confirmDestructive({
      title: $localize`:Title of the question before scripts someone else wrote in a request first run:Run These Scripts`,
      message: $localize`:Question before scripts the agent, an import or a paste wrote in a request first run; the placeholder is the request's name:You didn't write the scripts in ${name}:name:. Run them?`,
      detail: `${$localize`:Detail of the question before scripts someone else wrote first run, shown above the scripts:The agent, an import or a paste wrote them. They run in a sandbox with no access to your files, other programs or the network, but they can change what the request sends and read its response.`}\n\n${shown}`,
      confirmLabel: $localize`:Button that lets a request's scripts run:Run Scripts`,
    });
    if (allowed) {
      await this.allow(key, [request], phases);
    }
    return allowed;
  }

  /**
   * Remembers that some requests' scripts may run in a document.
   * @param key The document's key.
   * @param requests The requests.
   * @param phases The phases to remember; every phase with a script when omitted.
   */
  private async allow(
    key: string,
    requests: readonly ApiRequest[],
    phases: readonly ApiScriptPhase[] = PHASES,
  ): Promise<void> {
    const keys: string[] = [];
    for (const request of requests) {
      for (const phase of phases) {
        if (hasScript(request, phase)) {
          keys.push(await this.allowKey(key, request.id, phase, scriptOf(request, phase)));
        }
      }
    }
    const remembered: WritableSignal<readonly string[]> = this.allowedScripts();
    const added: readonly string[] = keys.filter(
      (entry: string): boolean => !remembered().includes(entry),
    );
    if (added.length > 0) {
      remembered.set([...remembered(), ...added].slice(-MAX_ALLOWED_SCRIPTS));
    }
  }

  /**
   * Names an answer allowing a script: the document, the request, and the script's fingerprint. The
   * request is part of it so an allowed script copied into another request asks again.
   * @param key The document's key.
   * @param requestId The request.
   * @param phase When the script runs.
   * @param script The script.
   * @returns Returns a promise resolving the key.
   */
  private async allowKey(
    key: string,
    requestId: string,
    phase: ApiScriptPhase,
    script: string,
  ): Promise<string> {
    return `${key}#${requestId}#${await scriptFingerprint(phase, script)}`;
  }

  /**
   * Names a request's script for {@link own}.
   * @param requestId The request.
   * @param phase The phase.
   * @returns Returns the key.
   */
  private ownKey(requestId: string, phase: ApiScriptPhase): string {
    return `${requestId}#${phase}`;
  }
}
