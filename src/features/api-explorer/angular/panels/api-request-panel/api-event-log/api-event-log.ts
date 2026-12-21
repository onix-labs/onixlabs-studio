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
import {
  ApiEventStreams,
  EventStreamState,
  MAX_STREAM_EVENTS,
} from '../../../api-connections/api-event-streams';

/**
 * The response half of a server-sent event request: how the stream stands, then its events as they
 * arrive — when each came, its type, its id, its data and any reconnection time it set. The stream
 * isn't reconnected when it ends, and the summary says so.
 */
@Component({
  selector: 'app-api-event-log',
  imports: [AppIcon, Button, DatePipe],
  templateUrl: './api-event-log.html',
  styleUrl: './api-event-log.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiEventLog {
  /**
   * Gets the id of the request whose stream is shown.
   */
  public readonly requestId: InputSignal<string> = input.required<string>();

  /**
   * Holds the tab's event streams.
   */
  private readonly streams: ApiEventStreams = inject(ApiEventStreams);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the texts of the log, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'connecting'
      | 'streaming'
      | 'ended'
      | 'stopped'
      | 'clear'
      | 'notEventStream'
      | 'noEvents'
      | 'noReconnect'
      | 'events'
      | 'truncated'
      | 'cut',
      string
    >
  > = {
    connecting: $localize`:Shown while an event stream is connecting:Connecting…`,
    streaming: $localize`:Shown while an event stream is running:Streaming`,
    ended: $localize`:Shown when the server ended an event stream:Ended by the server`,
    stopped: $localize`:Shown when the user stopped an event stream:Stopped`,
    clear: $localize`:Button that clears an event stream's log:Clear`,
    notEventStream: $localize`:Shown when a server answered an event-stream request with something else:The server didn't answer with an event stream; its answer is below.`,
    noEvents: $localize`:Shown before an event stream's first event:No events yet.`,
    noReconnect: $localize`:Tooltip explaining an ended event stream is not reconnected:Studio doesn't reconnect a stream that ends: start it again to read on.`,
    events: $localize`:Accessible name of an event stream's list of events:Events`,
    truncated: $localize`:Shown when an event stream stopped at the Maximum Response Size:Stopped at the size limit`,
    cut: $localize`:Marks an event or WebSocket message whose text was cut because it is long; the full size is shown beside it:only the first 64 KB shown`,
  };

  /**
   * Gets the stream.
   */
  protected readonly state: Signal<EventStreamState | undefined> = computed(
    (): EventStreamState | undefined => this.streams.stateOf(this.requestId()),
  );

  /**
   * Gets a line saying how the stream stands.
   */
  protected readonly status: Signal<string> = computed((): string => {
    const state: EventStreamState | undefined = this.state();
    if (state === undefined) {
      return '';
    }
    if (state.running) {
      return state.head === undefined ? this.text.connecting : this.text.streaming;
    }
    const outcome: EventStreamState['outcome'] = state.outcome;
    if (outcome === undefined || (outcome.kind === 'failure' && outcome.cancelled)) {
      return this.text.stopped;
    }
    if (outcome.kind === 'failure') {
      return outcome.message;
    }
    return outcome.truncated === true ? this.text.truncated : this.text.ended;
  });

  /**
   * Gets how many events came, and how many of them the log still holds when it is over its limit.
   */
  protected readonly countText: Signal<string> = computed((): string => {
    const state: EventStreamState | undefined = this.state();
    const count: number = state?.count ?? 0;
    return count > MAX_STREAM_EVENTS
      ? $localize`:Count of an event stream's events when only the latest are kept; the placeholders are the total and how many are shown:${count}:count: events, the latest ${MAX_STREAM_EVENTS}:kept: shown`
      : $localize`:Count of an event stream's events; the placeholder is the number:${count}:count: events`;
  });

  /**
   * Gets the body of an answer that wasn't an event stream, or null.
   */
  protected readonly otherBody: Signal<string | null> = computed((): string | null => {
    const state: EventStreamState | undefined = this.state();
    return state?.head?.streaming === false && state.outcome?.kind === 'response'
      ? state.outcome.body
      : null;
  });

  /**
   * Clears the log.
   */
  protected clear(): void {
    this.streams.clear(this.requestId());
  }
}
