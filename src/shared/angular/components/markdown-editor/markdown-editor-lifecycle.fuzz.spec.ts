import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { EditorView } from '@milkdown/kit/prose/view';
import * as fc from 'fast-check';
import type { MockInstance } from 'vitest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Autocomplete } from '../../services/autocomplete/autocomplete';
import { Monaco } from '../../services/monaco/monaco';
import { MonacoHighlighter } from '../../services/monaco/monaco-highlighter';
import { Settings } from '../../services/settings/settings';
import { drainMilkdownTimers } from '../../testing/drain-milkdown-timers';
import { fakeCodeBlockDeps } from '../../testing/fake-code-block-deps';
import { FakeFenceMonaco } from '../../testing/fake-fence-monaco';
import { fuzzBudgetOf } from '../../testing/fuzz-budget-of';
import { fuzzTimeoutOf } from '../../testing/fuzz-timeout-of';
import { stubCrepeEnvironment } from '../../testing/stub-crepe-environment';
import { MarkdownEditor } from './markdown-editor';

/**
 * How long a step waits before the next: not at all, a microtask, a macrotask, a frame, or past the
 * listener's debounce — so the next step lands at every stage of the work the last one started.
 */
type Pause = 'none' | 'microtask' | 'macrotask' | 'frame' | 'debounce';

/**
 * One step of a lifecycle run against one of two editor slots, plain data so a failing run can be
 * stored and replayed.
 */
type LifecycleStep =
  | {
      readonly kind: 'create';
      readonly slot: number;
      readonly content: number;
      readonly pause: Pause;
    }
  | { readonly kind: 'destroy'; readonly slot: number; readonly pause: Pause }
  | {
      readonly kind: 'content';
      readonly slot: number;
      readonly content: number;
      readonly pause: Pause;
    }
  | { readonly kind: 'rebuild'; readonly pause: Pause }
  | { readonly kind: 'active'; readonly slot: number; readonly pause: Pause }
  | { readonly kind: 'readOnly'; readonly slot: number; readonly pause: Pause }
  | { readonly kind: 'edit'; readonly slot: number; readonly pause: Pause }
  | { readonly kind: 'enterFence'; readonly slot: number; readonly pause: Pause };

/**
 * Holds the documents a slot is created with or loads from outside, fences among them.
 */
const DOCUMENTS: readonly string[] = [
  '# One\n\nFirst document.\n',
  '# Two\n\n```ts\nconst two = 2;\n```\n\nAfter the fence.\n',
  '- a list\n- of items\n',
  '',
  '> quote\n\n| a | b |\n| - | - |\n| 1 | 2 |\n',
];

/**
 * Holds how many editor slots a run interleaves, as two open tabs would.
 */
const SLOTS: number = 2;

/**
 * Holds how long the final wait lasts: past the listener's debounce, a fence's teardown and
 * Milkdown's own deferred work, so anything still due has happened.
 */
const SETTLE_MS: number = 400;

/**
 * Holds how long the test may take: two minutes for the CI-sized run, scaled by `STUDIO_FUZZ_RUNS`
 * for a soak.
 */
const FUZZ_TIMEOUT_MS: number = fuzzTimeoutOf(120_000);

/**
 * Waits for a while.
 * @param ms How long, in milliseconds.
 * @returns Resolves after the wait.
 */
function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    setTimeout(resolve, ms);
  });
}

/**
 * Waits as long as a pause says.
 * @param pause The pause.
 */
async function pauseFor(pause: Pause): Promise<void> {
  switch (pause) {
    case 'none':
      return;
    case 'microtask':
      await Promise.resolve();
      return;
    case 'macrotask':
      await sleep(0);
      return;
    case 'frame':
      await sleep(20);
      return;
    case 'debounce':
      await sleep(250);
      return;
  }
}

/**
 * Builds a step.
 * @returns Returns the arbitrary.
 */
