import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  EffectRef,
  ElementRef,
  HostListener,
  inject,
  Injector,
  input,
  InputSignal,
  OnInit,
  signal,
  Signal,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import type { AgentSurface, AiEditDecision, AiImageRef } from '@shared/api/ai-types';
import { Agent, AgentItem, AgentItemKind } from '@shared/angular/services/agent/agent';
import { formatTokens } from '@shared/angular/services/agent/token-format';
import { clockTime, formatDuration, fullTime } from '@shared/angular/services/time/time-format';
import { Settings } from '@shared/angular/services/settings/settings';
import { AgentExclusions } from '@shared/angular/services/agent-exclusions/agent-exclusions';
import { looksLikeSandboxCrash, suggestExcludedCommand } from '@shared/api/excluded-commands';
import { ConversationTextSize } from '@shared/angular/services/settings/settings-registry';
import { AgentEngine } from '@shared/angular/services/agent-engine/agent-engine';
import { AgentPerf } from '@shared/angular/services/agent-perf/agent-perf';
import { AgentRequests } from '@shared/angular/services/agent-requests/agent-requests';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import { AgentHosts } from '@shared/angular/services/agent-hosts/agent-hosts';
import { Shell } from '@shared/angular/services/shell/shell';
import { Tab } from '@shared/angular/services/tabs/tab';
import { SHELL_WINDOW, Tabs } from '@shared/angular/services/tabs/tabs';
import { Icon } from '@shared/angular/icons/icon';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Chip } from '@shared/angular/components/chip/chip';
import { Button } from '@shared/angular/components/forms/button/button';
import { AgentEditDecisionCard } from '@shared/angular/components/agent-cards/agent-edit-decision-card/agent-edit-decision-card';
import { AgentWorkspaceCard } from '@shared/angular/components/agent-cards/agent-workspace-card/agent-workspace-card';
import { AgentErrorCard } from '@shared/angular/components/agent-cards/agent-error-card/agent-error-card';
import {
  AgentPermissionCard,
  PermissionAnswer,
} from '@shared/angular/components/agent-cards/agent-permission-card/agent-permission-card';
import { AgentQuestionCard } from '@shared/angular/components/agent-cards/agent-question-card/agent-question-card';
import { MarkdownRenderer } from '@shared/angular/components/markdown-renderer/markdown-renderer';
import { AgentComposer } from '@shared/angular/components/agent-composer/agent-composer';
import { friendlyToolLabel, technicalToolName, toolNodeIcon } from './tool-summary';
import { subAgentItems, subAgentOf, subAgentWorking } from './sub-agent-view';

/**
 * How close (px) to the bottom of the message list still counts as "at the bottom" for follow-the-tail
 * scrolling, absorbing sub-pixel rounding and the last line's leading so streaming stays pinned.
 * Expressed as the margin grown below the list when watching for the tail marker.
 */
const BOTTOM_THRESHOLD_PX: number = 24;

/**
 * How long (ms) after one of the reader's own scroll gestures a departure from the tail is still
 * attributed to them.
 *
 * A gesture is not one event: a wheel flick or a trackpad swipe arrives as a stream of them, and on
 * macOS the momentum carries on producing them after the fingers have lifted. The window spans that,
 * so a reader who flicks up and coasts away from the tail is understood as one movement rather than as
 * a movement followed by the transcript deciding they had finished.
 */
const READER_GESTURE_WINDOW_MS: number = 1000;

/**
 * How many times a single render may re-pin before the transcript gives up on reaching the tail.
 *
 * Each pin lays out more of what was below the fold, so the next one measures further and lands
 * closer; a handful of passes covers any real transcript. The cap exists only so that content growing
 * faster than it can be chased — or a marker that can never be reached — costs a bounded number of
 * passes instead of spinning.
 */
const MAX_PIN_PASSES: number = 8;

/**
 * How many of the most-recent top-level transcript rows the conversation renders by default. Older
 * rows are kept in memory but left out of the DOM, so a very long conversation costs a bounded number
 * of bubbles to render. Rows beyond the window are revealed in {@link CONVERSATION_WINDOW_CHUNK}-sized
 * batches on demand.
 */
const CONVERSATION_WINDOW: number = 200;

/**
 * How many further older rows are revealed each time earlier history is loaded (by the affordance at
 * the top of the list, or by scrolling to the top).
 */
const CONVERSATION_WINDOW_CHUNK: number = 200;

/**
 * How close (px) to the top of the message list triggers loading the next batch of earlier rows, so a
 * reader scrolling up back through history keeps finding more without reaching for the button.
 */
const TOP_THRESHOLD_PX: number = 96;

/**
 * How many characters of a raw tool payload (full input or output) show before it is clipped behind
 * the "Show all" affordance. The full text is always present on the item; this only bounds what an
 * expanded tool row renders by default.
 */
const PAYLOAD_PREVIEW_CHARS: number = 1_500;

/**
 * A raw tool payload (input or output) prepared for rendering: the text to show (clipped to the preview
 * when long and not yet revealed, otherwise in full), whether it is currently clipped (which shows the
 * "Show all" affordance), and that affordance's label. Precomputed into the row so an expanded tool row
 * never slices the payload on the change-detection path — even while collapsed (see {@link TranscriptRow}).
 */
interface PayloadView {
  /**
   * Gets the text to render (the preview clip while clipped, otherwise the full payload).
   */
  readonly text: string;

  /**
   * Gets a value indicating whether the payload renders clipped (long and not yet revealed).
   */
  readonly clipped: boolean;

  /**
   * Gets the "Show all" label saying how much is hidden, or an empty string when not clipped.
   */
  readonly moreLabel: string;
}

/**
 * The precomputed input/output payload views for a tool row (either absent when the tool has none).
 */
interface RowPayloads {
  /**
   * Gets the tool's input payload view, when it has non-empty input.
   */
  readonly input?: PayloadView;

  /**
   * Gets the tool's output (or error) payload view, when it has non-empty output.
   */
  readonly output?: PayloadView;
}

/**
 * Builds a raw-payload view for a tool row: clips the text to the preview when it is long and not yet
 * revealed, and precomputes the "Show all" label. Pure, so it runs once per row rebuild rather than on
 * every change-detection pass.
 * @param itemId The tool item's id (keys the revealed set).
 * @param section Which payload of the item this is.
 * @param text The full payload text.
 * @param revealed The set of `itemId:section` keys the reader has revealed in full.
 * @returns Returns the payload view.
 */
function buildPayloadView(
  itemId: string,
  section: 'input' | 'output',
  text: string,
  revealed: ReadonlySet<string>,
): PayloadView {
  const clipped: boolean =
    text.length > PAYLOAD_PREVIEW_CHARS && !revealed.has(`${itemId}:${section}`);
  return {
    text: clipped ? text.slice(0, PAYLOAD_PREVIEW_CHARS) : text,
    clipped,
    moreLabel: clipped
      ? `Show all (${(text.length - PAYLOAD_PREVIEW_CHARS).toLocaleString()} more characters)`
      : '',
  };
}

/**
 * Identifies the kind of a rendered transcript row: the transcript item kinds plus the synthetic
 * `working` row that carries the run's live "Working…" indicator.
 */
type TranscriptRowKind = AgentItemKind | 'working';

/**
 * A transcript entry as it enters the timeline fold: the backing item (null for the synthetic working
 * row) and its row kind.
 */
interface RailEntry {
  /**
   * Gets the backing transcript item, or null for the working row.
   */
  readonly item: AgentItem | null;

  /**
   * Gets the row kind.
   */
  readonly kind: TranscriptRowKind;
}

/**
 * A transcript item prepared for rendering. The agent's own activity (assistant text, reasoning, and
 * tool calls) plus the live working indicator form a connected timeline down a shared left rail;
 * {@link connectsUp}/{@link connectsDown} say whether this row's node joins the one above/below so the
 * rail draws as one continuous line and breaks cleanly around the user's own right-aligned messages.
 */
interface TranscriptRow {
  /**
   * Gets the row's stable identity for tracking.
   */
  readonly id: string;

  /**
   * Gets the row kind.
   */
  readonly kind: TranscriptRowKind;

  /**
   * Gets the backing transcript item, or null for the synthetic working row.
   */
  readonly item: AgentItem | null;

  /**
   * Gets a value indicating whether this row sits on the agent-activity timeline rail.
   */
  readonly timeline: boolean;

  /**
   * Gets a value indicating whether the rail connects up to the previous row.
   */
  readonly connectsUp: boolean;

  /**
   * Gets a value indicating whether the rail connects down to the next row.
   */
  readonly connectsDown: boolean;

  /**
   * Gets the glyph shown on this row's timeline node.
   */
  readonly nodeIcon: Icon;

