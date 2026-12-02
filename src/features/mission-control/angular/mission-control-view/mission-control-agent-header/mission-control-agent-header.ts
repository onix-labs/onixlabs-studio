import { ChangeDetectionStrategy, Component, computed, inject, Signal } from '@angular/core';
import { Agent } from '@shared/angular/services/agent/agent';
import { AGENT_HOST, AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { PulseDot } from '@shared/angular/components/pulse-dot/pulse-dot';
import { Button } from '@shared/angular/components/forms/button/button';
import { Icon } from '@shared/angular/icons/icon';
import { RunConfiguration } from '@shared/api/studio';
import { SHELL_WINDOW, Tabs } from '@shared/angular/services/tabs/tabs';
import { Log } from '@shared/angular/services/log/log';
import {
  MissionControl,
  MissionControlState,
} from '@features/mission-control/angular/mission-control/mission-control';

/**
 * The header of an agent's group in Mission Control, shown in the group's title bar (#1689): the host's
 * name and the branch it works on, a live run-state pill, and the agent's own actions — run or stop the
 * workspace's default configuration, hide the agent, and open it in the focus pop-up. The host's live
 * {@link Agent} is provided into its injector by the view, as it is for the group's body.
 */
@Component({
  selector: 'app-mission-control-agent-header',
  imports: [AppIcon, PulseDot, Button],
  templateUrl: './mission-control-agent-header.html',
  styleUrl: './mission-control-agent-header.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MissionControlAgentHeader {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the live host the header names.
   */
  protected readonly host: AgentHost = inject(AGENT_HOST);

  /**
   * Holds the host's live agent session.
   */
  private readonly agent: Agent = inject(Agent);

  /**
   * Holds the Mission Control state the header hides the agent and opens the focus pop-up through.
   */
  private readonly missionControl: MissionControlState = inject(MissionControl).inWindow(
    inject(SHELL_WINDOW),
  );

  /**
   * Holds the tab registry, used to jump to the host's origin tab.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Gets a value indicating whether the host's agent is running.
   */
  protected readonly isRunning: Signal<boolean> = this.agent.isRunning;

  /**
   * Gets a value indicating whether the host has an owning tab to jump to (its title is clickable).
   */
  protected readonly hasTab: Signal<boolean> = computed((): boolean => this.host.tabId !== null);

  /**
   * Gets the origin tab's icon, or undefined when the host has no owning tab, so the group reads with the
   * same glyph as its tab beside the shared title.
   */
  protected readonly tabIcon: Signal<Icon | undefined> = computed((): Icon | undefined => {
    const tabId: string | null = this.host.tabId;
    return tabId === null ? undefined : this.tabs.get(tabId)?.icon;
  });

  /**
   * Gets the branch the host's project is on, or null for a host with no project behind it (or whose
   * folder is not a repository).
   */
  protected readonly branch: Signal<string | null> = computed(
    (): string | null => this.host.branch?.() ?? null,
  );

  /**
   * Gets the text shown on the branch line: the branch, or a placeholder for an agent with no repository
   * behind it, so every group carries the same two-line header.
   */
  protected readonly branchLabel: Signal<string> = computed(
    (): string => this.branch() ?? 'No repository',
  );

  /**
   * Gets the host's workspace default run configuration, or null when this host is not workspace-backed
   * or its workspace designates no default. The Run button shows only when there is one.
   */
  protected readonly defaultRun: Signal<RunConfiguration | null> = computed(
    (): RunConfiguration | null => this.host.run?.defaultConfiguration() ?? null,
  );

  /**
   * Gets whether the default configuration is launching, so the Run button shows a spinner and
   * disables itself between the press and the process starting.
   */
  protected readonly runStarting: Signal<boolean> = computed(
    (): boolean => this.host.run?.starting() ?? false,
  );

  /**
   * Gets whether the default configuration is running, so the Run button becomes a Stop button.
   */
  protected readonly runRunning: Signal<boolean> = computed(
    (): boolean => this.host.run?.running() ?? false,
  );

  /**
   * Gets the run-state label shown in the pill.
   */
  protected readonly statusLabel: Signal<string> = computed((): string =>
    this.agent.isRunning() ? 'Working' : this.agent.items().length > 0 ? 'Idle' : 'Ready',
  );

  /**
   * Activates the host's origin tab, so the conversation can be handled in its own view.
   */
  protected onOpenTab(): void {
    if (this.host.tabId !== null) {
      this.log.info('mission-control.header', 'Jump to origin tab', {
        host: this.host.id,
        tab: this.host.tabId,
      });
      this.tabs.activate(this.host.tabId);
    }
  }

  /**
   * Runs the host workspace's default configuration in its own workspace, so a background workspace's
   * agent can be launched from Mission Control without flipping to its tab.
   */
  protected onRun(): void {
    this.log.info('mission-control.header', 'Run default configuration', {
      host: this.host.id,
      config: this.defaultRun()?.name,
    });
    this.host.run?.run();
  }

  /**
   * Stops the host workspace's running default configuration.
   */
  protected onStop(): void {
    this.log.info('mission-control.header', 'Stop default configuration', { host: this.host.id });
    this.host.run?.stop();
  }

  /**
   * Hides the agent, the same per-agent toggle the Agents list carries. It is shown again from there.
   */
  protected onHide(): void {
    this.log.info('mission-control.header', 'Hid agent', { host: this.host.id });
    this.missionControl.setHostHidden(this.host.id, true);
  }

  /**
   * Opens the agent in the focus pop-up, large and centred.
   */
  protected onFocus(): void {
    this.log.debug('mission-control.header', 'Opened focus pop-up', { host: this.host.id });
    this.missionControl.setFocused(this.host.id);
  }
}
