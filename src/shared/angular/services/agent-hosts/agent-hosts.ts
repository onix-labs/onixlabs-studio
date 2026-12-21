import { Board } from '@shared/angular/services/agent-board/agent-board';
import {
  computed,
  inject,
  InjectionToken,
  Service,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import type { AgentSurface } from '@shared/api/ai-types';
import type { RunConfiguration } from '@shared/api/studio';
import { Log } from '@shared/angular/services/log/log';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import type { Agent } from '@shared/angular/services/agent/agent';
import type { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';

/**
 * A host's ability to single-press Run its workspace's default configuration, carried by a
 * workspace-backed host so a surface such as Mission Control can offer a Run button without knowing
 * anything about run configurations. Absent on a host with no workspace behind it (a file, terminal,
 * or repository agent), which is what tells such a surface not to show the button at all.
 */
export interface HostRunLauncher {
  /**
   * Gets the workspace's default run configuration, or null when none is designated — read reactively
   * so a Run button appears and disappears as the default is set or cleared.
   */
  readonly defaultConfiguration: Signal<RunConfiguration | null>;

  /**
   * Gets whether the default configuration is launching: requested but its process not yet started.
   * A Run button shows a spinner and disables itself for this window (which may be brief, or long for
   * a slow toolchain), so a press gives immediate feedback rather than looking inert.
   */
  readonly starting: Signal<boolean>;

  /**
   * Gets whether the default configuration is running: its process has started and not yet exited. A
   * Run button becomes a Stop button while this holds.
   */
  readonly running: Signal<boolean>;

  /**
   * Runs the workspace's default configuration in its own workspace (not the active one), a no-op when
   * there is no default to run.
   */
  run(): void;

  /**
   * Stops the default configuration's in-flight run (or, for a compound default, each of its members),
   * a no-op when it is not running.
   */
  stop(): void;
}

/**
 * A live agent conversation host, registered app-wide so surfaces such as Mission Control can mirror
 * it. It carries the host's live {@link Agent} session and {@link AgentConversation} — the actual
 * instances, not copies — so a mirror drives the same transcript and run as the origin. `tabId`/`label`
 * attribute it; `surface` selects the tool set a run acts on.
 */
export interface AgentHost {
  /**
   * Gets the registration's stable identity (unique per live host, assigned on registration).
   */
  readonly id: string;

  /**
   * Gets the identifier of the hosting tab, or null when the host has no owning tab (the workspace and
   * repository agent panels).
   */
  readonly tabId: string | null;

  /**
   * Gets the identifier of the Studio window the host is shown in (#1587), so a surface such as
   * Mission Control lists only its own window's agents. A tab moving to another window re-creates its
   * views, which register again from there.
   */
  readonly windowId: string;

  /**
   * Gets the display label the host is attributed to (the tab title, or a panel name), read reactively
   * so a renamed tab updates.
   */
  readonly label: Signal<string>;

  /**
   * Gets the source-control branch the host's project is on, read reactively so a checkout updates,
   * or undefined for a host that is not backed by a project (a file, terminal, or binary agent). A
   * project-backed host whose folder is not a repository — or whose head is detached — reads null.
   * Surfaced beside the host's title in Mission Control, so several columns over the same repository
   * are told apart by the branch each is working on.
   */
  readonly branch?: Signal<string | null>;

  /**
   * Gets the host's ability to Run its workspace's default configuration, or undefined for a host with
   * no workspace behind it. Present only on workspace-backed hosts, so a surface offers a Run button
   * exactly where it makes sense.
   */
  readonly run?: HostRunLauncher;

  /**
   * Gets the agent work board of the repository the host's project is in (#1684), or undefined for a host
   * with no project behind it. Null while the project is in no repository on a host. Shown as the Board
   * tab beside the agent in Mission Control whenever it has issues.
   */
  readonly board?: Signal<Board | null>;

  /**
   * Keeps the host's {@link board} current while a surface attached to it is shown (#1683, #1679), or
   * undefined for a host with no board. Takes whether the surface shows the board now, and returns a
   * function the surface calls when it goes.
   */
  readonly attachBoard?: (shown: Signal<boolean>) => () => void;

  /**
   * Gets the tool surface the host's runs act on.
   */
  readonly surface: AgentSurface;

  /**
   * Gets the host's live agent session.
   */
  readonly agent: Agent;

  /**
   * Gets the host's live conversation.
   */
  readonly conversation: AgentConversation;

  /**
   * Gets a value indicating whether the host's own surface is currently active.
   */
  readonly isActive: Signal<boolean>;
}

/**
 * Injection token that carries the {@link AgentHost} a Mission Control tile mirrors, provided into the
 * tile's injector alongside the host's live {@link Agent} and {@link AgentConversation}.
 */
export const AGENT_HOST: InjectionToken<AgentHost> = new InjectionToken<AgentHost>('AGENT_HOST');

/**
 * The live agent hosts of one Studio window (#1587), and what a surface such as Mission Control does to
 * them all at once. A host whose tab is hidden from the title strip is left out: it is not listed, not
 * counted, and not stopped or exposed by these bulk actions, until its tab is shown again.
 */
export interface WindowAgentHosts {
  /**
   * Gets the window's live hosts, less those whose tab is hidden from the title strip, in the
   * registry's display order.
   */
  readonly hosts: Signal<readonly AgentHost[]>;

  /**
   * Gets the number of the window's hosts whose agent is running.
   */
  readonly runningCount: Signal<number>;

  /**
   * Gets the window's hosts whose provider supports Remote Control.
   */
  readonly remoteCapableHosts: Signal<readonly AgentHost[]>;

  /**
   * Gets whether every remote-capable host in the window is exposed via Remote Control; false when
   * none can be.
   */
  readonly allRemoteControlled: Signal<boolean>;

  /**
   * Exposes every remote-capable host in the window via Remote Control, or stops exposing them.
   * @param enabled Whether the sessions are exposed.
   */
  setRemoteControlAll(enabled: boolean): void;

  /**
   * Stops every running host in the window.
   */
  stopAll(): void;
}

/**
 * The app-wide registry of live agent conversation hosts. Every mounted agent conversation registers
 * its live session here (once, from its {@link import('../../components/agent-chat/agent-chat').AgentChat}
 * leaf), and a mirror — such as a Mission Control tile — renders the shared agent UI against the same
 * {@link Agent}/{@link AgentConversation} instances, so both views stream the same run and answer the
 * same requests. Entries appear when a host mounts and vanish when it is destroyed.
 */
@Service()
export class AgentHosts {
  /**
   * Holds the registrations onto an agent another surface already holds, oldest first, each waiting
   * to take over when the one ahead of it goes.
   */
  private reserve: AgentHost[] = [];

  /**
   * Holds the registered live hosts.
   */
  private readonly hostList: WritableSignal<readonly AgentHost[]> = signal<readonly AgentHost[]>(
    [],
  );

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the tab registry, which says whose tab is hidden from the title strip.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Tracks the counter that assigns each registration a unique identity.
   */
  private sequence: number = 0;

  /**
   * Gets the live agent hosts, in display order: registration order until a surface reorders them via
   * {@link reorder}.
   */
  public readonly hosts: Signal<readonly AgentHost[]> = this.hostList.asReadonly();

  /**
   * Gets the number of live hosts whose agent is currently running.
   */
  public readonly runningCount: Signal<number> = computed(
    (): number =>
      this.hostList().filter((host: AgentHost): boolean => host.agent.isRunning()).length,
  );

  /**
   * Registers a live agent host. The returned function unregisters it when the host is destroyed.
   *
   * A live agent maps to exactly one host: if the same {@link Agent} instance is already registered
   * (an IDE view registers its agent up front, and the same agent's docked chat would otherwise
   * register it again when its panel mounts), the duplicate is held in reserve rather than listed, so
   * the up-front registration keeps ownership. A reserve takes over when the registration ahead of it
   * goes: a tab moving to another window (#1587) re-creates its views, and the new window's may
   * register before the old window's have let go.
   * @param host The host to register, without its assigned identity.
   * @returns Returns a function that unregisters the host.
   */
  public register(host: Omit<AgentHost, 'id'>): () => void {
    this.sequence += 1;
    const full: AgentHost = { ...host, id: `agent-host-${this.sequence}` };
    if (this.hostList().some((existing: AgentHost): boolean => existing.agent === host.agent)) {
      // Another surface onto the same agent holds it; this one waits in reserve.
      this.reserve.push(full);
      return (): void => {
        this.reserve = this.reserve.filter((waiting: AgentHost): boolean => waiting !== full);
      };
    }
    this.hostList.update((current: readonly AgentHost[]): readonly AgentHost[] => [
      ...current,
      full,
    ]);
    this.log.info('AgentHosts', 'Host registered', full.id, full.tabId);
    return (): void => {
      // The next surface onto the same agent takes its place, in its place: a tab moving to another
      // window keeps its column where the user put it (#1587).
      const next: AgentHost | undefined = this.reserve.find(
        (waiting: AgentHost): boolean => waiting.agent === full.agent,
      );
      this.hostList.update((current: readonly AgentHost[]): readonly AgentHost[] =>
        current.flatMap((existing: AgentHost): AgentHost[] =>
          existing !== full ? [existing] : next === undefined ? [] : [next],
        ),
      );
      this.log.info('AgentHosts', 'Host unregistered', full.id);
      if (next !== undefined) {
        this.reserve = this.reserve.filter((waiting: AgentHost): boolean => waiting !== next);
        this.log.info('AgentHosts', 'Host registered from reserve', next.id, next.tabId);
      }
    };
  }

  /**
   * Moves the host identified by {@link sourceId} to the position of the host identified by
   * {@link targetId}, preserving the order of the others. This is the single ordering source both the
   * Mission Control rail and its columns read from, so a drag-reorder in the rail reorders the columns
   * too. A no-op when either id is unknown or the two are the same.
   * @param sourceId The id of the host being moved.
   * @param targetId The id of the host whose position it should take.
   */
  public reorder(sourceId: string, targetId: string): void {
    if (sourceId === targetId) {
      return;
    }
    this.hostList.update((current: readonly AgentHost[]): readonly AgentHost[] => {
      const from: number = current.findIndex((host: AgentHost): boolean => host.id === sourceId);
      const to: number = current.findIndex((host: AgentHost): boolean => host.id === targetId);
      if (from < 0 || to < 0) {
        return current;
      }
      const next: AgentHost[] = [...current];
      const [moved]: AgentHost[] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  /**
   * Gets the live hosts whose provider supports Remote Control — the ones a bulk toggle can act on.
   * A host on a provider without the feature is not counted, and never reported as "not exposed yet".
   */
  public readonly remoteCapableHosts: Signal<readonly AgentHost[]> = computed(
    (): readonly AgentHost[] =>
      this.hostList().filter((host: AgentHost): boolean => host.agent.supportsRemoteControl()),
  );

  /**
   * Gets whether every remote-capable host is currently exposed via Remote Control, which is what a
   * bulk toggle reads as its pressed state. False when no host can be exposed at all, so the toggle
   * never reads as on with nothing behind it.
   */
  public readonly allRemoteControlled: Signal<boolean> = computed((): boolean => {
    const capable: readonly AgentHost[] = this.remoteCapableHosts();
    return (
      capable.length > 0 &&
      capable.every((host: AgentHost): boolean => host.agent.remoteControlEnabled())
    );
  });

  /**
   * Exposes every remote-capable host via Remote Control, or stops exposing them. A host already in
   * the requested state is left alone (its live session is not disturbed).
   * @param enabled Whether the sessions are exposed.
   */
  public setRemoteControlAll(enabled: boolean): void {
    const capable: readonly AgentHost[] = this.remoteCapableHosts();
    this.log.info('AgentHosts', 'Setting remote control on all hosts', enabled, capable.length);
    for (const host of capable) {
      host.agent.setRemoteControlEnabled(enabled);
    }
  }

  /**
   * Stops every running host.
   */
  public stopAll(): void {
    this.log.info('AgentHosts', 'Stopping all running hosts', this.runningCount());
    for (const host of this.hostList()) {
      if (host.agent.isRunning()) {
        host.agent.stop();
      }
    }
  }

  /**
   * Holds each window's view of the hosts, made once per window.
   */
  private readonly windows: Map<string, WindowAgentHosts> = new Map<string, WindowAgentHosts>();

  /**
   * Gets the live hosts of one Studio window, and what can be done to them all at once (#1587).
   * @param windowId The window's identifier.
   * @returns Returns the window's hosts.
   */
  public inWindow(windowId: string): WindowAgentHosts {
    let view: WindowAgentHosts | undefined = this.windows.get(windowId);
    if (view === undefined) {
      const hosts: Signal<readonly AgentHost[]> = computed((): readonly AgentHost[] =>
        this.hostList().filter(
          (host: AgentHost): boolean =>
            host.windowId === windowId && (host.tabId === null || !this.tabs.isHidden(host.tabId)),
        ),
      );
      const remoteCapableHosts: Signal<readonly AgentHost[]> = computed((): readonly AgentHost[] =>
        hosts().filter((host: AgentHost): boolean => host.agent.supportsRemoteControl()),
      );
      view = {
        hosts,
        runningCount: computed(
          (): number => hosts().filter((host: AgentHost): boolean => host.agent.isRunning()).length,
        ),
        remoteCapableHosts,
        allRemoteControlled: computed((): boolean => {
          const capable: readonly AgentHost[] = remoteCapableHosts();
          return (
            capable.length > 0 &&
            capable.every((host: AgentHost): boolean => host.agent.remoteControlEnabled())
          );
        }),
        setRemoteControlAll: (enabled: boolean): void => {
          const capable: readonly AgentHost[] = remoteCapableHosts();
          this.log.info('AgentHosts', 'Setting remote control in window', windowId, enabled);
          for (const host of capable) {
            host.agent.setRemoteControlEnabled(enabled);
          }
        },
        stopAll: (): void => {
          this.log.info('AgentHosts', 'Stopping running hosts in window', windowId);
          for (const host of hosts()) {
            if (host.agent.isRunning()) {
              host.agent.stop();
            }
          }
        },
      };
      this.windows.set(windowId, view);
    }
    return view;
  }
}
