import { CdkContextMenuTrigger } from '@angular/cdk/menu';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  InputSignal,
  OnDestroy,
  output,
  OutputEmitterRef,
  signal,
  Signal,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import { FitAddon } from '@xterm/addon-fit';
import { ISearchOptions, SearchAddon } from '@xterm/addon-search';
import { WebglAddon } from '@xterm/addon-webgl';
import { IBufferLine, ITheme, Terminal as Xterm } from '@xterm/xterm';
import { Menu, MenuChoice, MenuItem } from '@shared/angular/components/menu/menu';
import { TooltipTrigger } from '@shared/angular/components/tooltip/tooltip-trigger';
import { Display } from '@shared/angular/services/display/display';
import { EditorZoom } from '@shared/angular/services/editor-zoom/editor-zoom';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import { TerminalConfirmation } from '@shared/angular/services/terminal-confirmation/terminal-confirmation';
import { Shell } from '@shared/angular/services/shell/shell';
import { Browsers } from '@shared/angular/services/browsers/browsers';
import { TerminalBridge } from '@shared/angular/services/terminal-bridge/terminal-bridge';
import {
  TERMINAL_PATH_LINKS,
  TerminalPathLinks,
} from '@shared/angular/services/terminal-path-links/terminal-path-links';
import { Terminals } from '@shared/angular/services/terminals/terminals';
import { Theme } from '@shared/angular/services/theme/theme';
import { TerminalCreateResult, TerminalKind, TerminalReplay } from '@shared/api/terminal-channels';
import { TerminalAppearance, terminalAppearance, terminalPalette } from './terminal-appearance';
import {
  BELL_FLASH_MS,
  isMultiLinePaste,
  multiLinePasteQuestion,
  ringBell,
} from './terminal-input';
import { TerminalLinkDecorator } from './terminal-link-decorator';
import { TerminalLinkProvider, TerminalLinkTarget } from './terminal-link-provider';

/**
 * The interrupt character (Ctrl+C). The single keystroke a read-only `task` pane forwards to its
 * session, where the terminal line discipline turns it into SIGINT (the main process enforces the
 * same gate for every other writer).
 */
const INTERRUPT: string = '\x03';

/**
 * Holds the delay, in milliseconds, used to defer initial focus until the view has settled.
 */
const FOCUS_DELAY_MS: number = 0;

/**
 * Holds the opacity applied to the accent colour when used as the terminal's selection background.
 */
const SELECTION_ALPHA: number = 0.3;

/**
 * Holds the smallest host size, in CSS pixels, a pane may fit (and resize its PTY) at. A host below
 * this is not a real layout — it is hidden, detached, or mid-layout (a dock teardown, an auxiliary
 * window whose stylesheets are still loading) — and fitting then would clamp xterm to its 2-column
 * minimum and ship that to the PTY. The PTY resize is last-writer-wins across panes, and a shell
 * redrawing its prompt at 2 columns hard-wraps it into the retained scrollback, permanently
 * polluting every later replay.
 */
const MIN_FIT_WIDTH_PX: number = 40;

/**
 * Holds the smallest host height, in CSS pixels, a pane may fit at. See {@link MIN_FIT_WIDTH_PX}.
 */
const MIN_FIT_HEIGHT_PX: number = 20;

/**
 * Holds the trailing-edge debounce for container resizes. Long enough that a splitter drag's
 * per-frame resizes collapse into a handful of fits; short enough that a finished resize lands its
 * final geometry without a visible wait.
 */
const RESIZE_DEBOUNCE_MS: number = 100;

/**
 * Holds how long the shell's working directory is trusted once read, in milliseconds. Hovering along
 * a compiler's output resolves path after path against it; reading it is a process lookup on macOS.
 */
const CWD_TTL_MS: number = 2000;

/**
 * Holds the colour links are drawn in when the info colour cannot be read as `#RRGGBB` — its value
 * in the stylesheet as written.
 */
const LINK_COLOUR_FALLBACK: string = '#0dcaec';

/**
 * Describes how a terminal's process ended: the code it exited with, and the signal that ended it.
 */
export interface TerminalExit {
  /**
   * Gets the exit code. A signal-ended process often reports 0.
   */
  readonly code: number;

  /**
   * Gets the number of the signal that ended the process, or null when it exited on its own.
   */
  readonly signal: number | null;
}

/**
 * Holds what the menu is opened for when the right-click was on the terminal rather than on a link.
 */
const TERMINAL_MENU: unique symbol = Symbol('terminal-menu');

/**
 * Names what the right-click menu was opened for: a link, or the terminal itself.
 */
type MenuSubject = TerminalLinkTarget | typeof TERMINAL_MENU;

/**
 * The shape of the context the menu is opened with: what was right-clicked rides as `$implicit`.
 */
interface LinkMenuContext {
  $implicit: MenuSubject | undefined;
}

/**
 * Represents the shared terminal pane: an xterm.js instance wired to a main-process node-pty session
 * through the {@link TerminalBridge}. It is the reusable capability wrapper consumed by the terminal
 * feature view and by docked terminal panels; it renders and drives a single terminal and nothing
 * else (no splitter, no agent panel, no ribbon — those belong to the composing feature).
 *
 * The session is kept alive while the pane is hidden; on re-activation the terminal is re-fitted and
 * focused. Callers drive it through its imperative methods (clear, copy, restart, …) and observe it
 * through its outputs (ready, titleChange, exited).
 */
