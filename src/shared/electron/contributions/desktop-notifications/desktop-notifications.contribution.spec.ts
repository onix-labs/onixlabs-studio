import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainEvent } from 'electron';
import { DesktopNotificationChannel } from '@shared/api/desktop-notification-channels';
import type { ContributionContext, ContributionListener } from '../main-contribution';

const state: {
  focused: boolean;
  supported: boolean;
  shown: string[];
  click?: () => void;
  failed?: (event: unknown, error: string) => void;
  failOnShow?: string;
} = {
  focused: false,
  supported: true,
  shown: [],
};

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: (): unknown => (state.focused ? {} : null) },
  Notification: class {
    public static isSupported(): boolean {
      return state.supported;
    }
    private readonly title: string;
    public constructor(options: { title: string }) {
      this.title = options.title;
    }
    public on(event: string, listener: (...args: never[]) => void): void {
      if (event === 'click') {
        state.click = listener;
      } else if (event === 'failed') {
        state.failed = listener as (event: unknown, error: string) => void;
      }
    }
    public show(): void {
      state.shown.push(this.title);
      if (state.failOnShow !== undefined) {
        state.failed?.({}, state.failOnShow);
      }
    }
    public close(): void {
      return undefined;
    }
  },
}));

const { DesktopNotificationsContribution, describeRequest, readRequest } =
  await import('./desktop-notifications.contribution');

/**
 * What a spec's contribution logged, by severity.
 */
interface Logged {
  info: string[];
  warn: string[];
  lines: string[];
}

/**
 * Activates a contribution against a fake context.
 * @returns Returns the Show listener, what was sent to the renderer, the window and the log lines.
 */
function activate(): {
  listener: ContributionListener;
  sent: unknown[][];
  window: { focus: ReturnType<typeof vi.fn> };
  logged: Logged;
} {
  let listener: ContributionListener | undefined;
  const sent: unknown[][] = [];
  const logged: Logged = { info: [], warn: [], lines: [] };
  const window: { isMinimized(): boolean; show: () => void; focus: ReturnType<typeof vi.fn> } = {
    isMinimized: (): boolean => false,
    show: (): void => undefined,
    focus: vi.fn(),
  };
  const context: ContributionContext = {
    on: (channel: string, handler: ContributionListener): void => {
      if ((channel as DesktopNotificationChannel) === DesktopNotificationChannel.Show) {
        listener = handler;
      }
    },
    send: (...args: unknown[]): void => void sent.push(args),
    mainWindow: (): unknown => window,
    log: {
      info: (message: string): number => logged.info.push(message) + logged.lines.push(message),
      warn: (message: string): number => logged.warn.push(message) + logged.lines.push(message),
      error: (): void => undefined,
    },
  } as unknown as ContributionContext;
  new DesktopNotificationsContribution().activate(context);
  logged.info.length = 0;
  logged.lines.length = 0;
  expect(listener).toBeDefined();
  if (listener === undefined) {
    throw new Error('The Show channel was not wired');
  }
  return { listener, sent, window, logged };
}

