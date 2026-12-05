import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  Signal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Icon } from '@shared/angular/icons/icon';
import { grpcStatusName } from '@shared/api/api-grpc-types';
import {
  ApiGrpcCalls,
  GrpcCallState,
  GrpcLogEntry,
  MAX_GRPC_ENTRIES,
} from '../../../api-grpc/api-grpc-calls';

/**
 * A gRPC request's response pane: how its call stands — starting, running, or the status it ended
 * with — and the log of the call both ways, newest last, with the server's metadata as notes. Like a
 * WebSocket's log, it keeps the latest entries.
 */
@Component({
  selector: 'app-api-grpc-log',
  imports: [AppIcon, Button, DatePipe],
  templateUrl: './api-grpc-log.html',
  styleUrl: '../api-event-log/api-event-log.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiGrpcLog {
  /**
   * Gets the request whose call this is.
   */
  public readonly requestId: InputSignal<string> = input.required<string>();

  /**
   * Holds the tab's gRPC calls.
   */
  private readonly calls: ApiGrpcCalls = inject(ApiGrpcCalls);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the texts of the log, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'starting'
      | 'open'
      | 'clear'
      | 'empty'
      | 'log'
      | 'sent'
      | 'received'
      | 'unverified'
      | 'unverifiedTitle'
      | 'cut'
      | 'failed',
      string
    >
  > = {
    starting: $localize`:Shown while a gRPC call is being prepared and started:Starting…`,
    open: $localize`:Shown while a gRPC call is running:Running`,
    clear: $localize`:Button that clears a gRPC call's log:Clear`,
    empty: $localize`:Shown when a gRPC call's log is empty:No messages yet.`,
    log: $localize`:Accessible name of a gRPC call's message log:Messages`,
    sent: $localize`:Marks a gRPC message the user sent:Sent`,
    received: $localize`:Marks a gRPC message the server sent:Received`,
    unverified: $localize`:Mark on a response whose server certificate was not checked:certificate not verified`,
    unverifiedTitle: $localize`:Tooltip on the mark of a gRPC call whose server certificate was not checked:The server's certificate wasn't checked, by this request's Settings tab or by Accept Self-Signed Certificates in Settings.`,
    cut: $localize`:Marks an event or WebSocket message whose text was cut because it is long; the full size is shown beside it:only the first 64 KB shown`,
    failed: $localize`:Shown when a gRPC call could not be made:Not called`,
  };

  /**
   * Gets the request's call.
   */
  protected readonly state: Signal<GrpcCallState | undefined> = computed(
    (): GrpcCallState | undefined => this.calls.stateOf(this.requestId()),
  );

  /**
   * Gets how the call stands, in words.
   */
  protected readonly status: Signal<string> = computed((): string => {
    const state: GrpcCallState | undefined = this.state();
    if (state?.status === 'starting') {
      return this.text.starting;
    }
    if (state?.status === 'open' || state === undefined) {
      return this.text.open;
    }
    return state.outcome?.kind === 'status' ? grpcStatusName(state.outcome.code) : this.text.failed;
  });

  /**
   * Gets the tone the status is shown in: good for OK, bad for any other ending.
   */
  protected readonly tone: Signal<string> = computed((): string => {
    const state: GrpcCallState | undefined = this.state();
    if (state?.status !== 'ended') {
      return '';
    }
    return state.outcome?.kind === 'status' && state.outcome.code === 0 ? 'ok' : 'error';
  });

  /**
   * Gets how many entries there have been, saying so when the oldest were dropped.
   */
  protected readonly countText: Signal<string> = computed((): string => {
    const state: GrpcCallState | undefined = this.state();
    const count: number = state?.count ?? 0;
    const max: number = MAX_GRPC_ENTRIES;
    return count > (state?.log.length ?? 0)
      ? $localize`:How many entries a gRPC call's log has had, when older ones were dropped; the placeholders are the count and how many are kept:${count}:count: entries, latest ${max}:max: kept`
      : $localize`:How many entries a gRPC call's log has; the placeholder is the count:${count}:count: entries`;
  });

  /**
   * Gets whether the call's server went unverified.
   */
  protected readonly unverified: Signal<boolean> = computed((): boolean => {
    const outcome: GrpcCallState['outcome'] = this.state()?.outcome;
    return outcome?.kind === 'status' && outcome.unverified;
  });

  /**
   * Clears the log.
   */
  protected clear(): void {
    this.calls.clear(this.requestId());
  }

  /**
   * Says which way a message went.
   * @param entry The entry.
   * @returns Returns the words.
   */
  protected directionText(entry: GrpcLogEntry): string {
    return entry.direction === 'sent' ? this.text.sent : this.text.received;
  }
}
