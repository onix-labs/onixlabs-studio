import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { PanelToolbar } from '@shared/angular/components/panel-toolbar/panel-toolbar';
import { Icon } from '@shared/angular/icons/icon';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { ApiHistoryEntry } from '@shared/api/api-client-types';
import { reportCounts } from '../../api-scripts/api-script-runs';
import { ApiConversions } from '../../api-conversions/api-conversions';
import { ApiRequestOpener } from '../../api-request-opener/api-request-opener';
import { ApiWorkspace } from '../../api-workspace/api-workspace';

/**
 * The send history: every request this session sent, newest first, with what came back. It answers the
 * question the response pane cannot — "what did this return *last* time?" — which is most of debugging
 * an API by hand.
 *
 * History is session state, not saved state: it is deliberately not persisted with the collections,
 * because a record of what was sent is a working note rather than part of the user's document.
 *
 * Its tool strip (#882) filters the sends by name or address, and clears them. Each send reopens the
 * request it came from, or — with Open as Sent — a new request holding exactly what went out (#1664).
 */
@Component({
  selector: 'app-api-history-panel',
  imports: [Button, DatePipe, PanelToolbar, TextField],
  templateUrl: './api-history-panel.html',
  styleUrl: './api-history-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiHistoryPanel {
  /**
   * Gets the dock panel this component is projected into.
   */
  public readonly panel: InputSignal<DockPanel> = input.required<DockPanel>();

  /**
   * Holds the API workspace the history is read from.
   */
  protected readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the opener, so a history entry can reopen the request it came from.
   */
  private readonly opener: ApiRequestOpener = inject(ApiRequestOpener);

  /**
   * Holds the conversions an entry's Copy as cURL writes with.
   */
  private readonly conversions: ApiConversions = inject(ApiConversions);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the texts of the Open As Sent button, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      'openAsSent' | 'openAsSentTitle' | 'openAsSentKept' | 'copyAsCurl' | 'copyAsCurlTitle',
      string
    >
  > = {
    copyAsCurl: $localize`:Request menu command that copies the request as a cURL command with the environment's values written in:Copy as cURL`,
    copyAsCurlTitle: $localize`:Tooltip of Copy as cURL on a history entry:Copy what was sent as a cURL command, with the auth as it was written rather than the credentials that went out`,
    openAsSent: $localize`:Button on a history entry that opens a new request made from exactly what was sent:Open as Sent`,
    openAsSentTitle: $localize`:Tooltip of Open as Sent on a history entry:Open a new request with the method, address, headers and body exactly as they were sent`,
    openAsSentKept: $localize`:Tooltip of Open as Sent on a history entry from an earlier session, whose headers and body were not kept:Open a new request with the method and address as they were sent. Headers and bodies are only kept for this session.`,
  };

  /**
   * Holds the filter typed into the strip.
   */
  protected readonly query: WritableSignal<string> = signal<string>('');

  /**
   * Gets the sends the filter keeps: those whose name or address holds it, ignoring case.
   */
  protected readonly entries: Signal<readonly ApiHistoryEntry[]> = computed(
    (): readonly ApiHistoryEntry[] => {
      const needle: string = this.query().trim().toLowerCase();
      const history: readonly ApiHistoryEntry[] = this.workspace.history();
      return needle.length === 0
        ? history
        : history.filter(
            (entry: ApiHistoryEntry): boolean =>
              entry.name.toLowerCase().includes(needle) || entry.url.toLowerCase().includes(needle),
          );
    },
  );

  /**
   * Re-opens the saved request a history entry came from. An entry whose request has since been
   * deleted opens nothing.
   * @param entry The history entry.
   */
  protected reopen(entry: ApiHistoryEntry): void {
    if (entry.requestId !== null) {
      this.opener.open(entry.requestId);
    }
  }

  /**
   * Saves what a history entry sent as a new request, beside the one it came from, and opens it: the
   * request as it went out, variables substituted and auth folded in, rather than as it is now.
   * @param entry The history entry.
   */
  protected openAsSent(entry: ApiHistoryEntry): void {
    this.opener.open(this.workspace.addRequestAsSent(entry).id);
  }

  /**
   * Copies what a history entry sent as a cURL command, its credentials left out as Open as Sent
   * leaves them out.
   * @param entry The history entry.
   */
  protected copyAsCurl(entry: ApiHistoryEntry): void {
    void this.conversions.copyHistoryAsCurl(entry);
  }

  /**
   * Summarises an entry's outcome for the row: a status code, or why there wasn't one.
   * @param entry The history entry.
   * @returns Returns the text shown as the entry's result.
   */
  protected result(entry: ApiHistoryEntry): string {
    if (entry.outcome.kind === 'response') {
      return String(entry.outcome.status);
    }
    return entry.outcome.cancelled ? 'cancelled' : 'failed';
  }

  /**
   * Classifies an entry's outcome, so the row can colour its result.
   * @param entry The history entry.
   * @returns Returns the tone of the entry's result.
   */
  protected tone(entry: ApiHistoryEntry): string {
    if (entry.outcome.kind === 'failure') {
      return entry.outcome.cancelled ? 'muted' : 'error';
    }
    if (entry.outcome.status < 300) {
      return 'ok';
    }
    return entry.outcome.status < 400 ? 'redirect' : 'error';
  }

  /**
   * Gets the protocol an entry's response came by.
   * @param entry The history entry.
   * @returns Returns the protocol, or null for a failure or an entry kept without one.
   */
  protected protocol(entry: ApiHistoryEntry): string | null {
    return entry.outcome.kind === 'response' ? (entry.outcome.protocol ?? null) : null;
  }

  /**
   * Gets how long an entry's send took, in milliseconds.
   * @param entry The history entry.
   * @returns Returns the duration in milliseconds.
   */
  protected duration(entry: ApiHistoryEntry): number {
    return entry.outcome.kind === 'response'
      ? Math.round(entry.outcome.timings.totalMs)
      : Math.round(entry.outcome.durationMs);
  }

  /**
   * Says how an entry's assertions and tests came out, as `3/4 passed`.
   * @param entry The history entry.
   * @returns Returns the text, or null when the send checked nothing.
   */
  protected testsText(entry: ApiHistoryEntry): string | null {
    if (entry.tests === undefined) {
      return null;
    }
    const { passed, total } = reportCounts(entry.tests);
    return total === 0
      ? null
      : $localize`:How many of a send's assertions and tests passed, in the history:${passed}:passed:/${total}:total: passed`;
  }

  /**
   * Determines whether everything an entry checked passed.
   * @param entry The history entry.
   * @returns Returns true when it did.
   */
  protected testsPassed(entry: ApiHistoryEntry): boolean {
    if (entry.tests === undefined) {
      return true;
    }
    const { passed, total } = reportCounts(entry.tests);
    return passed === total && entry.tests.errors === undefined;
  }
}
