import { computed, signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import type {
  AgentContextRef,
  AgentSurface,
  AiEditDecision,
  AiEffort,
  AiImageRef,
  AiPermissionRemember,
  AiProviderId,
  AiProviderInfo,
  AiSlashCommand,
} from '@shared/api/ai-types';
import type { AgentMode } from '@shared/api/ai-types';
import {
  Agent,
  AgentItem,
  AgentQueuedMessage,
  AgentTask,
} from '@shared/angular/services/agent/agent';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import { AgentExclusions } from '@shared/angular/services/agent-exclusions/agent-exclusions';
import { AgentEngine } from '@shared/angular/services/agent-engine/agent-engine';
import { Search } from '@shared/angular/services/search/search';
import { Settings } from '@shared/angular/services/settings/settings';
import { FakeIntersectionObserver } from '@shared/angular/testing/fake-intersection-observer';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import { AgentChat } from './agent-chat';

describe('AgentChat', () => {
  let component: AgentChat;
  let fixture: ComponentFixture<AgentChat>;
  let sent: string[];
  let stopped: number;
  let contextPaths: WritableSignal<readonly AgentContextRef[]>;
  let removed: string[];
  let pendingInput: WritableSignal<AgentItem | undefined>;
  let inputAnswers: { id: string; answer: string | null }[];
  let editDecisions: { id: string; choice: AiEditDecision }[];
  let items: WritableSignal<readonly AgentItem[]>;
  let running: WritableSignal<boolean>;
  let awaiting: WritableSignal<boolean>;
  let retried: string[];
  let queued: WritableSignal<readonly AgentQueuedMessage[]>;
  let removedQueued: string[];
  let permissionResponses: { id: string; granted: boolean; remember?: AiPermissionRemember }[];

  let rewinds: { id: string; text: string }[];
  let sentImages: (readonly AiImageRef[])[];
  let providers: WritableSignal<readonly AiProviderInfo[]>;
  let hasNoProviders: WritableSignal<boolean>;
  let discoveredCommands: WritableSignal<readonly AiSlashCommand[]>;
  let pendingContextTokens: WritableSignal<number>;
  let contextTokens: WritableSignal<number>;
  let contextWindow: WritableSignal<number>;
  let compacted: number;
  let clearedChats: number;
  let modeChanges: AgentMode[];
  let effortChanges: (AiEffort | null)[];
  let attachedContext: AgentContextRef[];
  let conversationDraft: WritableSignal<string>;
  let tailRequest: WritableSignal<number>;
  let topRequest: WritableSignal<number>;
  let promptRequest: WritableSignal<number>;
  let unsandboxedRequest: WritableSignal<number>;
  // The chat decides for itself whether it is on screen by watching its own host element, which jsdom
  // cannot answer; this puts those observations under the test's control.
  let observers: FakeIntersectionObserver;
  // The workspace the agent works in, and what its excluded commands do (#1163).
  let workspaceRoot: string | null;
  let pendingShared: WritableSignal<readonly string[]>;
  let exclusionCalls: string[];

  beforeEach(async () => {
    localStorage.clear();
    observers = FakeIntersectionObserver.install();
    workspaceRoot = null;
    pendingShared = signal<readonly string[]>([]);
    exclusionCalls = [];
    conversationDraft = signal<string>('');
    tailRequest = signal<number>(0);
    topRequest = signal<number>(0);
    promptRequest = signal<number>(0);
    unsandboxedRequest = signal<number>(0);
    compacted = 0;
    clearedChats = 0;
    modeChanges = [];
    effortChanges = [];
    attachedContext = [];
    retried = [];
    rewinds = [];
    sentImages = [];
    queued = signal<readonly AgentQueuedMessage[]>([]);
    removedQueued = [];
    providers = signal<readonly AiProviderInfo[]>([
      {
        id: 'claude',
        label: 'Claude (Agent SDK)',
        available: true,
        detail: 'ok',
        models: [],
        defaultModelId: 'claude-opus-4-8',
        supportsImages: true,
      },
    ]);
    discoveredCommands = signal<readonly AiSlashCommand[]>([]);
    permissionResponses = [];
    sent = [];
    stopped = 0;
    contextPaths = signal<readonly AgentContextRef[]>([]);
    removed = [];
    pendingInput = signal<AgentItem | undefined>(undefined);
    inputAnswers = [];
    editDecisions = [];
    items = signal<readonly AgentItem[]>([]);
    running = signal<boolean>(false);
    awaiting = signal<boolean>(false);
    pendingContextTokens = signal<number>(0);
    contextTokens = signal<number>(0);
    contextWindow = signal<number>(0);
    const agentStub: Partial<Agent> = {
      // The composer hosts the conversation-scoped tasks menu, which reads the live-task list.
      tasks: signal<readonly AgentTask[]>([]),
      items,
      unsandboxedRuns: computed(
        (): number =>
          items().filter((item: AgentItem): boolean => item.toolUnsandboxed !== undefined).length,
      ),
      isRunning: running,
      awaitingDecision: awaiting,
      pendingInput,
      contextTokens,
      contextWindow,
      costUsd: signal<number>(0),
      billedPerToken: signal<boolean>(true),
      pendingContextTokens,
      contextPaths,
      send: (
        text: string,
        _tab?: string,
        _surface?: AgentSurface,
        images: readonly AiImageRef[] = [],
      ): void => {
        sent.push(text);
        sentImages.push(images);
      },
      stop: (): void => void (stopped += 1),
      removeContext: (path: string): void => void removed.push(path),
      respondPermission: (
        item: AgentItem,
        granted: boolean,
        remember?: AiPermissionRemember,
      ): void =>
        void permissionResponses.push(
          remember === undefined ? { id: item.id, granted } : { id: item.id, granted, remember },
        ),
      respondInput: (item: AgentItem, answer: string | null): void =>
        void inputAnswers.push({ id: item.id, answer }),
      respondEditDecision: (item: AgentItem, choice: AiEditDecision): void =>
        void editDecisions.push({ id: item.id, choice }),
      retry: (item: AgentItem): void => void retried.push(item.id),
      rewind: (item: AgentItem, text: string): void => void rewinds.push({ id: item.id, text }),
      provider: signal<AiProviderId>('claude'),
      mode: signal<AgentMode>('agent'),
      effort: signal<AiEffort | null>(null),
      effectiveEffort: signal<AiEffort | null>(null),
      compactOffered: signal<boolean>(false),
      dismissCompactOffer: (): void => undefined,
      discoveredCommands,
      compact: (): void => void (compacted += 1),
      clear: (): void => void (clearedChats += 1),
      setMode: (value: AgentMode): void => void modeChanges.push(value),
      setEffort: (value: AiEffort | null): void => void effortChanges.push(value),
      runWorkspaceRoot: (): string | null => workspaceRoot,
      attachContext: (ref: AgentContextRef): void => void attachedContext.push(ref),
      needsLogin: signal<boolean>(false),
      supportsSignIn: signal<boolean>(false),
      signInName: signal<string>('Claude'),
      signInRequest: (): null => null,
      dismissLoginPrompt: (): void => undefined,
      onLoginSucceeded: (): void => undefined,
      promptLogin: (): void => undefined,
      logout: (): Promise<void> => Promise.resolve(),
      queued,
      removeQueued: (id: string): void => void removedQueued.push(id),
      takeQueued: (id: string): string | null => {
        const entry: AgentQueuedMessage | undefined = queued().find(
          (candidate: AgentQueuedMessage): boolean => candidate.id === id,
        );
        if (entry === undefined) {
          return null;
        }
        queued.set(
          queued().filter((candidate: AgentQueuedMessage): boolean => candidate.id !== id),
        );
        return entry.text;
      },
    };

    hasNoProviders = signal<boolean>(false);
    const engineStub: Partial<AgentEngine> = {
      providers,
      hasNoProviders,
      provider: signal<AiProviderId>('claude'),
      connection: (): undefined => undefined,
    };

    const workspaceStub: unknown = { root: signal<{ path: string } | null>({ path: '/repo' }) };
    const searchStub: Partial<Search> = {
      listFiles: (): Promise<readonly string[]> =>
        Promise.resolve(['src/main.ts', 'README.md', 'src/app/main-menu.ts']),
    };

    await TestBed.configureTestingModule({
      imports: [AgentChat],
      providers: [
        { provide: AgentEngine, useValue: engineStub },
        { provide: Workspace, useValue: workspaceStub },
        { provide: Search, useValue: searchStub },
        {
          provide: AgentExclusions,
          useValue: {
            pendingReview: (root: string | null): readonly string[] =>
              root === null ? [] : pendingShared(),
            refresh: (): Promise<void> => Promise.resolve(),
            excludeForWorkspace: (root: string, pattern: string): Promise<void> => {
              exclusionCalls.push(`exclude ${root} ${pattern}`);
              return Promise.resolve();
            },
            review: (root: string, patterns: readonly string[]): Promise<void> => {
              exclusionCalls.push(`review ${root} ${patterns.join(',')}`);
              pendingShared.set([]);
              return Promise.resolve();
            },
            snooze: (root: string): void => {
              exclusionCalls.push(`snooze ${root}`);
              pendingShared.set([]);
            },
          } as unknown as AgentExclusions,
        },
        // A host conversation carrying the persistent composer draft, so the chat's draft is backed by
        // it exactly as it is in the app (the source of the survives-remount behaviour below).
        {
          provide: AgentConversation,
          useValue: {
            draft: conversationDraft,
            tailRequest: tailRequest.asReadonly(),
            topRequest: topRequest.asReadonly(),
            promptRequest: promptRequest.asReadonly(),
            unsandboxedRequest: unsandboxedRequest.asReadonly(),
          } as unknown as AgentConversation,
        },
      ],
    })
      .overrideComponent(AgentChat, {
        set: { providers: [{ provide: Agent, useValue: agentStub }] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(AgentChat);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => {
    observers.uninstall();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('stamps_eachTimedEntry_withItsClockTime_andAFinishedToolCallWithItsDuration', () => {
    // #1419. Built from local time, as the stamp is, so the test holds in any time zone.
    const at: number = new Date(2026, 10, 10, 14, 32, 7).getTime();
    items.set([
      { id: 'item-1', kind: 'user', text: 'Fix the login redirect', createdAt: at },
      {
        id: 'item-2',
        kind: 'tool',
        text: '',
        toolId: 't1',
        toolName: 'Bash',
        toolState: 'ok',
        createdAt: at + 4000,
        endedAt: at + 16_400,
      },
      // Saved before entries were timed: no stamp rather than a made-up one.
      { id: 'item-3', kind: 'assistant', text: 'Done.' },
    ]);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(
      Array.from(host.querySelectorAll('.agent__stamp')).map(
        (stamp: Element): string => stamp.textContent?.trim() ?? '',
      ),
    ).toEqual(['14:32:07', '12.4 s · 14:32:11']);
  });

  it('stamp_whenHovered_spellsOutTheDateAndHowLongAgo', () => {
    const at: number = Date.now() - 4 * 60_000;
    items.set([{ id: 'item-1', kind: 'assistant', text: 'Done.', createdAt: at }]);
    fixture.detectChanges();
    const stamp: HTMLElement = (fixture.nativeElement as HTMLElement).querySelector(
      '.agent__stamp',
    )!;

    stamp.dispatchEvent(new PointerEvent('pointerenter'));

    expect(stamp.title).toContain('4 minutes ago');
  });

  describe('excluded commands (#1163)', () => {
    /**
     * Builds a failed shell call, as the transcript holds one.
     * @param output What the command printed.
     * @param overrides The fields to change.
     * @returns Returns the item.
     */
    function failedShell(output: string, overrides: Partial<AgentItem> = {}): AgentItem {
      return {
        id: 't1',
        kind: 'tool',
        text: '',
        toolId: 'toolu_1',
        toolName: 'Bash',
        toolDetail: 'npx ng test --watch=false',
        toolState: 'error',
        toolOutput: output,
        ...overrides,
      };
    }

    /**
     * Reads the chat's protected exclusion offer.
     * @param item The tool call.
     * @returns Returns the pattern offered, or null.
     */
    function offerFor(item: AgentItem): string | null {
      return (
        component as unknown as { exclusionOffer: (item: AgentItem) => string | null }
      ).exclusionOffer(item);
    }

    it('offersToExcludeACommand_thatCrashedTheWayTheSandboxMakesItCrash', () => {
      workspaceRoot = '/work/studio';

      expect(offerFor(failedShell('dyld[812]: Library not loaded\nAbort trap: 6'))).toBe(
        'npx ng:*',
      );
    });

    it.each<[string, Partial<AgentItem>, string]>([
      ['anotherFailure', {}, 'npm ERR! missing script: test'],
      ['aCommandThatRanOutside', { toolUnsandboxed: 'Ran outside.' }, 'Abort trap: 6'],
      ['anotherTool', { toolName: 'Write' }, 'Abort trap: 6'],
      ['aCommandThatSucceeded', { toolState: 'ok' }, 'Abort trap: 6'],
    ])('offersNothing_for %s', (_label: string, overrides: Partial<AgentItem>, output: string) => {
      workspaceRoot = '/work/studio';

      expect(offerFor(failedShell(output, overrides))).toBeNull();
    });

    it('offersNothing_withoutAWorkspace', () => {
      expect(offerFor(failedShell('Abort trap: 6'))).toBeNull();
    });

    it('excludesForThisWorkspaceOnly_andDoesNotOfferTheSameCallTwice', () => {
      workspaceRoot = '/work/studio';
      const item: AgentItem = failedShell('Abort trap: 6');

      (
        component as unknown as {
          excludeForWorkspace: (item: AgentItem, pattern: string) => void;
        }
      ).excludeForWorkspace(item, 'npx ng:*');

      expect(exclusionCalls).toEqual(['exclude /work/studio npx ng:*']);
      expect(offerFor(item)).toBeNull();
    });

    it('asksAboveTheComposer_beforeARepositorysSharedListApplies', async () => {
      workspaceRoot = '/work/studio';
      pendingShared.set(['make build']);
      fixture = TestBed.createComponent(AgentChat);
      await fixture.whenStable();
      const host: HTMLElement = fixture.nativeElement as HTMLElement;

      expect(host.querySelector('.agent__exclusion-review')?.textContent).toContain('make build');

      const allow: HTMLButtonElement | undefined = [
        ...host.querySelectorAll<HTMLButtonElement>('.agent__exclusion-review button'),
      ].find((button: HTMLButtonElement): boolean => button.textContent?.trim() === 'Allow');
      allow?.click();
      await fixture.whenStable();

      expect(exclusionCalls).toEqual(['review /work/studio make build']);
      expect(host.querySelector('.agent__exclusion-review')).toBeNull();
    });

    it('notNow_putsTheReviewOff_withoutAllowingAnything', async () => {
      workspaceRoot = '/work/studio';
      pendingShared.set(['make build']);
      fixture = TestBed.createComponent(AgentChat);
      await fixture.whenStable();
      const host: HTMLElement = fixture.nativeElement as HTMLElement;

      [...host.querySelectorAll<HTMLButtonElement>('.agent__exclusion-review button')]
        .find((button: HTMLButtonElement): boolean => button.textContent?.trim() === 'Not Now')
        ?.click();
      await fixture.whenStable();

      expect(exclusionCalls).toEqual(['snooze /work/studio']);
    });
  });

  it('textScale_followsTheConversationTextSizeSetting', () => {
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const settings: Settings = TestBed.inject(Settings);
    expect(host.style.getPropertyValue('--agent-text-scale')).toBe('1');

    settings.set('ai.conversationTextSize', 'large');
    fixture.detectChanges();
    expect(host.style.getPropertyValue('--agent-text-scale')).toBe('1.15');

    settings.set('ai.conversationTextSize', 'small');
    fixture.detectChanges();
    expect(host.style.getPropertyValue('--agent-text-scale')).toBe('0.875');
  });

  it('emptyState_whenAProviderIsInstalled_invitesTheUserToAsk', () => {
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.agent__empty-caption')?.textContent?.trim()).toBe(
      'Ask the agent anything to get started',
    );
    expect(host.querySelector('.agent__empty-detail')).toBeNull();
  });

  it('emptyState_whenNothingCanRunATurn_saysSoAndOffersThePluginManager', () => {
    // Core ships no AI provider — every one is a plugin (#653) — so a fresh install has an empty
    // transcript for a reason the ordinary "ask me anything" caption would actively misrepresent.
    hasNoProviders.set(true);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.agent__empty-caption')?.textContent?.trim()).toBe(
      'No AI provider is installed',
    );
    expect(host.querySelector('.agent__empty-detail')?.textContent).toContain('Plugin Manager');
    expect(host.querySelector('.agent__empty app-button')).not.toBeNull();
  });

  it('answerInput_passesTheCardsAnswerToTheAgent', () => {
    // The card owns selecting and confirming (see AgentQuestionCard); the chat only forwards.
    const item: AgentItem = {
      id: 'item-2',
      kind: 'input-request',
      text: '',
      inputId: 'q1',
      inputQuestion: 'Which approach?',
      inputChoices: [{ label: 'A' }, { label: 'B' }],
      inputState: 'pending',
    };

    component.answerInput(item, 'B');
    component.answerInput(item, null);

    expect(inputAnswers).toEqual([
      { id: 'item-2', answer: 'B' },
      { id: 'item-2', answer: null },
    ]);
  });

  it('questionCard_whenAChoiceIsPickedAndConfirmed_answersThroughTheAgent', () => {
    items.set([
      {
        id: 'item-2',
        kind: 'input-request',
        text: '',
        inputId: 'q1',
        inputQuestion: 'Which approach?',
        inputChoices: [{ label: 'A' }, { label: 'B', description: 'the bold one' }],
        inputState: 'pending',
      },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    host.querySelectorAll<HTMLInputElement>('.agent__ask input[type="radio"]')[1].click();
    fixture.detectChanges();
    host.querySelector<HTMLButtonElement>('.agent__ask app-button button')!.click();

    expect(inputAnswers).toEqual([{ id: 'item-2', answer: 'B' }]);
  });

  /**
   * Builds a transcript of the given number of user messages, numbered from one.
   * @param count How many messages to create.
   * @returns Returns the messages.
   */
  function userMessages(count: number): readonly AgentItem[] {
    return Array.from({ length: count }, (_: unknown, index: number): AgentItem => ({
      id: `m-${index + 1}`,
      kind: 'user',
      text: `message ${index + 1}`,
    }));
  }

  it('rows_whenTranscriptExceedsTheWindow_rendersOnlyTheMostRecentAndOffersTheRest', () => {
    items.set(userMessages(250));
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    // Only the most-recent 200 of 250 are in the DOM; the oldest 50 are offered by the affordance.
    expect(host.querySelectorAll('.agent__message--user').length).toBe(200);
    expect(host.querySelector('.agent__earlier')?.textContent).toContain('Show 50 earlier');
    // The window is anchored to the tail: the first rendered bubble is message 51, not message 1.
    const first: Element | null = host.querySelector('.agent__message--user .agent__bubble');
    expect(first?.innerHTML).toContain('message 51');
  });

  it('rows_whenNobodyHasReportedItOffScreen_rendersTheTranscript', () => {
    // The regression this guards: the gate used to be an input a host had to pass, and the hosts that
    // passed nothing — the docked agent panel among them — rendered an empty transcript while the same
    // conversation showed up fine in Mission Control. A chat that has been told nothing shows its
    // conversation. It is only ever an observation of its own host element that quietens it.
    items.set(userMessages(10));
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(host.querySelectorAll('.agent__message--user').length).toBe(10);
  });

  it('rows_whenTheChatGoesOffScreen_rendersNothingAtAll', () => {
    // A hidden view costs what a shown one costs, and every open tab stays mounted — so an agent tab
    // behind Mission Control used to re-check every rendered row on every streamed token for nobody.
    // This is a performance guard: if the gate regresses, the rows come back and so does the lag.
    items.set(userMessages(200));
    fixture.detectChanges();
    observers.report(fixture.nativeElement as HTMLElement, false);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(host.querySelectorAll('.agent__message--user').length).toBe(0);
    expect(host.querySelector('.agent__earlier')).toBeNull();
  });

  it('rows_whenTheChatComesBackOnScreen_rendersTheTranscriptBack', () => {
    items.set(userMessages(10));
    fixture.detectChanges();
    observers.report(fixture.nativeElement as HTMLElement, false);
    fixture.detectChanges();
    observers.report(fixture.nativeElement as HTMLElement, true);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(host.querySelectorAll('.agent__message--user').length).toBe(10);
  });

  it('create_whenTheChatIsMounted_watchesItsOwnHostElement', () => {
    // The chat works its visibility out for itself: whatever surface shows it — the agent tab, the
    // docked panel, a Mission Control tile — the thing observed is its own host element, so no host
    // has to know or pass anything.
    expect(observers.observed()).toContain(fixture.nativeElement as HTMLElement);
  });

  it('destroy_whenTheChatIsTornDown_stopsWatching', () => {
    fixture.destroy();

    expect(observers.disconnected()).toBe(observers.count());
  });

  it('rows_whenTranscriptWithinTheWindow_rendersEveryRowWithNoAffordance', () => {
    items.set(userMessages(10));
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(host.querySelectorAll('.agent__message--user').length).toBe(10);
    expect(host.querySelector('.agent__earlier')).toBeNull();
  });

  it('showEarlier_whenCalled_revealsTheNextBatchOfOlderRows', () => {
    items.set(userMessages(250));
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelectorAll('.agent__message--user').length).toBe(200);

    component.showEarlier();
    fixture.detectChanges();

    // One batch (200) more than the window covers all 250, so the affordance disappears.
    expect(host.querySelectorAll('.agent__message--user').length).toBe(250);
    expect(host.querySelector('.agent__earlier')).toBeNull();
  });

  it('copy_whenClicked_writesTheItemTextToTheClipboard', async () => {
    const writes: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string): Promise<void> => {
          writes.push(text);
          return Promise.resolve();
        },
      },
      configurable: true,
    });

    component.copy({ id: 'item-1', kind: 'assistant', text: 'the answer' });
    await Promise.resolve();

    expect(writes).toEqual(['the answer']);
  });

  it('respond_passesTheCardsAnswerAndScopeToTheAgent', () => {
    const item: AgentItem = {
      id: 'item-9',
      kind: 'permission',
      text: '',
      permissionId: 'p1',
      permissionName: 'Bash',
      permissionState: 'pending',
    };

    component.respond(item, { granted: true, remember: 'session' });
    component.respond(item, { granted: false });

    expect(permissionResponses).toEqual([
      { id: 'item-9', granted: true, remember: 'session' },
      { id: 'item-9', granted: false },
    ]);
  });

  it('thinking_whenSettled_showsTheWordsInTheOpenWithTheirCount', () => {
    // The words are the point of the row, so they are in the box rather than behind a caret.
    items.set([
      { id: 'item-1', kind: 'thinking', text: 'weighing the two options carefully' },
      { id: 'item-2', kind: 'assistant', text: 'Done.' },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const box: HTMLElement | null = host.querySelector<HTMLElement>('.agent__thinking');
    expect(box).not.toBeNull();
    expect(box!.tagName.toLowerCase()).not.toBe('details');
    expect(box!.querySelector('.agent__action-label')?.textContent?.trim()).toBe('Thought process');
    expect(box!.querySelector('.agent__lane-meta')?.textContent?.trim()).toBe('5 words');
    expect(box!.querySelector('.agent__thinking-body')?.textContent).toContain(
      'weighing the two options',
    );
    expect(box!.querySelector('.agent__action-caret')).toBeNull();
  });

  it('thinking_whenExpandThinkingIsOff_foldsBehindItsLabel', () => {
    TestBed.inject(Settings).set('ai.expandThinking', false);
    items.set([{ id: 'item-1', kind: 'thinking', text: 'weighing the two options carefully' }]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const fold: HTMLDetailsElement | null = host.querySelector<HTMLDetailsElement>(
      'details.agent__thinking-fold',
    );
    expect(fold).not.toBeNull();
    expect(fold!.open).toBe(false);
    expect(fold!.querySelector('.agent__thinking-body')?.textContent).toContain('weighing');
  });

  it('toolCalls_openWhenExpandToolCallsIsOn', () => {
    items.set([{ id: 'item-1', kind: 'tool', text: '', toolName: 'Read', toolState: 'ok' }]);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector<HTMLDetailsElement>('details.agent__action')?.open).toBe(false);

    TestBed.inject(Settings).set('ai.expandToolCalls', true);
    fixture.detectChanges();

    expect(host.querySelector<HTMLDetailsElement>('details.agent__action')?.open).toBe(true);
  });

  it('thinking_whenTheModelKeptItToItself_isTheLabelAloneWithNothingToOpen', () => {
    // Reasoning the model did not surface arrives as an empty item: no words, no count, no caret —
    // a "0 words" expander that opened onto nothing said less than the label alone does.
    items.set([
      { id: 'item-1', kind: 'thinking', text: '' },
      { id: 'item-2', kind: 'assistant', text: 'Done.' },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const chip: HTMLElement | null = host.querySelector<HTMLElement>('.agent__thinking--empty');
    expect(chip).not.toBeNull();
    expect(chip!.querySelector('.agent__action-label')?.textContent?.trim()).toBe(
      'Thought process',
    );
    expect(chip!.querySelector('.agent__lane-meta')).toBeNull();
    expect(chip!.querySelector('.agent__action-caret')).toBeNull();
    expect(host.querySelector('.agent__thinking-body')).toBeNull();
  });

  it('toolNode_wearsTheGlyphOfWhatTheToolDoes', () => {
    // A read and a write have a shape of their own on the rail; a command keeps the bolt.
    items.set([
      { id: 'item-1', kind: 'tool', text: '', toolName: 'Read', toolState: 'ok' },
      { id: 'item-2', kind: 'tool', text: '', toolName: 'Edit', toolState: 'ok' },
      { id: 'item-3', kind: 'tool', text: '', toolName: 'Bash', toolState: 'ok' },
    ]);
    fixture.detectChanges();

    const glyphs: readonly string[] = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.agent__node-icon i'),
    ).map((icon: Element): string => icon.className);
    expect(glyphs[0]).toContain('ph-newspaper-clipping');
    expect(glyphs[1]).toContain('ph-pencil-simple');
    expect(glyphs[2]).toContain('ph-lightning');
  });

  it('thinking_whileTheRunStreamsIt_readsAsLiveProgress', () => {
    items.set([
      { id: 'item-1', kind: 'user', text: 'go' },
      { id: 'item-2', kind: 'thinking', text: 'first pass' },
    ]);
    running.set(true);
    fixture.detectChanges();

    const label: Element | null = (fixture.nativeElement as HTMLElement).querySelector(
      '.agent__thinking .agent__action-label',
    );
    expect(label?.textContent?.trim()).toBe('Thinking…');

    // A later item ends the stream: the disclosure settles even while the run continues.
    items.set([
      { id: 'item-1', kind: 'user', text: 'go' },
      { id: 'item-2', kind: 'thinking', text: 'first pass' },
      { id: 'item-3', kind: 'assistant', text: 'Now doing it.' },
    ]);
    fixture.detectChanges();

    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('.agent__thinking .agent__action-label')
        ?.textContent?.trim(),
    ).toBe('Thought process');
  });

  it('notice_withDetail_rendersOnTheRailAsAChipWithTheDetailBehindItsExpander', () => {
    // Studio's own bookkeeping reads like every other piece of machinery on the rail (#695): the
    // title on the chip, what it has to say behind the caret, and an info node beside it — not a
    // card standing apart from the timeline.
    items.set([
      { id: 'item-1', kind: 'tool', text: '', toolName: 'Bash', toolState: 'ok' },
      {
        id: 'item-2',
        kind: 'notice',
        text: 'Background task finished',
        detail: 'Close the four resolved issues with evidence',
        sealed: true,
      },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const disclosure: HTMLDetailsElement | null =
      host.querySelector<HTMLDetailsElement>('details.agent__notice');
    expect(disclosure).not.toBeNull();
    expect(disclosure!.open).toBe(false);
    expect(disclosure!.querySelector('.agent__action-label')?.textContent?.trim()).toBe(
      'Background task finished',
    );
    expect(disclosure!.querySelector('.agent__notice-body')?.textContent?.trim()).toBe(
      'Close the four resolved issues with evidence',
    );
    // On the rail: the row carries a node, and it joins the tool row above it.
    const row: HTMLElement | null = disclosure!.closest('.agent__row');
    expect(row?.querySelector('.agent__node-icon--notice')).not.toBeNull();
    expect(row?.classList.contains('agent__row--up')).toBe(true);
    expect(host.querySelector('.agent__notice-icon')).toBeNull();
  });

  it('promptCards_sitOnTheRail_eachBesideItsOwnNode', () => {
    // A prompt is the agent stopping at a point in its run to ask, so it sits on the rail where that
    // point is: a node of its own, joined to the rows either side, with no card off to one side.
    items.set([
      { id: 'item-1', kind: 'tool', text: '', toolName: 'Bash', toolState: 'ok' },
      {
        id: 'item-2',
        kind: 'permission',
        text: '',
        permissionName: 'Bash',
        permissionDetail: 'npm run lint',
        permissionState: 'pending',
      },
      {
        id: 'item-3',
        kind: 'input-request',
        text: '',
        inputQuestion: 'Which?',
        inputState: 'pending',
      },
      {
        id: 'item-4',
        kind: 'edit-decision',
        text: '',
        decisionName: 'a.ts',
        decisionState: 'pending',
      },
      { id: 'item-5', kind: 'error', text: 'Request failed' },
    ]);
    fixture.detectChanges();

    const rows: readonly Element[] = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.agent__messages > .agent__row'),
    );
    expect(rows).toHaveLength(5);
    const glyphs: readonly string[] = rows
      .slice(1)
      .map((row: Element): string => row.querySelector('.agent__node-icon i')?.className ?? '');
    expect(glyphs[0]).toContain('ph-shield');
    expect(glyphs[1]).toContain('ph-question');
    expect(glyphs[2]).toContain('ph-git-diff');
    expect(glyphs[3]).toContain('ph-x-circle');
    expect(rows[1].classList.contains('agent__row--up')).toBe(true);
    expect(rows[3].classList.contains('agent__row--down')).toBe(true);
    expect(rows[4].querySelector('.agent__node-icon--failed')).not.toBeNull();
  });

  it('notice_withoutDetail_rendersTheChipAloneWithNothingToExpand', () => {
    // A caret that opens onto nothing is a promise the row cannot keep.
    items.set([{ id: 'item-1', kind: 'notice', text: 'Stopped' }]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('details.agent__notice')).toBeNull();
    expect(host.querySelector('span.agent__notice .agent__action-label')?.textContent?.trim()).toBe(
      'Stopped',
    );
    expect(host.querySelector('.agent__action-caret')).toBeNull();
  });

  it('editDecision_whenPending_offersTheChoicesAsARadioList_andChoosingOneDecides', () => {
    // Three stacked buttons made "No" as loud as "Yes, and automatically accept edits"; as a radio
    // list each choice reads with its consequence, and choosing a row is the decision itself.
    items.set([
      {
        id: 'item-1',
        kind: 'edit-decision',
        text: '',
        decisionId: 'd1',
        decisionName: 'the active document',
        decisionDetail: '+3 lines',
        decisionState: 'pending',
        decisionHasDiff: true,
      },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const labels: readonly string[] = Array.from(
      host.querySelectorAll('.agent__ask .agent__ask-option-label'),
    ).map((label: Element): string => label.textContent?.trim() ?? '');
    expect(labels).toEqual(['Yes', 'Yes, and automatically accept edits', 'No']);
    expect(host.querySelectorAll('.agent__ask app-button').length).toBe(0);

    const radios: HTMLInputElement[] = Array.from(
      host.querySelectorAll<HTMLInputElement>('.agent__ask input[type="radio"]'),
    );
    radios[1].click();

    expect(editDecisions).toEqual([{ id: 'item-1', choice: 'yes-auto' }]);
  });

  it('toolDetail_whenExpanded_showsTheFullInputAndOutputSections', () => {
    items.set([
      {
        id: 'item-1',
        kind: 'tool',
        text: '',
        toolId: 't1',
        toolName: 'Bash',
        toolDetail: 'ls',
        toolState: 'error',
        toolInput: '{\n  "command": "ls"\n}',
        toolOutput: 'ls: no such directory',
      },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const sections: string[] = Array.from(host.querySelectorAll('.agent__action-section')).map(
      (section: Element): string => section.textContent?.trim() ?? '',
    );
    expect(sections).toEqual(['Input', 'Error']);
    const payloads: NodeListOf<Element> = host.querySelectorAll('.agent__action-payload');
    expect(payloads[0].textContent).toContain('"command": "ls"');
    expect(payloads[1].textContent).toContain('no such directory');
  });

  it('badgesACommandThatRanOutsideTheSandbox_andSaysWhyItWasAllowed', () => {
    items.set([
      {
        id: 'item-1',
        kind: 'tool',
        text: '',
        toolId: 't1',
        toolName: 'Bash',
        toolDetail: 'ls',
        toolState: 'ok',
        toolUnsandboxed: 'Ran outside the sandbox: you allowed it.',
      },
      {
        id: 'item-2',
        kind: 'tool',
        text: '',
        toolId: 't2',
        toolName: 'Bash',
        toolDetail: 'pwd',
        toolState: 'ok',
      },
    ]);
    fixture.detectChanges();

    const badges: NodeListOf<HTMLElement> = (
      fixture.nativeElement as HTMLElement
    ).querySelectorAll<HTMLElement>('.agent__action-unsandboxed');
    expect(badges.length).toBe(1);
    expect(badges[0].textContent?.trim()).toBe('Unsandboxed');
    expect(badges[0].title).toBe('Ran outside the sandbox: you allowed it.');
    // A caution, so it is the shared chip in the warning tone (#1456), not a hand-made label.
    expect(badges[0].tagName.toLowerCase()).toBe('app-chip');
    expect(badges[0].classList).toContain('chip--warning');
  });

  it('backgroundedTool_rendersAsLive_withASpinningNode', () => {
    items.set([
      {
        id: 'item-1',
        kind: 'tool',
        text: '',
        toolId: 't1',
        toolName: 'Bash',
        toolDetail: 'sleep 45',
        toolState: 'backgrounded',
      },
    ]);
    fixture.detectChanges();

    // The card is still live: its result came back the instant it backgrounded, but the work carries
    // on until the task settles.
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelectorAll('.agent__spin').length).toBe(1);
    // ...and it says so in words. The spinning node alone is a 12px signal on a row whose label is
    // unchanged, which reads as "finished" at a glance.
    expect(host.textContent).toContain('In background…');
  });

  it('subAgent_rendersItsActivityAsANestedTimeline_notAFlatList', () => {
    items.set([
      {
        id: 'task-1',
        kind: 'tool',
        text: '',
        toolId: 'task-1',
        toolName: 'Task',
        toolDetail: 'Explore the repo',
        toolState: 'ok',
        agentType: 'Explore',
      },
      { id: 'kid-1', kind: 'assistant', text: 'Looked around.', parentToolId: 'task-1' },
      {
        id: 'kid-2',
        kind: 'tool',
        text: '',
        toolId: 'k2',
        toolName: 'Grep',
        toolDetail: 'foo',
        toolState: 'ok',
        toolInput: '{ "pattern": "foo" }',
        parentToolId: 'task-1',
      },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const lane: HTMLDetailsElement | null = host.querySelector('details.agent__lane');
    expect(lane).not.toBeNull();
    // Closed, the lane has its summary and none of the activity behind it.
    expect(lane!.querySelector('.agent__lane-rail')).toBeNull();
    lane!.open = true;
    lane!.dispatchEvent(new Event('toggle'));
    fixture.detectChanges();
    expect(
      lane!.querySelector('.agent__lane-summary .agent__action-label')?.textContent?.trim(),
    ).toBe('Explore');

    // The sub-agent's activity renders through the SAME rail markup as the parent: proper timeline
    // rows, an assistant bubble, and an expandable tool action — not the old flat one-liners.
    const nestedRows: NodeListOf<Element> = lane!.querySelectorAll('.agent__lane-rail .agent__row');
    expect(nestedRows.length).toBe(2);
    expect(lane!.querySelector('.agent__lane-rail .agent__bubble')?.textContent).toContain(
      'Looked around.',
    );
    const nestedTool: HTMLElement | null = lane!.querySelector('.agent__lane-rail .agent__action');
    expect(nestedTool?.tagName.toLowerCase()).toBe('details');
    expect(nestedTool?.querySelector('.agent__action-payload')?.textContent).toContain('"pattern"');

    // The flattened lane styling is gone entirely.
    expect(host.querySelector('.agent__lane-tool')).toBeNull();
    expect(host.querySelector('.agent__lane-text')).toBeNull();
  });

  it('subAgent_openedOnItsOwn_showsOnlyItsConversation_readOnly_andGoesBack', () => {
    items.set([
      { id: 'u1', kind: 'user', text: 'Start one' },
      {
        id: 'task-1',
        kind: 'tool',
        text: '',
        toolId: 'task-1',
        toolName: 'Agent',
        toolDetail: 'Build issue 1678',
        toolState: 'running',
        agentType: 'general-purpose',
      },
      { id: 'kid-1', kind: 'assistant', text: 'Sub-agent reply.', parentToolId: 'task-1' },
      { id: 'top-1', kind: 'assistant', text: 'Parent reply.' },
    ]);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const open: HTMLElement | null = host.querySelector(
      '.agent__lane-summary [aria-label="Open this sub-agent\'s conversation on its own"]',
    );
    expect(open).not.toBeNull();
    open!.click();
    fixture.detectChanges();

    // Its own reply, at the top level rather than inside a lane; nothing of the parent's.
    expect(host.querySelector('.agent__messages')?.textContent).toContain('Sub-agent reply.');
    expect(host.querySelector('.agent__messages')?.textContent).not.toContain('Parent reply.');
    expect(host.querySelector('.agent__messages')?.textContent).not.toContain('Start one');
    expect(host.querySelector('details.agent__lane')).toBeNull();
    // Read-only: no composer, a bar naming the sub-agent and saying it is still working.
    expect(host.querySelector('app-agent-composer')).toBeNull();
    expect(host.querySelector('.agent__lane-view')?.textContent).toContain(
      'general-purpose: Build issue 1678',
    );
    expect(host.querySelector('.agent__lane-view')?.textContent).toContain('Working…');

    const back: HTMLElement | null = host.querySelector<HTMLElement>(
      '.agent__lane-view app-button button',
    );
    back!.click();
    fixture.detectChanges();
    expect(host.querySelector('app-agent-composer')).not.toBeNull();
    expect(host.querySelector('.agent__messages')?.textContent).toContain('Parent reply.');
  });

  it('subAgent_givenByTheHost_hasNoWayBack', () => {
    items.set([
      {
        id: 'task-1',
        kind: 'tool',
        text: '',
        toolId: 'task-1',
        toolName: 'Agent',
        toolState: 'ok',
        agentType: 'Explore',
      },
      { id: 'kid-1', kind: 'assistant', text: 'Done exploring.', parentToolId: 'task-1' },
    ]);
    fixture.componentRef.setInput('lane', 'task-1');
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.agent__messages')?.textContent).toContain('Done exploring.');
    expect(host.querySelector('.agent__lane-view')?.textContent).toContain('Finished');
    expect(host.querySelector('.agent__lane-view app-button')).toBeNull();
  });

  it('payloads_whenLong_clipBehindShowAllUntilRevealed', () => {
    const long: string = 'x'.repeat(2_000);
    items.set([
      {
        id: 'item-1',
        kind: 'tool',
        text: '',
        toolId: 't1',
        toolName: 'Read',
        toolState: 'ok',
        toolOutput: long,
      },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.agent__action-payload')?.textContent?.length).toBe(1_500);
    const more: HTMLButtonElement | null =
      host.querySelector<HTMLButtonElement>('.agent__action-more');
    expect(more?.textContent).toContain('500 more characters');

    more!.click();
    fixture.detectChanges();

    expect(host.querySelector('.agent__action-payload')?.textContent?.length).toBe(2_000);
    expect(host.querySelector('.agent__action-more')).toBeNull();
  });

  it('errorItem_whenRendered_showsCauseProviderDiagnosticsAndRetry', () => {
    items.set([
      {
        id: 'item-1',
        kind: 'error',
        text: 'Request failed with status 529',
        errorProvider: 'Claude (Agent SDK) · claude-opus-4-8',
        errorDetail: 'Request failed with status 529\noverloaded',
        errorToolContext: 'Bash: command not found',
        errorPrompt: 'do the thing',
      },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const card: HTMLElement | null = host.querySelector('.agent__error');
    expect(card).not.toBeNull();
    expect(card!.querySelector('.agent__error-text')?.textContent).toContain(
      'Request failed with status 529',
    );
    expect(card!.querySelector('.agent__error-provider')?.textContent?.trim()).toBe(
      'Claude (Agent SDK) · claude-opus-4-8',
    );
    const diagnostics: string = card!.querySelector('.agent__error-diagnostics')?.textContent ?? '';
    expect(diagnostics).toContain('overloaded');
    expect(diagnostics).toContain('Failed tool — Bash: command not found');

    card!.querySelector<HTMLButtonElement>('app-button button')!.click();
    expect(retried).toEqual(['item-1']);
  });

  it('errorItem_whenAlreadyRetried_showsTheSpentStateInsteadOfTheButton', () => {
    items.set([
      {
        id: 'item-1',
        kind: 'error',
        text: 'boom',
        errorPrompt: 'do the thing',
        errorRetried: true,
      },
    ]);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.agent__error app-button')).toBeNull();
    expect(host.querySelector('.agent__error .agent__ask-state')?.textContent?.trim()).toBe(
      'Retried',
    );
  });

  it('retryLast_whenTheLastTurnHasAReply_rewindsToItsUserMessageUnchanged', () => {
    items.set([
      { id: 'item-1', kind: 'user', text: 'question' },
      { id: 'item-2', kind: 'assistant', text: 'meh answer' },
    ]);
    fixture.detectChanges();

    const retryButton: HTMLButtonElement | null = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLButtonElement>('[aria-label="Retry this turn"]');
    expect(retryButton).not.toBeNull();

    retryButton!.click();

    expect(rewinds).toEqual([{ id: 'item-1', text: 'question' }]);
  });

  /**
   * Gives the message list the layout jsdom does not have, so the pin's arithmetic can be asserted
   * rather than stubbed out. `scrollHeight` is fixed and `clientHeight` is zero, so a pin that reaches
   * the bottom leaves `scrollTop` at the full height.
   * @param height The list's scrollable height.
   * @returns Returns the scrolling message list.
   */
  function layOutMessages(height: number = 1000): HTMLElement {
    const list: HTMLElement = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      '.agent__messages',
    )!;
    Object.defineProperty(list, 'scrollHeight', { value: height, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 0, configurable: true });
    list.scrollTop = 0;
    return list;
  }

  /**
   * Reports the tail marker as in or out of view, as the browser would once the list has been laid out.
   * @param reached Whether the list is showing its bottom.
   */
  function reportTail(reached: boolean): void {
    const marker: Element = (fixture.nativeElement as HTMLElement).querySelector('.agent__tail')!;
    observers.report(marker, reached);
    fixture.detectChanges();
  }

  it('rows_renderInFullOnce_thenMayBeSkipped', async () => {
    // A row the browser has never laid out stands at a flat estimate under `content-visibility`, and
    // expanding to its real height as the reader scrolls back through it is a jump. New rows carry
    // `agent__unmeasured` (kept in layout) for two frames, then lose it — by which time the browser
    // has a real size to remember for them.
    items.set(userMessages(3));
    fixture.detectChanges();
    const rows: () => HTMLElement[] = (): HTMLElement[] => [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.agent__message'),
    ];
    expect(
      rows().every((row: HTMLElement): boolean => row.classList.contains('agent__unmeasured')),
    ).toBe(true);

    await new Promise<void>((resolve: () => void): void => {
      requestAnimationFrame((): void => {
        requestAnimationFrame((): void => resolve());
      });
    });
    fixture.detectChanges();

    expect(
      rows().some((row: HTMLElement): boolean => row.classList.contains('agent__unmeasured')),
    ).toBe(false);

    // A row added later is measured on its own; the ones already measured stay skippable.
    items.set(userMessages(4));
    fixture.detectChanges();
    const flags: boolean[] = rows().map((row: HTMLElement): boolean =>
      row.classList.contains('agent__unmeasured'),
    );
    expect(flags).toEqual([false, false, false, true]);
  });

  it('follow_whenAPinLandsShortOfTheBottom_pinsAgainInsteadOfGivingUp', () => {
    // The bug this exists for: `scrollHeight` under-reports while rows below the fold stand at their
    // estimated height, so the pin lands short. Landing short must be a reason to try again, not a
    // reason to stop — the transcript used to read its own short landing as the reader walking away
    // and never followed its output again.
    items.set(userMessages(3));
    fixture.detectChanges();
    const list: HTMLElement = layOutMessages(1000);

    reportTail(false);

    expect(list.scrollTop).toBe(1000);
  });

  it('follow_whenTheReaderScrollsAway_stopsFollowing', () => {
    items.set(userMessages(3));
    fixture.detectChanges();
    const list: HTMLElement = layOutMessages(1000);
    reportTail(true);

    // A gesture is what tells the reader's scrolling apart from the transcript's own pinning.
    list.dispatchEvent(new Event('wheel'));
    reportTail(false);
    list.scrollTop = 0;

    items.set(userMessages(4));
    fixture.detectChanges();

    expect(list.scrollTop).toBe(0);
  });

  it('follow_whenTheReaderReturnsToTheTail_resumesFollowing', () => {
    items.set(userMessages(3));
    fixture.detectChanges();
    const list: HTMLElement = layOutMessages(1000);
    list.dispatchEvent(new Event('wheel'));
    reportTail(false);

    // Being at the bottom is the whole of what following asks for, however the reader got back there.
    reportTail(true);
    list.scrollTop = 0;
    items.set(userMessages(4));
    fixture.detectChanges();

    expect(list.scrollTop).toBe(1000);
  });

  it('follow_whenTheListSettlesWithoutAGesture_keepsFollowing', () => {
    // A row settling from its estimated height to its real one moves the list off the tail without the
    // reader touching anything. That must not be mistaken for them scrolling away.
    items.set(userMessages(3));
    fixture.detectChanges();
    const list: HTMLElement = layOutMessages(1000);
    reportTail(true);

    reportTail(false);
    list.scrollTop = 0;
    items.set(userMessages(4));
    fixture.detectChanges();

    expect(list.scrollTop).toBe(1000);
  });

  it('tailRequest_whileTheSurfaceIsOffScreen_isHonouredWhenItComesBack', () => {
    // Every surface showing the conversation answers the request, including ones that are off screen
    // with nothing rendered. Such a surface has no bottom to jump to, so it must leave the request for
    // when it has one rather than consuming it and scrolling nowhere.
    items.set(userMessages(3));
    fixture.detectChanges();
    const list: HTMLElement = layOutMessages(1000);
    observers.report(fixture.nativeElement as HTMLElement, false);
    fixture.detectChanges();

    tailRequest.set(1);
    TestBed.tick();
    fixture.detectChanges();

    observers.report(fixture.nativeElement as HTMLElement, true);
    fixture.detectChanges();

    expect(list.scrollTop).toBe(1000);
  });

  it('topRequest_whenASurfaceAsksForTheStart_scrollsThisTranscriptThere', () => {
    let jumps: number = 0;
    (component as unknown as { scrollToTop: () => void }).scrollToTop = (): void => {
      jumps += 1;
    };

    topRequest.set(1);
    TestBed.tick();
    expect(jumps).toBe(1);

    topRequest.set(2);
    TestBed.tick();
    expect(jumps).toBe(2);
  });

  it('unsandboxedRequest_stepsThroughTheCommandsThatRanOutside_wrappingRound', () => {
    // #1160: each click of the status strip's count goes to the next such command and highlights it.
    items.set([
      {
        id: 'item-1',
        kind: 'tool',
        text: '',
        toolName: 'Bash',
        toolState: 'ok',
        toolUnsandboxed: 'r',
      },
      { id: 'item-2', kind: 'tool', text: '', toolName: 'Bash', toolState: 'ok' },
      {
        id: 'item-3',
        kind: 'tool',
        text: '',
        toolName: 'Bash',
        toolState: 'ok',
        toolUnsandboxed: 'r',
      },
    ]);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const flashed: () => string | undefined = (): string | undefined =>
      host.querySelector<HTMLElement>('.agent__row--flash')?.dataset['unsandboxed'];

    unsandboxedRequest.set(1);
    fixture.detectChanges();
    expect(flashed()).toBe('item-1');

    unsandboxedRequest.set(2);
    fixture.detectChanges();
    expect(flashed()).toBe('item-3');

    // After the last, round to the first again.
    unsandboxedRequest.set(3);
    fixture.detectChanges();
    expect(flashed()).toBe('item-1');
    expect(host.querySelectorAll('.agent__row--flash')).toHaveLength(1);
  });

  it('unsandboxedRequest_marksOnlyTheRowsThatRanOutside', () => {
    items.set([
      {
        id: 'item-1',
        kind: 'tool',
        text: '',
        toolName: 'Bash',
        toolState: 'ok',
        toolUnsandboxed: 'r',
      },
      { id: 'item-2', kind: 'tool', text: '', toolName: 'Bash', toolState: 'ok' },
    ]);
    fixture.detectChanges();

    expect(
      [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
          '[data-unsandboxed]',
        ),
      ].map((row: HTMLElement): string | undefined => row.dataset['unsandboxed']),
    ).toEqual(['item-1']);
  });

  it('promptRequest_whenASurfaceAsksForTheLastPrompt_scrollsThisTranscriptThere', () => {
    let jumps: number = 0;
    (component as unknown as { scrollToLastPrompt: () => void }).scrollToLastPrompt = (): void => {
      jumps += 1;
    };

    promptRequest.set(1);
    TestBed.tick();
    expect(jumps).toBe(1);
  });

  it('scrollToTop_stopsFollowingTheTail', () => {
    // Otherwise the next streamed token pins the list straight back to the bottom and the jump looks
    // like it failed.
    const internals: { following: WritableSignal<boolean>; scrollToTop: () => void } =
      component as unknown as { following: WritableSignal<boolean>; scrollToTop: () => void };
    internals.following.set(true);

    internals.scrollToTop();

    expect(internals.following()).toBe(false);
  });

  it('scrollToLastPrompt_withNoPromptRendered_doesNothingRatherThanJumpingSomewhereArbitrary', () => {
    // The transcript renders a window, so the last prompt is only reachable when it is on screen.
    const list: HTMLElement = layOutMessages();
    list.scrollTop = 250;

    (component as unknown as { scrollToLastPrompt: () => void }).scrollToLastPrompt();

    expect(list.scrollTop).toBe(250);
  });

  it('tailRequest_whenASurfaceAsksForTheTail_pinsThisTranscript', () => {
    let pins: number = 0;
    // The pin itself moves a scroller, which jsdom has no layout for; what this asserts is the bridge
    // from the conversation (which the ribbon and the tool strip drive) to this transcript.
    (component as unknown as { scrollToBottom: () => void }).scrollToBottom = (): void => {
      pins += 1;
    };

    tailRequest.set(1);
    TestBed.tick();
    expect(pins).toBe(1);

    tailRequest.set(2);
    TestBed.tick();
    // Asking twice scrolls twice: the request is an event, not a state.
    expect(pins).toBe(2);
  });

  it('retryLast_whileRunningOrWithoutAReply_offersNoRetry', () => {
    items.set([{ id: 'item-1', kind: 'user', text: 'question' }]);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[aria-label="Retry this turn"]')).toBeNull();

    items.set([
      { id: 'item-1', kind: 'user', text: 'question' },
      { id: 'item-2', kind: 'assistant', text: 'answer' },
    ]);
    running.set(true);
    fixture.detectChanges();
    expect(host.querySelector('[aria-label="Retry this turn"]')).toBeNull();
  });
});