function stepArbitrary(): fc.Arbitrary<LifecycleStep> {
  const slot: fc.Arbitrary<number> = fc.nat({ max: SLOTS - 1 });
  const content: fc.Arbitrary<number> = fc.nat({ max: DOCUMENTS.length - 1 });
  const pause: fc.Arbitrary<Pause> = fc.constantFrom<Pause>(
    'none',
    'none',
    'microtask',
    'macrotask',
    'frame',
    'debounce',
  );
  return fc.oneof(
    {
      weight: 3,
      arbitrary: fc
        .tuple(slot, content, pause)
        .map(([s, c, p]: [number, number, Pause]): LifecycleStep => ({
          kind: 'create',
          slot: s,
          content: c,
          pause: p,
        })),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(slot, pause)
        .map(([s, p]: [number, Pause]): LifecycleStep => ({ kind: 'destroy', slot: s, pause: p })),
    },
    {
      weight: 3,
      arbitrary: fc
        .tuple(slot, content, pause)
        .map(([s, c, p]: [number, number, Pause]): LifecycleStep => ({
          kind: 'content',
          slot: s,
          content: c,
          pause: p,
        })),
    },
    {
      weight: 1,
      arbitrary: pause.map((p: Pause): LifecycleStep => ({ kind: 'rebuild', pause: p })),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(slot, pause)
        .map(([s, p]: [number, Pause]): LifecycleStep => ({ kind: 'active', slot: s, pause: p })),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(slot, pause)
        .map(([s, p]: [number, Pause]): LifecycleStep => ({ kind: 'readOnly', slot: s, pause: p })),
    },
    {
      weight: 3,
      arbitrary: fc
        .tuple(slot, pause)
        .map(([s, p]: [number, Pause]): LifecycleStep => ({ kind: 'edit', slot: s, pause: p })),
    },
    {
      weight: 1,
      arbitrary: fc.tuple(slot, pause).map(([s, p]: [number, Pause]): LifecycleStep => ({
        kind: 'enterFence',
        slot: s,
        pause: p,
      })),
    },
  );
}

/**
 * Counts the listeners added to the document and the window and not yet removed, so a run can check
 * that tearing every editor down takes its global listeners with it.
 */
class GlobalListenerLedger {
  /**
   * Holds each live registration, keyed by where, what and which phase.
   */
  private readonly live: Map<string, Set<unknown>> = new Map<string, Set<unknown>>();

  /**
   * Holds the spies standing in for the registration methods while the ledger watches.
   */
  private readonly spies: MockInstance[] = [];

  /**
   * Starts watching the document's and the window's registrations.
   */
  public watch(): void {
    for (const [name, target] of [
      ['document', document],
      ['window', window],
    ] as const) {
      const add: EventTarget['addEventListener'] = target.addEventListener.bind(target);
      const remove: EventTarget['removeEventListener'] = target.removeEventListener.bind(target);
      const added: MockInstance = vi
        .spyOn(target, 'addEventListener')
        .mockImplementation(
          (
            type: string,
            listener: EventListenerOrEventListenerObject | null,
            options?: boolean | AddEventListenerOptions,
          ): void => {
            if (listener !== null && !(typeof options === 'object' && options.once === true)) {
              this.entry(name, type, options).add(listener);
            }
            add(type, listener, options);
          },
        );
      const removed: MockInstance = vi
        .spyOn(target, 'removeEventListener')
        .mockImplementation(
          (
            type: string,
            listener: EventListenerOrEventListenerObject | null,
            options?: boolean | EventListenerOptions,
          ): void => {
            this.entry(name, type, options).delete(listener);
            remove(type, listener, options);
          },
        );
      this.spies.push(added, removed);
    }
  }

  /**
   * Stops watching, putting the registration methods back.
   */
  public stop(): void {
    for (const spy of this.spies.splice(0)) {
      spy.mockRestore();
    }
  }

  /**
   * Lists the registrations still live, as "where:type" with a count.
   * @returns Returns the leftovers.
   */
  public leftovers(): readonly string[] {
    return [...this.live.entries()]
      .filter(([, listeners]: [string, Set<unknown>]): boolean => listeners.size > 0)
      .map(([key, listeners]: [string, Set<unknown>]): string => `${key} ×${listeners.size}`);
  }

  /**
   * Gets the set a registration belongs in.
   * @param target Where it was added.
   * @param type What event it hears.
   * @param options How it was added.
   * @returns Returns the set.
   */
  private entry(
    target: string,
    type: string,
    options?: boolean | EventListenerOptions,
  ): Set<unknown> {
    const capture: boolean = typeof options === 'boolean' ? options : options?.capture === true;
    const key: string = `${target}:${type}${capture ? ':capture' : ''}`;
    let listeners: Set<unknown> | undefined = this.live.get(key);
    if (listeners === undefined) {
      listeners = new Set<unknown>();
      this.live.set(key, listeners);
    }
    return listeners;
  }
}