  /**
   * Gets a value indicating whether this row's node glyph spins (a live/running state).
   */
  readonly nodeSpin: boolean;

  /**
   * Gets the friendly one-line summary for a tool row, or the disclosure label of a thinking row
   * (undefined for other kinds).
   */
  readonly label?: string;

  /**
   * Gets the muted meta readout beside a thinking row's label (its word count), or undefined.
   */
  readonly meta?: string;

  /**
   * Gets what a notice row reveals behind its chip, or undefined for a notice that is its title
   * alone and so has nothing to expand.
   */
  readonly detail?: string;

  /**
   * Gets the technical tool identifier revealed when a tool row is expanded (undefined otherwise).
   */
  readonly tech?: string;

  /**
   * Gets the sub-agent lane this tool row renders as (a Task spawning nested work), or undefined for
   * an ordinary tool row.
   */
  readonly lane?: LaneInfo;

  /**
   * Gets the precomputed raw input/output payload views for a tool row, or undefined for other kinds.
   */
  readonly payloads?: RowPayloads;

  /**
   * Gets the muted time shown at the row's trailing edge (#1419): when the entry arrived, such as
   * `14:32:07`, and for a finished tool call how long it took first (`12.4 s · 14:32:07`). Undefined
   * for an entry saved before entries were timed, and for the synthetic working row.
   */
  readonly stamp?: string;

  /**
   * Gets when the entry arrived, in epoch milliseconds, which hovering the stamp spells out in full.
   */
  readonly stampAt?: number;
}

/**
 * A sub-agent (Task) tool row prepared for rendering as a collapsible lane: a live status line while
 * it runs, a tools/tokens meta readout, and the nested activity revealed on expand.
 */
interface LaneInfo {
  /**
   * Gets the lane's title: the sub-agent's type (e.g. `Explore`), or a generic fallback.
   */
  readonly title: string;

  /**
   * Gets the live status line: the friendly label of the tool currently running, or the settled
   * done/failed state.
   */
  readonly status: string;

  /**
   * Gets the tools/tokens meta readout (for example, `3 tools, 12.1k tokens`), or an empty string.
   */
  readonly meta: string;

  /**
   * Gets the sub-agent's own activity as its own timeline, built with the same shape as the parent
   * transcript so it renders identically — the same rail, nodes, expandable tool rows, reasoning
   * disclosures, and bubbles — only nested inside the lane. A sub-agent that itself spawns a
   * sub-agent nests again through each tool row's own {@link TranscriptRow.lane}.
   */
  readonly rows: readonly TranscriptRow[];
}

/**
 * Maps each Conversation text size to the factor its text is scaled by. Medium is the size the
 * conversation was designed at.
 */
const CONVERSATION_TEXT_SCALES: Readonly<Record<ConversationTextSize, number>> = {
  small: 0.875,
  medium: 1,
  large: 1.15,
};

/**
 * Renders one agent conversation as a structured, provider-agnostic transcript above an
 * {@link AgentComposer}: user/assistant turns (assistant text rendered as markdown), dim reasoning,
 * tool-activity chips, and inline permission prompts. It is a thin capability wrapper around the
 * {@link Agent} session, which the host provides (so the host's controls and history list share the
 * same transcript); this component owns no session controls, history, or persistence. The composer is
 * a sibling component rather than part of this view, so typing does not re-check the (potentially
 * long) transcript's bindings — keeping per-keystroke cost flat as a conversation grows. Links in
 * agent output open in the OS browser rather than navigating the app.
 */
@Component({
  selector: 'app-agent-chat',
  imports: [
    Button,
    AppIcon,
    Chip,
    MarkdownRenderer,
    NgTemplateOutlet,
    AgentComposer,
    AgentQuestionCard,
    AgentEditDecisionCard,
    AgentWorkspaceCard,
    AgentErrorCard,
    AgentPermissionCard,
  ],
  templateUrl: './agent-chat.html',
  styleUrl: './agent-chat.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.--agent-text-scale]': 'textScale()' },
})
export class AgentChat implements OnInit {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds this conversation's agent session, provided by the host so its controls and history share
   * the same transcript.
   */
  private readonly agent: Agent = inject(Agent);

  /**
   * Holds the injector a step to the next unsandboxed run waits for a render through (#1160).
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the item id of the unsandboxed run last stepped to, so the next step goes on from it (#1160).
   */
  private unsandboxedCursor: string | null = null;

  /**
   * Holds the timer that takes the step's highlight off its row.
   */
  private flashTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Holds the global engine, read only for whether anything can run a turn at all.
   */
  private readonly engine: AgentEngine = inject(AgentEngine);

  /**
   * Holds the tab registry, used to light this conversation's tab while it awaits a decision.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the shell client, used to open link clicks in the operating system's default browser.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Holds the app-wide agent-requests registry this conversation reports its pending requests to.
   */
  private readonly requests: AgentRequests = inject(AgentRequests);

  /**
   * Holds the app-wide live-hosts registry this conversation registers with, so surfaces such as
   * Mission Control can mirror it. Skipped when this chat is itself a mirror.
   */
  private readonly hosts: AgentHosts = inject(AgentHosts);

  /**
   * Holds the Studio window this chat is shown in, which its host is registered under (#1587).
   */
  private readonly windowId: string = inject(SHELL_WINDOW);

  /**
   * Holds the host-provided conversation, registered with {@link AgentHosts} so a mirror can drive the
   * same session. Optional so the component still stands up in isolation (tests).
   */
  private readonly conversation: AgentConversation | null = inject(AgentConversation, {
    optional: true,
  });

  /**
   * Holds the destroy notifier used to unregister this conversation's registrations.
   */
  private readonly destroyRef: DestroyRef = inject(DestroyRef);

  /**
   * Holds the settings service, the source of the global auto-scroll preference (applied to every agent
   * view).
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the workspace's excluded commands (#1163): the one-click exclusion a sandbox crash offers,
   * and the review a repository's shared list waits for.
   */
  private readonly exclusions: AgentExclusions = inject(AgentExclusions);

  /**
   * Holds the tool calls whose command the user excluded from this transcript, so the offer is not
   * made twice.
   */
  protected readonly excludedFrom: WritableSignal<ReadonlySet<string>> = signal<
    ReadonlySet<string>
  >(new Set<string>());

  /**
   * Gets the shared exclusions the workspace's repository brings that are waiting for the user's
   * review, shown above the composer until allowed or put off.
   */
  protected readonly pendingExclusions: Signal<readonly string[]> = computed(
    (): readonly string[] => this.exclusions.pendingReview(this.exclusionRoot()),
  );

  /**
   * Reads the workspace's exclusions whenever the agent's workspace changes, so a shared list waiting
   * for review is offered before the first run rather than after it.
   */
  private readonly exclusionsLoad: EffectRef = effect((): void => {
    const root: string | null = this.exclusionRoot();
    if (root !== null) {
      void this.exclusions.refresh(root);
    }
  });

  /**
   * Gets a value indicating whether tool calls render open (Expand Tool Calls).
   */
  protected readonly expandToolCalls: Signal<boolean> = this.settings.value('ai.expandToolCalls');

  /**
   * Gets a value indicating whether the agent's reasoning renders open (Expand Thinking).
   */
  protected readonly expandThinking: Signal<boolean> = this.settings.value('ai.expandThinking');

  /**
   * Holds the ids of the sub-agent lanes the user has opened.
   */
  private readonly openLanes: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  /**
   * Holds the transcript-performance probe (GitHub #408 instrumentation): times each rows rebuild and
   * counts how many transcript views are mounted at once (the Mission Control multiplier).
   */
  private readonly perf: AgentPerf = inject(AgentPerf);