@Component({
  selector: 'app-terminal',
  imports: [TooltipTrigger, Menu, CdkContextMenuTrigger],
  templateUrl: './terminal.html',
  styleUrl: './terminal.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Terminal implements AfterViewInit, OnDestroy {
  /**
   * Holds the terminal bridge used to manage the PTY session lifecycle and I/O.
   */
  private readonly bridge: TerminalBridge = inject(TerminalBridge);

  /**
   * Holds the theme service used to keep the terminal colours in sync with the application theme.
   */
  private readonly themeService: Theme = inject(Theme);

  /**
   * Holds the registry this terminal registers its output handle with, so a terminal agent can read
   * its on-screen output by id without holding a reference to the pane.
   */
  private readonly terminals: Terminals = inject(Terminals);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the shell service, through which a link's address opens in the browser: the main process
   * opens only web addresses, so the terminal never launches anything itself.
   */
  private readonly shellService: Shell = inject(Shell);

  /**
   * Holds the browsers a link can open in just this once (Browse With).
   */
  private readonly browsers: Browsers = inject(Browsers);

  /**
   * Holds what links the file paths this terminal prints, or null outside a view that has somewhere
   * to open a file — such a terminal links web addresses only.
   */
  private readonly pathLinks: TerminalPathLinks | null = inject(TERMINAL_PATH_LINKS, {
    optional: true,
  });

  /**
   * Holds the settings the terminal's look and behaviour are read from.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the keybinding registry, which the right-click menu's Find reads its shortcut from.
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds the editor zoom, which the terminal's font size follows.
   */
  private readonly zoom: EditorZoom = inject(EditorZoom);

  /**
   * Holds the display policy, whose graphics level decides whether the GPU renderer may be used.
   */
  private readonly display: Display = inject(Display);

  /**
   * Holds the questions a terminal asks before it acts, such as pasting several lines.
   */
  private readonly confirmation: TerminalConfirmation = inject(TerminalConfirmation);

  /**
   * Holds the change detector, run before a link's hint opens so the hint reads the link's text.
   */
  private readonly changeDetector: ChangeDetectorRef = inject(ChangeDetectorRef);

  /**
   * Holds the pane's own element, against which a link's hint anchor is positioned.
   */
  private readonly host: ElementRef<HTMLElement> = inject<ElementRef<HTMLElement>>(ElementRef);

  /**
   * Gets the terminal/tab identifier. Must be unique per terminal.
   */
  public readonly terminalId: InputSignal<string> = input.required<string>();

  /**
   * Gets the working directory the terminal's shell starts in, or undefined to use the default (the
   * user's home directory). Read once when the session is created.
   */
  public readonly cwd: InputSignal<string | undefined> = input<string | undefined>(undefined);

  /**
   * Gets the shell executable the session starts with, or undefined to use the main process's default.
   * Seeds the first spawn; a later {@link switchShell} overrides it for subsequent spawns.
   */
  public readonly shell: InputSignal<string | undefined> = input<string | undefined>(undefined);

  /**
   * Gets a value indicating whether the pane is currently shown. When it becomes active the terminal
   * is re-fitted and focused.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets a value indicating whether the PTY session outlives this pane. When true, destroying the
   * pane detaches from the session instead of disposing it — the session's owner (for example a
   * workspace's terminal-sessions service) disposes it — and a later pane under the same identifier
   * re-attaches, replaying the output the session produced while no pane was mounted.
   */
  public readonly persistent: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the session kind the pane renders. A `shell` pane spawns its interactive shell on mount (the
   * historical behaviour); `run` and `task` panes only attach — their command-backed sessions are
   * spawned by the owning service — and a `task` pane forwards no keystrokes except Ctrl+C.
   */
  public readonly kind: InputSignal<TerminalKind> = input<TerminalKind>('shell');

  /**
   * Gets whether the pane starts without taking the keyboard — a terminal an agent opened, which the
   * user may be watching but is not typing into. It takes focus as usual once the user goes to it:
   * clicks into it, or comes back to it after it was hidden.
   */
  public readonly quietStart: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the catalogued command whose chord opens the owning view's find panel, so the right-click
   * menu's Find shows the shortcut the user has set (#1036); undefined for a host whose Find has no
   * shortcut. The owning view registers the command itself, and xterm passes the chord on to it.
   */
  public readonly findCommand: InputSignal<string | undefined> = input<string | undefined>(
    undefined,
  );

  /**
   * Emits once the PTY session is created and its I/O is wired up.
   */
  public readonly ready: OutputEmitterRef<void> = output<void>();

  /**
   * Emits the terminal title whenever the shell changes it (for example via an escape sequence).
   */
  public readonly titleChange: OutputEmitterRef<string> = output<string>();

  /**
   * Emits how the PTY process ended when it exits.
   */
  public readonly exited: OutputEmitterRef<TerminalExit> = output<TerminalExit>();

  /**
   * Emits the shell executable the session actually spawned, once it is running (including after a
   * {@link newSession} or {@link restart}), so the owning view can reflect the terminal type.
   */
  public readonly shellChange: OutputEmitterRef<string> = output<string>();

  /**
   * Emits when the user chooses Find from the terminal's right-click menu, so the owning view can open
   * its find panel. The find chord is the owning view's own keybinding (see {@link findCommand}).
   */
  public readonly findRequested: OutputEmitterRef<void> = output<void>();

  /**
   * Holds the container element that hosts the xterm canvas.
   */
  private readonly container: Signal<ElementRef<HTMLDivElement>> =
    viewChild.required<ElementRef<HTMLDivElement>>('container');

  /**
   * Holds the box a link's hover hint is placed against, moved over the link under the pointer.
   */
  private readonly linkAnchor: Signal<ElementRef<HTMLSpanElement>> =
    viewChild.required<ElementRef<HTMLSpanElement>>('linkAnchor');

  /**
   * Holds the tooltip on {@link linkAnchor}, opened from code.
   */
  private readonly linkAnchorTooltip: Signal<TooltipTrigger> =
    viewChild.required<TooltipTrigger>(TooltipTrigger);

  /**
   * Holds the trigger that opens a link's right-click menu at the pointer.
   */
  private readonly linkMenuTrigger: Signal<CdkContextMenuTrigger> =
    viewChild.required<CdkContextMenuTrigger>(CdkContextMenuTrigger);

  /**
   * Holds the text of the hint for the link under the pointer.
   */
  protected readonly linkTooltip: WritableSignal<string> = signal<string>('');

  /**
   * Holds the one context object the link menu's trigger is given; CDK reuses the portal it builds on
   * the first open, so each right-click's link is moved into this object (see `MenuSubject`).
   */
  private readonly linkMenuContext: LinkMenuContext = { $implicit: undefined };

  /**
   * Holds how printed paths resolve to files, or null when this terminal links addresses only.
   */
  private resolvePath: ((path: string) => Promise<string | null>) | null = null;

  /**
   * Holds the link under the pointer, or null when the pointer is on none. A right-click here opens
   * the link's menu; anywhere else it does what it always did.
   */
  private hoveredLink: TerminalLinkTarget | null = null;

  /**
   * Holds the shell's working directory as last read, and when, so a run of hovers reads it once.
   */
  private cwdCache: { readonly at: number; readonly cwd: Promise<string | null> } | null = null;

  /**
   * Resolves the rows of the right-click menu: for a link, open it (in the browser Settings chooses,
   * or another just this once with Browse With) and copy what it points at; for the terminal, Copy,
   * Paste, Clear and Find.
   * @param data The trigger's data: what was right-clicked.
   * @returns Returns the rows.
   */
  protected readonly linkMenuItemsFor: (data: unknown) => readonly MenuItem[] = (
    data: unknown,
  ): readonly MenuItem[] => {
    const target: MenuSubject | undefined = data as MenuSubject | undefined;
    if (target === undefined) {
      return [];
    }
    if (target === TERMINAL_MENU) {
      // Hints for the chords that reach the terminal as they are. On a Mac, ⌘C and ⌘V are the core
      // menu's own; elsewhere Ctrl+C and Ctrl+V are the shell's, so Copy and Paste show none. Find
      // shows the owning view's find chord, as the user has set it.
      const mac: boolean = window.host?.platform === 'darwin';
      const command: string | undefined = this.findCommand();
      const find: string = command === undefined ? '' : (this.keybindings.chordFor(command) ?? '');
      return [
        {
          id: 'copy',
          label: 'Copy',
          disabled: this.xterm?.hasSelection() !== true,
          ...(mac ? { chord: 'Mod+C' } : {}),
        },
        {
          id: 'paste',
          label: 'Paste',
          disabled: this.kind() === 'task',
          ...(mac ? { chord: 'Mod+V' } : {}),
        },
        { id: 'clear', label: 'Clear' },
        { id: 'find', label: 'Find', ...(find === '' ? {} : { chord: find }) },
      ];
    }
    return target.kind === 'url'
      ? [
          { id: 'open', label: 'Open Link' },
          this.browsers.browseWithItem(),
          { id: 'copy', label: 'Copy Link Address' },
        ]
      : [
          { id: 'open', label: 'Open File' },
          { id: 'copy', label: 'Copy Path' },
        ];
  };

  /**
   * Holds a value indicating whether the xterm instance and PTY session are initialised.
   */
  private readonly terminalReady: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets the terminal's look as its settings, Code's font, the editor zoom and the graphics level
   * make it.
   */
  private readonly appearance: Signal<TerminalAppearance> = computed((): TerminalAppearance =>
    terminalAppearance({
      fontFamily: this.settings.value('terminal.fontFamily')(),
      fontSize: this.settings.value('terminal.fontSize')(),
      codeFontFamily: this.settings.value('textEditor.global.fontFamily')(),
      codeFontSize: this.settings.value('textEditor.global.fontSize')(),
      zoomPercent: this.zoom.percent(),
      scrollback: this.settings.value('terminal.scrollback')(),
      cursorStyle: this.settings.value('terminal.cursorStyle')(),
      cursorBlink: this.settings.value('terminal.cursorBlink')(),
      renderer: this.settings.value('terminal.renderer')(),
      graphics: this.display.resolvedGraphicsAcceleration(),
      readOnly: this.kind() === 'task',
    }),
  );

  /**
   * Holds the GPU renderer while the terminal draws with it, or null for the standard renderer.
   */
  private webgl: WebglAddon | null = null;

  /**
   * Gets how links in the output open: with the modifier, with a plain click, or not at all.
   */
  private readonly linkOpening: Signal<'modifier' | 'click' | 'off'> =
    this.settings.value('terminal.linkOpening');

  /**
   * Gets what a right-click on the terminal does.
   */
  private readonly rightClick: Signal<'menu' | 'paste' | 'select-word'> =
    this.settings.value('terminal.rightClick');

  /**
   * Holds the visual bell's pending end, or null when the terminal is not flashing.
   */
  private bellFlash: ReturnType<typeof setTimeout> | null = null;

  /**
   * Holds the shell the next spawn should use, overriding the {@link shell} input. Set to the shell a
   * new session is started with, and refreshed to the shell actually spawned, so a plain {@link restart}
   * reuses the current shell. Null falls back to the {@link shell} input (the configured default).
   */
  private overriddenShell: string | null = null;

  /**
   * Holds the xterm instance, or null before initialisation.
   */
  private xterm: Xterm | null = null;

  /**
   * Holds the fit addon used to size the terminal to its container.
   */
  private fitAddon: FitAddon | null = null;

  /**
   * Holds the search addon used to highlight and navigate find matches across the whole buffer
   * (including scrollback), or null before initialisation.
   */
  private searchAddon: SearchAddon | null = null;

  /**
   * Holds what draws the links in the output in their colour, or null before initialisation.
   */
  private linkDecorator: TerminalLinkDecorator | null = null;

  /**
   * Holds the listener notified whenever the search results change, or null when no find panel is
   * observing. The addon reports the active match index (-1 when none) and the total match count.
   */
  private searchResultsListener: ((activeIndex: number, count: number) => void) | null = null;

  /**
   * Holds the observer that re-fits the terminal when its container resizes.
   */
  private resizeObserver: ResizeObserver | null = null;

  /**
   * Holds the function that removes the PTY data listener, or null when not subscribed.
   */
  private cleanupOnData: (() => void) | null = null;

  /**
   * Holds the function that removes the PTY exit listener, or null when not subscribed.
   */
  private cleanupOnExit: (() => void) | null = null;

  /**
   * Holds whether the pane is still holding back from taking focus, from a {@link quietStart} until
   * the user first goes to it.
   */
  private holdingFocus: boolean = false;

  /**
   * Holds whether the pane has been shown since it started, so being hidden afterwards can be told
   * apart from the hidden state it may mount in.
   */
  private shownSinceStart: boolean = false;

  /**
   * Holds a value indicating whether the PTY process has exited.
   */
  private hasExited: boolean = false;

  /**
   * Holds output chunks parked while the scrollback snapshot is in flight during initialisation, or
   * null once live (chunks are then written straight to the terminal). Parked chunks the snapshot
   * already contains are discarded by sequence number when the snapshot lands.
   */
  private pendingChunks: { data: string; seq: number }[] | null = null;

  /**
   * Holds a value indicating whether scroll lock is engaged, freezing the viewport as output streams.
   */
  private scrollLocked: boolean = false;

  /**
   * Holds the trailing-edge resize timer, or null when no debounce window is open (see
   * {@link handleResize}).
   */
  private resizeDebounce: ReturnType<typeof setTimeout> | null = null;

  /**
   * Holds whether a resize arrived while the debounce window was open, so the trailing edge re-fits.
   */
  private resizePending: boolean = false;

  /**
   * Holds the number of the session start still allowed to finish. A restart or the pane's destruction
   * moves it on, which is how a start waiting on the main process learns it has been overtaken: left
   * to carry on it would spawn a PTY nobody will dispose, and re-add the listeners just removed.
   */
  private startGeneration: number = 0;

  /**
   * Initializes a new instance of the {@link Terminal} class, wiring the activation and theme effects.
   */
  public constructor() {
    effect((): void => {
      const active: boolean = this.isActive();
      const ready: boolean = this.terminalReady();
      if (active && ready) {
        this.shownSinceStart = true;
      } else if (this.shownSinceStart) {
        // Shown, then hidden: the next time it shows, the user went to it. (Not the hidden state a
        // pane can mount in before its panel first shows it — that is still the agent's opening.)
        this.holdingFocus = false;
      }
      if (active && ready && this.xterm !== null && this.fitAddon !== null) {
        this.handleResize();
        if (!this.holdingFocus) {
          this.xterm.focus();
        }
      }
    });

    effect((): void => {
      const theme: ITheme = this.buildTheme();
      if (this.xterm !== null) {
        this.xterm.options.theme = theme;
      }
    });

    // A changed setting reaches every open terminal at once; a font change re-fits the grid to it.
    effect((): void => {
      const look: TerminalAppearance = this.appearance();
      const xterm: Xterm | null = this.terminalReady() ? this.xterm : null;
      if (xterm === null) {
        return;
      }
      untracked((): void => this.applyAppearance(xterm, look));
    });

    effect((): void => {
      const optionAsMeta: boolean = this.settings.value('terminal.optionAsMeta')();
      const selectWord: boolean = this.rightClick() === 'select-word';
      const linksOn: boolean = this.linkOpening() !== 'off';
      const xterm: Xterm | null = this.terminalReady() ? this.xterm : null;
      if (xterm === null) {
        return;
      }
      xterm.options.macOptionIsMeta = optionAsMeta;
      xterm.options.rightClickSelectsWord = selectWord;
      untracked((): void => this.decorateLinks(xterm, linksOn));
    });
  }

  /**
   * Initialises the terminal once the view is ready.
   */
  public ngAfterViewInit(): void {
    this.holdingFocus = untracked((): boolean => this.quietStart());
    void this.initialize();
  }

  /**
   * Tears down the xterm instance and listeners on destroy — and the PTY session too, unless the
   * pane is {@link persistent} (then the session and its retained scrollback live on for a later
   * pane to re-attach to). Disposing also clears the session's retained scrollback in the main
   * process, even when the process itself has already exited.
   */
  public ngOnDestroy(): void {
    this.log.info(
      'Terminal',
      `Destroying pane '${this.terminalId()}'`,
      `persistent=${this.persistent()}`,
    );
    this.startGeneration++;
    this.cleanupOnData?.();
    this.cleanupOnExit?.();
    this.resizeObserver?.disconnect();
    this.container().nativeElement.removeEventListener('paste', this.onPasteEvent, true);
    if (this.resizeDebounce !== null) {
      clearTimeout(this.resizeDebounce);
      this.resizeDebounce = null;
    }
    this.terminals.unregister(this.terminalId());
    if (!this.persistent()) {
      void this.bridge.dispose(this.terminalId());
    }
    this.linkDecorator?.dispose();
    this.linkDecorator = null;
    this.disposeWebgl();
    if (this.bellFlash !== null) {
      clearTimeout(this.bellFlash);
      this.bellFlash = null;
    }
    this.xterm?.dispose();
    this.xterm = null;
    this.fitAddon = null;
    this.searchAddon = null;
  }

  /**
   * Re-fits the terminal to its container and notifies the PTY of the new size — debounced on the
   * trailing edge after an immediate leading fit. A splitter drag resizes the container on every
   * frame, and fitting per frame sent the PTY a resize per frame too: each one raises SIGWINCH, the
   * shell redraws its prompt, and the redraw streams back into the pane being resized — a feedback
   * loop for the whole drag. With the debounce a drag costs one fit at its start, at most one per
   * window while it lasts, and one trailing fit that lands the final geometry. Safe to call at any
   * time; a host without a plausible layout (hidden, detached, or mid-layout) is ignored — neither
   * xterm nor the PTY is resized from a degenerate geometry.
   */
  public handleResize(): void {
    if (this.resizeDebounce !== null) {
      this.resizePending = true;
      return;
    }
    this.performResize();
    this.resizeDebounce = setTimeout((): void => {
      this.resizeDebounce = null;
      if (this.resizePending) {
        this.resizePending = false;
        this.handleResize();
      }
    }, RESIZE_DEBOUNCE_MS);
  }

  /**
   * Fits the terminal and ships the resulting grid to the PTY, when the host has a real layout.
   */
  private performResize(): void {
    if (this.xterm === null || this.fitAddon === null || !this.fitToHost(this.fitAddon)) {
      return;
    }
    void this.bridge.resize(this.terminalId(), this.xterm.cols, this.xterm.rows);
  }

  /**
   * Fits the terminal to its host, when the host has a real layout to fit to. Guarding here (not
   * just at the PTY write) also keeps xterm itself from being clamped to its tiny minimum grid by
   * a transient zero-size measurement, which would reflow the buffer.
   * @param fitAddon The fit addon of the current xterm.
   * @returns Returns true when the terminal was fitted to a plausible host size.
   */
  private fitToHost(fitAddon: FitAddon): boolean {
    const host: HTMLDivElement = this.container().nativeElement;
    if (
      !host.isConnected ||
      host.clientWidth < MIN_FIT_WIDTH_PX ||
      host.clientHeight < MIN_FIT_HEIGHT_PX
    ) {
      return false;
    }
    try {
      fitAddon.fit();
      return true;
    } catch {
      // Fit can still throw on edge geometries; treat it as no usable layout.
      return false;
    }
  }

  /**
   * Focuses the terminal.
   */
  public focus(): void {
    this.xterm?.focus();
  }

  /**
   * Sets whether scroll lock is engaged. While locked the viewport stays where the reader parked it as
   * new output streams in (rather than following the tail), and user keystrokes no longer jump to the
   * bottom; unlocking restores the normal follow-the-output behaviour.
   * @param locked Whether to engage scroll lock.
   */
  public setScrollLocked(locked: boolean): void {
    this.scrollLocked = locked;
    if (this.xterm !== null) {
      this.xterm.options.scrollOnUserInput = !locked;
    }
  }

  /**
   * Clears the terminal screen and returns focus to it.
   */
  public clear(): void {
    this.xterm?.clear();
    this.xterm?.focus();
  }

  /**
   * Scrolls the viewport to the newest output at the bottom of the buffer and returns focus to the
   * terminal — useful for jumping back to the tail while scroll lock holds the view in place.
   */
  public scrollToBottom(): void {
    this.xterm?.scrollToBottom();
    this.xterm?.focus();
  }

  /**
   * Highlights every occurrence of the term across the buffer and moves the active match to the next
   * one after the current selection, scrolling it into view. A find panel drives highlighting and
   * forward navigation through this method.
   * @param term The text (or pattern) to search for.
   * @param options The search options (regex, whole-word, case sensitivity, decorations).
   */
  public searchNext(term: string, options: ISearchOptions): void {
    this.searchAddon?.findNext(term, options);
  }

  /**
   * Moves the active match to the previous occurrence of the term, scrolling it into view. Shares the
   * highlight set established by {@link searchNext}.
   * @param term The text (or pattern) to search for.
   * @param options The search options (regex, whole-word, case sensitivity, decorations).
   */
  public searchPrevious(term: string, options: ISearchOptions): void {
    this.searchAddon?.findPrevious(term, options);
  }

  /**
   * Clears the search highlights from the buffer.
   */
  public clearSearch(): void {
    this.searchAddon?.clearDecorations();
  }

  /**
   * Registers a listener notified whenever the search results change, replacing any previous listener.
   * The addon reports the active match index (-1 when there is no active match) and the total count.
   * @param listener The results listener.
   * @returns Returns a function that removes the listener.
   */
  public onSearchResults(listener: (activeIndex: number, count: number) => void): () => void {
    this.searchResultsListener = listener;
    return (): void => {
      if (this.searchResultsListener === listener) {
        this.searchResultsListener = null;
      }
    };
  }

  /**
   * Reads the buffer as logical (unwrapped) lines: rows the renderer soft-wrapped are rejoined onto the
   * line they continue. Used to build the find panel's match previews.
   * @returns Returns the logical lines of the buffer.
   */
  public bufferLines(): readonly string[] {
    const xterm: Xterm | null = this.xterm;
    if (xterm === null) {
      return [];
    }
    const buffer: Xterm['buffer']['active'] = xterm.buffer.active;
    const lines: string[] = [];
    for (let index: number = 0; index < buffer.length; index++) {
      const row: IBufferLine | undefined = buffer.getLine(index);
      if (row === undefined) {
        continue;
      }
      const text: string = row.translateToString(true);
      if (row.isWrapped && lines.length > 0) {
        lines[lines.length - 1] += text;
      } else {
        lines.push(text);
      }
    }
    return lines;
  }

  /**
   * Writes a shell command (followed by a carriage return) to the terminal and returns focus to it.
   * @param command The command to run.
   */
  public runCommand(command: string): void {
    void this.bridge.write(this.terminalId(), `${command}\r`);
    this.xterm?.focus();
  }

  /**
   * Copies the current selection to the clipboard, falling back to the whole buffer when nothing is
   * selected, then returns focus to the terminal.
   */
  public copy(): void {
    const xterm: Xterm | null = this.xterm;
    if (xterm === null) {
      return;
    }
    const selection: string = xterm.getSelection();
    const text: string = selection.length > 0 ? selection : this.getBufferText();
    if (text.length > 0) {
      void this.writeClipboard(text);
    }
    xterm.focus();
  }

  /**
   * Copies the whole buffer to the clipboard, then clears the screen.
   */
  public cut(): void {
    const xterm: Xterm | null = this.xterm;
    if (xterm === null) {
      return;
    }
    const text: string = this.getBufferText();
    if (text.length > 0) {
      void this.writeClipboard(text);
    }
    xterm.clear();
    xterm.focus();
  }

  /**
   * Pastes the clipboard contents into the terminal's input stream, asking first when they run to
   * more than one line and Warn Before Multi-Line Paste is on.
   */
  public paste(): void {
    void this.pasteClipboard();
    this.xterm?.focus();
  }

  /**
   * Pastes what the clipboard holds. The system can refuse the read — a window without focus, a
   * permission withdrawn — and there is then nothing to paste.
   * @returns Resolves once the text is pasted, the user declined, or the clipboard refused.
   */
  private async pasteClipboard(): Promise<void> {
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch (error: unknown) {
      this.log.warn('Terminal', 'The clipboard could not be read', error);
      return;
    }
    await this.pasteText(text);
  }

  /**
   * Writes text to the clipboard. The system can refuse, and copying is not worth an error over.
   * @param text The text.
   * @returns Resolves once the text is written, or the clipboard refused.
   */
  private async writeClipboard(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error: unknown) {
      this.log.warn('Terminal', 'The clipboard could not be written', error);
    }
  }

  /**
   * Pastes text as typed input — bracketed, when the program asked for that — asking first when it
   * runs to more than one line and Warn Before Multi-Line Paste is on.
   * @param text The text to paste.
   * @returns Resolves once the text is pasted, or the user declined.
   */
  private async pasteText(text: string): Promise<void> {
    const xterm: Xterm | null = this.xterm;
    if (xterm === null || text.length === 0) {
      return;
    }
    if (
      this.settings.get('terminal.warnMultiLinePaste') &&
      isMultiLinePaste(text) &&
      !(await this.confirmation.ask(multiLinePasteQuestion(text)))
    ) {
      xterm.focus();
      return;
    }
    // The terminal may have restarted while the question was open; the text goes to the one there now.
    this.xterm?.paste(text);
    this.xterm?.focus();
  }

  /**
   * Gets the PTY's current working directory.
   * @returns Returns the working directory, or null when it cannot be determined.
   */
  public getCwd(): Promise<string | null> {
    return this.bridge.getCwd(this.terminalId());
  }

  /**
   * Gets a value indicating whether the PTY process has exited.
   * @returns Returns true when the process has exited.
   */
  public get isExited(): boolean {
    return this.hasExited;
  }

  /**
   * Starts a fresh session, respawning under the given shell — or the configured default when none is
   * given — while keeping the terminal identifier. Unlike {@link restart}, which reuses the current
   * shell, this replaces it.
   * @param shell The shell executable to run, or undefined to use the configured default.
   * @returns Returns a promise that resolves once the new session has spawned.
   */
  public async newSession(shell?: string): Promise<void> {
    this.overriddenShell = shell ?? null;
    await this.restart();
  }

  /**
   * Destroys the current xterm and PTY session and spawns a fresh one in its place, keeping the
   * terminal identifier. The session is disposed before the new one spawns so the main process does
   * not reuse the dying session.
   */
  public async restart(): Promise<void> {
    if (!this.bridge.isElectron) {
      return;
    }
    const id: string = this.terminalId();
    this.log.info('Terminal', `Restarting session '${id}'`);
    const generation: number = ++this.startGeneration;

    this.cleanupOnData?.();
    this.cleanupOnData = null;
    this.cleanupOnExit?.();
    this.cleanupOnExit = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.terminalReady.set(false);

    // Dispose even when the process has already exited: that clears the session's retained
    // scrollback, so the fresh session starts from a clean record rather than replaying the old one.
    await this.bridge.dispose(id);
    if (generation !== this.startGeneration) {
      return;
    }
    this.hasExited = false;
    this.leaveLink();
    this.cwdCache = null;
    // A restart is the user's own doing: the fresh session takes focus as usual.
    this.holdingFocus = false;

    this.linkDecorator?.dispose();
    this.linkDecorator = null;
    this.disposeWebgl();
    this.xterm?.dispose();
    this.xterm = null;
    this.fitAddon = null;
    this.searchAddon = null;

    await this.initialize();
  }

  /**
   * Creates the xterm instance, starts the PTY session, and wires up bidirectional I/O.
   */
  private async initialize(): Promise<void> {
    if (!this.bridge.isElectron) {
      this.renderUnavailable();
      return;
    }

    const id: string = this.terminalId();
    const host: HTMLDivElement = this.container().nativeElement;
    const generation: number = this.startGeneration;

    const look: TerminalAppearance = untracked((): TerminalAppearance => this.appearance());
    const xterm: Xterm = new Xterm({
      fontFamily: look.fontFamily,
      fontSize: look.fontSize,
      theme: this.buildTheme(),
      // A read-only task console has no meaningful caret; a blinking one would suggest typing works.
      cursorBlink: look.cursorBlink,
      cursorStyle: look.cursorStyle,
      allowProposedApi: true,
      scrollback: look.scrollback,
      // Hyperlinks a program marks up itself (OSC 8) behave as the links found in its text do; left to
      // xterm, a click would ask with a confirm() and then window.open the address.
      linkHandler: {
        activate: (event: MouseEvent, url: string): void =>
          this.activateLink(event, { kind: 'url', url }),
        hover: (event: MouseEvent, url: string): void =>
          this.enterLink(event, { kind: 'url', url }),
        leave: (): void => this.leaveLink(),
      },
    });

    // Addresses and file paths in the output become links (#1061). Paths only where this terminal's
    // view has somewhere to open a file.
    const pathLinks: TerminalPathLinks | null = this.pathLinks;
    const resolvePath: ((path: string) => Promise<string | null>) | null =
      pathLinks === null
        ? null
        : async (path: string): Promise<string | null> =>
            pathLinks.resolve(path, await this.currentCwd());
    const provider: TerminalLinkProvider = new TerminalLinkProvider(
      (): Xterm['buffer']['active'] => xterm.buffer.active,
      {
        resolvePath,
        activate: (event: MouseEvent, target: TerminalLinkTarget): void =>
          this.activateLink(event, target),
        hover: (event: MouseEvent, target: TerminalLinkTarget): void =>
          this.enterLink(event, target),
        leave: (): void => this.leaveLink(),
      },
    );
    // With Link Opening Off, nothing in the output is a link: not underlined, not hinted, not opened.
    xterm.registerLinkProvider({
      provideLinks: (
        line: number,
        callback: Parameters<TerminalLinkProvider['provideLinks']>[1],
      ) =>
        untracked((): boolean => this.linkOpening() === 'off')
          ? callback(undefined)
          : provider.provideLinks(line, callback),
    });
    // Output scrolling under a still pointer moves the link out from under its hint.
    xterm.onScroll((): void => this.leaveLink());
    // And they are drawn in the info colour as they are printed, so they read as links unhovered —
    // unless Link Opening is Off, when they are plain text.
    this.resolvePath = resolvePath;
    this.decorateLinks(
      xterm,
      untracked((): boolean => this.linkOpening() !== 'off'),
    );

    const fitAddon: FitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);

    const searchAddon: SearchAddon = new SearchAddon();
    xterm.loadAddon(searchAddon);
    searchAddon.onDidChangeResults(({ resultIndex, resultCount }): void =>
      this.searchResultsListener?.(resultIndex, resultCount),
    );

    xterm.open(host);
    this.xterm = xterm;
    this.fitAddon = fitAddon;
    this.searchAddon = searchAddon;
    this.useRenderer(xterm, look.gpu);

    // Initial fit, skipped for hosts without a real layout yet (a hidden pane, an auxiliary window
    // still styling itself): xterm keeps its default grid and the resize observer below fits it —
    // and only then the PTY — once the host has a usable size.
    this.fitToHost(fitAddon);

    // Subscribe before replaying, parking chunks until the snapshot lands: the snapshot's sequence
    // number then tells which parked chunks it already contains, so nothing is lost or duplicated
    // while the two race.
    this.pendingChunks = [];
    this.cleanupOnData = this.bridge.onDataFor(id, (data: string, seq: number): void => {
      if (this.pendingChunks !== null) {
        this.pendingChunks.push({ data, seq });
      } else {
        this.writeOutput(data);
      }
    });

    this.cleanupOnExit = this.bridge.onExit(
      (targetId: string, exitCode: number, exitSignal: number | null): void => {
        if (targetId !== id) {
          return;
        }
        this.hasExited = true;
        const banner: string = this.exitBanner(exitCode, exitSignal);
        if (this.pendingChunks !== null) {
          // The output it ended is still parked: the banner waits its turn behind all of it.
          this.pendingChunks.push({ data: `${banner}\r\n`, seq: Number.POSITIVE_INFINITY });
        } else {
          this.xterm?.writeln(banner);
        }
        this.exited.emit({ code: exitCode, signal: exitSignal });
      },
    );

    // Replay whatever the session produced while no pane was attached (empty for a fresh session),
    // then either surface its recorded end or (re)create the PTY — creation reuses a live session
    // under the same identifier, so re-attaching never respawns the shell.
    let replay: TerminalReplay;
    try {
      replay = await this.bridge.replay(id);
      if (generation !== this.startGeneration) {
        return;
      }
      if (replay.data.length > 0) {
        xterm.write(replay.data);
      }

      if (replay.exitCode !== null) {
        // The session ended while detached: show its history and exit banner without spawning a new
        // process in its place; the session stays closable/restartable exactly like a live exit. An
        // exit that reached the pane while the snapshot was in flight has parked its banner already.
        if (!this.hasExited) {
          xterm.writeln(this.exitBanner(replay.exitCode, replay.signal));
        }
        this.hasExited = true;
      } else if (this.kind() === 'shell') {
        const result: TerminalCreateResult = await this.bridge.create({
          id,
          cols: xterm.cols,
          rows: xterm.rows,
          cwd: this.cwd(),
          // Default Shell applies wherever a shell starts — a docked terminal names no shell of its own.
          shell: this.overriddenShell ?? this.shell() ?? this.configuredShell(),
          shellArguments: this.settings.get('terminal.shellArguments'),
          login: this.settings.get('terminal.loginShell'),
        });
        if (generation !== this.startGeneration) {
          return;
        }
        if (!result.success) {
          this.reportStartFailure(xterm, id, result.error ?? 'unknown error');
          return;
        }
        // Remember the shell actually spawned so a plain restart reuses it, immune to a later change of
        // the configured default; a New session explicitly resets this first.
        this.overriddenShell = result.shell ?? this.overriddenShell;
        if (result.shell !== undefined) {
          this.shellChange.emit(result.shell);
        }
      } else {
        // Command-backed sessions are spawned by their owning service, never by the pane: attaching
        // early (before the launch) is fine — the subscription is live and the output streams in —
        // and attaching to nothing renders an empty pane rather than wrongly spawning a shell. Fit
        // the PTY to this pane's real size in case it was spawned at the default dimensions.
        void this.bridge.resize(id, xterm.cols, xterm.rows);
      }
    } catch (error: unknown) {
      // The bridge going away mid-call (a reloading window, a handler not registered) must leave the
      // reason on screen and the output flowing, not a blank pane parking chunks for ever.
      if (generation === this.startGeneration) {
        this.reportStartFailure(xterm, id, error instanceof Error ? error.message : String(error));
      }
      return;
    }

    // Go live: write the parked chunks the snapshot did not already contain, in arrival order.
    const parked: readonly { data: string; seq: number }[] = this.pendingChunks ?? [];
    this.pendingChunks = null;
    for (const chunk of parked) {
      if (chunk.seq > replay.seq) {
        this.writeOutput(chunk.data);
      } else {
        // Already on screen by way of the snapshot, so it counts as parsed.
        this.bridge.acknowledge(id, chunk.data.length);
      }
    }

    xterm.onData((data: string): void => {
      // A read-only task pane forwards only Ctrl+C (interrupt); the main process enforces the same
      // gate, this just avoids pointless round-trips for swallowed keystrokes.
      if (this.kind() === 'task' && data !== INTERRUPT) {
        return;
      }
      void this.bridge.write(id, data);
    });

    xterm.onTitleChange((title: string): void => {
      this.titleChange.emit(title);
    });

    xterm.onSelectionChange((): void => {
      if (this.settings.get('terminal.copyOnSelect') && xterm.hasSelection()) {
        void this.writeClipboard(xterm.getSelection());
      }
    });

    xterm.onBell((): void => this.onBell());

    // A paste — ⌘V, the Edit menu, a middle click — goes through the multi-line check before xterm
    // sends it on. Caught before xterm's own listener, on the way down to its text area.
    host.addEventListener('paste', this.onPasteEvent, true);

    this.resizeObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((): void => this.handleResize());
    this.resizeObserver?.observe(host);

    // Register this terminal's output handle so a terminal agent can read its on-screen text by id.
    this.terminals.register(id, { readText: (): string => this.getBufferText() });

    setTimeout((): void => {
      if (!this.holdingFocus && this.xterm === xterm) {
        xterm.focus();
      }
    }, FOCUS_DELAY_MS);
    this.terminalReady.set(true);
    this.log.info('Terminal', `Session '${id}' ready`, `kind=${this.kind()}`);
    this.ready.emit();
  }

  /**
   * Reports a session that did not start, on screen and in the log, and lets its output through.
   * @param xterm The terminal.
   * @param id The terminal identifier.
   * @param reason Why it did not start.
   */
  private reportStartFailure(xterm: Xterm, id: string, reason: string): void {
    this.pendingChunks = null;
    this.log.error('Terminal', `Failed to start session '${id}'`, reason);
    xterm.writeln(`\x1b[31mFailed to start terminal: ${reason}\x1b[0m`);
  }

  /**
   * Reads Default Shell.
   * @returns Returns the shell chosen, or undefined for the main process's default.
   */
  private configuredShell(): string | undefined {
    const configured: string = this.settings.get('terminal.defaultShell').trim();
    return configured.length > 0 ? configured : undefined;
  }

  /**
   * Reads the shell's working directory, against which a relative path it printed resolves: where
   * the shell is now, which a `cd` moves, falling back to where it started.
   * @returns Returns the directory, or null when neither is known.
   */
  private currentCwd(): Promise<string | null> {
    const now: number = Date.now();
    if (this.cwdCache === null || now - this.cwdCache.at >= CWD_TTL_MS) {
      const started: string | null = this.cwd() ?? null;
      this.cwdCache = {
        at: now,
        cwd: this.bridge
          .getCwd(this.terminalId())
          .then((cwd: string | null): string | null => cwd ?? started)
          .catch((): string | null => started),
      };
    }
    return this.cwdCache.cwd;
  }

  /**
   * Determines whether a click was made with the key that opens a link: ⌘ on macOS, Ctrl elsewhere.
   * A plain click opens nothing, so selecting text works as it always did.
   * @param event The click.
   * @returns Returns true when the click opens the link.
   */
  private isLinkGesture(event: MouseEvent): boolean {
    const opening: 'modifier' | 'click' | 'off' = this.linkOpening();
    if (opening !== 'modifier') {
      return opening === 'click';
    }
    return window.host?.platform === 'darwin' ? event.metaKey : event.ctrlKey;
  }

  /**
   * Opens a link when it was clicked with the link gesture.
   * @param event The click.
   * @param target What the link points at.
   */
  private activateLink(event: MouseEvent, target: TerminalLinkTarget): void {
    if (event.button !== 0 || !this.isLinkGesture(event)) {
      return;
    }
    // Only the hint goes: the pointer is still on the link, and xterm will not say so again until it
    // leaves, so the link stays noted for a right-click straight after.
    this.linkAnchorTooltip().hide();
    this.openLink(target);
  }

  /**
   * Notes the link the pointer arrived on, for a right-click, and names it and the gesture that opens
   * it in a hint beneath it.
   * @param event The pointer's arrival.
   * @param target What the link points at.
   */
  private enterLink(event: MouseEvent, target: TerminalLinkTarget): void {
    if (this.linkOpening() === 'off') {
      return;
    }
    this.hoveredLink = target;
    const xterm: Xterm | null = this.xterm;
    const screen: Element | null | undefined = xterm?.element?.querySelector('.xterm-screen');
    if (xterm === null || screen === null || screen === undefined) {
      return;
    }
    // Stand the anchor on the row the pointer is in, at the pointer's column, so the hint opens just
    // beneath the line rather than over it.
    const hostRect: DOMRect = this.host.nativeElement.getBoundingClientRect();
    const screenRect: DOMRect = screen.getBoundingClientRect();
    const rowHeight: number = screenRect.height / xterm.rows;
    const row: number = Math.floor((event.clientY - screenRect.top) / rowHeight);
    const anchor: HTMLSpanElement = this.linkAnchor().nativeElement;
    anchor.style.transform = `translate(${event.clientX - hostRect.left}px, ${
      screenRect.top + row * rowHeight - hostRect.top
    }px)`;
    anchor.style.blockSize = `${rowHeight}px`;

    const gesture: string =
      this.linkOpening() === 'click'
        ? 'click'
        : window.host?.platform === 'darwin'
          ? '⌘-click'
          : 'Ctrl-click';
    const shown: string =
      target.kind === 'url'
        ? target.url
        : `${target.path}${target.line === null ? '' : `:${target.line}`}${
            target.column === null ? '' : `:${target.column}`
          }`;
    this.linkTooltip.set(`${shown} (${gesture} to open)`);
    this.changeDetector.detectChanges();
    const tooltip: TooltipTrigger = this.linkAnchorTooltip();
    tooltip.hide();
    tooltip.show();
  }

  /**
   * Forgets the link the pointer was on, and takes its hint down.
   */
  private leaveLink(): void {
    this.hoveredLink = null;
    this.linkAnchorTooltip().hide();
  }

  /**
   * Opens what a link points at: an address in the browser, a file in the workspace's well.
   * @param target What the link points at.
   */
  private openLink(target: TerminalLinkTarget): void {
    if (target.kind === 'url') {
      void this.shellService.openExternal(target.url);
    } else {
      void this.pathLinks?.open(target.path, target.line, target.column);
    }
  }

  /**
   * Handles a right-click: on a link, opens the link's menu; elsewhere, does what Right-Click says —
   * opens the terminal's menu, pastes, or leaves xterm to select the word under the pointer.
   * @param event The right-click, which places the menu; the trigger consumes it.
   */
  protected onContextMenu(event: MouseEvent): void {
    const link: TerminalLinkTarget | null = this.hoveredLink;
    if (link === null && this.xterm === null) {
      return;
    }
    if (link === null && this.rightClick() !== 'menu') {
      if (this.rightClick() === 'paste') {
        event.preventDefault();
        this.paste();
      }
      return;
    }
    const target: MenuSubject = link ?? TERMINAL_MENU;
    this.linkAnchorTooltip().hide();
    this.linkMenuContext.$implicit = target;
    const trigger: CdkContextMenuTrigger = this.linkMenuTrigger();
    trigger.menuData = this.linkMenuContext;
    trigger._openOnContextMenu(event);
    event.stopPropagation();
    this.changeDetector.markForCheck();
  }

  /**
   * Runs the chosen row of a link's menu once the menu has closed, then gives the terminal its focus
   * back.
   * @param choice The chosen row and the link the menu was opened for.
   */
  protected onLinkMenuChosen(choice: MenuChoice): void {
    const target: MenuSubject | undefined = choice.data as MenuSubject | undefined;
    if (target === undefined) {
      return;
    }
    if (target === TERMINAL_MENU) {
      queueMicrotask((): void => this.runTerminalMenu(choice.id));
      return;
    }
    queueMicrotask((): void => {
      if (choice.id === 'open') {
        this.openLink(target);
        return;
      }
      const browser: string | undefined = this.browsers.browserOfMenuChoice(choice.id);
      if (browser !== undefined && target.kind === 'url') {
        void this.shellService.openExternal(target.url, 'content', browser);
        return;
      }
      void this.writeClipboard(target.kind === 'url' ? target.url : target.path);
      this.xterm?.focus();
    });
  }

  /**
   * Applies a changed look to the running terminal, re-fitting the grid when the font moved.
   * @param xterm The terminal.
   * @param look The look to apply.
   */
  private applyAppearance(xterm: Xterm, look: TerminalAppearance): void {
    const resized: boolean =
      xterm.options.fontFamily !== look.fontFamily || xterm.options.fontSize !== look.fontSize;
    xterm.options.fontFamily = look.fontFamily;
    xterm.options.fontSize = look.fontSize;
    xterm.options.scrollback = look.scrollback;
    xterm.options.cursorStyle = look.cursorStyle;
    xterm.options.cursorBlink = look.cursorBlink;
    this.useRenderer(xterm, look.gpu);
    if (resized) {
      this.handleResize();
    }
  }

  /**
   * Draws the terminal on the GPU or with the standard renderer. A GPU that cannot start WebGL, or
   * loses its context later, leaves the terminal on the standard renderer rather than blank.
   * @param xterm The terminal.
   * @param gpu Whether to draw on the GPU.
   */
  private useRenderer(xterm: Xterm, gpu: boolean): void {
    if (!gpu) {
      this.disposeWebgl();
      return;
    }
    if (this.webgl !== null) {
      return;
    }
    try {
      const webgl: WebglAddon = new WebglAddon();
      webgl.onContextLoss((): void => {
        this.log.warn('Terminal', `GPU renderer lost its context for '${this.terminalId()}'`);
        this.disposeWebgl();
      });
      xterm.loadAddon(webgl);
      this.webgl = webgl;
    } catch (error: unknown) {
      this.log.warn('Terminal', 'GPU renderer unavailable; using the standard renderer', error);
      this.webgl = null;
    }
  }

  /**
   * Stops drawing on the GPU, returning the terminal to the standard renderer.
   */
  private disposeWebgl(): void {
    const webgl: WebglAddon | null = this.webgl;
    this.webgl = null;
    try {
      webgl?.dispose();
    } catch {
      // A context already lost can fail to tear down; the standard renderer takes over regardless.
    }
  }

  /**
   * Runs a row of the terminal's own right-click menu.
   * @param id The row chosen.
   */
  private runTerminalMenu(id: string): void {
    switch (id) {
      case 'copy':
        this.copy();
        return;
      case 'paste':
        this.paste();
        return;
      case 'clear':
        this.clear();
        return;
      case 'find':
        this.findRequested.emit();
        return;
      default:
        return;
    }
  }

  /**
   * Catches a paste on its way to xterm, so a multi-line one is asked about first. A paste that
   * needs no question is left to xterm.
   * @param event The paste.
   */
  private readonly onPasteEvent: (event: ClipboardEvent) => void = (
    event: ClipboardEvent,
  ): void => {
    const text: string = event.clipboardData?.getData('text/plain') ?? '';
    if (!this.settings.get('terminal.warnMultiLinePaste') || !isMultiLinePaste(text)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void this.pasteText(text);
  };

  /**
   * Rings the bell as Bell says: a short tone, a flash of the terminal, or nothing.
   */
  private onBell(): void {
    const bell: 'none' | 'sound' | 'visual' = this.settings.get('terminal.bell');
    if (bell === 'sound') {
      ringBell();
      return;
    }
    if (bell !== 'visual') {
      return;
    }
    const host: HTMLDivElement = this.container().nativeElement;
    host.classList.add('terminal--bell');
    if (this.bellFlash !== null) {
      clearTimeout(this.bellFlash);
    }
    this.bellFlash = setTimeout((): void => {
      this.bellFlash = null;
      host.classList.remove('terminal--bell');
    }, BELL_FLASH_MS);
  }

  /**
   * Colours the links in the output as they are printed, or stops, as Link Opening is on or Off.
   * @param xterm The terminal.
   * @param on Whether links are coloured.
   */
  private decorateLinks(xterm: Xterm, on: boolean): void {
    if (!on) {
      this.linkDecorator?.dispose();
      this.linkDecorator = null;
      this.leaveLink();
      return;
    }
    this.linkDecorator ??= new TerminalLinkDecorator(xterm, this.resolvePath, (): string =>
      this.linkColour(),
    );
  }

  /**
   * Builds the end-of-process banner. A signal-terminated process often reports exit code 0, so the
   * signal is named when present — a stopped run must not read as a success.
   * @param exitCode The process exit code.
   * @param signal The number of the signal that ended it, or null when it exited on its own.
   * @returns Returns the banner line.
   */
  private exitBanner(exitCode: number, signal: number | null): string {
    return signal !== null
      ? `\r\n\x1b[90m[Process terminated by signal ${signal}]\x1b[0m`
      : `\r\n\x1b[90m[Process exited with code ${exitCode}]\x1b[0m`;
  }

  /**
   * Writes PTY output to the terminal, honouring scroll lock. While locked the viewport is restored to
   * its pre-write top line once xterm has parsed the chunk, so streaming output does not drag the view
   * down to the tail. Content that ages out of the scrollback still scrolls away naturally.
   * @param data The output chunk from the PTY.
   */
  private writeOutput(data: string): void {
    const xterm: Xterm | null = this.xterm;
    if (xterm === null) {
      return;
    }
    const id: string = this.terminalId();
    if (!this.scrollLocked) {
      xterm.write(data, (): void => this.bridge.acknowledge(id, data.length));
      return;
    }
    const top: number = xterm.buffer.active.viewportY;
    xterm.write(data, (): void => {
      xterm.scrollToLine(top);
      this.bridge.acknowledge(id, data.length);
    });
  }

  /**
   * Reads the full buffer of the terminal as plain text, with trailing blank lines removed.
   * @returns Returns the terminal buffer contents.
   */
  private getBufferText(): string {
    const xterm: Xterm | null = this.xterm;
    if (xterm === null) {
      return '';
    }
    const buffer: Xterm['buffer']['active'] = xterm.buffer.active;
    const lines: string[] = [];
    for (let index: number = 0; index < buffer.length; index++) {
      lines.push(buffer.getLine(index)?.translateToString(true) ?? '');
    }
    return lines.join('\n').replace(/\n+$/, '');
  }

  /**
   * Reads the colour links are drawn in: the app's info colour, in the `#RRGGBB` form xterm draws.
   * @returns Returns the colour.
   */
  private linkColour(): string {
    const value: string = getComputedStyle(document.documentElement)
      .getPropertyValue('--info-color')
      .trim();
    const short: RegExpExecArray | null = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
    if (short !== null) {
      return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
    }
    return /^#[0-9a-f]{6}$/i.test(value) ? value : LINK_COLOUR_FALLBACK;
  }

  /**
   * Builds the xterm theme from the application's palette primitives, keyed by the current resolved
   * mode and accent so the terminal stays in sync with the appearance settings, its sixteen ANSI
   * colours matched to the mode: a dark screen's yellow is unreadable on a light one.
   * @returns Returns the xterm theme.
   */
  private buildTheme(): ITheme {
    const styles: CSSStyleDeclaration = getComputedStyle(document.documentElement);
    const read: (name: string) => string = (name: string): string =>
      styles.getPropertyValue(name).trim();
    const dark: boolean = this.themeService.resolvedMode() === 'dark';
    const light: string = read('--gray-100');
    const ink: string = read('--gray-900');
    return {
      ...terminalPalette(dark),
      background: dark ? ink : light,
      foreground: dark ? light : ink,
      cursor: this.themeService.accentHex(),
      cursorAccent: dark ? ink : light,
      selectionBackground: `rgba(${this.themeService.accentRgb()}, ${SELECTION_ALPHA})`,
    };
  }

  /**
   * Renders a fallback message when the terminal is not running inside Electron.
   */
  private renderUnavailable(): void {
    this.container().nativeElement.textContent =
      'Terminal is only available when running inside Electron.';
  }
}