/**
 * One editor slot: the fixture while it lives, and whether anything it emitted came after it went.
 */
class Slot {
  /**
   * Gets what the slot's editor emitted after it was destroyed.
   */
  public readonly lateEmissions: string[] = [];

  /**
   * Holds whether the slot's editor has been destroyed.
   */
  private destroyed: boolean = false;

  public constructor(public readonly fixture: ComponentFixture<MarkdownEditor>) {
    const editor: MarkdownEditor = fixture.componentInstance;
    editor.ready.subscribe((): void => this.heard('ready'));
    editor.contentChange.subscribe((): void => this.heard('contentChange'));
    editor.stateChange.subscribe((): void => this.heard('stateChange'));
    editor.saveRequested.subscribe((): void => this.heard('saveRequested'));
  }

  /**
   * Destroys the slot's editor.
   */
  public destroy(): void {
    this.destroyed = true;
    this.fixture.destroy();
  }

  /**
   * Notes an emission, and whether it came too late.
   * @param output Which output emitted.
   */
  private heard(output: string): void {
    if (this.destroyed) {
      this.lateEmissions.push(output);
    }
  }
}

/**
 * Reads what a console spy was called with, one line per call, for a failure message that says what
 * was logged.
 * @param spy The spy.
 * @returns Returns the calls.
 */
function messagesOf(spy: MockInstance): readonly string[] {
  return spy.mock.calls.map((call: unknown[]): string =>
    call
      .map((part: unknown): string => (part instanceof Error ? part.message : String(part)))
      .join(' '),
  );
}

