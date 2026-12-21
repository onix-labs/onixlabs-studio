import { Board } from '@shared/angular/services/agent-board/agent-board';
import { computed, DestroyRef, inject, Signal } from '@angular/core';
import { ConversationContext } from '@shared/api/agent-conversation-channels';
import type { AgentSurface } from '@shared/api/ai-types';
import type { RunConfiguration } from '@shared/api/studio';
import { Agent } from '@shared/angular/services/agent/agent';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import { AgentHosts, HostRunLauncher } from '@shared/angular/services/agent-hosts/agent-hosts';
import { AgentRequests } from '@shared/angular/services/agent-requests/agent-requests';
import { Tab } from '@shared/angular/services/tabs/tab';
import { SHELL_WINDOW, Tabs } from '@shared/angular/services/tabs/tabs';

/**
 * A deferred agent-host registration created in an injection context but completed once the owning
 * tab's id is known.
 */
export interface AgentHostRegistrar {
  /**
   * Registers the tab's live agent with the app-wide requests and hosts registries, so it appears in
   * Mission Control and the requests inbox for the tab's whole lifetime — not only while its chat
   * panel happens to be mounted. Call once from the view's `ngOnInit`, when the tab id is available.
   * @param tabId The owning tab's identifier.
   */
  register(tabId: string): void;
}

/**
 * Registers an IDE view's agent as a live host up front, independent of whether its docked chat panel
 * is mounted. IDE views (the workspace and repository tabs) provide one {@link Agent} for the tab's
 * whole life, but their agent panel is a dock tool that is torn down when another tool activates —
 * so registration cannot be left to the panel's chat, or the tab would drop out of Mission Control
 * whenever its agent panel is not the active tool. Because a live agent maps to exactly one host, the
 * dock chat's own registration is deduplicated against this one (see {@link AgentHosts.register}).
 *
 * Injects its dependencies in the calling injection context (a component field initializer); the
 * caller finalises registration from `ngOnInit` via {@link AgentHostRegistrar.register}, once the
 * required tab-id input is readable.
 * @param options The host's active-state signal, tool surface, and optional branch resolver.
 * @returns Returns a registrar to finalise once the tab id is known.
 */
export function createAgentHostRegistrar(options: {
  readonly isActive: Signal<boolean>;
  readonly surface: AgentSurface;
  /**
   * Resolves the branch the view's project is on (null when it is not a repository, or its head is
   * detached), or undefined for a host with no project behind it. Read lazily on every evaluation —
   * a view passes a closure over its own git state, which is not yet constructed when the registrar
   * is created in a field initializer.
   */
  readonly branch?: () => string | null;
  /**
   * Resolves what the conversation is about (a file's path), which its saving and history are scoped to,
   * or undefined for a host that relies on the injected resolver or the global bucket. Read lazily, as
   * {@link branch} is.
   */
  readonly context?: () => ConversationContext | undefined;
  /**
   * Resolves the language of the document the host owns (a Monaco identifier), which scopes the user's
   * standing prompts and skills for its runs (#300, #301), or undefined for a host with no document. Read
   * lazily, as {@link branch} is.
   */
  readonly language?: () => string | undefined;
  /**
   * Provides the host's ability to Run its workspace's default configuration, or undefined for a view
   * with no workspace behind it. Both members are read lazily, for the same field-initializer reason
   * as {@link branch}: the workspace's run-configuration reader and build runner are constructed after
   * the registrar. `defaultConfiguration` is wrapped in a reactive computed at registration.
   */
  readonly run?: {
    readonly defaultConfiguration: () => RunConfiguration | null;
    readonly starting: () => boolean;
    readonly running: () => boolean;
    readonly run: () => void;
    readonly stop: () => void;
  };
  /**
   * Resolves the agent work board of the repository the view's project is in (#1684), or undefined for
   * a host with no project behind it. Read lazily, as {@link branch} is.
   */
  readonly board?: () => Board | null;
  /**
   * Keeps the board current while a surface attached to it is shown — given whether it is — returning a
   * function to stop; undefined for a host with no board. Called lazily, as {@link branch} is read.
   */
  readonly attachBoard?: (shown: Signal<boolean>) => () => void;
}): AgentHostRegistrar {
  const agent: Agent = inject(Agent);
  const conversation: AgentConversation = inject(AgentConversation);
  const hosts: AgentHosts = inject(AgentHosts);
  const requests: AgentRequests = inject(AgentRequests);
  const tabs: Tabs = inject(Tabs);
  // The window the view is shown in, which its host is registered under (#1587).
  const windowId: string = inject(SHELL_WINDOW);
  const destroyRef: DestroyRef = inject(DestroyRef);
  const resolveBranch: (() => string | null) | undefined = options.branch;
  const runOptions:
    | {
        defaultConfiguration: () => RunConfiguration | null;
        starting: () => boolean;
        running: () => boolean;
        run: () => void;
        stop: () => void;
      }
    | undefined = options.run;

  const resolveBoard: (() => Board | null) | undefined = options.board;
  const attachBoard: ((shown: Signal<boolean>) => () => void) | undefined = options.attachBoard;
  const resolveContext: (() => ConversationContext | undefined) | undefined = options.context;
  const resolveLanguage: (() => string | undefined) | undefined = options.language;

  return {
    register(tabId: string): void {
      // Bound for the view's life rather than by the panel, which comes and goes: the conversation goes on
      // following the file however the panel is arranged.
      if (resolveContext !== undefined) {
        conversation.bindContext(computed((): ConversationContext | undefined => resolveContext()));
      }
      if (resolveLanguage !== undefined) {
        agent.bindLanguage(resolveLanguage);
      }
      const label: Signal<string> = computed(
        (): string => tabs.tabs().find((tab: Tab): boolean => tab.id === tabId)?.title ?? 'Agent',
      );
      const branch: Signal<string | null> | undefined =
        resolveBranch === undefined ? undefined : computed((): string | null => resolveBranch());
      const board: Signal<Board | null> | undefined =
        resolveBoard === undefined ? undefined : computed((): Board | null => resolveBoard());
      const run: HostRunLauncher | undefined =
        runOptions === undefined
          ? undefined
          : {
              defaultConfiguration: computed((): RunConfiguration | null =>
                runOptions.defaultConfiguration(),
              ),
              starting: computed((): boolean => runOptions.starting()),
              running: computed((): boolean => runOptions.running()),
              run: (): void => runOptions.run(),
              stop: (): void => runOptions.stop(),
            };
      destroyRef.onDestroy(
        requests.register({
          agent,
          tabId: (): string | null => tabId,
          label: (): string => label(),
        }),
      );
      destroyRef.onDestroy(
        hosts.register({
          tabId,
          windowId,
          label,
          branch,
          run,
          board,
          ...(attachBoard === undefined ? {} : { attachBoard }),
          surface: options.surface,
          agent,
          conversation,
          isActive: options.isActive,
        }),
      );
    },
  };
}
