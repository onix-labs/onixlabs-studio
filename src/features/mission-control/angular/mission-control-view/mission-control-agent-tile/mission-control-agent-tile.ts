import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  InputSignal,
  signal,
  Signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { Agent } from '@shared/angular/services/agent/agent';
import { AGENT_HOST, AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';
import { AgentChat } from '@shared/angular/components/agent-chat/agent-chat';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import { AgentConversationList } from '@shared/angular/components/agent-conversation-list/agent-conversation-list';
import { AgentToolStrip } from '@shared/angular/components/agent-tool-strip/agent-tool-strip';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { PulseDot } from '@shared/angular/components/pulse-dot/pulse-dot';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { ScopedOutlet } from '@shared/angular/components/scoped-outlet/scoped-outlet';
import { NgTemplateOutlet } from '@angular/common';
import { Icon } from '@shared/angular/icons/icon';
import { SHELL_WINDOW, Tabs } from '@shared/angular/services/tabs/tabs';
import { Log } from '@shared/angular/services/log/log';
import {
  MissionControl,
  MissionControlState,
} from '@features/mission-control/angular/mission-control/mission-control';
import { MissionControlTiles } from '../mission-control-tiles';

/**
 * The body of an agent's group in Mission Control, mirroring one live {@link AgentHost}: its tool strip
 * over its chat or history. The host's live {@link Agent} and {@link AgentConversation} are provided into
 * this tile's injector (by the view), so the reused strip/chat/history drive the very same session as the
 * origin tab — a run streams into both, and answering here settles the origin transcript. The chat runs in
 * {@link AgentChat.mirror} mode so it does not re-register or steal the tab's attention dot. Its name,
 * status and actions are in the group's title bar
 * ({@link import('../mission-control-agent-header/mission-control-agent-header').MissionControlAgentHeader}),
 * whose Focus opens the tile's focus pop-up.
 */
@Component({
  selector: 'app-mission-control-agent-tile',
  imports: [
    AgentToolStrip,
    AgentChat,
    AgentConversationList,
    AppIcon,
    PulseDot,
    Modal,
    ModalContent,
    NgTemplateOutlet,
    ScopedOutlet,
  ],
  templateUrl: './mission-control-agent-tile.html',
  styleUrl: './mission-control-agent-tile.scss',
  host: {
    class: 'tile',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MissionControlAgentTile {
  /**
   * Holds the live host this tile mirrors.
   */
  protected readonly host: AgentHost = inject(AGENT_HOST);

  /**
   * Holds the host's live agent session (the same instance the origin drives).
   */
  protected readonly agent: Agent = inject(Agent);

  /**
   * Holds the host's live conversation, driving the strip's history swap.
   */
  protected readonly conversation: AgentConversation = inject(AgentConversation);

  /**
   * Holds the Mission Control state the tile reports focus to and reads its focus pop-up from.
   */
  private readonly missionControl: MissionControlState = inject(MissionControl).inWindow(
    inject(SHELL_WINDOW),
  );

  /**
   * Holds the tab registry, for the origin tab's icon in the focus pop-up.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the tile's host element.
   */
  private readonly elementRef: ElementRef<HTMLElement> =
    inject<ElementRef<HTMLElement>>(ElementRef);

  /**
   * Holds the view-scoped tile registry, so the Agents list can scroll this agent's group into view.
   */
  private readonly tiles: MissionControlTiles = inject(MissionControlTiles);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Gets a value indicating whether the Mission Control tab is the active tab, forwarded to the chat so
   * it follows the tail while Mission Control is on screen.
   */
  public readonly active: InputSignal<boolean> = input<boolean>(false);

  /**
   * Holds whether this tile shows the conversation-history list. Local to the tile so toggling history
   * here does not open the origin's history view — the transcript/session stay shared, but the
   * history-list view is per-tile.
   */
  protected readonly historyOpen: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets whether this tile's focus pop-up is open, presenting the agent large and centred over the
   * application. The pop-up mirrors the same live session as the group, so entering and leaving focus
   * never disturbs the conversation.
   */
  protected readonly focusOpen: Signal<boolean> = computed(
    (): boolean => this.missionControl.focused() === this.host.id,
  );

  /**
   * Gets the host's tab id as a chat input (undefined when the host has no owning tab).
   */
  protected readonly tabId: Signal<string | undefined> = computed(
    (): string | undefined => this.host.tabId ?? undefined,
  );

  /**
   * Gets a value indicating whether the host's agent is running.
   */
  protected readonly isRunning: Signal<boolean> = this.agent.isRunning;

  /**
   * Gets the origin tab's icon, or undefined when the host has no owning tab.
   */
  protected readonly tabIcon: Signal<Icon | undefined> = computed((): Icon | undefined => {
    const tabId: string | null = this.host.tabId;
    return tabId === null ? undefined : this.tabs.get(tabId)?.icon;
  });

  /**
   * Gets the branch the host's project is on, or null for a host with no project behind it.
   */
  protected readonly branch: Signal<string | null> = computed(
    (): string | null => this.host.branch?.() ?? null,
  );

  /**
   * Gets the text shown on the focus pop-up's branch line.
   */
  protected readonly branchLabel: Signal<string> = computed(
    (): string => this.branch() ?? 'No repository',
  );

  /**
   * Gets the run-state label shown in the focus pop-up's pill.
   */
  protected readonly statusLabel: Signal<string> = computed((): string =>
    this.agent.isRunning() ? 'Working' : this.agent.items().length > 0 ? 'Idle' : 'Ready',
  );

  /**
   * Initializes a new instance of the {@link MissionControlAgentTile} class, closing the local history
   * view whenever a conversation is opened (its id changes) so picking one from the list returns to the
   * chat, matching the shared panel's behaviour.
   */
  public constructor() {
    // Register this tile's element so the Agents list can scroll it into view; unregister on destroy.
    const element: HTMLElement = this.elementRef.nativeElement;
    const unregister: () => void = this.tiles.register(this.host.id, element);
    const destroyRef: DestroyRef = inject(DestroyRef);
    destroyRef.onDestroy(unregister);

    // Report whether focus rests inside this agent's group, so the agent the user is working in is spared
    // by Hide Empty (see MissionControlState.hides). The whole group counts, not only this tile: its
    // header's buttons are in the group's title bar, and pressing one must not count as leaving.
    // `focusin`/`focusout` bubble from the descendants; on the way out, only clear it when focus is
    // genuinely leaving the group rather than moving between its own parts. The group is known once the
    // tile is in it.
    let area: HTMLElement = element;
    const onFocusIn: () => void = (): void =>
      this.missionControl.setFocusWithin(this.host.id, true);
    const onFocusOut: (event: FocusEvent) => void = (event: FocusEvent): void => {
      const next: EventTarget | null = event.relatedTarget;
      if (!(next instanceof Node) || !area.contains(next)) {
        this.missionControl.setFocusWithin(this.host.id, false);
      }
    };
    const listen: (target: HTMLElement) => void = (target: HTMLElement): void => {
      area.removeEventListener('focusin', onFocusIn);
      area.removeEventListener('focusout', onFocusOut);
      area = target;
      area.addEventListener('focusin', onFocusIn);
      area.addEventListener('focusout', onFocusOut);
    };
    listen(element);
    afterNextRender((): void =>
      listen(element.closest<HTMLElement>('app-dock-tab-group') ?? element),
    );
    destroyRef.onDestroy((): void => {
      area.removeEventListener('focusin', onFocusIn);
      area.removeEventListener('focusout', onFocusOut);
      this.missionControl.setFocusWithin(this.host.id, false);
    });

    let previousId: string | null | undefined = undefined;
    effect((): void => {
      const id: string | null = this.conversation.currentId();
      untracked((): void => {
        if (previousId !== undefined && id !== previousId) {
          this.historyOpen.set(false);
        }
        previousId = id;
      });
    });
  }

  /**
   * Toggles this tile's local history view.
   */
  protected toggleHistory(): void {
    const next: boolean = !this.historyOpen();
    this.log.debug('mission-control.tile', 'Toggled history view', {
      host: this.host.id,
      open: next,
    });
    this.historyOpen.set(next);
  }

  /**
   * Closes the focus pop-up, returning the agent to its group.
   */
  protected closeFocus(): void {
    this.log.debug('mission-control.tile', 'Closed focus pop-up', { host: this.host.id });
    this.missionControl.setFocused(null);
  }
}
