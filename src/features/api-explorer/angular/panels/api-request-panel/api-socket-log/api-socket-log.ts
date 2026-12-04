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
  ApiSockets,
  MAX_SOCKET_ENTRIES,
  SocketLogEntry,
  SocketState,
} from '../../../api-connections/api-sockets';

/**
 * The response half of a WebSocket request: how the socket stands, then its log both ways — each
 * message sent and received with when it went, binary ones as base64, and notes on the connection
 * opening and closing.
 */
@Component({
  selector: 'app-api-socket-log',
  imports: [AppIcon, Button, DatePipe],
  templateUrl: './api-socket-log.html',
  styleUrl: '../api-event-log/api-event-log.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiSocketLog {
  /**
   * Gets the id of the request whose socket is shown.
   */
  public readonly requestId: InputSignal<string> = input.required<string>();

  /**
   * Holds the tab's WebSockets.
   */
  private readonly sockets: ApiSockets = inject(ApiSockets);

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
      | 'open'
      | 'closed'
      | 'clear'
      | 'empty'
      | 'log'
      | 'sent'
      | 'received'
      | 'binary'
      | 'unverified'
      | 'unverifiedTitle'
      | 'cut',
      string
    >
  > = {
    connecting: $localize`:Shown while a WebSocket is connecting:Connecting…`,
    open: $localize`:Shown while a WebSocket is open:Connected`,
    closed: $localize`:Shown when a WebSocket is closed:Disconnected`,
    clear: $localize`:Button that clears a WebSocket's log:Clear`,
    empty: $localize`:Shown when a WebSocket's log is empty:No messages yet.`,
    log: $localize`:Accessible name of a WebSocket's message log:Messages`,
    sent: $localize`:Marks a WebSocket message the user sent:Sent`,
    received: $localize`:Marks a WebSocket message the server sent:Received`,
    binary: $localize`:Marks a binary WebSocket message, shown as base64:binary, base64`,
    cut: $localize`:Marks an event or WebSocket message whose text was cut because it is long; the full size is shown beside it:only the first 64 KB shown`,
    unverified: $localize`:Mark on a response whose server certificate was not checked:certificate not verified`,
    unverifiedTitle: $localize`:Tooltip on the mark of a WebSocket whose server certificate was not checked:The server's certificate wasn't checked, by this request's Settings tab or by Accept Self-Signed Certificates in Settings.`,
  };

  /**
   * Gets the socket.
   */
  protected readonly state: Signal<SocketState | undefined> = computed(
    (): SocketState | undefined => this.sockets.stateOf(this.requestId()),
  );

  /**
   * Gets a line saying how the socket stands.
   */
  protected readonly status: Signal<string> = computed((): string => {
    switch (this.state()?.status) {
      case 'connecting':
        return this.text.connecting;
      case 'open':
        return this.text.open;
      default:
        return this.text.closed;
    }
  });

  /**
   * Gets how many entries there have been, and how many the log still holds when it is over its limit.
   */
  protected readonly countText: Signal<string> = computed((): string => {
    const count: number = this.state()?.count ?? 0;
    return count > MAX_SOCKET_ENTRIES
      ? $localize`:Count of a WebSocket log's entries when only the latest are kept; the placeholders are the total and how many are shown:${count}:count: entries, the latest ${MAX_SOCKET_ENTRIES}:kept: shown`
      : $localize`:Count of a WebSocket log's entries; the placeholder is the number:${count}:count: entries`;
  });

  /**
   * Labels an entry's direction.
   * @param entry The entry.
   * @returns Returns the label, or an empty string for a note.
   */
  protected directionText(entry: SocketLogEntry): string {
    return entry.direction === 'sent'
      ? this.text.sent
      : entry.direction === 'received'
        ? this.text.received
        : '';
  }

  /**
   * Clears the log.
   */
  protected clear(): void {
    this.sockets.clear(this.requestId());
  }
}