// Unlike the command fuzzer, this fuzz runs on real timers: its pauses race the editor's own async
// work (building, the listener's debounce, a fence's teardown), so which interleavings a seed actually
// produces depends on how loaded the machine is. A seed is reproducible in the steps it takes, not in
// exactly where they land; a failure is still a real fault, since the invariants must hold for every
// interleaving. When one fails, its steps are printed with the failure: pin them in the regressions
// below, and soak with STUDIO_FUZZ_RUNS to look for more.
describe('markdown editor lifecycle, fuzzed (#1609)', () => {
  let monaco: FakeFenceMonaco;
  let consoleErrors: MockInstance;
  let consoleWarnings: MockInstance;

  /**
   * Takes a step.
   * @param step The step.
   * @param slots The editor slots.
   * @param all Every slot ever created this run.
   * @param settings The settings, for a rebuild.
   */
  function apply(
    step: LifecycleStep,
    slots: (Slot | null)[],
    all: Slot[],
    settings: Settings,
  ): void {
    if (step.kind === 'rebuild') {
      settings.set('markdownEditor.convertEmoji', !settings.get('markdownEditor.convertEmoji'));
      TestBed.tick();
      return;
    }
    const current: Slot | null = slots[step.slot] ?? null;
    if (step.kind === 'create') {
      if (current !== null) {
        return;
      }
      const fixture: ComponentFixture<MarkdownEditor> = TestBed.createComponent(MarkdownEditor);
      fixture.componentRef.setInput('content', DOCUMENTS[step.content]);
      const slot: Slot = new Slot(fixture);
      slots[step.slot] = slot;
      all.push(slot);
      fixture.detectChanges();
      return;
    }
    if (current === null) {
      return;
    }
    const fixture: ComponentFixture<MarkdownEditor> = current.fixture;
    const editor: MarkdownEditor = fixture.componentInstance;
    const view: EditorView | null = editor.getEditorView();
    switch (step.kind) {
      case 'destroy':
        current.destroy();
        slots[step.slot] = null;
        return;
      case 'content':
        fixture.componentRef.setInput('content', DOCUMENTS[step.content]);
        fixture.detectChanges();
        return;
      case 'active':
        fixture.componentRef.setInput('isActive', !editor.isActive());
        fixture.detectChanges();
        return;
      case 'readOnly':
        fixture.componentRef.setInput('readOnly', !editor.readOnly());
        fixture.detectChanges();
        return;
      case 'edit':
        if (view !== null && !view.isDestroyed && view.editable) {
          view.dispatch(view.state.tr.insertText('x'));
        }
        return;
      case 'enterFence':
        view?.dom
          .querySelector<HTMLElement>('.milkdown-monaco-code-block__body')
          ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        return;
    }
  }

  /**
   * Runs one sequence of steps, then tears everything down and checks nothing outlived it.
   * @param steps The steps.
   */
  async function run(steps: readonly LifecycleStep[]): Promise<void> {
    try {
      await runChecked(steps);
    } catch (error: unknown) {
      // fast-check prints the shrunk counterexample too; this puts the steps beside the failure itself,
      // ready to paste into the regressions below, for a replayed case as much as a fuzzed one.
      const reason: string = error instanceof Error ? error.message : String(error);
      throw new Error(`${reason}\nFailing steps: ${JSON.stringify(steps)}`, { cause: error });
    }
  }

  /**
   * Runs one sequence of steps, then tears everything down and checks nothing outlived it.
   * @param steps The steps.
   */
  async function runChecked(steps: readonly LifecycleStep[]): Promise<void> {
    monaco = new FakeFenceMonaco();
    consoleErrors.mockClear();
    consoleWarnings.mockClear();
    const settings: Settings = TestBed.inject(Settings);
    const convertEmoji: boolean = settings.get('markdownEditor.convertEmoji');
    const ledger: GlobalListenerLedger = new GlobalListenerLedger();
    ledger.watch();
    const slots: (Slot | null)[] = [null, null];
    const all: Slot[] = [];
    try {
      for (const step of steps) {
        apply(step, slots, all, settings);
        await pauseFor(step.pause);
      }
      await sleep(SETTLE_MS);
    } finally {
      for (const slot of slots) {
        slot?.destroy();
      }
      settings.set('markdownEditor.convertEmoji', convertEmoji);
      TestBed.tick();
      await sleep(SETTLE_MS);
      ledger.stop();
    }

    expect(document.querySelectorAll('.ProseMirror').length, 'editors left in the page').toBe(0);
    expect(monaco.liveEditors, 'fence editors left').toBe(0);
    expect(monaco.liveModels, 'fence models left').toBe(0);
    expect(ledger.leftovers(), 'document and window listeners left').toEqual([]);
    expect(
      all.flatMap((slot: Slot): string[] => slot.lateEmissions),
      'outputs emitted after their editor was destroyed',
    ).toEqual([]);
    expect(messagesOf(consoleErrors), 'console.error').toEqual([]);
    expect(messagesOf(consoleWarnings), 'console.warn').toEqual([]);
  }

  beforeAll(stubCrepeEnvironment);

  beforeEach(async () => {
    consoleErrors = vi.spyOn(console, 'error');
    consoleWarnings = vi.spyOn(console, 'warn');
    await TestBed.configureTestingModule({
      imports: [MarkdownEditor],
      providers: [
        // Each run brings its own fake, reached through the one provider the module was built with.
        {
          provide: Monaco,
          useValue: {
            ensureLoadedIn: (target: Document): ReturnType<Monaco['ensureLoadedIn']> =>
              monaco.service.ensureLoadedIn(target),
            getEditorOptions: (): object => ({}),
            getThemeName: (): string => 'onix-dark-outline',
          },
        },
        { provide: MonacoHighlighter, useValue: fakeCodeBlockDeps().highlighter },
        {
          provide: Autocomplete,
          useValue: {
            attach: (): (() => void) => (): void => undefined,
            showing: (): boolean => false,
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(drainMilkdownTimers);

  // Faults the fuzz found, each stored as its shrunk run and kept as a regression case.
  describe('regressions', () => {
    // An editor destroyed while it was still building reported its first state through an output
    // that had already gone (Angular's NG0953 warning). Fixed with this fuzz; seed 1609.
    it('destroy_whileBuilding_emitsNothingAfterward (#1609 finding 6)', async () => {
      // The first editor of a run builds slowly enough to finish after its pane has gone; the ones
      // after it are the ones a quick close catches mid-build.
      await run([
        { kind: 'create', slot: 0, content: 2, pause: 'debounce' },
        { kind: 'destroy', slot: 0, pause: 'none' },
        { kind: 'create', slot: 0, content: 2, pause: 'none' },
        { kind: 'destroy', slot: 0, pause: 'none' },
      ]);
    });
  });

  it(
    'anyInterleavingOfLifecycleEvents_leavesNothingBehind_andNothingEmitsAfterDestroy',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(stepArbitrary(), { minLength: 1, maxLength: 20 }),
          async (steps: LifecycleStep[]): Promise<void> => {
            await run(steps);
          },
        ),
        fuzzBudgetOf(1609, 12),
      );
    },
    FUZZ_TIMEOUT_MS,
  );
});
