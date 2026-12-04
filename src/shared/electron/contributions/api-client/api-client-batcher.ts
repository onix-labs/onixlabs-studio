/**
 * How long updates are gathered before they go to the window, in milliseconds.
 */
export const BATCH_DELAY_MS: number = 50;

/**
 * Gathers a stream's or a socket's updates and sends them on together, at most one send per
 * {@link BATCH_DELAY_MS}: a server sending thousands of small messages a second would otherwise be
 * thousands of IPC messages, and as many re-renders of the window's log.
 */
export class UpdateBatcher<T> {
  /**
   * Holds the updates waiting to go.
   */
  private waiting: T[] = [];

  /**
   * Holds the timer that sends them, or undefined when none is due.
   */
  private timer: ReturnType<typeof setTimeout> | undefined = undefined;

  /**
   * Initializes a new instance of the {@link UpdateBatcher} class.
   * @param send Sends a batch, oldest first.
   * @param delayMs How long updates are gathered.
   */
  public constructor(
    private readonly send: (updates: T[]) => void,
    private readonly delayMs: number = BATCH_DELAY_MS,
  ) {}

  /**
   * Adds an update to the next batch.
   * @param update The update.
   */
  public push(update: T): void {
    this.waiting.push(update);
    this.timer ??= setTimeout((): void => {
      this.flush();
    }, this.delayMs);
  }

  /**
   * Sends what is waiting now, if anything is.
   */
  public flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.waiting.length === 0) {
      return;
    }
    const updates: T[] = this.waiting;
    this.waiting = [];
    this.send(updates);
  }
}
