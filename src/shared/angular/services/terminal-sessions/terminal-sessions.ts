import {
  computed,
  inject,
  OnDestroy,
  Service,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { AppFocus } from '@shared/angular/services/app-focus/app-focus';
import { RunPresentation } from '@shared/api/studio';
import { TerminalCreateResult, TerminalKind } from '@shared/api/terminal-channels';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import { DocumentVisibility } from '@shared/angular/services/document-visibility/document-visibility';
import { Log } from '@shared/angular/services/log/log';
import { CoreNotificationType } from '@shared/angular/services/notifications/core-notification-types';
import {
  NotificationAction,
  Notifications,
} from '@shared/angular/services/notifications/notifications';
import { PopoutPanels } from '@shared/angular/services/dock-layout/popout-panels';
import { Settings } from '@shared/angular/services/settings/settings';
import { TerminalBridge } from '@shared/angular/services/terminal-bridge/terminal-bridge';
import { closesOnShellExit } from '@shared/angular/services/terminal-close-guard/terminal-close-guard';

/**
 * The identifier the terminal panel is registered under in the dock blueprints, used to reveal the
 * panel that renders these sessions (and by the pop-out coordinator to move it between the dock and
 * its own window).
 */
export const TERMINAL_PANEL_ID: string = 'terminal';

/**
 * The synthetic exit code a pending completion resolves with when its session is disposed without an
 * exit of its own (the tab or folder closed while the command ran, or a relaunch replaced it).
 * Callers awaiting a completion use it to tell "went away" from a real exit.
 */
export const DISPOSED_EXIT_CODE: number = -1;

/**
 * Holds what a shell session is called before its shell has spawned and told it a better name.
 */
export const SHELL_PLACEHOLDER_NAME: string = 'Terminal';

/**
 * One docked terminal session: its globally-unique PTY identifier and its display name.
 */
export interface TerminalSession {
  /**
   * Gets the globally-unique identifier of the terminal's PTY session.
   */
  readonly id: string;

  /**
   * Gets the terminal's display name, shown on its tab.
   */
  readonly name: string;

  /**
   * Gets the session kind: an interactive `shell`, an interactive `run` command, or a read-only
   * `task` command.
   */
  readonly kind: TerminalKind;

  /**
   * Counts the launches under this session's tab. A relaunch bumps it, so the panel re-keys the
   * session's pane — a fresh xterm replaying the fresh PTY's buffer.
   */
  readonly generation: number;

  /**
   * Gets the exit code the session's process ended with, or null while it runs.
   */
  readonly exitCode: number | null;

  /**
   * Gets the folder the session's shell was rooted at when created, or undefined when none was known.
   */
  readonly cwd?: string;

  /**
   * Gets the shell executable the session actually spawned, or undefined until it reports one.
   */
  readonly shell?: string;

  /**
   * Gets whether the user named the session, so neither the shell nor its title renames it again.
   */
  readonly renamed?: boolean;

  /**
   * Gets whether the shell has set the terminal's title, which the session is named after from then
   * on, rather than after the shell.
   */
  readonly titled?: boolean;

  /**
   * Gets whether the session was opened for an agent rather than by the user, so its pane starts
   * without taking the keyboard: the user may be typing somewhere else in the tab, and an agent's
   * terminal must not catch what they type. It takes focus as any other does once the user goes to it.
   */
  readonly quiet?: boolean;
}

/**
 * The options for launching a command-backed terminal session.
 */
export interface TerminalLaunchOptions {
  /**
   * Gets the session to reuse (relaunch-in-place: the previous process is disposed and the tab gets
   * a fresh PTY and buffer), or undefined to open a new session tab. An unknown identifier opens a
   * new session under it, so callers may hold a stable identifier across launches.
   */
  readonly sessionId?: string;

  /**
   * Gets the tab's display name (for example `Build`, or `Run: Api`).
   */
  readonly name: string;

  /**
   * Gets the session kind: `run` (interactive) or `task` (read-only; Ctrl+C interrupts).
   */
  readonly kind: 'run' | 'task';

  /**
   * Gets the command to execute — a shell command line, or an executable when {@link args} is given.
   */
  readonly command: string;

  /**
   * Gets the argument vector for a directly-spawned executable, or undefined to run {@link command}
   * through the platform shell.
   */
  readonly args?: readonly string[];

  /**
   * Gets environment variables layered over the application's environment.
   */
  readonly env?: Readonly<Record<string, string>>;

  /**
   * Gets the working directory, or undefined to use the sessions' root folder.
   */
  readonly cwd?: string;

  /**
   * Gets where the session presents as it launches, or undefined for the default (reveal the
   * terminal panel in the dock). `window` pops the terminal panel out into its own OS window —
   * or focuses the pop-out already showing it — with this session active.
   */
  readonly presentation?: RunPresentation;

  /**
   * Gets whether the launch brings the session forward, or undefined for yes.
   */
  readonly reveal?: boolean;

  /**
   * Gets whether a relaunch keeps the session's earlier output above the new run's.
   */
  readonly keepOutput?: boolean;

  /**
   * Gets whether whoever launches the command reports how it ended itself — the build runner, the
   * Test Explorer, a package change, a debug session — so the session raises no notification of its
   * own when it exits (#1496). Undefined (or false) for a command nothing else reports on.
   */
  readonly reportsItsOwnOutcome?: boolean;
}

/**
 * A launched command-backed session: its session model and a promise resolving with the process exit
 * code — the completion signal build/run flows await (PTY exit is the completion; no sentinels).
 */
export interface TerminalLaunch {
  /**
   * Gets the launched session.
   */
  readonly session: TerminalSession;

  /**
   * Gets a promise resolving with the exit code once the process ends (immediately, when the launch
   * failed outright). Resolves with -1 when the session is disposed mid-run (its tab closed).
   */
  readonly exited: Promise<number>;

  /**
   * Gets the spawned process id, or null when the launch failed (or ran outside Electron). A debug
   * flow reports this to the adapter so it can attach to the debuggee.
   */
  readonly processId: number | null;
}

/**
 * Owns the terminal sessions of one workspace (or repository) tab, so they outlive the dock's
 * terminal panel: tool stacks destroy an inactive panel when another activates, so a session list
 * scoped to the panel would tear every PTY down on a tool-tab switch. Provided at the view level
 * instead — alongside the view's other tab-scoped state — the sessions (and their main-process PTYs,
 * which retain scrollback for replay) survive until the tab closes; the panel is just a view over
 * this service, re-attaching a pane per session whenever it re-mounts.
 *
 * The service owns session lifecycle: closing a session (or the whole tab, or switching the tab to a
 * different folder) disposes its PTY and retained scrollback in the main process. Programmatic flows
 * activate a session through {@link activateAndReveal}, which also surfaces the terminal panel in the
 * view's dock (peeking its stack when collapsed).
 *
 * Known edge: closing the terminal *panel* from its title bar removes it from the layout without
 * closing the sessions — they stay alive (idle at a prompt) and re-attachable, and are disposed with
 * the tab. Floating the panel must not kill sessions either, so absence from the layout tree is
 * deliberately not treated as closure.
 */
@Service()
export class TerminalSessions implements OnDestroy {
  /**
   * Holds the terminal bridge sessions are disposed through when they close.
   */
  private readonly bridge: TerminalBridge = inject(TerminalBridge);

  /**
   * Holds the dock reveal helper used to surface the terminal panel when a session is activated
   * programmatically.
   */
  private readonly dockReveal: DockReveal = inject(DockReveal);

  /**
   * Holds the pop-out seam, so a launch whose configuration asks for a window can pop the terminal
   * panel out instead of revealing the dock.
   */
  private readonly popouts: PopoutPanels = inject(PopoutPanels);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds whether one of Studio's windows has focus (#1587).
   */
  private readonly appFocus: AppFocus = inject(AppFocus);

  /**
   * Holds the settings, read for whether a shell's exit closes its terminal.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the notification store, which a run or task told its exit while the user was elsewhere.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds whether Studio's window is on screen, part of whether a session is in view.
   */
  private readonly visibility: DocumentVisibility = inject(DocumentVisibility);

  /**
   * Holds the sessions whose launcher reports how they ended itself (#1496).
   */
  private readonly selfReporting: Set<string> = new Set<string>();

  /**
   * Holds the sessions the user stopped: an ending they caused is not news to them.
   */
  private readonly stopped: Set<string> = new Set<string>();

  /**
   * Holds the sessions in tab order.
   */
  private readonly items: WritableSignal<readonly TerminalSession[]> = signal<
    readonly TerminalSession[]
  >([]);

  /**
   * Holds the active session's identifier, or null when there are no sessions.
   */
  private readonly active: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the folder the sessions are rooted at, or null before one is known.
   */
  private root: string | null = null;

  /**
   * Holds the pending completion resolvers of launched sessions, keyed by session identifier, each
   * resolved with the exit code when the session's process ends.
   */
  private readonly waiters: Map<string, (exitCode: number) => void> = new Map<
    string,
    (exitCode: number) => void
  >();

  /**
   * Holds the disposer for the exit-event subscription.
   */
  private readonly unsubscribeExit: () => void;

  /**
   * Initializes a new instance of the {@link TerminalSessions} class, tracking process exits so each
   * session's model records its exit code (even while no pane is attached) and pending completions
   * resolve.
   */
  public constructor() {
    this.unsubscribeExit = this.bridge.onExit(
      (id: string, exitCode: number, signal: number | null): void => {
        const known: boolean = this.items().some(
          (session: TerminalSession): boolean => session.id === id,
        );
        if (!known) {
          return;
        }
        // A signal-terminated process often reports exit code 0; record the shell convention
        // (128 + signal) instead, so a stopped run never reads as a success to awaiting callers.
        const effective: number = signal !== null ? 128 + signal : exitCode;
        this.log.info('TerminalSessions', 'Session process exited', id, effective);
        this.items.update((sessions: readonly TerminalSession[]): readonly TerminalSession[] =>
          sessions.map((session: TerminalSession): TerminalSession =>
            session.id === id ? { ...session, exitCode: effective } : session,
          ),
        );
        this.resolveWaiter(id, effective);
        this.announceExit(id, effective);
        // A shell that exited closes its terminal when When the Shell Exits says so; a run or task
        // stays, its banner saying how it ended.
        const shell: boolean =
          this.items().find((session: TerminalSession): boolean => session.id === id)?.kind ===
          'shell';
        if (
          shell &&
          closesOnShellExit(this.settings.get('terminal.onShellExit'), exitCode, signal)
        ) {
          this.close(id);
        }
      },
    );
  }

  /**
   * Gets the sessions in tab order.
   */
  public readonly sessions: Signal<readonly TerminalSession[]> = this.items.asReadonly();

  /**
   * Gets the active session's identifier, or null when there are none.
   */
  public readonly activeId: Signal<string | null> = this.active.asReadonly();

  /**
   * Gets whether these sessions are rooted at a folder — that is, they belong to a real terminal-
   * hosting view (a workspace or repository tab) whose dock can surface a launched session. The
   * app-wide instance a non-hosting surface resolves is unrooted, so callers can offer terminal
   * actions (a bubble's Run) only where the terminal can actually be shown.
   * @returns Returns true when a root folder is set.
   */
  public isRooted(): boolean {
    return this.root !== null;
  }

  /**
   * Sets the folder the sessions are rooted at. Announced by the owning view (not the panel — a
   * session can be launched before the panel ever mounts, and the panel's first mount must not
   * disturb it). Moving to a different folder (or to none, when the folder closes) disposes the
   * existing sessions — they are rooted in the old folder; re-announcing the same root is a no-op.
   * The first root deliberately opens nothing: the panel asks for its shell via
   * {@link ensureShell} when it shows, and launched sessions carry their own working directories.
   * @param root The absolute folder path, or null when no folder is open.
   */
  public setRoot(root: string | null): void {
    if (root === this.root) {
      return;
    }
    const hadRoot: boolean = this.root !== null;
    this.root = root;
    this.log.debug('TerminalSessions', 'Root folder changed', root);
    if (hadRoot) {
      this.reset();
    }
  }

  /**
   * Opens a shell session when none exists, so the terminal panel always shows with a usable shell —
   * without disturbing command-backed sessions that may already be running. Called by the panel as it
   * mounts; a no-op before a folder is known (a shell spawned earlier would have the wrong working
   * directory).
   */
  public ensureShell(): void {
    if (this.root === null) {
      return;
    }
    const hasShell: boolean = this.items().some(
      (session: TerminalSession): boolean => session.kind === 'shell',
    );
    if (!hasShell) {
      // Keep the current session in front: the panel may be mounting precisely because a launched
      // session revealed it, and the fresh shell must not steal that activation.
      const active: string | null = this.active();
      this.create();
      if (active !== null) {
        this.active.set(active);
      }
    }
  }

  /**
   * Creates a new interactive shell session rooted at the current folder and makes it active.
   * @param options Whether the session is opened for an agent, and so starts without taking the
   * keyboard (see {@link TerminalSession.quiet}).
   * @returns Returns the created session.
   */
  public create(options?: { readonly quiet?: boolean }): TerminalSession {
    const session: TerminalSession = {
      id: `term-${crypto.randomUUID()}`,
      // Named as a terminal tab is: after its shell once it spawns, then after the title it sets.
      name: SHELL_PLACEHOLDER_NAME,
      kind: 'shell',
      generation: 0,
      exitCode: null,
      cwd: this.root ?? undefined,
      ...(options?.quiet === true ? { quiet: true } : {}),
    };
    this.items.update((sessions: readonly TerminalSession[]): readonly TerminalSession[] => [
      ...sessions,
      session,
    ]);
    this.active.set(session.id);
    this.log.info('TerminalSessions', 'Created shell session', session.id, session.name);
    return session;
  }

  /**
   * Launches a command in a command-backed session and reveals it: a `run` session is interactive
   * (the program reads the user's keystrokes); a `task` session is read-only except Ctrl+C. Reusing
   * a session identifier relaunches in place — the previous process is disposed (killing it when
   * still running) and the tab starts a fresh PTY with a fresh buffer. The PTY is spawned by this
   * service, not by the panel's pane, so a launch works even while the terminal panel is hidden;
   * attached panes re-key on the session's generation and replay the new buffer.
   * @param options The launch options.
   * @returns Returns the launched session and its completion promise.
   */
  public async launch(options: TerminalLaunchOptions): Promise<TerminalLaunch> {
    const existing: TerminalSession | undefined =
      options.sessionId === undefined
        ? undefined
        : this.items().find(
            (session: TerminalSession): boolean => session.id === options.sessionId,
          );
    const id: string = options.sessionId ?? `term-${crypto.randomUUID()}`;
    const cwd: string | undefined = options.cwd ?? this.root ?? undefined;

    this.log.info('TerminalSessions', `Launching ${options.kind} session`, id, options.name, cwd);
    let earlierOutput: string | undefined;
    if (existing !== undefined) {
      if (options.keepOutput === true) {
        earlierOutput = (await this.bridge.replay(id)).data;
      }
      // Relaunch-in-place: silence any pending completion, then dispose the previous PTY (and its
      // scrollback) so the reused identifier spawns fresh. Disposal never emits an exit event, so
      // the old process's end cannot masquerade as the new run's.
      this.resolveWaiter(id, DISPOSED_EXIT_CODE);
      await this.bridge.dispose(id);
      this.items.update((sessions: readonly TerminalSession[]): readonly TerminalSession[] =>
        sessions.map((session: TerminalSession): TerminalSession =>
          session.id === id
            ? {
                ...session,
                name: options.name,
                kind: options.kind,
                generation: session.generation + 1,
                exitCode: null,
                cwd,
                shell: undefined,
              }
            : session,
        ),
      );
    } else {
      const session: TerminalSession = {
        id,
        name: options.name,
        kind: options.kind,
        generation: 0,
        exitCode: null,
        cwd,
      };
      this.items.update((sessions: readonly TerminalSession[]): readonly TerminalSession[] => [
        ...sessions,
        session,
      ]);
    }

    this.stopped.delete(id);
    if (options.reportsItsOwnOutcome === true) {
      this.selfReporting.add(id);
    } else {
      this.selfReporting.delete(id);
    }

    // Register the completion before spawning, so an instantly-exiting command cannot slip its exit
    // event past the waiter.
    const exited: Promise<number> = new Promise<number>((resolve: (code: number) => void): void => {
      this.waiters.set(id, resolve);
    });

    const result: TerminalCreateResult = await this.bridge.create({
      id,
      kind: options.kind,
      command: options.command,
      args: options.args,
      env: options.env,
      cwd,
      ...(earlierOutput === undefined ? {} : { earlierOutput }),
    });
    const processId: number | null = result.success ? (result.pid ?? null) : null;
    if (!result.success) {
      this.log.warn('TerminalSessions', 'Session launch failed', id, result.error);
      // The main process streamed the failure into the session's scrollback and emitted an exit for
      // it where possible; outside Electron (or on malformed options) resolve the completion here.
      this.items.update((sessions: readonly TerminalSession[]): readonly TerminalSession[] =>
        sessions.map((session: TerminalSession): TerminalSession =>
          session.id === id && session.exitCode === null ? { ...session, exitCode: 1 } : session,
        ),
      );
      this.resolveWaiter(id, 1);
    }

    if (options.presentation === 'window' && this.popouts.canPopOut()) {
      // The configuration asked for its terminal in a window: pop the panel out (or focus the
      // pop-out already showing it) with this session active, instead of revealing the dock.
      this.active.set(id);
      this.popouts.popOut(TERMINAL_PANEL_ID);
    } else if (options.reveal !== false) {
      this.activateAndReveal(id);
    }
    const session: TerminalSession = this.items().find(
      (candidate: TerminalSession): boolean => candidate.id === id,
    ) ?? { id, name: options.name, kind: options.kind, generation: 0, exitCode: null, cwd };
    return { session, exited, processId };
  }

  /**
   * Waits for a session's process to end.
   * @param id The session identifier.
   * @returns Returns a promise resolving with the exit code — immediately, when it already exited.
   */
  public waitForExit(id: string): Promise<number> {
    const session: TerminalSession | undefined = this.items().find(
      (candidate: TerminalSession): boolean => candidate.id === id,
    );
    if (session?.exitCode != null) {
      return Promise.resolve(session.exitCode);
    }
    const pending: ((exitCode: number) => void) | undefined = this.waiters.get(id);
    if (pending !== undefined) {
      // Chain onto the existing waiter so both callers resolve.
      return new Promise<number>((resolve: (code: number) => void): void => {
        this.waiters.set(id, (exitCode: number): void => {
          pending(exitCode);
          resolve(exitCode);
        });
      });
    }
    return new Promise<number>((resolve: (code: number) => void): void => {
      this.waiters.set(id, resolve);
    });
  }

  /**
   * Terminates a session's process tree (SIGTERM escalating to SIGKILL) while keeping its tab,
   * scrollback, and exit banner — the Stop action for command-backed sessions.
   * @param id The session identifier.
   */
  public terminate(id: string): void {
    this.log.info('TerminalSessions', 'Terminating session process', id);
    this.stopped.add(id);
    void this.bridge.terminate(id, this.settings.get('workspaces.stopGracePeriod') * 1000);
  }

  /**
   * Tells the user a run or task terminal's command ended while they were elsewhere (#1496): not a
   * shell, whose every command would need reporting; not one whose launcher reports how it ended;
   * not one the user stopped; and not the session they are looking at.
   * @param id The session identifier.
   * @param exitCode The exit code, with a signal read as 128 plus the signal.
   */
  private announceExit(id: string, exitCode: number): void {
    const session: TerminalSession | undefined = this.items().find(
      (candidate: TerminalSession): boolean => candidate.id === id,
    );
    const stopped: boolean = this.stopped.delete(id);
    if (
      session === undefined ||
      session.kind === 'shell' ||
      this.selfReporting.has(id) ||
      stopped ||
      this.inView(id)
    ) {
      return;
    }
    const show: NotificationAction = {
      label: 'Show Terminal',
      run: (): void => this.activateAndReveal(id),
    };
    this.notifications.notify(
      exitCode === 0
        ? {
            severity: 'success',
            title: `${session.name} finished`,
            actions: [show],
            key: `terminal:${id}`,
            type: CoreNotificationType.TerminalFinished,
            reveal: show.run,
          }
        : {
            severity: 'error',
            title: `${session.name} exited (code ${exitCode})`,
            actions: [show],
            key: `terminal:${id}`,
            type: CoreNotificationType.TerminalFailed,
            desktop: true,
            reveal: show.run,
          },
    );
  }

  /**
   * Determines whether a session is the one the user is looking at: the active session, in a window
   * that is on screen and focused.
   * @param id The session identifier.
   * @returns Returns true when it is.
   */
  private inView(id: string): boolean {
    return this.active() === id && this.visibility.visible() && this.appFocus.hasFocus();
  }

  /**
   * Resolves and removes a session's pending completion, when one is registered.
   * @param id The session identifier.
   * @param exitCode The exit code to resolve with.
   */
  private resolveWaiter(id: string, exitCode: number): void {
    const waiter: ((exitCode: number) => void) | undefined = this.waiters.get(id);
    if (waiter !== undefined) {
      this.waiters.delete(id);
      waiter(exitCode);
    }
  }

  /**
   * Closes a session, disposing its PTY (and retained scrollback) and activating an adjacent session
   * when the closed one was active.
   * @param id The session identifier.
   */
  public close(id: string): void {
    const sessions: readonly TerminalSession[] = this.items();
    const index: number = sessions.findIndex(
      (session: TerminalSession): boolean => session.id === id,
    );
    if (index === -1) {
      return;
    }
    this.log.info('TerminalSessions', 'Closing session', id);
    this.selfReporting.delete(id);
    this.stopped.delete(id);
    this.resolveWaiter(id, DISPOSED_EXIT_CODE);
    void this.bridge.dispose(id);
    const remaining: readonly TerminalSession[] = sessions.filter(
      (session: TerminalSession): boolean => session.id !== id,
    );
    this.items.set(remaining);
    if (this.active() === id) {
      // Prefer the session that took the closed one's place, then the new last one, then none.
      const next: TerminalSession | undefined = remaining[index] ?? remaining[remaining.length - 1];
      this.active.set(next?.id ?? null);
    }
  }

  /**
   * Renames a session, ignoring a blank name.
   * @param id The session identifier.
   * @param name The new display name.
   */
  public rename(id: string, name: string): void {
    const trimmed: string = name.trim();
    if (trimmed.length === 0) {
      return;
    }
    this.items.update((sessions: readonly TerminalSession[]): readonly TerminalSession[] =>
      sessions.map((session: TerminalSession): TerminalSession =>
        session.id === id ? { ...session, name: trimmed, renamed: true } : session,
      ),
    );
  }

  /**
   * Names a shell session after the title its shell set (the prompt's `user@host:~/path`), unless the
   * user named it. A blank title is ignored, and a run or task keeps the name it was launched with.
   * @param id The session identifier.
   * @param title The title the shell set.
   */
  public setTitle(id: string, title: string): void {
    const trimmed: string = title.trim();
    if (trimmed.length === 0) {
      return;
    }
    this.items.update((sessions: readonly TerminalSession[]): readonly TerminalSession[] =>
      sessions.map((session: TerminalSession): TerminalSession =>
        session.id === id && session.kind === 'shell' && session.renamed !== true
          ? { ...session, name: trimmed, titled: true }
          : session,
      ),
    );
  }

  /**
   * Makes a session active, bringing its terminal to the front of the panel.
   * @param id The session identifier.
   */
  public activate(id: string): void {
    this.active.set(id);
  }

  /**
   * Makes a session active and reveals the terminal panel in the view's dock — activating its stack,
   * or peeking it when collapsed — so a programmatic activation (a run starting, an agent driving a
   * terminal) surfaces the terminal even while the panel is hidden.
   * @param id The session identifier; an unknown identifier is ignored.
   */
  public activateAndReveal(id: string): void {
    const known: boolean = this.items().some(
      (session: TerminalSession): boolean => session.id === id,
    );
    if (!known) {
      return;
    }
    this.active.set(id);
    this.dockReveal.reveal(TERMINAL_PANEL_ID);
  }

  /**
   * Marks a quiet session as started: its pane has come up without taking the keyboard, which is all
   * the quiet was for. A pane mounted for it later — the panel re-created when the user goes back to
   * it — takes focus as any other does.
   * @param id The session identifier.
   */
  public settleQuiet(id: string): void {
    this.items.update((sessions: readonly TerminalSession[]): readonly TerminalSession[] =>
      sessions.map((session: TerminalSession): TerminalSession => {
        if (session.id !== id || session.quiet !== true) {
          return session;
        }
        const settled: { -readonly [K in keyof TerminalSession]: TerminalSession[K] } = {
          ...session,
        };
        delete settled.quiet;
        return settled;
      }),
    );
  }

  /**
   * Records the shell a session's terminal actually spawned, so the status strip can show it, and
   * names a shell session after it until the shell sets a title or the user names it.
   * @param id The session identifier.
   * @param shell The spawned shell executable.
   */
  public setShell(id: string, shell: string): void {
    this.log.debug('TerminalSessions', 'Session shell resolved', id, shell);
    const base: string = shell.split(/[\\/]/).pop() ?? '';
    const name: string = base.length > 0 ? base : shell;
    this.items.update((sessions: readonly TerminalSession[]): readonly TerminalSession[] =>
      sessions.map((session: TerminalSession): TerminalSession => {
        if (session.id !== id) {
          return session;
        }
        const named: boolean =
          session.kind !== 'shell' || session.renamed === true || session.titled === true;
        return named ? { ...session, shell } : { ...session, shell, name };
      }),
    );
  }

  /**
   * Gets the active session, or null when there are none.
   */
  public readonly activeSession: Signal<TerminalSession | null> = computed(
    (): TerminalSession | null =>
      this.items().find((session: TerminalSession): boolean => session.id === this.active()) ??
      null,
  );

  /**
   * Disposes every session when the owning tab closes, and stops tracking exits.
   */
  public ngOnDestroy(): void {
    this.reset();
    this.unsubscribeExit();
  }

  /**
   * Disposes every session's PTY and clears the list, restarting the default naming. Pending
   * completions resolve with the disposed code so no caller is left awaiting a run that is gone.
   */
  private reset(): void {
    for (const session of this.items()) {
      this.resolveWaiter(session.id, DISPOSED_EXIT_CODE);
      void this.bridge.dispose(session.id);
    }
    this.items.set([]);
    this.active.set(null);
  }
}