describe('DesktopNotificationsContribution', () => {
  beforeEach(() => {
    state.focused = false;
    state.supported = true;
    state.shown = [];
    state.click = undefined;
    state.failed = undefined;
    state.failOnShow = undefined;
  });

  it('showsOnlyWhileNoStudioWindowHasFocus_andAClickBringsStudioForward', () => {
    // #927: a user looking at Studio already sees the toast.
    const { listener, sent, window } = activate();

    state.focused = true;
    listener({} as IpcMainEvent, { id: 1, title: 'Build failed' });
    expect(state.shown).toEqual([]);

    state.focused = false;
    listener({} as IpcMainEvent, { id: 2, title: 'Build failed' });
    expect(state.shown).toEqual(['Build failed']);

    state.click?.();
    expect(window.focus).toHaveBeenCalled();
    expect(sent).toEqual([[DesktopNotificationChannel.Clicked, 2]]);
  });

  it('logsASkipWhileAStudioWindowHasFocus_byKindNotText', () => {
    // #927: a skipped notification must be traceable, without its text reaching the log.
    const { listener, logged } = activate();
    state.focused = true;

    listener({} as IpcMainEvent, { id: 4, title: 'Secret title', source: 'build.failed' });

    expect(logged.info).toEqual([
      'Desktop notification 4 (build.failed) skipped: a Studio window has focus',
    ]);
    expect(logged.info.join()).not.toContain('Secret');
  });

  it('logsASkipWhenTheSystemHasNoNotificationCentre', () => {
    const { listener, logged } = activate();
    state.supported = false;

    listener({} as IpcMainEvent, { id: 5, title: 'Done' });

    expect(state.shown).toEqual([]);
    expect(logged.info).toEqual([
      'Desktop notification 5 (untyped) skipped: not supported on this system',
    ]);
  });

  it('logsTheHandOff_andWarnsWhenTheSystemRefusesTheNotification', () => {
    // #927: an unsigned macOS build has every notification refused, which used to leave no trace.
    const { listener, logged } = activate();

    listener({} as IpcMainEvent, {
      id: 6,
      title: 'Agent asks',
      body: 'Private',
      source: 'agent.ask',
    });
    expect(logged.info).toEqual(['Desktop notification 6 (agent.ask) handed to the system']);

    state.failed?.({}, 'Notifications are not allowed for this application');
    expect(logged.warn).toEqual([
      'Desktop notification 6 (agent.ask) refused by the system: Notifications are not allowed for this application',
    ]);
    expect([...logged.info, ...logged.warn].join()).not.toMatch(/Agent asks|Private/);
  });

  it('readRequest_refusesWhatIsNotANotification', () => {
    expect(readRequest({ id: 1, title: '  ' })).toBeNull();
    expect(readRequest('x')).toBeNull();
    expect(readRequest({ id: 1, title: ' Done ', body: ' ' })).toEqual({ id: 1, title: 'Done' });
  });

  it('readRequest_keepsOnlyAnIdentifierLikeSource', () => {
    // The source is logged, so free text in it is dropped.
    expect(readRequest({ id: 1, title: 'Done', source: 'run.finished' })).toEqual({
      id: 1,
      title: 'Done',
      source: 'run.finished',
    });
    expect(readRequest({ id: 1, title: 'Done', source: 'my password is hunter2' })).toEqual({
      id: 1,
      title: 'Done',
    });
    expect(readRequest({ id: 1, title: 'Done', source: 'a'.repeat(65) })).toEqual({
      id: 1,
      title: 'Done',
    });
    expect(readRequest({ id: 1, title: 'Done', source: 7 })).toEqual({ id: 1, title: 'Done' });
  });

  it('readRequest_keepsASourceOfUpTo64Characters', () => {
    expect(readRequest({ id: 1, title: 'x', source: 'a'.repeat(64) })?.source).toBe('a'.repeat(64));
    expect(readRequest({ id: 1, title: 'x', source: 'a'.repeat(65) })?.source).toBeUndefined();
  });

  it('logsTheHandOffBeforeARefusalTheSystemReportsAtOnce', () => {
    const { listener, logged } = activate();
    state.failOnShow = 'Refused';

    listener({} as IpcMainEvent, { id: 7, title: 'Done', source: 'run.finished' });

    expect(logged.lines).toEqual([
      'Desktop notification 7 (run.finished) handed to the system',
      'Desktop notification 7 (run.finished) refused by the system: Refused',
    ]);
  });

  it('capsTheSystemsRefusalMessage_inCaseItQuotesTheNotification', () => {
    const { listener, logged } = activate();
    listener({} as IpcMainEvent, { id: 8, title: 'Done' });

    state.failed?.({}, `${'e'.repeat(200)}quoted toast text`);

    expect(logged.warn).toEqual([
      `Desktop notification 8 (untyped) refused by the system: ${'e'.repeat(200)}`,
    ]);
  });

  it('describeRequest_namesTheNotificationByIdAndKind', () => {
    expect(describeRequest({ id: 3, title: 'Hidden', source: 'build.failed' })).toBe(
      'Desktop notification 3 (build.failed)',
    );
    expect(describeRequest({ id: 3, title: 'Hidden' })).toBe('Desktop notification 3 (untyped)');
  });
});