  /**
   * Holds this component's own host element, whose place on screen decides whether the transcript is
   * rendered at all (see {@link onScreen}).
   */
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef) as ElementRef<HTMLElement>;

  /**
   * Holds the built data URIs of transcript images, keyed by the image itself (see {@link imageSrc}).
   */
  private readonly imageSrcCache: WeakMap<AiImageRef, string> = new WeakMap<AiImageRef, string>();

  /**
   * Holds whether this chat is actually on screen, which gates whether the transcript is built and
   * rendered at all.
   *
   * A hidden view costs what a shown one costs. Every open tab stays mounted — hidden with
   * `display: none`, not destroyed — so an agent tab sitting behind Mission Control kept rebuilding its
   * rows and patching its DOM on every streamed token for something nobody could see. Several
   * conversations streaming into several views each is what saturates the main thread, and a saturated
   * main thread is what makes typing crawl.
   *
   * The component works this out for itself, by watching its own host element, rather than being told
   * by an input. One conversation is shown by several surfaces at once — the agent tab, the docked
   * panel in the workspace, a Mission Control tile, a popped-out window — and each knows only its own
   * corner of the layout. Wiring the gate through the hosts meant every one of them had to pass the
   * right thing, and the ones that passed nothing rendered nothing: the docked agent panel showed an
   * empty transcript while the same conversation appeared in Mission Control. Nothing to forget is the
   * only way that stays fixed.
   *
   * It starts true and is only ever lowered by an observation, so a chat renders on its first frame and
   * in any environment without an {@link IntersectionObserver} (jsdom, chiefly) — the worst case is
   * that it costs what it did before, never that it goes blank.
   *
   * The transcript is safe to drop and rebuild because it is pure derived state — unlike Monaco or a
   * terminal, which is why those must stay mounted. The reader's distance from the tail is preserved
   * across the gate, so returning to a view lands where they left it.
   */
  private readonly onScreen: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Gets the identifier of the tab hosting this conversation, or undefined when not hosted by a tab
   * (e.g. the dockable agent panel).
   */
  public readonly tabId: InputSignal<string | undefined> = input<string | undefined>(undefined);

  /**
   * Gets a value indicating whether the hosting tab is the active tab.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets what this conversation's runs act on, which selects the tool set the providers expose: the
   * open editor document (`editor`, the default) or the owning terminal (`terminal`).
   */
  public readonly surface: InputSignal<AgentSurface> = input<AgentSurface>('editor');

  /**
   * Gets a value indicating whether this chat is a mirror of another host's conversation (a Mission
   * Control tile). A mirror drives the shared session but does not register as its own host, report its
   * pending requests again, or light the tab's attention dot — the origin already does.
   */
  public readonly mirror: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets a value indicating whether the prompt should take keyboard focus: each time it turns true
   * (the hosting tab or panel was opened, shown or focused) focus moves into the composer. Opt-in, so
   * a conversation docked beside an editor or terminal never takes focus from the tool it sits in.
   */
  public readonly promptFocus: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the sub-agent this chat shows on its own (#1678 spike): the `toolId` of the Task tool use that
   * started it, or undefined to show the whole conversation. Set by a host that gives a sub-agent a view
   * of its own (a Mission Control group, a board card); the user can also open one from its lane.
   */
  public readonly lane: InputSignal<string | undefined> = input<string | undefined>(undefined);

  /**
   * Holds the sub-agent the user opened on its own from its lane, or null for none.
   */
  protected readonly openedLane: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the sub-agent shown on its own — the host's, else the one the user opened — or null when the
   * whole conversation is shown. A sub-agent's view is read-only: it has no composer, because a
   * sub-agent takes no prompts from the user, only from the agent that started it.
   */
  protected readonly shownLane: Signal<string | null> = computed(
    (): string | null => this.lane() ?? this.openedLane(),
  );

  /**
   * References the composer, so the prompt can be focused when this conversation is shown.
   */
  private readonly composerRef: Signal<AgentComposer | undefined> = viewChild(AgentComposer);

  /**
   * Holds whether a pointer is pressed inside this chat. A press that focuses the hosting panel is
   * aimed at something in particular (a transcript selection, a button), so it is left to land rather
   * than having focus pulled into the prompt from under it.
   */
  private pressing: boolean = false;

  /**
   * Gets the factor the transcript and prompt text is scaled by, from the Conversation text size
   * setting; the styles read it as `--agent-text-scale`.
   */
  protected readonly textScale: Signal<number> = computed(
    (): number => CONVERSATION_TEXT_SCALES[this.settings.aiConversationTextSize()] ?? 1,
  );

  /**
   * References the scrolling message list, whose scroll position is followed as content streams in.
   */
  private readonly messagesRef: Signal<ElementRef<HTMLElement> | undefined> =
    viewChild<ElementRef<HTMLElement>>('messages');

  /**
   * References the tail marker at the end of the message list, whose place on screen is what "at the
   * bottom" means here.
   */
  private readonly tailRef: Signal<ElementRef<HTMLElement> | undefined> =
    viewChild<ElementRef<HTMLElement>>('tail');

  /**
   * Holds whether the tail marker is on screen — whether the list is really showing its bottom.
   *
   * Observed rather than calculated. `scrollHeight - scrollTop - clientHeight` is only as good as the
   * heights it sums, and rows below the fold are deliberately left at an estimate by
   * `content-visibility` (see agent-chat.scss), so the arithmetic reports a bottom that is not where
   * the bottom is. The browser is the only thing that knows, and this is it answering after layout.
   *
   * It is also what makes the pin self-correcting: a pin that lands short leaves this false, which
   * re-runs the pin against heights that have since been measured.
   */
  private readonly atTail: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Holds whether the transcript should follow its own output — the reader's intent, as distinct from
   * {@link atTail}, which is where the list happens to be sitting.
   *
   * Conflating the two is what kept ending the follow for the rest of a conversation. Anything that
   * moves the list away from the tail momentarily — a pin landing short of an under-measured bottom,
   * the browser settling a row's height, the transcript being dropped and rebuilt when its panel is
   * hidden — reads as "not at the bottom", and if that alone stopped the follow then the transcript
   * gave up on the first such event and never resumed. Only the reader can end the follow, and only by
   * scrolling away from the tail themselves.
   */
  private readonly following: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Holds when the reader last drove the list with a gesture of their own, which is what tells their
   * scrolling apart from this component's (see the listeners in agent-chat.html).
   */
  private lastGestureAt: number = 0;

  /**
   * Holds how many times the tail has been pinned for the current render, so chasing a bottom that
   * keeps moving stops at {@link MAX_PIN_PASSES} rather than spinning.
   */
  private pinPasses: number = 0;

  /**
   * Holds the rows the current pin budget belongs to, so that new content restarts it.
   */
  private pinnedRows: readonly TranscriptRow[] | null = null;

  /**
   * Holds how many of the most-recent top-level rows the list renders (see {@link CONVERSATION_WINDOW}).
   * Grows by {@link CONVERSATION_WINDOW_CHUNK} as the reader loads earlier history; only ever caps
   * rendering when the transcript is longer than the window.
   */
  private readonly windowSize: WritableSignal<number> = signal<number>(CONVERSATION_WINDOW);

  /**
   * Holds the reader's distance from the bottom of the list (px) captured just before earlier rows are
   * loaded, so their prepend can be absorbed by restoring that distance — keeping the viewport visually
   * still rather than jumping. Null when no load is pending.
   */
  private pendingScrollAnchor: number | null = null;

  /**
   * Holds the ids of the rows the browser has laid out at their real height at least once. A row not
   * in this set is rendered in full for a frame (see `agent__unmeasured` in agent-chat.scss) before it
   * is allowed to be skipped, so that `contain-intrinsic-size: auto` has a real size to remember for
   * it — a row that has never been laid out stands at a flat estimate instead, and every one of those
   * expanding to its real height as the reader scrolls back through it is a jump.
   */
  private readonly measured: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  /**
   * Holds whether a measuring frame is already scheduled, so a burst of renders schedules one.
   */
  private measuringScheduled: boolean = false;

  /**
   * Gets whether a row has been laid out at its real height at least once, for the template.
   * @param id The row identifier.
   * @returns Returns true when the row may be skipped for layout.
   */
  protected isMeasured(id: string): boolean {
    return this.measured().has(id);
  }

  /**
   * Holds how many times the tail has been asked for explicitly, so a jump can be told apart from the
   * ordinary follow and honoured even with the follow preference off.
   */
  private readonly pinRequests: WritableSignal<number> = signal<number>(0);

  /**
   * Holds the request count the pin effect has already served.
   */
  private appliedPinRequest: number = 0;

  /**
   * Holds each item's rendered word count, keyed by the item's identity. Items are immutable — a
   * text update replaces the object — so the cache self-invalidates, and unchanged thinking rows
   * stop re-splitting their whole text on every transcript rebuild.
   */
  private readonly wordCountCache: WeakMap<AgentItem, string> = new WeakMap<AgentItem, string>();

  /**
   * Renders a labelled word count for a block of text.
   * @param text The text to count.
   * @returns Returns the labelled count (for example, `12 words`).
   */
  private wordCountOf(text: string): string {
    const words: number = text
      .trim()
      .split(/\s+/)
      .filter((word: string): boolean => word.length > 0).length;
    return words === 1 ? '1 word' : `${words} words`;
  }

  /**
   * Renders a labelled word count for an item's text, memoized by item identity.
   * @param item The item whose text to count, or null for none.
   * @returns Returns the labelled count.
   */
  private wordCountFor(item: AgentItem | null): string {
    if (item === null) {
      return this.wordCountOf('');
    }
    let cached: string | undefined = this.wordCountCache.get(item);
    if (cached === undefined) {
      cached = this.wordCountOf(item.text);
      this.wordCountCache.set(item, cached);
    }
    return cached;
  }

  /**
   * Gets the transcript rendered in the message list: the conversation, or one sub-agent's part of it
   * while a sub-agent is shown on its own.
   */
  public readonly items: Signal<readonly AgentItem[]> = computed((): readonly AgentItem[] => {
    const lane: string | null = this.shownLane();
    return lane === null ? this.agent.items() : subAgentItems(this.agent.items(), lane);
  });

  /**
   * Gets the Task tool item that started the sub-agent shown on its own, or undefined when none is.
   */
  protected readonly laneTask: Signal<AgentItem | undefined> = computed(
    (): AgentItem | undefined => {
      const lane: string | null = this.shownLane();
      return lane === null ? undefined : subAgentOf(this.agent.items(), lane);
    },
  );

  /**
   * Gets the title of the sub-agent shown on its own: its type and what it was asked to do.
   */
  protected readonly laneTitle: Signal<string> = computed((): string => {
    const task: AgentItem | undefined = this.laneTask();
    const type: string = task?.agentType ?? 'Sub-agent';
    return task?.toolDetail ? `${type}: ${task.toolDetail}` : type;
  });

  /**
   * Opens a sub-agent's conversation on its own, in place of the whole conversation.
   * @param item The Task tool item that started the sub-agent.
   * @param event The click, kept from toggling the lane's disclosure it sits in.
   */
  protected openLane(item: AgentItem, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    if (item.toolId !== undefined) {
      this.openedLane.set(item.toolId);
    }
  }

  /**
   * Puts a user message back in the composer to edit and resend. Reached through the view child rather
   * than a template reference, because the composer is not rendered while a sub-agent is shown.
   * @param item The user message.
   */
  protected beginEdit(item: AgentItem): void {
    this.composerRef()?.beginEdit(item);
  }

  /**
   * Returns from a sub-agent's own view to the whole conversation.
   */
  protected closeLane(): void {
    this.openedLane.set(null);
  }

  /**
   * Gets a value indicating whether nothing is installed that could run a turn.
   *
   * The empty transcript says one of two quite different things, and telling a user to "ask the agent
   * anything" when there is no agent to ask is the worse of the two. Core ships no provider (#653), so
   * on a fresh install this is the first thing the view has to explain.
   */
  protected readonly hasNoProviders: Signal<boolean> = this.engine.hasNoProviders;

  /**
   * Gets whether a sub-agent lane's activity is on screen, and so needs building.
   * @param id The lane's row id.
   * @returns Returns true when the lane is open.
   */
  protected laneShown(id: string): boolean {
    return this.expandToolCalls() || this.openLanes().has(id);
  }

  /**
   * Records a sub-agent lane opening or closing.
   * @param id The lane's row id.
   * @param event The disclosure's toggle event.
   */
  protected onLaneToggle(id: string, event: Event): void {
    const open: boolean = (event.target as HTMLDetailsElement).open;
    this.openLanes.update((lanes: ReadonlySet<string>): ReadonlySet<string> => {
      const next: Set<string> = new Set<string>(lanes);
      if (open) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  /**
   * Opens the Plugin Manager, so the empty state is a way out rather than only an explanation.
   *
   * 🔑 It opens the manager rather than a connection editor, and that order is the doctrine: install a
   * provider, *then* choose it. Offering the choice first would be a dropdown with nothing in it.
   */
  protected openPluginManager(): void {
    this.tabs.open('plugin-manager');
  }

  /**
   * Gets a value indicating whether a run is in flight; while a sub-agent is shown on its own, whether
   * that sub-agent is still working, which can outlast the parent's turn when it runs in the background.
   */
  public readonly isRunning: Signal<boolean> = computed((): boolean =>
    this.shownLane() === null ? this.agent.isRunning() : subAgentWorking(this.laneTask()),
  );

  /**
   * Gets a value indicating whether the agent is waiting on the user (a permission decision or an
   * answer to a question).
   */
  public readonly awaitingDecision: Signal<boolean> = this.agent.awaitingDecision;

  /**
   * Gets the question the agent is currently waiting on, or undefined when none is pending. Read only
   * to reset the transcript's radio selection when a fresh question arrives.
   */
  public readonly pendingInput: Signal<AgentItem | undefined> = this.agent.pendingInput;

  /**
   * Holds the id of the transcript item whose text was just copied, driving the transient "Copied"
   * feedback on its button; null when none.
   */
  protected readonly copiedId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the timer that clears the transient copied feedback, or null when none is pending.
   */
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Holds the keys (`itemId:section`) of the raw tool payloads the user has revealed in full,
   * lifting their preview clip.
   */
  private readonly revealedPayloads: WritableSignal<ReadonlySet<string>> = signal<
    ReadonlySet<string>
  >(new Set<string>());

  /**
   * Gets the assistant item the Retry affordance sits under: the conversation's final top-level
   * assistant reply, provided a user message precedes it and no run is in flight. Null when there is
   * nothing to retry.
   */
  protected readonly retryTarget: Signal<{ assistantId: string; user: AgentItem } | null> =
    computed((): { assistantId: string; user: AgentItem } | null => {
      if (this.isRunning()) {
        return null;
      }
      const items: readonly AgentItem[] = this.items();
      let user: AgentItem | null = null;
      let assistantId: string | null = null;
      for (const item of items) {
        if (item.kind === 'user') {
          user = item;
          assistantId = null;
        } else if (item.kind === 'assistant' && item.parentToolId === undefined && user !== null) {
          assistantId = item.id;
        }
      }
      return user !== null && assistantId !== null ? { assistantId, user } : null;
    });

  /**
   * Gets the transcript prepared for rendering: each item plus the live working indicator, tagged with
   * timeline-rail connectivity and, for tool rows, a friendly label and technical name. The agent's
   * own activity (assistant text, reasoning, tool calls, and the working indicator) forms one
   * connected rail; the user's messages and permission prompts sit off it and break the line.
   *
   * Empty while the chat is not {@link onScreen}, which is the cheap half of the fix: a hidden view
   * neither builds rows nor renders them, so a streamed token costs it nothing at all. The gate sits
   * here rather than on the rendered rows so that the build itself is skipped too — `earlierCount`
   * reads this, so gating only the rendering would leave the per-flush build running unseen.
   */
  protected readonly transcript: Signal<{ rows: readonly TranscriptRow[]; total: number }> =
    computed((): { rows: readonly TranscriptRow[]; total: number } => {
      if (!this.onScreen()) {
        return { rows: [], total: 0 };
      }
      const items: readonly AgentItem[] = this.items();
      const showWorking: boolean = this.isRunning() && !this.awaitingDecision();
      const revealed: ReadonlySet<string> = this.revealedPayloads();
      // Sub-agent items nest under their spawning Task tool row (its lane) rather than the main rail.
      const children: Map<string, AgentItem[]> = new Map<string, AgentItem[]>();
      for (const item of items) {
        if (item.parentToolId !== undefined) {
          const list: AgentItem[] = children.get(item.parentToolId) ?? [];
          list.push(item);
          children.set(item.parentToolId, list);
        }
      }
      const base: RailEntry[] = items
        .filter((item: AgentItem): boolean => item.parentToolId === undefined)
        .map((item: AgentItem): RailEntry => ({ item, kind: item.kind }));
      const sequence: readonly RailEntry[] = showWorking
        ? [...base, { item: null, kind: 'working' }]
        : base;
      // Window at the entries level (step 2): build only the most-recent top-level rows, keeping the
      // working indicator (always the tail). Slicing before the O(rows) build bounds the rebuild — which
      // re-runs on every stream flush — to the window rather than the whole conversation.
      const size: number = this.windowSize();
      const windowed: readonly RailEntry[] =
        sequence.length <= size ? sequence : sequence.slice(sequence.length - size);
      // A thinking row is live while the run is still producing it (it is the newest item); it
      // streams into its disclosure and its collapsed summary reads as progress.
      const lastItemId: string | undefined = items[items.length - 1]?.id;
      const thinking: (entry: RailEntry) => boolean = (entry: RailEntry): boolean =>
        entry.kind === 'thinking';
      const thinkingLive: (entry: RailEntry) => boolean = (entry: RailEntry): boolean =>
        thinking(entry) && this.isRunning() && entry.item?.id === lastItemId;

      const wordCountFor: (item: AgentItem | null) => string = (item: AgentItem | null): string =>
        this.wordCountFor(item);

      // The rail is the agent's run, so everything but the user's own messages is on it. A notice is
      // machinery (#695) and reads as a chip beside a node. The prompt cards — permission, question,
      // edit decision, error — are steps in the run too: the agent stopping at a particular point to
      // ask, which only reads as such where the rail places it. Their outline is what marks them as
      // waiting on the user, not standing apart from the rail.
      const onRail: (kind: TranscriptRowKind) => boolean = (kind: TranscriptRowKind): boolean =>
        kind !== 'user';

      // A backgrounded tool is still live: its result came back the instant it backgrounded, but the
      // work carries on until the task settles. Treating it as finished is the lie #427 exists to fix.
      const running: (entry: RailEntry) => boolean = (entry: RailEntry): boolean =>
        entry.kind === 'tool' &&
        (entry.item?.toolState === 'running' || entry.item?.toolState === 'backgrounded');

      const nodeIconFor: (entry: RailEntry) => Icon = (entry: RailEntry): Icon => {
        switch (entry.kind) {
          case 'assistant':
            return Icon.AGENT;
          case 'thinking':
            return thinkingLive(entry) ? Icon.SPINNER : Icon.THINKING;
          case 'working':
            return Icon.SPINNER;
          case 'notice':
            return Icon.INFO;
          case 'permission':
            return Icon.PROMPT_PERMISSION;
          case 'input-request':
            return Icon.PROMPT_QUESTION;
          case 'edit-decision':
            return Icon.PROMPT_EDIT;
          case 'workspace-proposal':
            return Icon.WORKSPACE_PROPOSAL;
          case 'error':
            return Icon.PROMPT_ERROR;
          case 'tool':
            if (entry.item?.toolState === 'running' || entry.item?.toolState === 'backgrounded') {
              return Icon.SPINNER;
            }
            if (entry.item?.toolState === 'error') {
              return Icon.WARNING;
            }
            // A settled sub-agent (Task) row wears the sub-agent glyph, so lanes read differently
            // from ordinary tool chips on the rail; an ordinary tool wears its own, where it has one.
            return entry.item?.agentType !== undefined
              ? Icon.SUBAGENT
              : toolNodeIcon(entry.item?.toolName);
          default:
            return Icon.ACTION;
        }
      };

      // Prepares a Task tool item as a sub-agent lane, or returns undefined for an ordinary tool row
      // (no sub-agent type and no nested activity). The lane's own rows are built with the passed rail
      // builder so the sub-agent's activity is a real nested timeline, not a flattened list.
      const laneFor: (
        item: AgentItem,
        build: (entries: readonly RailEntry[]) => readonly TranscriptRow[],
      ) => LaneInfo | undefined = (
        item: AgentItem,
        build: (entries: readonly RailEntry[]) => readonly TranscriptRow[],
      ): LaneInfo | undefined => {
        const kids: readonly AgentItem[] = children.get(item.toolId ?? '') ?? [];
        if (item.agentType === undefined && kids.length === 0) {
          return undefined;
        }
        const tools: readonly AgentItem[] = kids.filter(
          (kid: AgentItem): boolean => kid.kind === 'tool',
        );
        const active: AgentItem | undefined = [...tools]
          .reverse()
          .find((tool: AgentItem): boolean => tool.toolState === 'running');
        const status: string =
          item.toolState === 'running'
            ? `${active !== undefined ? friendlyToolLabel(active.toolName) : 'Working'}…`
            : item.toolState === 'backgrounded'
              ? 'In background…'
              : item.toolState === 'error'
                ? 'Failed'
                : 'Done';
        const meta: string[] = [];
        if (tools.length > 0) {
          meta.push(tools.length === 1 ? '1 tool' : `${tools.length} tools`);
        }
        const tokens: number = item.agentTokens ?? 0;
        if (tokens > 0) {
          meta.push(`${formatTokens(tokens)} tokens`);
        }
        return {
          title: item.agentType ?? 'Sub-agent',
          status,
          meta: meta.join(', '),
          rows: this.laneShown(item.id)
            ? build(kids.map((kid: AgentItem): RailEntry => ({ item: kid, kind: kid.kind })))
            : [],
        };
      };

      // Builds a run of rail rows (the top-level transcript, or a sub-agent's nested activity). A
      // tool row that spawned a sub-agent carries a lane whose own rows are built by this same
      // function, so a sub-agent renders exactly like the parent — the same rail, nodes, expandable
      // tool rows, reasoning, and bubbles — nested to any depth. The `build` name lets the map
      // callback recurse without a forward reference.
      const buildRail: (entries: readonly RailEntry[]) => readonly TranscriptRow[] = function build(
        entries: readonly RailEntry[],
      ): readonly TranscriptRow[] {
        return entries.map((row: RailEntry, index: number): TranscriptRow => {
          const timeline: boolean = onRail(row.kind);
          const previous: RailEntry | undefined = entries[index - 1];
          const next: RailEntry | undefined = entries[index + 1];
          const lane: LaneInfo | undefined =
            row.kind === 'tool' && row.item !== null ? laneFor(row.item, build) : undefined;
          const stampAt: number | undefined = row.item?.createdAt;
          return {
            id: row.item?.id ?? 'working',
            kind: row.kind,
            item: row.item,
            ...(row.item === null || stampAt === undefined
              ? {}
              : { stamp: stampFor(row.item, stampAt), stampAt }),
            timeline,
            connectsUp: timeline && previous !== undefined && onRail(previous.kind),
            connectsDown: timeline && next !== undefined && onRail(next.kind),
            nodeIcon: nodeIconFor(row),
            nodeSpin: row.kind === 'working' || running(row) || thinkingLive(row),
            label:
              row.kind === 'tool'
                ? friendlyToolLabel(row.item?.toolName)
                : row.kind === 'notice'
                  ? row.item?.text
                  : thinking(row)
                    ? thinkingLive(row)
                      ? 'Thinking…'
                      : 'Thought process'
                    : undefined,
            meta: thinking(row) ? wordCountFor(row.item) : undefined,
            detail: row.kind === 'notice' ? row.item?.detail : undefined,
            tech: row.kind === 'tool' ? technicalToolName(row.item?.toolName) : undefined,
            lane,
            // Precompute the raw payload clips (step 3) so an expanded tool row never slices strings on
            // the change-detection path. Only non-empty payloads produce a view, matching the template's
            // previous truthiness gate.
            payloads:
              row.kind === 'tool' && row.item !== null
                ? {
                    ...(row.item.toolInput
                      ? {
                          input: buildPayloadView(
                            row.item.id,
                            'input',
                            row.item.toolInput,
                            revealed,
                          ),
                        }
                      : {}),
                    ...(row.item.toolOutput
                      ? {
                          output: buildPayloadView(
                            row.item.id,
                            'output',
                            row.item.toolOutput,
                            revealed,
                          ),
                        }
                      : {}),
                  }
                : undefined,
          };
        });
      };

      // Time the rebuild for the #408 transcript probe. Only the windowed rows are built (step 2), so
      // the cost is bounded by the window rather than the whole conversation; `items.length` records the
      // total the window was taken from.
      const start: number = performance.now();
      const built: readonly TranscriptRow[] = buildRail(windowed);
      this.perf.rowsBuilt(performance.now() - start, items.length, built.length);
      return { rows: built, total: sequence.length };
    });

  /**
   * Gets the rows actually rendered: the most-recent {@link windowSize} top-level rows, already built
   * by {@link transcript} (the window is applied before the build). Each row keeps its nested sub-agent
   * lane intact and stays anchored to the tail as the transcript grows, so streaming and
   * follow-the-tail are unaffected.
   */
  protected readonly windowedRows: Signal<readonly TranscriptRow[]> = computed(
    (): readonly TranscriptRow[] => this.transcript().rows,
  );

  /**
   * Gets how many older top-level rows are held back from the DOM — the count offered by the
   * "load earlier" affordance, and zero when the whole transcript is rendered.
   */
  protected readonly earlierCount: Signal<number> = computed((): number => {
    const built: { rows: readonly TranscriptRow[]; total: number } = this.transcript();
    return built.total - built.rows.length;
  });

  /**
   * Initializes a new instance of the {@link AgentChat} class, lighting the hosting tab's attention dot
   * while the conversation awaits a permission decision in the background.
   */
  public constructor() {
    // Count this transcript view against the live total (the Mission Control mount multiplier) for the
    // #408 probe, releasing it on teardown.
    this.perf.transcriptMounted();
    this.destroyRef.onDestroy((): void => this.perf.transcriptUnmounted());

    // Once rendered: before that its host is not yet in the window it shows in, and an observer made
    // for the wrong window never sees it on screen (#1587).
    afterNextRender((): void => this.watchOnScreen());
    // The tail marker is in this component's own view, so it exists only once that view has been
    // rendered — unlike the host element, which is there from construction.
    afterNextRender((): void => this.watchTail());

    // Put the caret in the prompt whenever the host shows this conversation, so it can be typed into
    // straight away. A mirror never takes focus: its origin is the conversation's home.
    effect((): void => {
      const composer: AgentComposer | undefined = this.composerRef();
      if (composer !== undefined && this.promptFocus() && !this.mirror() && !this.pressing) {
        untracked((): void => composer.focus());
      }
    });

    // The hosting tab's attention dot is not lit from here. It is driven centrally by
    // `AgentTabAttention` off the requests registry, which knows the owning tab for every live
    // conversation — including the surfaces whose dock panel never passed one down to this chat.

    // Hiding the transcript drops its DOM, so remember how far the reader was from the tail and put
    // them back there when it returns. Without this, coming back to a tab you had scrolled up in would
    // land at the top of the window; the anchor is the same "distance from the bottom" the load-earlier
    // restore uses, so returning to a tab behaves exactly as revealing older rows does.
    effect((): void => {
      const showing: boolean = this.onScreen();
      untracked((): void => {
        if (showing) {
          return;
        }
        const element: HTMLElement | undefined = this.messagesRef()?.nativeElement;
        // Following the tail there is nothing to preserve — the follow-the-tail effect re-pins on
        // return, which is both cheaper and more correct while the agent is still streaming.
        if (element !== undefined && !this.following()) {
          this.pendingScrollAnchor = element.scrollHeight - element.scrollTop;
        }
      });
    });

    // A surface asking for the tail — the ribbon's or the tool strip's Scroll to Bottom — pins this
    // transcript. Every surface showing the conversation answers, since they all show the same one.
    effect((): void => {
      const requested: number = this.conversation?.tailRequest() ?? 0;
      untracked((): void => {
        if (requested > 0) {
          this.scrollToBottom();
        }
      });
    });

    // A surface asking for the start. Stops following first: a reader who asked for the top does not
    // want the next streamed token to drag them back down.
    effect((): void => {
      const requested: number = this.conversation?.topRequest() ?? 0;
      untracked((): void => {
        if (requested > 0) {
          this.scrollToTop();
        }
      });
    });

    // A surface asking for the last thing the user sent, so a long answer can be read from the
    // question that prompted it.
    effect((): void => {
      const requested: number = this.conversation?.promptRequest() ?? 0;
      untracked((): void => {
        if (requested > 0) {
          this.scrollToLastPrompt();
        }
      });
    });

    // A surface asking for the next command that ran outside the sandbox (#1160): the status strip's
    // unsandboxed count, clicked.
    effect((): void => {
      const requested: number = this.conversation?.unsandboxedRequest() ?? 0;
      untracked((): void => {
        if (requested > 0) {
          this.revealNextUnsandboxed();
        }
      });
    });

    // Follow the tail: after each render that grows the transcript (streamed text, a new row, or the
    // working indicator), pin the list to the bottom while the preference is on and the reader has not
    // scrolled away. Reading the rendered rows re-runs this as the transcript streams.
    //
    // It also reads {@link atTail}, which is what makes it converge rather than fire once and hope. A
    // pin measures against `scrollHeight`, and `scrollHeight` under-reports while rows below the fold
    // stand at their estimated height — so a pin routinely lands short of the true bottom. Landing
    // short lays those rows out, which lowers `atTail`, which re-runs this against the heights the
    // browser has now measured. Each pass gets closer and the loop ends when the marker is in view.
    //
    // An explicit jump overrides the preference and the reader's position: it was asked for.
    afterRenderEffect((): void => {
      // Every dependency is read up front, unconditionally: an effect tracks only what it actually
      // reads, so a signal left unread behind an early return stops being able to re-run this at all.
      const rows: readonly TranscriptRow[] = this.windowedRows();
      const requested: number = this.pinRequests();
      const settled: boolean = this.atTail();
      const showing: boolean = this.onScreen();
      const wanted: boolean = this.settings.aiAutoScroll() && this.following();
      const element: HTMLElement | undefined = this.messagesRef()?.nativeElement;

      // Each render of new content gets a fresh budget: the passes are for converging on one bottom,
      // not a running total across a whole conversation.
      const grew: boolean = rows !== this.pinnedRows;
      if (grew) {
        this.pinnedRows = rows;
        this.pinPasses = 0;
      }

      // A surface with nothing rendered cannot answer a request — it has no bottom to jump to. Leaving
      // the request unapplied lets it be honoured for real when the surface comes back on screen,
      // rather than being consumed here and silently dropped.
      if (element === undefined || !showing) {
        return;
      }

      const explicit: boolean = requested !== this.appliedPinRequest;
      this.appliedPinRequest = requested;
      if (explicit) {
        // An explicit jump restores the follow: the reader has asked to be back at the tail, and a
        // transcript that jumped there and then refused to keep up would answer half the ask.
        this.following.set(true);
        this.pinPasses = 0;
      } else if (!wanted || this.pinPasses >= MAX_PIN_PASSES) {
        return;
      } else if (settled && !grew) {
        // The marker is in view and nothing has been added: the list is showing its bottom, so this is
        // where the converging loop stops. New content still pins even while the marker reads as in
        // view, because it was appended below it — waiting to be told what is already known would put
        // every streamed flush a frame behind.
        return;
      }

      this.pinPasses += 1;
      element.scrollTop = element.scrollHeight;
    });

    // After earlier rows are prepended, restore the reader's distance from the bottom so the content
    // they were reading stays put rather than jumping down by the height of the newly-revealed rows.
    afterRenderEffect((): void => {
      this.windowedRows();
      const anchor: number | null = this.pendingScrollAnchor;
      if (anchor === null) {
        return;
      }
      this.pendingScrollAnchor = null;
      // This effect is registered after the pin and so runs after it, which means it would otherwise
      // undo one. They should never both apply — an anchor is only taken while the reader is away from
      // the tail — but "should never" is how the two of them come to disagree, and the pin is the one
      // that answers a request the reader made just now.
      if (this.following()) {
        return;
      }
      const element: HTMLElement | undefined = this.messagesRef()?.nativeElement;
      if (element !== undefined) {
        element.scrollTop = element.scrollHeight - anchor;
      }
    });

    // Let every new row be laid out for real once before it may be skipped. Rows arrive unmeasured
    // (a freshly opened conversation, a batch of earlier history, a burst streamed in below the fold)
    // and render in full for a frame; two frames later they are marked measured, the class comes off,
    // and `content-visibility: auto` skips them from then on — now with a remembered real height
    // rather than the flat estimate. The cost is one layout of the new rows, once; the win is that
    // scrolling back through them no longer expands each one from a guess.
    afterRenderEffect((): void => {
      const rows: readonly TranscriptRow[] = this.windowedRows();
      const known: ReadonlySet<string> = untracked((): ReadonlySet<string> => this.measured());
      if (rows.every((row: TranscriptRow): boolean => known.has(row.id))) {
        return;
      }
      const view: WindowProxy & typeof globalThis = this.ownWindow();
      if (this.measuringScheduled || typeof view.requestAnimationFrame === 'undefined') {
        return;
      }
      this.measuringScheduled = true;
      // Two frames: the first lets the rows lay out and paint at their real size (which is when the
      // browser records the size it will remember), the second is when the class may safely come off.
      // The chat's own window's frames: another window's stop while it is covered (#1587).
      view.requestAnimationFrame((): void => {
        view.requestAnimationFrame((): void => {
          this.measuringScheduled = false;
          const current: readonly TranscriptRow[] = untracked((): readonly TranscriptRow[] =>
            this.windowedRows(),
          );
          this.measured.update((set: ReadonlySet<string>): ReadonlySet<string> => {
            const next: Set<string> = new Set<string>(set);
            for (const row of current) {
              next.add(row.id);
            }
            return next;
          });
        });
      });
    });
  }

  /**
   * Gets the display label this conversation is attributed to: the hosting tab's title, or a generic
   * panel name when there is no owning tab. Reactive, so a renamed tab updates its Mission Control
   * column and its requests-inbox heading.
   */
  private readonly hostLabel: Signal<string> = computed((): string => {
    const id: string | undefined = this.tabId();
    if (id !== undefined) {
      return this.tabs.tabs().find((tab: Tab): boolean => tab.id === id)?.title ?? 'Agent';
    }
    return 'Agent panel';
  });

  /**
   * Registers this conversation once its inputs are available: its pending requests with the app-wide
   * requests registry (the title strip's bell), and — when it owns a conversation — its live session
   * with {@link AgentHosts} so surfaces such as Mission Control can mirror the same transcript and run.
   * A mirror registers neither: the origin conversation already does, and a second registration would
   * double-count its requests and list it twice.
   */
  public ngOnInit(): void {
    if (this.mirror()) {
      return;
    }

    const unregisterRequests: () => void = this.requests.register({
      agent: this.agent,
      tabId: (): string | null => this.tabId() ?? null,
      label: (): string => this.hostLabel(),
    });
    this.destroyRef.onDestroy(unregisterRequests);

    if (this.conversation !== null) {
      const unregisterHost: () => void = this.hosts.register({
        tabId: this.tabId() ?? null,
        windowId: this.windowId,
        label: this.hostLabel,
        surface: this.surface(),
        agent: this.agent,
        conversation: this.conversation,
        isActive: this.isActive,
      });
      this.destroyRef.onDestroy(unregisterHost);
    }
  }

  /**
   * Gets the window the chat is shown in, whose observers and frames it must use: with several Studio
   * windows (#1587) that is not always the one the app runs in.
   * @returns Returns the window.
   */
  private ownWindow(): WindowProxy & typeof globalThis {
    return this.host.nativeElement.ownerDocument.defaultView ?? window;
  }

  /**
   * Watches this chat's own host element and records whether it is on screen, which is what gates the
   * transcript (see {@link onScreen}).
   *
   * An {@link IntersectionObserver} is the whole mechanism: a view in a hidden tab is `display: none`,
   * a panel in an inactive dock stack is not laid out, and a tile scrolled out of Mission Control is
   * off the viewport — all three report the same way, and none of them needs a host to know it or say
   * so. Where there is no observer the chat simply stays shown.
   */
  private watchOnScreen(): void {
    const view: WindowProxy & typeof globalThis = this.ownWindow();
    if (typeof view.IntersectionObserver === 'undefined') {
      return;
    }
    // The chat's own window's observer: one made by another window judges against that window's
    // page, where a chat in a second Studio window is never on screen (#1587).
    const observer: IntersectionObserver = new view.IntersectionObserver(
      (entries: readonly IntersectionObserverEntry[]): void => {
        const latest: IntersectionObserverEntry | undefined = entries[entries.length - 1];
        if (latest !== undefined) {
          this.onScreen.set(latest.isIntersecting);
        }
      },
    );
    observer.observe(this.host.nativeElement);
    this.destroyRef.onDestroy((): void => observer.disconnect());
  }

  /**
   * Watches the tail marker, which is what decides whether the list is showing its bottom and whether
   * the transcript should still be following it (see {@link atTail} and {@link following}).
   *
   * Arriving at the tail always resumes the follow: being at the bottom of a conversation is the whole
   * of what "follow it" asks for, however the reader got there. Leaving the tail only ends the follow
   * when the reader's own hands did it — a pin landing short, a row settling to its real height or a
   * hidden panel rebuilding its rows all leave the tail too, and treating those as the reader walking
   * away is what stopped the transcript following its output.
   */
  private watchTail(): void {
    const element: HTMLElement | undefined = this.tailRef()?.nativeElement;
    const root: HTMLElement | undefined = this.messagesRef()?.nativeElement;
    const view: WindowProxy & typeof globalThis = this.ownWindow();
    if (typeof view.IntersectionObserver === 'undefined' || element === undefined) {
      return;
    }
    const observer: IntersectionObserver = new view.IntersectionObserver(
      (entries: readonly IntersectionObserverEntry[]): void => {
        const latest: IntersectionObserverEntry | undefined = entries[entries.length - 1];
        if (latest === undefined) {
          return;
        }
        this.atTail.set(latest.isIntersecting);
        if (latest.isIntersecting) {
          this.following.set(true);
        } else if (performance.now() - this.lastGestureAt < READER_GESTURE_WINDOW_MS) {
          this.following.set(false);
        }
      },
      // The list itself is the viewport the marker is judged against, grown at the bottom by the same
      // tolerance the old arithmetic allowed, so "as good as at the bottom" still counts as there.
      { root: root ?? null, rootMargin: `0px 0px ${BOTTOM_THRESHOLD_PX}px 0px` },
    );
    observer.observe(element);
    this.destroyRef.onDestroy((): void => observer.disconnect());
  }

  /**
   * Records that the reader has just driven the list themselves, which is what allows a departure from
   * the tail to end the follow (see {@link watchTail}).
   *
   * A gesture is the only honest signal available. A programmatic scroll raises a `scroll` event that
   * is indistinguishable from the reader's, which is why guessing from scroll events kept mistaking
   * the transcript's own pin for the reader leaving — but nothing this component does produces a
   * wheel, a touch, a key or a pointer press.
   */
  public onReaderGesture(): void {
    this.lastGestureAt = performance.now();
  }

  /**
   * Reveals earlier history when the reader reaches the top of the message list.
   * @param element The scrolling message list.
   */
  public onScroll(element: HTMLElement): void {
    // Reaching the top pulls the next batch of older rows into view, keeping the scroll position
    // stable (see the anchor-restore effect). Guarded so the restore's landing does not re-trigger.
    if (
      element.scrollTop <= TOP_THRESHOLD_PX &&
      this.earlierCount() > 0 &&
      this.pendingScrollAnchor === null
    ) {
      this.showEarlier(element);
    }
  }

  /**
   * Reveals the next batch of older rows, anchoring the scroll position to the bottom so the prepend
   * does not shift what the reader is looking at.
   * @param element The scrolling message list, when a scroll position should be preserved.
   */
  public showEarlier(element?: HTMLElement): void {
    const list: HTMLElement | undefined = element ?? this.messagesRef()?.nativeElement;
    this.pendingScrollAnchor = list !== undefined ? list.scrollHeight - list.scrollTop : null;
    this.windowSize.update((size: number): number => size + CONVERSATION_WINDOW_CHUNK);
  }

  /**
   * Jumps the transcript to its latest message and resumes following the tail, whatever the reader's
   * scroll position and whatever the follow preference — this is asked for explicitly, by the ribbon's
   * or the tool strip's Scroll to Bottom.
   */
  public scrollToBottom(): void {
    this.following.set(true);
    this.pinRequests.update((count: number): number => count + 1);
  }

  /**
   * Scrolls the transcript to its first message.
   *
   * Stops following the tail, because the two are opposites: leaving it on would let the next streamed
   * token pin the list straight back to the bottom, and the jump would look like it had failed.
   */
  public scrollToTop(): void {
    this.following.set(false);
    const container: HTMLElement | undefined = this.messagesRef()?.nativeElement;
    if (container !== undefined) {
      // Assigned rather than `scrollTo`, matching how the rest of this component moves the scroller.
      container.scrollTop = 0;
    }
  }

  /**
   * Scrolls the transcript to the most recent message the user sent.
   *
   * Finds the row in the DOM rather than by index: the transcript renders a window over a long
   * conversation, so the last prompt is only reachable when it is one of the rows on screen. When it
   * is not — the reader is far enough back that no prompt is rendered — this does nothing rather than
   * scrolling somewhere arbitrary.
   */
  public scrollToLastPrompt(): void {
    this.following.set(false);
    const container: HTMLElement | undefined = this.messagesRef()?.nativeElement;
    if (container === undefined) {
      return;
    }
    const prompts: NodeListOf<HTMLElement> =
      container.querySelectorAll<HTMLElement>('[data-user-row]');
    const last: HTMLElement | undefined = prompts[prompts.length - 1];
    if (last === undefined) {
      return;
    }
    // Measured against the container rather than passed to `scrollIntoView`, which would also scroll
    // whatever the panel itself sits inside.
    container.scrollTop = last.offsetTop - container.offsetTop;
  }

  /**
   * Steps the transcript to the next command that ran outside the OS sandbox, wrapping round after the
   * last, and highlights its row for a moment (#1160). Stops following the tail first, as the other
   * jumps do.
   *
   * The rows are found in the DOM, in transcript order. When the window leaves some of those commands
   * in older history, the window is opened to the whole conversation once and the step waits for that
   * render, so every one of them can be reached; a command inside a collapsed sub-agent lane is not on
   * screen to step to, and is passed over.
   */
  public revealNextUnsandboxed(): void {
    this.following.set(false);
    const container: HTMLElement | undefined = this.messagesRef()?.nativeElement;
    if (container === undefined) {
      return;
    }
    const rendered: number = container.querySelectorAll('[data-unsandboxed]').length;
    if (rendered < this.agent.unsandboxedRuns() && this.earlierCount() > 0) {
      this.windowSize.set(Number.MAX_SAFE_INTEGER);
      afterNextRender((): void => this.stepToNextUnsandboxed(container), {
        injector: this.injector,
      });
      return;
    }
    this.stepToNextUnsandboxed(container);
  }

  /**
   * Scrolls to and highlights the unsandboxed run after the last one stepped to, or the first.
   * @param container The transcript's scroller.
   */
  private stepToNextUnsandboxed(container: HTMLElement): void {
    const rows: readonly HTMLElement[] = [
      ...container.querySelectorAll<HTMLElement>('[data-unsandboxed]'),
    ];
    if (rows.length === 0) {
      return;
    }
    const current: number = rows.findIndex(
      (row: HTMLElement): boolean => row.dataset['unsandboxed'] === this.unsandboxedCursor,
    );
    const next: HTMLElement = rows[(current + 1) % rows.length];
    this.unsandboxedCursor = next.dataset['unsandboxed'] ?? null;
    // Measured against the container rather than passed to `scrollIntoView`, which would also scroll
    // whatever the panel itself sits inside; a little space above keeps the row off the very edge.
    container.scrollTop +=
      next.getBoundingClientRect().top - container.getBoundingClientRect().top - 16;
    for (const row of rows) {
      row.classList.remove('agent__row--flash');
    }
    next.classList.add('agent__row--flash');
    if (this.flashTimer !== null) {
      clearTimeout(this.flashTimer);
    }
    this.flashTimer = setTimeout((): void => next.classList.remove('agent__row--flash'), 1600);
  }

  /**
   * Re-pins the transcript to the tail when the composer dispatches a message, even if the reader had
   * scrolled up to read back.
   */
  public onSent(): void {
    this.following.set(true);
  }

  /**
   * Spells out when an entry arrived as its stamp is hovered (#1419): the full date and time, and how
   * long ago. Written on hover rather than bound, so "how long ago" is true when it is read rather than
   * when the row was last rendered.
   * @param event The pointer entering the stamp.
   * @param at When the entry arrived, in epoch milliseconds.
   */
  protected showWhen(event: PointerEvent, at: number): void {
    (event.currentTarget as HTMLElement).title = fullTime(at);
  }

  /**
   * Copies a transcript item's raw text (the markdown source, not the rendered HTML) to the
   * clipboard, flashing a transient "Copied" state on its button.
   * @param item The user or assistant item to copy.
   */
  public copy(item: AgentItem): void {
    void navigator.clipboard.writeText(item.text).then((): void => {
      this.copiedId.set(item.id);
      if (this.copiedTimer !== null) {
        clearTimeout(this.copiedTimer);
      }
      this.copiedTimer = setTimeout((): void => this.copiedId.set(null), 1500);
    });
  }

  /**
   * Answers a pending agent question: a suggested choice's label, or null when the user skips it and
   * the agent continues without an answer.
   * @param item The input-request item.
   * @param answer The answer, or null.
   */
  public answerInput(item: AgentItem, answer: string | null): void {
    this.agent.respondInput(item, answer);
  }

  /**
   * Reveals a clipped payload in full.
   * @param itemId The tool item's id.
   * @param section Which payload of the item to reveal.
   */
  public revealPayload(itemId: string, section: 'input' | 'output'): void {
    this.revealedPayloads.update((keys: ReadonlySet<string>): ReadonlySet<string> => {
      const next: Set<string> = new Set<string>(keys);
      next.add(`${itemId}:${section}`);
      return next;
    });
  }

  /**
   * Builds the data URI for a transcript image thumbnail, reusing an earlier build for the same
   * image. The template calls this per change-detection pass, and re-concatenating a screenshot's
   * base64 payload on every streaming flush allocated megabytes for strings that never change;
   * keying on the image object itself (transcript images are stable identities) makes the repeat
   * calls free, and a `WeakMap` lets a pruned transcript release its URIs with its images.
   * @param image The image.
   * @returns Returns the data URI.
   */
  public imageSrc(image: AiImageRef): string {
    let src: string | undefined = this.imageSrcCache.get(image);
    if (src === undefined) {
      src = `data:${image.mediaType};base64,${image.data}`;
      this.imageSrcCache.set(image, src);
    }
    return src;
  }

  /**
   * Retries the conversation's final turn: rewinds to the last user message and resends it
   * unchanged, replacing the final reply with a fresh one (the original line stays in History).
   */
  public retryLast(): void {
    const target: { assistantId: string; user: AgentItem } | null = this.retryTarget();
    if (target !== null) {
      this.agent.rewind(target.user, target.user.text, this.tabId(), this.surface());
      this.following.set(true);
    }
  }

  /**
   * Retries the failed turn an error item records.
   * @param item The error item.
   */
  public retry(item: AgentItem): void {
    this.agent.retry(item, this.tabId(), this.surface());
    // A fresh turn re-pins to the bottom even if the reader had scrolled up to read back.
    this.following.set(true);
  }

  /**
   * Answers a pending permission prompt, carrying how long the card said to remember a grant.
   * @param item The permission item.
   * @param answer The user's answer.
   */
  public respond(item: AgentItem, answer: PermissionAnswer): void {
    this.agent.respondPermission(item, answer.granted, answer.remember);
  }

  /**
   * Answers a pending edit-decision card.
   * @param item The edit-decision item.
   * @param choice The user's decision.
   */
  public decide(item: AgentItem, choice: AiEditDecision): void {
    this.agent.respondEditDecision(item, choice);
  }

  /**
   * Records a press inside this chat, so showing the conversation leaves focus where it lands.
   */
  @HostListener('pointerdown')
  public onPointerDown(): void {
    this.pressing = true;
  }

  /**
   * Clears the press record once the pointer is released anywhere.
   */
  @HostListener('document:pointerup')
  @HostListener('document:pointercancel')
  public onPointerUp(): void {
    this.pressing = false;
  }

  /**
   * Opens links in agent output in the OS browser instead of navigating the app window.
   * @param event The click event.
   */
  @HostListener('click', ['$event'])
  public onClick(event: MouseEvent): void {
    const anchor: HTMLAnchorElement | null =
      event.target instanceof Element ? event.target.closest('a') : null;
    const href: string | undefined = anchor?.href;
    if (href === undefined || href.length === 0) {
      return;
    }
    event.preventDefault();
    void this.shell.openExternal(href);
  }

  /**
   * Gets the workspace this conversation's agent works in, whose exclusions apply to it. Read through
   * each time rather than memoised: the agent resolves it from signals of its own.
   * @returns Returns the workspace root, or null for none.
   */
  protected exclusionRoot(): string | null {
    return this.agent.runWorkspaceRoot();
  }

  /**
   * Gets the pattern to offer excluding, for a shell command that failed the way a toolchain does
   * when it cannot run inside the sandbox at all (a crash naming dyld or SIGABRT), or null when there
   * is nothing to offer: another tool, another failure, one that already ran outside, or no workspace.
   * @param item The tool call.
   * @returns Returns the pattern, or null.
   */
  protected exclusionOffer(item: AgentItem): string | null {
    if (
      item.toolName !== 'Bash' ||
      item.toolState !== 'error' ||
      item.toolUnsandboxed !== undefined ||
      this.exclusionRoot() === null ||
      (item.toolId !== undefined && this.excludedFrom().has(item.toolId)) ||
      !looksLikeSandboxCrash(item.toolOutput ?? '')
    ) {
      return null;
    }
    return suggestExcludedCommand(item.toolDetail ?? '');
  }

  /**
   * Excludes a crashed command's pattern for this workspace, for this user only: the private list,
   * since one click is no place to decide for a team.
   * @param item The tool call.
   * @param pattern The pattern offered.
   */
  protected excludeForWorkspace(item: AgentItem, pattern: string): void {
    const root: string | null = this.exclusionRoot();
    if (root === null) {
      return;
    }
    if (item.toolId !== undefined) {
      const id: string = item.toolId;
      this.excludedFrom.update((current: ReadonlySet<string>): ReadonlySet<string> =>
        new Set<string>(current).add(id),
      );
    }
    void this.exclusions.excludeForWorkspace(root, pattern);
  }

  /**
   * Allows the workspace's shared exclusions as listed: they apply until the list changes.
   */
  protected allowSharedExclusions(): void {
    const root: string | null = this.exclusionRoot();
    if (root !== null) {
      void this.exclusions.review(root, this.pendingExclusions());
    }
  }

  /**
   * Puts the review off for this session: the shared exclusions stay ignored.
   */
  protected postponeSharedExclusions(): void {
    const root: string | null = this.exclusionRoot();
    if (root !== null) {
      this.exclusions.snooze(root);
    }
  }
}

/**
 * Builds a row's stamp (#1419): the clock time it arrived, and for a tool call that has finished, how
 * long it took first.
 * @param item The row's transcript entry.
 * @param createdAt When it arrived, in epoch milliseconds.
 * @returns Returns the stamp, such as `14:32:07` or `12.4 s · 14:32:07`.
 */
function stampFor(item: AgentItem, createdAt: number): string {
  const time: string = clockTime(createdAt);
  return item.kind === 'tool' && item.endedAt !== undefined
    ? `${formatDuration(Math.max(0, item.endedAt - createdAt))} · ${time}`
    : time;
}
