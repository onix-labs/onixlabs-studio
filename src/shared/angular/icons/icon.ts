/**
 * Represents an icon in the application's icon set.
 *
 * This is a strongly-typed enumeration: every icon the application renders is exposed as a static
 * member, each mapping a semantic icon to the CSS class list that draws it. Call sites reference the
 * member (such as {@link Icon.SETTINGS}) through the `app-icon` component and never the underlying
 * class string, so replacing the icon library — or changing an icon's weight or variant — is a
 * change to this file alone.
 *
 * The weight/variant is deliberately baked into each class list rather than chosen at the call site,
 * because a replacement library is not guaranteed to offer the same variants; keeping the variant
 * here means a future swap never has to revisit every `app-icon` instance. Size, colour and rotation
 * remain presentational and are chosen per instance.
 *
 * Icons are drawn from Phosphor Icons. The regular (`ph ph-{name}`), bold (`ph-bold ph-{name}`),
 * fill (`ph-fill ph-{name}`) and duotone (`ph-duotone ph-{name}`) weights are loaded; see
 * `src/angular/styles/_icons.scss`.
 */
export class Icon {
  // --- Title strip: action buttons ---

  /**
   * Gets the settings icon, shown on the settings button and the settings tab.
   */
  public static readonly SETTINGS: Icon = new Icon('ph ph-gear-six');

  /**
   * Gets the new-tab (grid-dots) icon shown on the new-tab button.
   */
  public static readonly GRID_DOTS: Icon = new Icon('ph-bold ph-dots-nine');

  /**
   * Gets the mission-control (rocket-launch) icon shown on the title-strip button that opens the
   * Mission Control tab and on the tab itself.
   */
  public static readonly ROCKET_LAUNCH: Icon = new Icon('ph-duotone ph-rocket-launch');

  /**
   * Gets the hide-empty-agents icon shown on Mission Control's View group toggle.
   */
  public static readonly HIDE_EMPTY: Icon = new Icon('ph-duotone ph-circle-dashed');

  /**
   * Gets the hide-idle-agents icon shown on Mission Control's View group toggle.
   */
  public static readonly HIDE_IDLE: Icon = new Icon('ph-duotone ph-pause-circle');

  /**
   * Gets the hide-working-agents icon shown on Mission Control's View group toggle. Completes the
   * circle family the other two toggles wear — dashed for empty, paused for idle, playing for working
   * — so the three read as one set of run states rather than three unrelated glyphs.
   */
  public static readonly HIDE_WORKING: Icon = new Icon('ph-duotone ph-play-circle');

  /**
   * Gets the icon marking a shown agent on Mission Control's per-agent hide toggle.
   */
  public static readonly AGENT_VISIBLE: Icon = new Icon('ph-duotone ph-eye');

  /**
   * Gets the icon marking a hidden agent on Mission Control's per-agent hide toggle.
   */
  public static readonly AGENT_HIDDEN: Icon = new Icon('ph-duotone ph-eye-slash');

  /**
   * Gets the icon marking a tab shown in the title strip, on the tab menu's show/hide toggle.
   */
  public static readonly TAB_SHOWN: Icon = new Icon('ph-duotone ph-eye');

  /**
   * Gets the icon marking a tab hidden from the title strip, on the tab menu's show/hide toggle and a
   * tab's Hide Tab command.
   */
  public static readonly TAB_HIDDEN: Icon = new Icon('ph-duotone ph-eye-slash');

  /**
   * Gets the remote-control icon shown on an agent's Remote toggle (its tool strip and ribbon) and on
   * Mission Control's enable-for-every-agent toggle.
   */
  public static readonly REMOTE_CONTROL: Icon = new Icon('ph-duotone ph-devices');

  /**
   * Gets the close icon shown on tab close buttons.
   */
  public static readonly CLOSE: Icon = new Icon('ph ph-x');

  /**
   * Gets the bold close icon, used on the document well's close-all button beside its grip and
   * document-list caret.
   */
  public static readonly CLOSE_BOLD: Icon = new Icon('ph-bold ph-x');

  /**
   * Gets the expand icon shown on a modal's expand-to-fill control. Same weight as {@link CLOSE}.
   */
  public static readonly ARROWS_OUT: Icon = new Icon('ph ph-arrows-out-simple');

  /**
   * Gets the restore icon shown on a modal's expand control once expanded. Same weight as {@link CLOSE}.
   */
  public static readonly ARROWS_IN: Icon = new Icon('ph ph-arrows-in-simple');

  /**
   * Gets the frame-corners icon shown on a panel's focus control, presenting the panel in a large modal.
   */
  public static readonly FRAME_CORNERS: Icon = new Icon('ph-duotone ph-frame-corners');

  // --- Title strip: window lock ---

  /**
   * Gets the closed-padlock icon shown when the window is locked in place.
   */
  public static readonly LOCK: Icon = new Icon('ph-fill ph-lock-simple');

  /**
   * Gets the open-padlock icon shown when the window is free to move.
   */
  public static readonly LOCK_OPEN: Icon = new Icon('ph-bold ph-lock-simple-open');

  // --- Window controls (drawn by Studio on Linux) ---

  /**
   * Gets the minimize-window icon.
   */
  public static readonly WINDOW_MINIMIZE: Icon = new Icon('ph-bold ph-minus');

  /**
   * Gets the maximize-window icon, shown while the window is not maximized.
   */
  public static readonly WINDOW_MAXIMIZE: Icon = new Icon('ph-bold ph-square');

  /**
   * Gets the restore-window icon, shown in place of maximize while the window is maximized.
   */
  public static readonly WINDOW_RESTORE: Icon = new Icon('ph-bold ph-copy-simple');

  /**
   * Gets the close-window icon.
   */
  public static readonly WINDOW_CLOSE: Icon = new Icon('ph-bold ph-x');

  // --- Content types (tabs, welcome, document wells) ---

  /**
   * Gets the directory (workspace) content icon.
   */
  public static readonly DIRECTORY: Icon = new Icon('ph-duotone ph-folder-simple');

  /**
   * Gets the code content icon.
   */
  public static readonly CODE: Icon = new Icon('ph-duotone ph-brackets-curly');

  /**
   * Gets the markdown content icon.
   */
  public static readonly MARKDOWN: Icon = new Icon('ph-duotone ph-markdown-logo');

  /**
   * Gets the filled markdown-logo icon shown on the agent composer's Edit (write-in-markdown) button.
   */
  public static readonly MARKDOWN_FILL: Icon = new Icon('ph-fill ph-markdown-logo');

  /**
   * Gets the binary/hex content icon.
   */
  public static readonly BINARY: Icon = new Icon('ph-duotone ph-binary');

  /**
   * Gets the image content icon, shown on image tabs, image well documents and the welcome filter.
   */
  public static readonly IMAGE_FILE: Icon = new Icon('ph-duotone ph-image');

  /**
   * Gets the terminal content icon.
   */
  public static readonly TERMINAL: Icon = new Icon('ph-duotone ph-terminal-window');

  /**
   * Gets the Containers (Docker) content icon.
   */
  public static readonly CONTAINERS: Icon = new Icon('ph-duotone ph-shipping-container');

  /**
   * Gets the icon for container images, in the Containers view's side panel.
   */
  public static readonly CONTAINER_IMAGES: Icon = new Icon('ph-duotone ph-stack');

  /**
   * The container engine's volumes (#974).
   */
  public static readonly CONTAINER_VOLUMES: Icon = new Icon('ph-duotone ph-hard-drives');

  /**
   * Gets the System Monitor content icon.
   */
  public static readonly SYSTEM_MONITOR: Icon = new Icon('ph-duotone ph-gauge');

  // --- System Monitor: its views (the ribbon's View group, and the Overview's cards) ---

  /**
   * Gets the System Monitor's Overview icon.
   */
  public static readonly MONITOR_OVERVIEW: Icon = new Icon('ph-duotone ph-squares-four');

  /**
   * Gets the System Monitor's CPU icon.
   */
  public static readonly MONITOR_CPU: Icon = new Icon('ph-duotone ph-cpu');

  /**
   * Gets the System Monitor's Memory icon.
   */
  public static readonly MONITOR_MEMORY: Icon = new Icon('ph-duotone ph-memory');

  /**
   * Gets the System Monitor's GPU icon.
   */
  public static readonly MONITOR_GPU: Icon = new Icon('ph-duotone ph-graphics-card');

  /**
   * Gets the System Monitor's Processes icon.
   */
  public static readonly MONITOR_PROCESSES: Icon = new Icon('ph-duotone ph-stack');

  /**
   * Gets the System Monitor's Storage icon.
   */
  public static readonly MONITOR_STORAGE: Icon = new Icon('ph-duotone ph-hard-drives');

  /**
   * Gets the System Monitor's Network icon.
   */
  public static readonly MONITOR_NETWORK: Icon = new Icon('ph-duotone ph-wifi-high');

  /**
   * Gets the System Monitor's System icon.
   */
  public static readonly MONITOR_SYSTEM: Icon = new Icon('ph-duotone ph-info');

  /**
   * Gets the System Monitor's Logs icon.
   */
  public static readonly MONITOR_LOGS: Icon = new Icon('ph-duotone ph-file-text');

  /**
   * Gets the icon for a graph over time in the System Monitor.
   */
  public static readonly MONITOR_TREND: Icon = new Icon('ph-duotone ph-chart-line');

  /**
   * Gets the icon for readings grouped into bars in the System Monitor.
   */
  public static readonly MONITOR_GROUPED: Icon = new Icon('ph-duotone ph-chart-bar-horizontal');

  /**
   * Gets the icon for a ranked list in the System Monitor.
   */
  public static readonly MONITOR_RANKED: Icon = new Icon('ph-duotone ph-list-numbers');

  /**
   * Gets the icon for swap in the System Monitor.
   */
  public static readonly MONITOR_SWAP: Icon = new Icon('ph-duotone ph-arrows-left-right');

  /**
   * Gets the icon for statistics in the System Monitor.
   */
  public static readonly MONITOR_STATISTICS: Icon = new Icon('ph-duotone ph-chart-bar');

  /**
   * Gets the icon for a composition over time in the System Monitor.
   */
  public static readonly MONITOR_COMPOSITION: Icon = new Icon('ph-duotone ph-stack-simple');

  /**
   * Gets the icon for temperature in the System Monitor.
   */
  public static readonly MONITOR_TEMPERATURE: Icon = new Icon('ph ph-thermometer');

  /**
   * Gets the icon for power in the System Monitor.
   */
  public static readonly MONITOR_POWER: Icon = new Icon('ph ph-lightning');

  /**
   * Gets the icon for a fan in the System Monitor.
   */
  public static readonly MONITOR_FAN: Icon = new Icon('ph ph-fan');

  /**
   * Gets the icon for the GPU's 3D engine in the System Monitor.
   */
  public static readonly MONITOR_ENGINE_3D: Icon = new Icon('ph ph-cube');

  /**
   * Gets the icon for the GPU's video decoder in the System Monitor.
   */
  public static readonly MONITOR_ENGINE_DECODE: Icon = new Icon('ph ph-film-strip');

  /**
   * Gets the icon for the GPU's video encoder in the System Monitor.
   */
  public static readonly MONITOR_ENGINE_ENCODE: Icon = new Icon('ph ph-video-camera');

  /**
   * Gets the icon for the GPU's copy engine in the System Monitor.
   */
  public static readonly MONITOR_ENGINE_COPY: Icon = new Icon('ph ph-copy-simple');

  /**
   * Gets the icon for the GPU's compute engine in the System Monitor.
   */
  public static readonly MONITOR_ENGINE_COMPUTE: Icon = new Icon('ph ph-function');

  /**
   * Gets the icon for a grid layout in the System Monitor.
   */
  public static readonly MONITOR_GRID: Icon = new Icon('ph ph-squares-four');

  /**
   * Gets the icon for a list layout in the System Monitor.
   */
  public static readonly MONITOR_LIST: Icon = new Icon('ph ph-rows');

  /**
   * Gets the icon for the System Monitor's process list with roomy rows that carry graphs.
   */
  public static readonly MONITOR_COMFORTABLE: Icon = new Icon('ph ph-rows');

  /**
   * Gets the icon for the System Monitor's process list with dense rows.
   */
  public static readonly MONITOR_COMPACT: Icon = new Icon('ph ph-list');

  /**
   * Gets the icon for choosing the columns the System Monitor's process list shows.
   */
  public static readonly MONITOR_COLUMNS: Icon = new Icon('ph ph-columns');

  /**
   * Gets the icon for going to the first page of a paged list.
   */
  public static readonly PAGE_FIRST: Icon = new Icon('ph ph-caret-double-left');

  /**
   * Gets the icon for going to the last page of a paged list.
   */
  public static readonly PAGE_LAST: Icon = new Icon('ph ph-caret-double-right');

  /**
   * Gets the icon for a GPU's video memory in the System Monitor.
   */
  public static readonly MONITOR_VRAM: Icon = new Icon('ph-duotone ph-circuitry');

  /**
   * Gets the icon for a log record's context (the values logged with its message).
   */
  public static readonly MONITOR_CONTEXT: Icon = new Icon('ph ph-brackets-curly');

  /**
   * Gets the icon for a log record as it is stored.
   */
  public static readonly MONITOR_RAW: Icon = new Icon('ph ph-code');

  /**
   * Gets the icon for a storage device in the System Monitor's Storage view.
   */
  public static readonly MONITOR_DRIVE: Icon = new Icon('ph-duotone ph-hard-drive');

  /**
   * Gets the icon for a USB storage device in the System Monitor's Storage view.
   */
  public static readonly MONITOR_DRIVE_USB: Icon = new Icon('ph-duotone ph-usb');

  /**
   * Gets the icon for a storage device's input/output operations in the System Monitor.
   */
  public static readonly MONITOR_IOPS: Icon = new Icon('ph-duotone ph-speedometer');

  /**
   * Gets the icon for a device's activity (how busy it is) in the System Monitor.
   */
  public static readonly MONITOR_ACTIVITY: Icon = new Icon('ph-duotone ph-pulse');

  /**
   * Gets the icon for a wired (Ethernet) network interface in the System Monitor.
   */
  public static readonly MONITOR_ETHERNET: Icon = new Icon('ph-duotone ph-network');

  /**
   * Gets the icon for a Wi-Fi network interface in the System Monitor.
   */
  public static readonly MONITOR_WIFI: Icon = new Icon('ph-duotone ph-wifi-high');

  /**
   * Gets the icon for the loopback network interface in the System Monitor.
   */
  public static readonly MONITOR_LOOPBACK: Icon = new Icon('ph-duotone ph-arrows-clockwise');

  /**
   * Gets the icon for a VPN or tunnel network interface in the System Monitor.
   */
  public static readonly MONITOR_VPN: Icon = new Icon('ph-duotone ph-lock-key');

  /**
   * Gets the icon for a bridge network interface in the System Monitor.
   */
  public static readonly MONITOR_BRIDGE: Icon = new Icon('ph-duotone ph-share-network');

  /**
   * Gets the icon for a virtual network interface in the System Monitor.
   */
  public static readonly MONITOR_VIRTUAL: Icon = new Icon('ph-duotone ph-cube');

  /**
   * Gets the icon for network packets in the System Monitor.
   */
  public static readonly MONITOR_PACKETS: Icon = new Icon('ph-duotone ph-package');

  /**
   * Gets the icon for network connections in the System Monitor.
   */
  public static readonly MONITOR_CONNECTIONS: Icon = new Icon('ph-duotone ph-arrows-left-right');

  /**
   * Gets the icon for a volume in the System Monitor's storage list.
   */
  public static readonly MONITOR_VOLUME: Icon = new Icon('ph ph-hard-drive');

  /**
   * Gets the icon for a process in the System Monitor's process lists.
   */
  public static readonly MONITOR_PROCESS: Icon = new Icon('ph ph-app-window');

  /**
   * Gets the icon for a shell process in the System Monitor's process lists.
   */
  public static readonly MONITOR_SHELL: Icon = new Icon('ph ph-terminal-window');

  /**
   * Gets the icon for the operating system in the System Monitor's system facts.
   */
  public static readonly MONITOR_OS: Icon = new Icon('ph ph-desktop-tower');

  /**
   * Gets the icon for uptime in the System Monitor's system facts.
   */
  public static readonly MONITOR_UPTIME: Icon = new Icon('ph ph-clock');

  /**
   * Gets the icon for the logging session in the System Monitor's system facts.
   */
  public static readonly MONITOR_SESSION: Icon = new Icon('ph ph-user');

  /**
   * Gets the arrow marking a received or read rate in the System Monitor.
   */
  public static readonly MONITOR_IN: Icon = new Icon('ph-bold ph-arrow-down');

  /**
   * Gets the arrow marking a sent or written rate in the System Monitor.
   */
  public static readonly MONITOR_OUT: Icon = new Icon('ph-bold ph-arrow-up');

  /**
   * Gets the AI Manager content icon, which also stands for its Local Models sub-view.
   */
  public static readonly AI_MODELS: Icon = new Icon('ph-duotone ph-cpu');

  /**
   * Gets the AI Manager's Persona sub-view icon (#1514), which replaced Prompt Profiles.
   */
  public static readonly AI_PERSONA: Icon = new Icon('ph-duotone ph-user-circle');

  /**
   * Gets the icon of a persona core entry: what every conversation is given.
   */
  public static readonly PERSONA_CORE: Icon = new Icon('ph-duotone ph-push-pin');

  /**
   * Gets the icon of a persona memory: what an agent looks up when it is relevant.
   */
  public static readonly PERSONA_MEMORY: Icon = new Icon('ph-duotone ph-brain');

  /**
   * Gets the AI Manager's Skills sub-view icon.
   */
  public static readonly AI_SKILLS: Icon = new Icon('ph-duotone ph-sparkle');

  /**
   * Gets the Plugins content icon, which also stands for every category at once.
   */
  public static readonly PLUGINS: Icon = new Icon('ph-duotone ph-puzzle-piece');

  /**
   * Gets the decoders category icon.
   *
   * ⚠️ The same glyph as {@link AI_MODELS} and deliberately a separate token: a decoder category is not
   * a model manager, and a shared token would make renaming one rename the other.
   */
  public static readonly DECODERS: Icon = new Icon('ph-duotone ph-cpu');

  /**
   * Gets the language servers category icon.
   */
  public static readonly LANGUAGE_SERVERS: Icon = new Icon('ph-duotone ph-desktop-tower');

  /**
   * Gets the light weight of each category's glyph, used on a plugin row.
   *
   * ⚠️ A parallel set rather than a weight chosen at the call site, because picking a token is how a
   * weight is picked here — the categories panel wants the duotone family so it reads as a set of
   * destinations, while a row wants the light one so a list of them does not turn into a wall of
   * colour. Same glyphs, so a plugin and the category filtering to it still look like the same thing.
   */
  public static readonly PLUGINS_LIGHT: Icon = new Icon('ph-light ph-puzzle-piece');

  /**
   * Gets the light weight of the AI agents glyph, for a plugin row.
   */
  public static readonly AGENT_LIGHT: Icon = new Icon('ph-light ph-brain');

  /**
   * Gets the light weight of the container engines glyph, for a plugin row.
   */
  public static readonly CONTAINERS_LIGHT: Icon = new Icon('ph-light ph-shipping-container');

  /**
   * Gets the light weight of the debug adapters glyph, for a plugin row.
   */
  public static readonly DEBUG_LIGHT: Icon = new Icon('ph-light ph-bug');

  /**
   * Gets the light weight of the decoders glyph, for a plugin row.
   */
  public static readonly DECODERS_LIGHT: Icon = new Icon('ph-light ph-cpu');

  /**
   * Gets the light weight of the language servers glyph, for a plugin row.
   */
  public static readonly LANGUAGE_SERVERS_LIGHT: Icon = new Icon('ph-light ph-desktop-tower');

  /**
   * Gets the agent content icon.
   */
  public static readonly AGENT: Icon = new Icon('ph-duotone ph-brain');

  /**
   * The bell shown when agent requests are waiting for the user.
   */
  public static readonly BELL: Icon = new Icon('ph-duotone ph-bell-ringing');

  /**
   * The hourglass on an agent work board's card waiting on other issues (#1693).
   */
  public static readonly BOARD_BLOCKED: Icon = new Icon('ph-duotone ph-hourglass-medium');

  /**
   * The people on an agent work board's standup summary toggle (#1693).
   */
  public static readonly BOARD_STANDUP: Icon = new Icon('ph-duotone ph-users-three');

  /**
   * The bell shown on the notification tray's trigger while notifications are muted.
   */
  public static readonly BELL_SLASH: Icon = new Icon('ph-duotone ph-bell-slash');

  /**
   * Gets the thin agent (brain) glyph shown large in the agent panel's empty state.
   */
  public static readonly AGENT_EMPTY: Icon = new Icon('ph-thin ph-brain');

  /**
   * Gets the glyph marking the agent's reasoning (a settled thinking disclosure in the transcript).
   */
  public static readonly THINKING: Icon = new Icon('ph ph-brain');

  /**
   * Gets the glyph for an attached editor selection (agent context).
   */
  public static readonly SELECTION: Icon = new Icon('ph ph-selection');

  /**
   * Gets the glyph marking a sub-agent lane (a Task spawning nested work) in the agent transcript.
   */
  public static readonly SUBAGENT: Icon = new Icon('ph-duotone ph-robot');

  /**
   * Gets the sparkle glyph marking an AI-assisted action (for example generating a commit message).
   */
  public static readonly SPARKLE: Icon = new Icon('ph ph-sparkle');

  /**
   * Gets the generic action glyph shown on an agent tool-call timeline node.
   */
  public static readonly ACTION: Icon = new Icon('ph ph-lightning');

  /**
   * Gets the glyph on a timeline node for a tool that reads a file or document.
   */
  public static readonly TOOL_READ: Icon = new Icon('ph ph-newspaper-clipping');

  /**
   * Gets the glyph on a timeline node for a tool that writes or edits a file or document.
   */
  public static readonly TOOL_WRITE: Icon = new Icon('ph ph-pencil-simple');

  /**
   * Gets the glyph on a timeline node for a permission prompt (the agent asking to run something).
   */
  public static readonly PROMPT_PERMISSION: Icon = new Icon('ph ph-shield');

  /**
   * Gets the glyph on a timeline node for a question the agent asks the user.
   */
  public static readonly PROMPT_QUESTION: Icon = new Icon('ph ph-question');

  /**
   * Gets the glyph on a timeline node for an edit decision (a staged edit awaiting apply or reject).
   */
  public static readonly PROMPT_EDIT: Icon = new Icon('ph ph-git-diff');

  /**
   * Gets the glyph on a timeline node for a workspace an agent tab offers to make (#876).
   */
  public static readonly WORKSPACE_PROPOSAL: Icon = new Icon('ph ph-folder-simple-plus');

  /**
   * Gets the glyph on a timeline node for a failed run.
   */
  public static readonly PROMPT_ERROR: Icon = new Icon('ph ph-x-circle');

  // --- Ribbon: file commands ---

  /**
   * Gets the open-file/folder icon.
   */
  public static readonly FOLDER_OPEN: Icon = new Icon('ph-duotone ph-folder-open');

  /**
   * Gets the save icon.
   */
  public static readonly SAVE: Icon = new Icon('ph-duotone ph-floppy-disk');

  /**
   * Gets the save-as (save to a new file) icon.
   */
  public static readonly SAVE_AS: Icon = new Icon('ph-duotone ph-floppy-disk-back');

  /**
   * Gets the save-all (save every unsaved document) icon.
   */
  public static readonly SAVE_ALL: Icon = new Icon('ph-duotone ph-copy-simple');

  /**
   * Gets the code-cleanup icon (organise imports, then format).
   */
  public static readonly CODE_CLEANUP: Icon = new Icon('ph-duotone ph-sparkle');

  /**
   * Gets the layout-preset icon, used by the ribbon's View group for the default layout.
   */
  public static readonly LAYOUT_PRESET: Icon = new Icon('ph-duotone ph-layout');

  /**
   * Gets the manage/settings-list icon, used for management dialogs.
   */
  public static readonly MANAGE: Icon = new Icon('ph-duotone ph-sliders-horizontal');

  /**
   * Gets the default-marker (star) icon.
   */
  public static readonly STAR: Icon = new Icon('ph-fill ph-star');

  /**
   * Gets the export-to-PDF icon.
   */
  public static readonly EXPORT_PDF: Icon = new Icon('ph-duotone ph-file-pdf');

  /**
   * Gets the print icon.
   */
  public static readonly PRINT: Icon = new Icon('ph-duotone ph-printer');

  // --- Ribbon: edit commands ---

  /**
   * Gets the cut icon.
   */
  public static readonly CUT: Icon = new Icon('ph-duotone ph-scissors');

  /**
   * Gets the copy icon.
   */
  public static readonly COPY: Icon = new Icon('ph-duotone ph-copy-simple');

  /**
   * Gets the paste icon.
   */
  public static readonly PASTE: Icon = new Icon('ph-duotone ph-clipboard');

  /**
   * Gets the undo icon.
   */
  public static readonly UNDO: Icon = new Icon('ph ph-arrow-u-up-left');

  /**
   * Gets the bold undo glyph used by the markdown tool strip.
   */
  public static readonly UNDO_BOLD: Icon = new Icon('ph-bold ph-arrow-u-up-left');

  /**
   * Gets the redo icon.
   */
  public static readonly REDO: Icon = new Icon('ph ph-arrow-u-down-right');

  /**
   * Gets the bold redo glyph used by the markdown tool strip.
   */
  public static readonly REDO_BOLD: Icon = new Icon('ph-bold ph-arrow-u-down-right');

  /**
   * Gets the find/search icon.
   */
  public static readonly SEARCH: Icon = new Icon('ph-duotone ph-magnifying-glass');

  /**
   * Gets the replace icon: two opposing arrows, one text swapped for another.
   */
  public static readonly REPLACE: Icon = new Icon('ph-duotone ph-swap');

  // --- Ribbon: run, format and session ---

  /**
   * Gets the run/play/start icon.
   */
  public static readonly PLAY: Icon = new Icon('ph-duotone ph-play');

  /**
   * Gets the stop icon.
   */
  public static readonly STOP: Icon = new Icon('ph-duotone ph-stop');

  /**
   * Gets the pause icon, shown on the Reader panel's transport toggle while playing.
   */
  public static readonly PAUSE: Icon = new Icon('ph-fill ph-pause');

  /**
   * Gets the filled play icon, shown on the Reader panel's transport toggle while paused.
   */
  public static readonly PLAY_FILL: Icon = new Icon('ph-fill ph-play');

  /**
   * Gets the skip-to-previous icon, shown on the Reader panel's previous-paragraph control.
   */
  public static readonly SKIP_BACK: Icon = new Icon('ph-fill ph-skip-back');

  /**
   * Gets the skip-to-next icon, shown on the Reader panel's next-paragraph control.
   */
  public static readonly SKIP_FORWARD: Icon = new Icon('ph-fill ph-skip-forward');

  /**
   * Gets the debug icon.
   */
  public static readonly DEBUG: Icon = new Icon('ph-duotone ph-bug');

  /**
   * Gets the format-document (magic wand) icon.
   */
  public static readonly FORMAT: Icon = new Icon('ph-duotone ph-magic-wand');

  /**
   * Gets the clear icon (terminal screen, agent conversation).
   */
  public static readonly CLEAR: Icon = new Icon('ph-duotone ph-trash-simple');

  /**
   * Gets the compact-conversation icon.
   */
  public static readonly COMPACT: Icon = new Icon('ph-duotone ph-trash');

  // --- Ribbon: markdown text formatting ---

  /**
   * Gets the bold icon.
   */
  public static readonly BOLD: Icon = new Icon('ph ph-text-b');

  /**
   * Gets the bold-weight variant of the bold-formatting glyph, used by the markdown tool strip.
   */
  public static readonly BOLD_BOLD: Icon = new Icon('ph-bold ph-text-b');

  /**
   * Gets the italic icon.
   */
  public static readonly ITALIC: Icon = new Icon('ph ph-text-italic');

  /**
   * Gets the bold italic-formatting glyph used by the markdown tool strip.
   */
  public static readonly ITALIC_BOLD: Icon = new Icon('ph-bold ph-text-italic');

  /**
   * Gets the strikethrough icon.
   */
  public static readonly STRIKETHROUGH: Icon = new Icon('ph ph-text-strikethrough');

  /**
   * Gets the bold strikethrough-formatting glyph used by the markdown tool strip.
   */
  public static readonly STRIKETHROUGH_BOLD: Icon = new Icon('ph-bold ph-text-strikethrough');

  /**
   * Gets the inline-code icon.
   */
  public static readonly CODE_INLINE: Icon = new Icon('ph ph-code');

  /**
   * Gets the bold inline-code glyph used by the markdown tool strip.
   */
  public static readonly CODE_INLINE_BOLD: Icon = new Icon('ph-bold ph-code');

  /**
   * Gets the align-left icon.
   */
  public static readonly ALIGN_LEFT: Icon = new Icon('ph ph-text-align-left');

  /**
   * Gets the align-center icon.
   */
  public static readonly ALIGN_CENTER: Icon = new Icon('ph ph-text-align-center');

  /**
   * Gets the align-right icon.
   */
  public static readonly ALIGN_RIGHT: Icon = new Icon('ph ph-text-align-right');

  /**
   * Gets the table icon.
   */
  public static readonly TABLE: Icon = new Icon('ph-duotone ph-grid-nine');

  /**
   * Gets the bold table glyph used by the markdown tool strip.
   */
  public static readonly TABLE_BOLD: Icon = new Icon('ph-bold ph-grid-nine');

  /**
   * Gets the horizontal-divider icon.
   */
  public static readonly DIVIDER: Icon = new Icon('ph ph-minus');

  /**
   * Gets the bold divider glyph used by the markdown tool strip.
   */
  public static readonly DIVIDER_BOLD: Icon = new Icon('ph-bold ph-minus');

  /**
   * Gets the image icon, shown on the markdown Insert group's Image button.
   */
  public static readonly IMAGE: Icon = new Icon('ph ph-image');

  /**
   * Gets the link icon, shown on the markdown Insert group's Link button.
   */
  public static readonly LINK: Icon = new Icon('ph ph-link');

  /**
   * Gets the open-externally icon, shown on a control that leaves Studio for the user's browser (a
   * pull request or issue on its forge).
   */
  public static readonly OPEN_EXTERNAL: Icon = new Icon('ph ph-arrow-square-out');

  /**
   * Gets the close-issue icon, on the issue document's strip while the issue is open.
   */
  public static readonly ISSUE_CLOSE: Icon = new Icon('ph-duotone ph-check-circle');

  /**
   * Gets the reopen-issue icon, on the issue document's strip while the issue is closed.
   */
  public static readonly ISSUE_REOPEN: Icon = new Icon('ph-duotone ph-arrow-counter-clockwise');

  /**
   * Gets the bold open-external glyph used by the markdown tool strip's open-in-tab button.
   */
  public static readonly OPEN_EXTERNAL_BOLD: Icon = new Icon('ph-bold ph-arrow-square-out');

  /**
   * Gets the open-editor glyph on the agent composer's button that opens the Markdown Prompt Editor.
   */
  public static readonly COMPOSER_OPEN_EDITOR: Icon = new Icon('ph-duotone ph-arrow-square-out');

  /**
   * Gets the math icon, shown on the markdown Insert group's Math button.
   */
  public static readonly MATH: Icon = new Icon('ph ph-function');

  /**
   * Gets the diagram icon, shown on the markdown Insert group's Diagram button.
   */
  public static readonly DIAGRAM: Icon = new Icon('ph ph-graph');

  /**
   * Gets the footnote icon, shown on the markdown Insert group's Footnote button.
   */
  public static readonly FOOTNOTE: Icon = new Icon('ph ph-asterisk');

  /**
   * Gets the collapse (details/summary) icon, shown on the markdown Insert group's Collapse button.
   */
  public static readonly COLLAPSE: Icon = new Icon('ph ph-caret-circle-down');

  /**
   * Gets the emoji icon, shown on the markdown Insert group's Emoji button.
   */
  public static readonly EMOJI: Icon = new Icon('ph ph-smiley');

  /**
   * Gets the outline icon, shown on the markdown Tools group's Outline button.
   */
  public static readonly OUTLINE: Icon = new Icon('ph ph-list-dashes');

  /**
   * Gets the review (spelling and grammar) icon, shown on the markdown Tools group's Review button.
   */
  public static readonly REVIEW: Icon = new Icon('ph-duotone ph-text-aa');

  /**
   * Gets the reader (read-aloud) icon, shown on the markdown Tools group's Reader button.
   */
  public static readonly READER: Icon = new Icon('ph-duotone ph-speaker-high');

  /**
   * Gets the refresh icon, shown on the Review panel's re-analyse action.
   */
  public static readonly REFRESH: Icon = new Icon('ph ph-arrow-clockwise');

  /**
   * Gets the refresh icon in the duotone weight, for a ribbon's Refresh action.
   */
  public static readonly REFRESH_DUOTONE: Icon = new Icon('ph-duotone ph-arrow-clockwise');

  /**
   * Gets the check icon, shown on the Review panel's primary suggestion.
   */
  public static readonly CHECK: Icon = new Icon('ph ph-check');

  /**
   * Gets the dictionary (book) icon, shown on the Review panel's add-to-dictionary action.
   */
  public static readonly DICTIONARY: Icon = new Icon('ph ph-book-bookmark');

  /**
   * Gets the bullet-list icon.
   */
  public static readonly BULLET_LIST: Icon = new Icon('ph ph-list-bullets');

  /**
   * Gets the bold bullet-list glyph used by the markdown tool strip.
   */
  public static readonly BULLET_LIST_BOLD: Icon = new Icon('ph-bold ph-list-bullets');

  /**
   * Gets the numbered-list icon.
   */
  public static readonly NUMBERED_LIST: Icon = new Icon('ph ph-list-numbers');

  /**
   * Gets the bold numbered-list glyph used by the markdown tool strip.
   */
  public static readonly NUMBERED_LIST_BOLD: Icon = new Icon('ph-bold ph-list-numbers');

  /**
   * Gets the task-list icon.
   */
  public static readonly TASK_LIST: Icon = new Icon('ph ph-list-checks');

  /**
   * Gets the bold task-list glyph used by the markdown tool strip.
   */
  public static readonly TASK_LIST_BOLD: Icon = new Icon('ph-bold ph-list-checks');

  // --- Ribbon: build and source control ---

  /**
   * Gets the build icon.
   */
  public static readonly BUILD: Icon = new Icon('ph-duotone ph-stack');

  /**
   * Gets the rebuild icon.
   */
  public static readonly REBUILD: Icon = new Icon('ph-duotone ph-stack-plus');

  /**
   * Gets the clean icon.
   */
  public static readonly CLEAN: Icon = new Icon('ph-duotone ph-broom');

  /**
   * Gets the test icon.
   */
  public static readonly TEST: Icon = new Icon('ph-duotone ph-flask');

  /**
   * Gets the publish icon.
   */
  public static readonly PUBLISH: Icon = new Icon('ph-duotone ph-package');

  /**
   * Gets the restore icon.
   */
  public static readonly RESTORE: Icon = new Icon('ph-duotone ph-arrow-counter-clockwise');

  /**
   * Gets the git-commit icon.
   */
  public static readonly GIT_COMMIT: Icon = new Icon('ph-duotone ph-git-commit');

  /**
   * Gets the filter (funnel) icon on the History strip's Filter toggle.
   */
  public static readonly FILTER: Icon = new Icon('ph-duotone ph-funnel');

  /**
   * Gets the all-branches (fork) icon on the History strip's All Branches toggle.
   */
  public static readonly ALL_BRANCHES: Icon = new Icon('ph-duotone ph-git-fork');

  /**
   * Gets the go-to-HEAD (crosshair) icon on the History strip.
   */
  public static readonly GO_TO_HEAD: Icon = new Icon('ph-duotone ph-crosshair');

  /**
   * Gets the go-to-symbol icon on a code file's strip menu.
   */
  public static readonly GO_TO_SYMBOL: Icon = new Icon('ph-duotone ph-crosshair-simple');

  /**
   * Gets the go-to-line icon on a code file's strip menu.
   */
  public static readonly GO_TO_LINE: Icon = new Icon('ph-duotone ph-list-numbers');

  /**
   * Gets the References panel's icon: a list searched through (#1014).
   */
  public static readonly REFERENCES: Icon = new Icon('ph-duotone ph-list-magnifying-glass');

  /**
   * Gets the Hierarchy panel's icon (#1153), and Show Type Hierarchy's: a tree of types.
   */
  public static readonly HIERARCHY: Icon = new Icon('ph-duotone ph-tree-structure');

  /**
   * Gets the Error List's Group by Project and File toggle's icon (#1182): a list folded into a tree.
   */
  public static readonly GROUP_BY_TREE: Icon = new Icon('ph-duotone ph-tree-view');

  /**
   * Gets the icon of a type in Go to Symbol's list: a class or a struct (#1009).
   */
  public static readonly SYMBOL_CLASS: Icon = new Icon('ph ph-cube');

  /**
   * Gets the icon of an interface in Go to Symbol's list.
   */
  public static readonly SYMBOL_INTERFACE: Icon = new Icon('ph ph-plugs');

  /**
   * Gets the icon of an enum, or one of its values, in Go to Symbol's list.
   */
  public static readonly SYMBOL_ENUM: Icon = new Icon('ph ph-list-numbers');

  /**
   * Gets the icon of a function, method or constructor in Go to Symbol's list.
   */
  public static readonly SYMBOL_FUNCTION: Icon = new Icon('ph ph-function');

  /**
   * Gets the icon of a property in Go to Symbol's list.
   */
  public static readonly SYMBOL_PROPERTY: Icon = new Icon('ph ph-wrench');

  /**
   * Gets the icon of a field in Go to Symbol's list.
   */
  public static readonly SYMBOL_FIELD: Icon = new Icon('ph ph-tag');

  /**
   * Gets the icon of a variable in Go to Symbol's list.
   */
  public static readonly SYMBOL_VARIABLE: Icon = new Icon('ph ph-cube-transparent');

  /**
   * Gets the icon of a constant in Go to Symbol's list.
   */
  public static readonly SYMBOL_CONSTANT: Icon = new Icon('ph ph-pi');

  /**
   * Gets the icon of a namespace, module or package in Go to Symbol's list.
   */
  public static readonly SYMBOL_NAMESPACE: Icon = new Icon('ph ph-brackets-curly');

  /**
   * Gets the icon of an event in Go to Symbol's list.
   */
  public static readonly SYMBOL_EVENT: Icon = new Icon('ph ph-lightning');

  /**
   * Gets the icon of any other symbol in Go to Symbol's list: an operator, a type parameter, a key.
   */
  public static readonly SYMBOL_OTHER: Icon = new Icon('ph ph-dot-outline');

  /**
   * Gets the icon of a keyword in the completion list (#1021).
   */
  public static readonly SYMBOL_KEYWORD: Icon = new Icon('ph ph-key');

  /**
   * Gets the icon of a snippet in the completion list: text with tab stops to fill in.
   */
  public static readonly SYMBOL_SNIPPET: Icon = new Icon('ph ph-code-block');

  /**
   * Gets the icon of plain text in the completion list: a word from the document, say.
   */
  public static readonly SYMBOL_TEXT: Icon = new Icon('ph ph-text-aa');

  /**
   * Gets the icon of a colour in the completion list.
   */
  public static readonly SYMBOL_COLOR: Icon = new Icon('ph ph-palette');

  /**
   * Gets the icon of an operator in the completion list.
   */
  public static readonly SYMBOL_OPERATOR: Icon = new Icon('ph ph-plus-minus');

  /**
   * Gets the icon of a unit in the completion list (`px`, `em`).
   */
  public static readonly SYMBOL_UNIT: Icon = new Icon('ph ph-ruler');

  /**
   * Gets the icon of a value in the completion list.
   */
  public static readonly SYMBOL_VALUE: Icon = new Icon('ph ph-hash');

  /**
   * Gets the icon of a type parameter in the completion list.
   */
  public static readonly SYMBOL_TYPE_PARAMETER: Icon = new Icon('ph ph-brackets-angle');

  /**
   * Gets the open-file icon on a diff's strip, which opens the compared file to edit.
   */
  public static readonly OPEN_FILE: Icon = new Icon('ph-duotone ph-file-text');

  /**
   * Gets the source-control (git-branch) icon shown on the source-control tab.
   */
  public static readonly SOURCE_CONTROL: Icon = new Icon('ph-duotone ph-git-branch');

  /**
   * Gets the git-merge icon shown on merge commits and the ribbon's Merge action.
   */
  public static readonly GIT_MERGE: Icon = new Icon('ph-duotone ph-git-merge');

  /**
   * Gets the git-diff icon shown on the diff surface and the ribbon's compare action.
   */
  public static readonly GIT_DIFF: Icon = new Icon('ph-duotone ph-git-diff');

  /**
   * Gets the icon of a diff's Ignore Whitespace switch.
   */
  public static readonly DIFF_WHITESPACE: Icon = new Icon('ph-duotone ph-paragraph');

  /**
   * Gets the icon of the explorers' Ignore command, which adds a path to version control's ignore
   * list (#1043).
   */
  public static readonly GIT_IGNORE: Icon = new Icon('ph-duotone ph-eye-slash');

  /**
   * Gets the icon of the explorers' Exclude command, which takes an entry out of the explorers,
   * Expand All and Find (#1252).
   */
  public static readonly EXPLORER_EXCLUDE: Icon = new Icon('ph-duotone ph-prohibit');

  /**
   * Gets the icon of the explorers' Include command, which brings an excluded entry back (#1252).
   */
  public static readonly EXPLORER_INCLUDE: Icon = new Icon('ph-duotone ph-check-circle');

  /**
   * Gets the icon of the explorers' Stop Tracking command, which takes a path out of version control
   * while keeping it on disk (#1043).
   */
  public static readonly GIT_STOP_TRACKING: Icon = new Icon('ph-duotone ph-file-minus');

  /**
   * Gets the icon of the explorers' Show History command, which lists the commits that touched a path
   * (#1044).
   */
  public static readonly GIT_HISTORY: Icon = new Icon('ph-duotone ph-clock-counter-clockwise');

  /**
   * Gets the pull-request icon shown on the ribbon's Pull Request action.
   */
  public static readonly GIT_PULL_REQUEST: Icon = new Icon('ph-duotone ph-git-pull-request');

  /**
   * Gets the agent work board's icon, on its panel and its tab beside an agent (#1683).
   */
  public static readonly BOARD: Icon = new Icon('ph-duotone ph-kanban');

  /**
   * Gets the workspace's Security & Permissions panel icon (#1167).
   */
  public static readonly SECURITY_PERMISSIONS: Icon = new Icon('ph-duotone ph-shield-check');

  /**
   * Gets the GitHub mark, beside a board kept in a GitHub project.
   */
  public static readonly GITHUB: Icon = new Icon('ph-duotone ph-github-logo');

  /**
   * Gets the tag icon shown on the source-control tags section and tag refs.
   */
  public static readonly TAG: Icon = new Icon('ph-duotone ph-tag');

  /**
   * Gets the stash icon shown on the source-control stashes section and the ribbon's Stash action.
   */
  public static readonly STASH: Icon = new Icon('ph-duotone ph-archive');

  /**
   * Gets the worktree icon shown on the Repository panel's worktrees.
   */
  public static readonly WORKTREE: Icon = new Icon('ph-duotone ph-tree-structure');

  /**
   * Gets the glyph on the worktree the view is showing, in the Repository panel.
   */
  public static readonly WORKTREE_SHOWN: Icon = new Icon('ph-duotone ph-eye');

  /**
   * Gets the glyph on a worktree the view is not showing, in the Repository panel.
   */
  public static readonly WORKTREE_HIDDEN: Icon = new Icon('ph-duotone ph-eye-slash');

  /**
   * Gets the remote (cloud) icon shown on the source-control remotes section.
   */
  public static readonly CLOUD: Icon = new Icon('ph-duotone ph-cloud');

  /**
   * Gets the code-hosting icon (GitHub, GitLab — where a repository is hosted), for the Plugin Manager's
   * Hosting category.
   */
  public static readonly HOSTING: Icon = new Icon('ph-duotone ph-cloud');

  /**
   * Gets the code-hosting icon at the light weight, for a plugin row in the Hosting category.
   */
  public static readonly HOSTING_LIGHT: Icon = new Icon('ph-light ph-cloud');

  /**
   * Gets the lines-added icon, for a tally of what a change adds.
   */
  public static readonly PLUS_CIRCLE: Icon = new Icon('ph-duotone ph-plus-circle');

  /**
   * Gets the lines-removed icon, for a tally of what a change removes.
   */
  public static readonly MINUS_CIRCLE: Icon = new Icon('ph-duotone ph-minus-circle');

  /**
   * Gets the push (cloud with an up arrow) icon. The cloud is what distinguishes sending commits to a
   * remote from the bare arrows that count them.
   */
  public static readonly CLOUD_UP: Icon = new Icon('ph-duotone ph-cloud-arrow-up');

  /**
   * Gets the pull (cloud with a down arrow) icon.
   */
  public static readonly CLOUD_DOWN: Icon = new Icon('ph-duotone ph-cloud-arrow-down');

  /**
   * Gets the sync (cloud with a tick) icon: the state a pull and a push together leave a branch in.
   */
  public static readonly CLOUD_CHECK: Icon = new Icon('ph-duotone ph-cloud-check');

  /**
   * Gets the check-out (tray with an up arrow) icon.
   */
  public static readonly TRAY_UP: Icon = new Icon('ph-duotone ph-tray-arrow-up');

  /**
   * Gets the working-changes (pencil) icon shown on the source-control uncommitted-changes node.
   */
  public static readonly PENCIL: Icon = new Icon('ph-duotone ph-pencil-simple');

  /**
   * Gets the text-cursor icon: put text where the user types, to edit before sending (#1420). Not the
   * pencil, which means editing the thing itself.
   */
  public static readonly CURSOR_TEXT: Icon = new Icon('ph-duotone ph-cursor-text');

  /**
   * Gets the upward-arrow (push) icon.
   */
  public static readonly ARROW_UP: Icon = new Icon('ph ph-arrow-up');

  /**
   * Gets the downward-arrow (pull) icon.
   */
  public static readonly ARROW_DOWN: Icon = new Icon('ph ph-arrow-down');

  /**
   * Gets the commits-to-push (bold up arrow) icon shown on the workspace status bar's ahead count.
   */
  public static readonly COMMITS_AHEAD: Icon = new Icon('ph-bold ph-arrow-up');

  /**
   * Gets the commits-to-pull (bold down arrow) icon shown on the workspace status bar's behind count.
   */
  public static readonly COMMITS_BEHIND: Icon = new Icon('ph-bold ph-arrow-down');

  /**
   * Gets the branch (bold git-branch) icon shown on the workspace status bar's branch segment.
   */
  public static readonly BRANCH: Icon = new Icon('ph-duotone ph-git-branch');

  /**
   * Gets the workspace-folder icon shown on the workspace status bar's name segment.
   */
  public static readonly FOLDER_SIMPLE: Icon = new Icon('ph-fill ph-folder-simple');

  /**
   * Gets the language-servers (article) icon shown on the workspace status bar's language-server menu.
   */
  public static readonly ARTICLE: Icon = new Icon('ph-duotone ph-article');

  // --- Ribbon: agent and terminal ---

  /**
   * Gets the ask-every-time icon, shown on the `prompt` permission posture.
   */
  public static readonly PERMISSION_PROMPT: Icon = new Icon('ph-duotone ph-hand-palm');

  /**
   * Gets the per-permission-levels icon, shown on the `custom` permission posture.
   */
  public static readonly PERMISSION_CUSTOM: Icon = new Icon('ph-duotone ph-sliders');

  /**
   * Gets the auto-allow-everything icon, shown on the `auto-all` permission posture.
   */
  public static readonly PERMISSION_ALL: Icon = new Icon('ph-duotone ph-lock-simple-open');

  /**
   * Gets the attach-file icon.
   */
  public static readonly ATTACH: Icon = new Icon('ph-duotone ph-file-plus');

  /**
   * Gets the add-folder icon.
   */
  public static readonly FOLDER_PLUS: Icon = new Icon('ph-duotone ph-folder-simple-plus');

  /**
   * Gets the list icon.
   */
  public static readonly LIST: Icon = new Icon('ph ph-list');

  /**
   * Gets the detailed-list icon.
   */
  public static readonly LIST_ALL: Icon = new Icon('ph ph-list-dashes');

  /**
   * Gets the home-directory icon.
   */
  public static readonly HOME: Icon = new Icon('ph-duotone ph-house-line');

  /**
   * Gets the root-directory icon.
   */
  public static readonly ROOT: Icon = new Icon('ph-duotone ph-hard-drive');

  /**
   * Gets the size-sorted listing icon.
   */
  public static readonly SORT_BY_SIZE: Icon = new Icon('ph ph-sort-descending');

  /**
   * Gets the previous-directory icon.
   */
  public static readonly PREVIOUS_FOLDER: Icon = new Icon('ph ph-arrow-bend-up-left');

  /**
   * Gets the Desktop folder icon.
   */
  public static readonly DESKTOP: Icon = new Icon('ph ph-desktop');

  /**
   * Gets the Documents folder icon.
   */
  public static readonly DOCUMENTS: Icon = new Icon('ph ph-file-text');

  // --- Dock: panels ---

  /**
   * Gets the File Explorer panel icon (the filesystem tree).
   */
  public static readonly FILE_EXPLORER: Icon = new Icon('ph ph-folder-open');

  /**
   * Gets the Solution Explorer panel icon (the logical project model).
   */
  public static readonly SOLUTION_EXPLORER: Icon = new Icon('ph ph-tree-structure');

  /**
   * Gets the Output panel icon.
   */
  public static readonly OUTPUT: Icon = new Icon('ph ph-terminal-window');

  /**
   * Gets the Error List (problems) panel icon.
   */
  public static readonly PROBLEMS: Icon = new Icon('ph ph-warning');

  // --- Dock: chrome affordances ---

  /**
   * Gets the auto-hide (collapse to strip) icon.
   */
  public static readonly AUTO_HIDE: Icon = new Icon('ph ph-sidebar-simple');

  /**
   * Gets the collapse icon for a panel docked on a left or right edge (rotated 180° for the left).
   */
  public static readonly COLLAPSE_HORIZONTAL: Icon = new Icon('ph-duotone ph-square-half');

  /**
   * Gets the collapse icon for a panel docked on a top or bottom edge (rotated 180° for the top).
   */
  public static readonly COLLAPSE_VERTICAL: Icon = new Icon('ph-duotone ph-square-half-bottom');

  /**
   * Gets the bold collapse icon for a panel docked on a left or right edge, used on a dock group's
   * title bar so its buttons match the document well's.
   */
  public static readonly COLLAPSE_HORIZONTAL_BOLD: Icon = new Icon('ph-bold ph-square-half');

  /**
   * Gets the bold collapse icon for a panel docked on a top or bottom edge, used on a dock group's
   * title bar so its buttons match the document well's.
   */
  public static readonly COLLAPSE_VERTICAL_BOLD: Icon = new Icon('ph-bold ph-square-half-bottom');

  /**
   * Gets the full-square icon shown in the compass centre (tab-into) target.
   */
  public static readonly SQUARE: Icon = new Icon('ph-duotone ph-square');

  /**
   * Gets the float icon shown on a docked panel to detach it into a floating window.
   */
  public static readonly FLOAT: Icon = new Icon('ph-duotone ph-push-pin-slash');

  /**
   * Gets the bold float icon, used on a dock group's title bar so its buttons match the document
   * well's.
   */
  public static readonly FLOAT_BOLD: Icon = new Icon('ph-bold ph-push-pin-slash');

  /**
   * Gets the re-dock icon shown on a floating panel to dock it back into the layout.
   */
  public static readonly DOCK: Icon = new Icon('ph-duotone ph-push-pin');

  /**
   * Gets the pin (re-dock from auto-hide) icon.
   */
  public static readonly PIN: Icon = new Icon('ph ph-push-pin');

  /**
   * Gets the pop-out icon, shown in a dock group's title bar for panels that can move into their
   * own OS window.
   */
  public static readonly POP_OUT: Icon = new Icon('ph-duotone ph-cards');

  /**
   * Gets the bold pop-out icon, used on a dock group's title bar so its buttons match the document
   * well's.
   */
  public static readonly POP_OUT_BOLD: Icon = new Icon('ph-bold ph-cards');

  /**
   * Gets the filled pin icon, used to show an item is pinned.
   */
  public static readonly PIN_FILLED: Icon = new Icon('ph-fill ph-push-pin');

  /**
   * Gets the drag-handle (grip) icon.
   */
  public static readonly GRIP: Icon = new Icon('ph ph-dots-six');

  /**
   * Gets the bold drag-handle (grip) icon, used on the document well's move handle and as the reorder
   * handle on Mission Control's agent rail.
   */
  public static readonly GRIP_BOLD: Icon = new Icon('ph-bold ph-dots-six');

  /**
   * Gets the vertical drag-handle (grip) icon, used as a reorder handle on the trailing edge of a list
   * row.
   */
  public static readonly GRIP_VERTICAL: Icon = new Icon('ph ph-dots-six-vertical');

  /**
   * Gets the bold vertical drag-handle (grip) icon, for a reorder handle that should read heavier than
   * the default.
   */
  public static readonly GRIP_VERTICAL_BOLD: Icon = new Icon('ph-bold ph-dots-six-vertical');

  // --- File Explorer: tree files ---

  /**
   * Gets the collapsed-folder icon used outside the tree (such as the terminal cwd segment).
   */
  public static readonly FOLDER: Icon = new Icon('ph ph-folder');

  /**
   * Gets the generic file icon.
   */
  public static readonly FILE: Icon = new Icon('ph ph-file');

  /**
   * Gets the icon for a project node in the Solution Explorer.
   */
  public static readonly PROJECT: Icon = new Icon('ph-duotone ph-cube');

  /**
   * Gets the icon for the Package Management panel.
   */
  public static readonly PACKAGES: Icon = new Icon('ph-duotone ph-package');

  /**
   * Gets the hidden (dotfile) icon.
   */
  public static readonly FILE_HIDDEN: Icon = new Icon('ph ph-file-dashed');

  /**
   * Gets the TypeScript file icon.
   */
  public static readonly FILE_TYPESCRIPT: Icon = new Icon('ph ph-file-ts');

  /**
   * Gets the JavaScript file icon.
   */
  public static readonly FILE_JAVASCRIPT: Icon = new Icon('ph ph-file-js');

  /**
   * Gets the JSON file icon.
   */
  public static readonly FILE_JSON: Icon = new Icon('ph ph-brackets-curly');

  /**
   * Gets the Markdown file icon.
   */
  public static readonly FILE_MARKDOWN: Icon = new Icon('ph ph-file-md');

  /**
   * Gets the stylesheet (CSS/SCSS) file icon.
   */
  public static readonly FILE_STYLESHEET: Icon = new Icon('ph ph-file-css');

  /**
   * Gets the HTML file icon.
   */
  public static readonly FILE_HTML: Icon = new Icon('ph ph-file-html');

  /**
   * Gets the spinner icon shown while a directory loads.
   */
  public static readonly SPINNER: Icon = new Icon('ph ph-circle-notch');

  /**
   * Gets the restart icon shown on the language-server menu's restart action.
   */
  public static readonly RESTART: Icon = new Icon('ph ph-arrow-clockwise');

  /**
   * Gets the step-over icon shown on the debug toolbar (execute the current line, not into calls).
   */
  public static readonly STEP_OVER: Icon = new Icon('ph ph-arrow-bend-down-right');

  /**
   * Gets the step-into icon shown on the debug toolbar (descend into the call at the current line).
   */
  public static readonly STEP_INTO: Icon = new Icon('ph ph-arrow-line-down');

  /**
   * Gets the step-out icon shown on the debug toolbar (finish the current function and return).
   */
  public static readonly STEP_OUT: Icon = new Icon('ph ph-arrow-line-up');

  // --- Problems: severities and markdown alerts ---

  /**
   * Gets the error-severity icon.
   */
  public static readonly ERROR: Icon = new Icon('ph ph-x-circle');

  /**
   * Gets the filled error icon, the counterpart to {@link SUCCESS_FILL} where a status warrants a
   * solid, semantically-coloured badge (for example a pull request whose checks failed).
   */
  public static readonly ERROR_FILL: Icon = new Icon('ph-fill ph-x-circle');

  /**
   * Gets the in-progress status icon: a plain circle, pulsing, for a run or checks still going.
   */
  public static readonly STATUS_RUNNING: Icon = new Icon('ph-duotone ph-circle');

  /**
   * Gets the stopped status icon, for a run that was cancelled rather than finished.
   */
  public static readonly STATUS_STOPPED: Icon = new Icon('ph-duotone ph-x-circle');

  /**
   * Gets the warning-severity icon.
   */
  public static readonly WARNING: Icon = new Icon('ph ph-warning');

  /**
   * Gets the filled warning-severity icon, used where a status warrants a solid, semantically-coloured
   * badge (for example an unconfigured provider configuration).
   */
  public static readonly WARNING_FILL: Icon = new Icon('ph-fill ph-warning');

  /**
   * Gets the information-severity icon.
   */
  public static readonly INFO: Icon = new Icon('ph ph-info');

  /**
   * Gets the filled information-severity icon, used where a status is stated as a solid,
   * semantically-coloured badge rather than as body text.
   */
  public static readonly INFO_FILL: Icon = new Icon('ph-fill ph-info');

  /**
   * Gets the filled warning-severity icon in its circled form. The circled shape is what makes it read
   * as one of a set of status badges rather than as an alert interrupting the row.
   */
  public static readonly WARNING_CIRCLE_FILL: Icon = new Icon('ph-fill ph-warning-circle');

  /**
   * Gets the filled success icon in its circled form, for a status badge stating that something is
   * present and healthy.
   */
  public static readonly CHECK_CIRCLE_FILL: Icon = new Icon('ph-fill ph-check-circle');

  /**
   * Gets the filled download icon in its circled form, for a status badge stating that something is
   * available to bring down rather than an action button that does it.
   */
  public static readonly DOWNLOAD_CIRCLE_FILL: Icon = new Icon('ph-fill ph-arrow-circle-down');

  /**
   * Gets the hint-severity icon.
   */
  public static readonly HINT: Icon = new Icon('ph ph-lightbulb');

  /**
   * Gets the fix icon Studio draws beside an editor's caret line while fixes exist at the caret
   * (#1016), in place of Monaco's own lightbulb.
   */
  public static readonly QUICK_FIX: Icon = new Icon('ph-fill ph-lightbulb');

  /**
   * Gets the success icon shown when there are no problems.
   */
  public static readonly SUCCESS: Icon = new Icon('ph ph-check-circle');

  /**
   * Gets the filled success icon, used where a status warrants a solid, semantically-coloured badge (for
   * example a working provider configuration).
   */
  public static readonly SUCCESS_FILL: Icon = new Icon('ph-fill ph-check-circle');

  /**
   * Gets the success icon in duotone, large in an empty view that has found nothing wrong (#1182).
   */
  public static readonly SUCCESS_DUOTONE: Icon = new Icon('ph-duotone ph-check-circle');

  /**
   * Gets the duotone Note icon used by markdown alerts.
   */
  public static readonly ALERT_NOTE: Icon = new Icon('ph-duotone ph-info');

  /**
   * Gets the duotone Tip icon used by markdown alerts.
   */
  public static readonly ALERT_TIP: Icon = new Icon('ph-duotone ph-lightbulb');

  /**
   * Gets the duotone Important icon used by markdown alerts.
   */
  public static readonly ALERT_IMPORTANT: Icon = new Icon('ph-duotone ph-warning-circle');

  /**
   * Gets the duotone Warning icon used by markdown alerts.
   */
  public static readonly ALERT_WARNING: Icon = new Icon('ph-duotone ph-warning');

  /**
   * Gets the duotone Caution icon used by markdown alerts.
   */
  public static readonly ALERT_CAUTION: Icon = new Icon('ph-duotone ph-warning-octagon');

  // --- Agent chat ---

  /**
   * Gets the new-conversation icon (a chat bubble with dots), shown on the agent ribbon's New button
   * and on the agent tool strip's New chat button.
   */
  public static readonly CHAT_NEW: Icon = new Icon('ph-duotone ph-chat-teardrop-dots');

  /**
   * Gets the user avatar icon.
   */
  public static readonly USER: Icon = new Icon('ph ph-user');

  /**
   * Gets the send-message icon.
   */
  public static readonly SEND: Icon = new Icon('ph-fill ph-paper-plane-right');

  /**
   * Gets the keyboard-shortcuts icon, shown on the composer's shortcut menu. Duotone rather than the
   * regular-weight {@link KEYBOARD} the settings navigation uses, so it carries its weight beside the
   * composer's other footer controls.
   */
  public static readonly KEYBOARD_SHORTCUTS: Icon = new Icon('ph-duotone ph-keyboard');

  /**
   * Gets the quick-response icon, shown on the composer's saved-replies menu.
   */
  public static readonly QUICK_RESPONSE: Icon = new Icon('ph-duotone ph-quotes');

  /**
   * Gets the jump-to-the-latest-message icon, shown on the controls that scroll a transcript to its
   * tail.
   */
  public static readonly SCROLL_TO_BOTTOM: Icon = new Icon('ph-duotone ph-arrow-fat-lines-down');

  /**
   * Gets the jump-to-the-start icon, shown on the controls that scroll a transcript to its beginning.
   * The mirror of {@link SCROLL_TO_BOTTOM}, and drawn to match it.
   */
  public static readonly SCROLL_TO_TOP: Icon = new Icon('ph-duotone ph-arrow-fat-lines-up');

  /**
   * Gets the jump-to-the-last-prompt icon, shown on the controls that scroll a transcript back to the
   * most recent thing the user asked.
   *
   * A lighter arrow than {@link SCROLL_TO_TOP} on purpose: it moves a shorter distance, to a place in
   * the conversation rather than to its edge.
   */
  public static readonly SCROLL_TO_LAST_PROMPT: Icon = new Icon('ph-duotone ph-arrow-line-up');

  // --- Settings ---

  /**
   * Gets the appearance (palette) settings-section icon.
   */
  public static readonly PALETTE: Icon = new Icon('ph ph-palette');

  /**
   * Gets the application settings-section icon.
   */
  public static readonly APPLICATION: Icon = new Icon('ph ph-app-window');

  /**
   * Gets the text-editor settings-section icon (regular weight keeps the settings nav uniform).
   */
  public static readonly SETTINGS_TEXT_EDITOR: Icon = new Icon('ph ph-file-code');

  /**
   * Gets the markdown settings-section icon (regular weight keeps the settings nav uniform).
   */
  public static readonly SETTINGS_MARKDOWN: Icon = new Icon('ph ph-markdown-logo');

  /**
   * Gets the keyboard settings-section icon (regular weight keeps the settings nav uniform).
   */
  public static readonly KEYBOARD: Icon = new Icon('ph ph-keyboard');

  /**
   * Gets the Return key, drawn in a menu's shortcut hint in place of the ↩ character, which macOS
   * renders as a colour emoji.
   */
  public static readonly KEY_RETURN: Icon = new Icon('ph ph-key-return');

  /**
   * Gets the icon heading each skill in the Skills list (regular weight matches the accordion caret).
   */
  public static readonly SKILL: Icon = new Icon('ph ph-sparkle');

  /**
   * Gets the light-theme icon.
   */
  public static readonly THEME_LIGHT: Icon = new Icon('ph ph-sun');

  /**
   * Gets the dark-theme icon.
   */
  public static readonly THEME_DARK: Icon = new Icon('ph ph-moon');

  /**
   * Gets the system-theme icon.
   */
  public static readonly THEME_SYSTEM: Icon = new Icon('ph ph-monitor');

  // --- Welcome ---

  /**
   * Gets the recent-items icon.
   */
  public static readonly RECENT: Icon = new Icon('ph ph-clock-counter-clockwise');

  /**
   * Gets the thin recent-items glyph shown large in the recent-items empty state.
   */
  public static readonly RECENT_EMPTY: Icon = new Icon('ph-thin ph-clock-counter-clockwise');

  /**
   * Gets the duotone directory icon shown on the welcome screen.
   */
  public static readonly WELCOME_DIRECTORY: Icon = new Icon('ph-duotone ph-folder-simple');

  /**
   * Gets the light-weight source-control icon shown on the welcome screen.
   */
  public static readonly WELCOME_SOURCE_CONTROL: Icon = new Icon('ph-light ph-git-branch');

  /**
   * Gets the duotone code icon shown on the welcome screen.
   */
  public static readonly WELCOME_CODE: Icon = new Icon('ph-duotone ph-brackets-curly');

  /**
   * Gets the duotone markdown icon shown on the welcome screen.
   */
  public static readonly WELCOME_MARKDOWN: Icon = new Icon('ph-duotone ph-markdown-logo');

  /**
   * Gets the duotone terminal icon shown on the welcome screen.
   */
  public static readonly WELCOME_TERMINAL: Icon = new Icon('ph-duotone ph-terminal-window');

  /**
   * Gets the duotone Containers icon shown on the welcome screen.
   */
  public static readonly WELCOME_CONTAINERS: Icon = new Icon('ph-duotone ph-shipping-container');

  /**
   * Gets the duotone agent icon shown on the welcome screen.
   */
  public static readonly WELCOME_AGENT: Icon = new Icon('ph-duotone ph-brain');

  /**
   * Gets the duotone AI Manager icon shown on the welcome screen.
   */
  public static readonly WELCOME_AI_MODELS: Icon = new Icon('ph-duotone ph-cpu');

  /**
   * Gets the duotone API Explorer icon shown on the welcome screen.
   */
  public static readonly WELCOME_API_EXPLORER: Icon = new Icon('ph-duotone ph-plugs-connected');

  /**
   * Gets the duotone Database Explorer icon shown on the welcome screen.
   */
  public static readonly WELCOME_DATABASE: Icon = new Icon('ph-duotone ph-database');

  // --- API Explorer ---

  /**
   * Gets the icon of the API Explorer tab and of its explorer panel.
   */
  public static readonly API_EXPLORER: Icon = new Icon('ph-duotone ph-plugs-connected');

  /**
   * Gets the icon of a single saved API request, shown on its tab in the API well.
   */
  public static readonly API_REQUEST: Icon = new Icon('ph-duotone ph-brackets-angle');

  /**
   * Gets the icon of a collection's proxy settings, on its menu in the API Explorer tree.
   */
  public static readonly API_PROXY: Icon = new Icon('ph-duotone ph-arrows-split');

  /**
   * Gets the icon of an API collection in the explorer tree.
   */
  public static readonly API_COLLECTION: Icon = new Icon('ph-duotone ph-folder-simple');

  /**
   * Gets the icon of an API environment — the variable set requests resolve against.
   */
  public static readonly API_ENVIRONMENT: Icon = new Icon('ph-duotone ph-stack');

  /**
   * Gets the icon of an API variable: Set as Variable, and a collection's or folder's variables,
   * headers and auth.
   */
  public static readonly API_VARIABLE: Icon = new Icon('ph-duotone ph-brackets-curly');

  /**
   * Gets the icon of the button that shows what was typed into a password field.
   */
  public static readonly PASSWORD_SHOW: Icon = new Icon('ph ph-eye');

  /**
   * Gets the icon of the button that masks what was typed into a password field again.
   */
  public static readonly PASSWORD_HIDE: Icon = new Icon('ph ph-eye-slash');

  /**
   * Gets the icon of a value marked secret, kept in the keychain rather than in a file.
   */
  public static readonly SECRET: Icon = new Icon('ph-fill ph-lock-key');

  /**
   * Gets the icon of the button that marks a value secret, on a value that isn't.
   */
  public static readonly NOT_SECRET: Icon = new Icon('ph ph-lock-key-open');

  /**
   * Gets the icon of the API send history.
   */
  public static readonly API_HISTORY: Icon = new Icon('ph-duotone ph-clock-counter-clockwise');

  // --- Database Explorer ---

  /**
   * Gets the icon of the Database Explorer tab, and of a database in its object tree.
   */
  public static readonly DATABASE: Icon = new Icon('ph-duotone ph-database');

  /**
   * Gets the thin database glyph shown large in the Object Explorer's empty state, as the agent panel
   * shows its brain.
   */
  public static readonly DATABASE_EMPTY: Icon = new Icon('ph-thin ph-database');

  /**
   * Gets the icon of a saved connection in the object tree, and of the ribbon's Connect.
   */
  public static readonly DATABASE_CONNECTION: Icon = new Icon('ph-duotone ph-hard-drives');

  /**
   * Gets the icon of the ribbon's Disconnect.
   */
  public static readonly DATABASE_DISCONNECT: Icon = new Icon('ph-duotone ph-link-break');

  /**
   * Gets the icon of the Database Explorer ribbon's Connect.
   */
  public static readonly DATABASE_CONNECT: Icon = new Icon('ph-duotone ph-plugs-connected');

  /**
   * Gets the icon of the Object Explorer panel.
   */
  public static readonly DATABASE_OBJECTS: Icon = new Icon('ph-duotone ph-tree-structure');

  /**
   * Gets the icon of a query document in the well.
   */
  public static readonly DATABASE_QUERY: Icon = new Icon('ph-duotone ph-file-sql');

  /**
   * Gets the icon of the Database Explorer ribbon's Reset Layout.
   */
  public static readonly DATABASE_RESET_LAYOUT: Icon = new Icon('ph-duotone ph-layout');

  /**
   * Gets the icon of the Database Explorer's Set / Change Passphrase.
   */
  public static readonly DATABASE_PASSPHRASE: Icon = new Icon('ph-duotone ph-key');

  /**
   * Gets the icon of the Database Explorer's Unlock Passwords.
   */
  public static readonly DATABASE_UNLOCK: Icon = new Icon('ph-duotone ph-lock-key-open');

  /**
   * Gets the icon of the Database Explorer's Remove Passphrase.
   */
  public static readonly DATABASE_REMOVE_PASSPHRASE: Icon = new Icon(
    'ph-duotone ph-lock-simple-open',
  );

  /**
   * Gets the icon of a schema in the object tree.
   */
  public static readonly DATABASE_SCHEMA: Icon = new Icon('ph-duotone ph-tree-structure');

  /**
   * Gets the icon of a table.
   */
  public static readonly DATABASE_TABLE: Icon = new Icon('ph-duotone ph-table');

  /**
   * Gets the icon of a view.
   */
  public static readonly DATABASE_VIEW: Icon = new Icon('ph-duotone ph-eye');

  /**
   * Gets the icon of a column.
   */
  public static readonly DATABASE_COLUMN: Icon = new Icon('ph-duotone ph-columns');

  /**
   * Gets the icon of a key: a primary-key column or a foreign key.
   */
  public static readonly DATABASE_KEY: Icon = new Icon('ph-duotone ph-key');

  /**
   * Gets the icon of an index.
   */
  public static readonly DATABASE_INDEX: Icon = new Icon('ph-duotone ph-magnifying-glass');

  /**
   * Gets the icon of a function or procedure.
   */
  public static readonly DATABASE_FUNCTION: Icon = new Icon('ph-duotone ph-function');

  /**
   * Gets the icon of a trigger.
   */
  public static readonly DATABASE_TRIGGER: Icon = new Icon('ph-duotone ph-lightning');

  /**
   * Gets the icon of a sequence.
   */
  public static readonly DATABASE_SEQUENCE: Icon = new Icon('ph-duotone ph-list-numbers');

  /**
   * Gets the icon of a constraint.
   */
  public static readonly DATABASE_CONSTRAINT: Icon = new Icon('ph-duotone ph-shield-check');

  /**
   * Gets the icon of a graph node label.
   */
  public static readonly DATABASE_LABEL: Icon = new Icon('ph-duotone ph-tag');

  /**
   * Gets the icon of a graph relationship type.
   */
  public static readonly DATABASE_RELATIONSHIP: Icon = new Icon('ph-duotone ph-flow-arrow');

  /**
   * Gets the icon of a graph property key.
   */
  public static readonly DATABASE_PROPERTY: Icon = new Icon('ph-duotone ph-brackets-curly');

  /**
   * Gets the icon of the Properties panel.
   */
  public static readonly DATABASE_PROPERTIES: Icon = new Icon('ph-duotone ph-list-bullets');

  /**
   * Gets the icon of the Graph result view.
   */
  public static readonly DATABASE_GRAPH: Icon = new Icon('ph-duotone ph-graph');

  /**
   * Gets the icon of the Table result view.
   */
  public static readonly DATABASE_GRID: Icon = new Icon('ph-duotone ph-rows');

  /**
   * Gets the icon of the Raw result view.
   */
  public static readonly DATABASE_RAW: Icon = new Icon('ph-duotone ph-brackets-curly');

  /**
   * Gets the icon of Explain, and of the Plan tab's Tree view: a query's plan, a tree of steps.
   */
  public static readonly DATABASE_EXPLAIN: Icon = new Icon('ph-duotone ph-tree-view');

  /**
   * Gets the icon of Explain Analyze, which runs the query to time its plan.
   */
  public static readonly DATABASE_EXPLAIN_ANALYZE: Icon = new Icon('ph-duotone ph-gauge');

  /**
   * Gets the icon of the Fit to View column sizing: the columns share the grid's width.
   */
  public static readonly DATABASE_FIT_VIEW: Icon = new Icon(
    'ph-duotone ph-arrows-in-line-horizontal',
  );

  /**
   * Gets the icon of the Fit to Data column sizing: each column is as wide as its values.
   */
  public static readonly DATABASE_FIT_DATA: Icon = new Icon(
    'ph-duotone ph-arrows-out-line-horizontal',
  );

  /**
   * Gets the icon of a result column that is the primary key, or part of it.
   */
  public static readonly DATABASE_PRIMARY_KEY: Icon = new Icon('ph-bold ph-key');

  /**
   * Gets the icon of a result column that belongs to a key other than the primary key.
   */
  public static readonly DATABASE_SECONDARY_KEY: Icon = new Icon('ph-duotone ph-key');

  /**
   * Gets the duotone Orchestration icon shown on the welcome screen.
   */
  public static readonly WELCOME_ORCHESTRATION: Icon = new Icon('ph-duotone ph-computer-tower');

  /**
   * Gets the duotone System Monitor icon shown on the welcome screen.
   */
  public static readonly WELCOME_SYSTEM_MONITOR: Icon = new Icon('ph-duotone ph-gauge');

  /**
   * Gets the light-weight Plugin Manager icon shown on the welcome screen.
   */
  public static readonly WELCOME_PLUGINS: Icon = new Icon('ph-light ph-puzzle-piece');

  /**
   * Gets the light-weight Settings icon shown on the welcome screen.
   */
  public static readonly WELCOME_SETTINGS: Icon = new Icon('ph-light ph-gear-six');

  /**
   * Gets the duotone settings icon of the welcome screen's Tools card. The light {@link WELCOME_SETTINGS}
   * stays on the buttons that share it.
   */
  public static readonly WELCOME_TOOL_SETTINGS: Icon = new Icon('ph-duotone ph-gear-six');

  /**
   * Gets the duotone plugins icon of the welcome screen's Tools card. The light {@link WELCOME_PLUGINS}
   * stays where it is shared beyond the welcome screen.
   */
  public static readonly WELCOME_TOOL_PLUGINS: Icon = new Icon('ph-duotone ph-puzzle-piece');

  // --- Welcome screen: tabs, Create Something, Version Control ---
  //
  // The welcome screen draws its glyphs at the light weight, so a rail of steps or a list of
  // repositories reads as one set. These are the ones its sections need beyond the actions
  // above.

  // The section tabs, the Get Started actions and the Tools cards are drawn in duotone: they are what
  // the screen offers, and the two-tone weight lets them stand out from the light glyphs of the lists
  // and controls around them.

  /**
   * Gets the duotone icon of the welcome screen's Get Started tab.
   */
  public static readonly WELCOME_TAB_GET_STARTED: Icon = new Icon('ph-duotone ph-house');

  /**
   * Gets the duotone icon of the welcome screen's Create Something tab.
   */
  public static readonly WELCOME_TAB_CREATE: Icon = new Icon('ph-duotone ph-cube');

  /**
   * Gets the duotone icon of the welcome screen's Version Control tab.
   */
  public static readonly WELCOME_TAB_SOURCE_CONTROL: Icon = new Icon('ph-duotone ph-git-branch');

  /**
   * Gets the duotone icon of the welcome screen's Tools tab.
   */
  public static readonly WELCOME_TAB_TOOLS: Icon = new Icon('ph-duotone ph-wrench');

  /**
   * Gets the light-weight chevron trailing each welcome action and card.
   */
  public static readonly WELCOME_CHEVRON: Icon = new Icon('ph-light ph-caret-right');

  /**
   * Gets the light-weight link glyph leading the clone-by-URL field.
   */
  public static readonly WELCOME_LINK: Icon = new Icon('ph-light ph-link');

  /**
   * Gets the bold download glyph on the Clone Repository buttons.
   */
  public static readonly WELCOME_CLONE: Icon = new Icon('ph-bold ph-download-simple');

  /**
   * Gets the bold glyph on a repository's Open on GitHub (or other host) button.
   */
  public static readonly WELCOME_OPEN_EXTERNAL: Icon = new Icon('ph-bold ph-arrow-square-out');

  /**
   * Gets the light-weight glyph beside a repository's homepage link.
   */
  public static readonly WELCOME_HOMEPAGE: Icon = new Icon('ph-light ph-globe-simple');

  /**
   * Gets the light-weight icon of a public repository.
   */
  public static readonly WELCOME_REPOSITORY: Icon = new Icon('ph-light ph-book-open');

  /**
   * Gets the light-weight icon of a private repository.
   */
  public static readonly WELCOME_REPOSITORY_PRIVATE: Icon = new Icon('ph-light ph-lock-simple');

  /**
   * Gets the regular-weight outline star on a recent item that is not starred.
   */
  public static readonly WELCOME_STAR: Icon = new Icon('ph ph-star');

  /**
   * Gets the filled star on a starred recent item.
   */
  public static readonly WELCOME_STAR_FILLED: Icon = new Icon('ph-fill ph-star');

  /**
   * Gets the light-weight refresh glyph of the repository browser.
   */
  public static readonly WELCOME_REFRESH: Icon = new Icon('ph-light ph-arrows-clockwise');

  /**
   * Gets the thin glyph shown large in the repository browser's empty state.
   */
  public static readonly WELCOME_REPOSITORIES_EMPTY: Icon = new Icon('ph-thin ph-git-branch');

  /**
   * Gets the light-weight folder on Create Something's Browse button, which picks where a project goes.
   */
  public static readonly WELCOME_PROJECT_BROWSE: Icon = new Icon('ph-light ph-folder-simple');

  /**
   * Gets the light-weight desktop icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_DESKTOP: Icon = new Icon('ph-light ph-desktop');

  /**
   * Gets the light-weight globe icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_GLOBE: Icon = new Icon('ph-light ph-globe');

  /**
   * Gets the light-weight device mobile icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_DEVICE_MOBILE: Icon = new Icon(
    'ph-light ph-device-mobile',
  );

  /**
   * Gets the light-weight storefront icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_STOREFRONT: Icon = new Icon('ph-light ph-storefront');

  /**
   * Gets the light-weight app window icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_APP_WINDOW: Icon = new Icon('ph-light ph-app-window');

  /**
   * Gets the light-weight file html icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_FILE_HTML: Icon = new Icon('ph-light ph-file-html');

  /**
   * Gets the light-weight terminal window icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_TERMINAL_WINDOW: Icon = new Icon(
    'ph-light ph-terminal-window',
  );

  /**
   * Gets the light-weight terminal icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_TERMINAL: Icon = new Icon('ph-light ph-terminal');

  /**
   * Gets the light-weight cloud icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CLOUD: Icon = new Icon('ph-light ph-cloud');

  /**
   * Gets the light-weight graph icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_GRAPH: Icon = new Icon('ph-light ph-graph');

  /**
   * Gets the light-weight share network icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_SHARE_NETWORK: Icon = new Icon(
    'ph-light ph-share-network',
  );

  /**
   * Gets the light-weight lightning icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_LIGHTNING: Icon = new Icon('ph-light ph-lightning');

  /**
   * Gets the light-weight broadcast icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_BROADCAST: Icon = new Icon('ph-light ph-broadcast');

  /**
   * Gets the light-weight stack icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_STACK: Icon = new Icon('ph-light ph-stack');

  /**
   * Gets the light-weight robot icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_ROBOT: Icon = new Icon('ph-light ph-robot');

  /**
   * Gets the light-weight users three icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_USERS_THREE: Icon = new Icon('ph-light ph-users-three');

  /**
   * Gets the light-weight plugs connected icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_PLUGS_CONNECTED: Icon = new Icon(
    'ph-light ph-plugs-connected',
  );

  /**
   * Gets the light-weight chats circle icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CHATS_CIRCLE: Icon = new Icon('ph-light ph-chats-circle');

  /**
   * Gets the light-weight brain icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_BRAIN: Icon = new Icon('ph-light ph-brain');

  /**
   * Gets the light-weight eye icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_EYE: Icon = new Icon('ph-light ph-eye');

  /**
   * Gets the light-weight microphone icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_MICROPHONE: Icon = new Icon('ph-light ph-microphone');

  /**
   * Gets the light-weight chart scatter icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CHART_SCATTER: Icon = new Icon(
    'ph-light ph-chart-scatter',
  );

  /**
   * Gets the light-weight flow arrow icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_FLOW_ARROW: Icon = new Icon('ph-light ph-flow-arrow');

  /**
   * Gets the light-weight chart bar icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CHART_BAR: Icon = new Icon('ph-light ph-chart-bar');

  /**
   * Gets the light-weight database icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_DATABASE: Icon = new Icon('ph-light ph-database');

  /**
   * Gets the light-weight magnifying glass icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_MAGNIFYING_GLASS: Icon = new Icon(
    'ph-light ph-magnifying-glass',
  );

  /**
   * Gets the light-weight cube icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CUBE: Icon = new Icon('ph-light ph-cube');

  /**
   * Gets the light-weight shipping container icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_SHIPPING_CONTAINER: Icon = new Icon(
    'ph-light ph-shipping-container',
  );

  /**
   * Gets the light-weight infinity icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_INFINITY: Icon = new Icon('ph-light ph-infinity');

  /**
   * Gets the light-weight puzzle piece icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_PUZZLE_PIECE: Icon = new Icon('ph-light ph-puzzle-piece');

  /**
   * Gets the light-weight code icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CODE: Icon = new Icon('ph-light ph-code');

  /**
   * Gets the light-weight browser icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_BROWSER: Icon = new Icon('ph-light ph-browser');

  /**
   * Gets the light-weight chat circle dots icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CHAT_CIRCLE_DOTS: Icon = new Icon(
    'ph-light ph-chat-circle-dots',
  );

  /**
   * Gets the light-weight repeat icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_REPEAT: Icon = new Icon('ph-light ph-repeat');

  /**
   * Gets the light-weight file doc icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_FILE_DOC: Icon = new Icon('ph-light ph-file-doc');

  /**
   * Gets the light-weight package icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_PACKAGE: Icon = new Icon('ph-light ph-package');

  /**
   * Gets the light-weight toolbox icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_TOOLBOX: Icon = new Icon('ph-light ph-toolbox');

  /**
   * Gets the light-weight brackets angle icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_BRACKETS_ANGLE: Icon = new Icon(
    'ph-light ph-brackets-angle',
  );

  /**
   * Gets the light-weight wrench icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_WRENCH: Icon = new Icon('ph-light ph-wrench');

  /**
   * Gets the light-weight game controller icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_GAME_CONTROLLER: Icon = new Icon(
    'ph-light ph-game-controller',
  );

  /**
   * Gets the light-weight sword icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_SWORD: Icon = new Icon('ph-light ph-sword');

  /**
   * Gets the light-weight cube focus icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CUBE_FOCUS: Icon = new Icon('ph-light ph-cube-focus');

  /**
   * Gets the light-weight cpu icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CPU: Icon = new Icon('ph-light ph-cpu');

  /**
   * Gets the light-weight circuitry icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CIRCUITRY: Icon = new Icon('ph-light ph-circuitry');

  /**
   * Gets the light-weight house line icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_HOUSE_LINE: Icon = new Icon('ph-light ph-house-line');

  /**
   * Gets the light-weight cube transparent icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_CUBE_TRANSPARENT: Icon = new Icon(
    'ph-light ph-cube-transparent',
  );

  /**
   * Gets the light-weight flask icon of a New Project template.
   */
  public static readonly WELCOME_TEMPLATE_FLASK: Icon = new Icon('ph-light ph-flask');

  /**
   * Gets the light-weight sparkle of a skill in the New Project wizard's Skills step: Studio's skill
   * glyph.
   */
  public static readonly WELCOME_SKILL: Icon = new Icon('ph-light ph-sparkle');

  /**
   * Gets the icon of the New Project wizard's Import Skill button.
   */
  public static readonly WELCOME_SKILL_IMPORT: Icon = new Icon('ph-light ph-download-simple');

  /**
   * Gets the icon of a New Project wizard step not yet visited.
   */
  public static readonly WELCOME_STEP_TODO: Icon = new Icon('ph-light ph-circle');

  /**
   * Gets the icon of a New Project wizard step the user filled in.
   */
  public static readonly WELCOME_STEP_DONE: Icon = new Icon('ph-fill ph-check-circle');

  /**
   * Gets the icon of a New Project wizard step the user passed without filling in.
   */
  public static readonly WELCOME_STEP_SKIPPED: Icon = new Icon('ph-light ph-minus-circle');

  /**
   * Gets the plus on the Technology step's field for adding one that is not listed.
   */
  public static readonly WELCOME_TECH_ADD: Icon = new Icon('ph-light ph-plus');

  /**
   * Gets the icon of a supporting document attached to a new project.
   */
  public static readonly WELCOME_DOCUMENT: Icon = new Icon('ph-light ph-file-text');

  /**
   * Gets the icon of an image attached to a new project.
   */
  public static readonly WELCOME_DOCUMENT_IMAGE: Icon = new Icon('ph-light ph-image');

  /**
   * Gets the icon of the New Project wizard's Add Documents button.
   */
  public static readonly WELCOME_DOCUMENT_ADD: Icon = new Icon('ph-light ph-paperclip');

  // --- Setup wizard ---
  //
  // One icon per step of the setup wizard's rail, plus the marks its welcome step uses. They are a
  // set at a single regular weight rather than borrowed from the tokens each subject already has:
  // those were picked for their own surfaces and span light, regular, bold and duotone, and a rail
  // is a column of icons read together, where a weight that changes between rows reads as a mistake.

  /**
   * Gets the icon of the setup wizard's welcome step.
   */
  public static readonly SETUP_WELCOME: Icon = new Icon('ph ph-house-line');

  /**
   * Gets the icon of the setup wizard's what's-new step.
   */
  public static readonly SETUP_WHATS_NEW: Icon = new Icon('ph ph-megaphone');

  /**
   * Gets the icon of the setup wizard's appearance step.
   */
  public static readonly SETUP_APPEARANCE: Icon = new Icon('ph ph-monitor');

  /**
   * Gets the icon of the setup wizard's summary step: the whole setup on one page.
   */
  public static readonly SETUP_SUMMARY: Icon = new Icon('ph ph-list-checks');

  // The five plugin steps, one per contribution slot. The same glyphs the Plugin Manager's
  // categories use, at the rail's weight, so a category installed from here is recognised there.

  /**
   * Gets the icon of the setup wizard's language servers step.
   */
  public static readonly SETUP_LANGUAGE_SERVERS: Icon = new Icon('ph ph-desktop-tower');

  /**
   * Gets the icon of the setup wizard's debug adapters step.
   */
  public static readonly SETUP_DEBUG_ADAPTERS: Icon = new Icon('ph ph-bug');

  /**
   * Gets the icon of the setup wizard's decoders step.
   */
  public static readonly SETUP_DECODERS: Icon = new Icon('ph ph-cpu');

  /**
   * Gets the icon of the setup wizard's container engines step.
   */
  public static readonly SETUP_CONTAINER_ENGINES: Icon = new Icon('ph ph-shipping-container');

  /**
   * Gets the icon of the setup wizard's database engines step.
   */
  public static readonly SETUP_DATABASE_ENGINES: Icon = new Icon('ph ph-database');

  /**
   * Gets the setup step for package-manager plugins.
   */
  public static readonly SETUP_PACKAGE_MANAGERS: Icon = new Icon('ph ph-package');

  /**
   * Gets the setup step for test-adapter plugins.
   */
  public static readonly SETUP_TEST_ADAPTERS: Icon = new Icon('ph ph-flask');

  /**
   * Gets the icon of Live Server (#1062): Open with Live Server, and the status chip of a running one.
   */
  public static readonly LIVE_SERVER: Icon = new Icon('ph ph-broadcast');

  /**
   * Gets the setup step for live-server plugins.
   */
  public static readonly SETUP_LIVE_SERVERS: Icon = new Icon('ph ph-broadcast');

  /**
   * Gets the setup step for syntax-grammar plugins (#765).
   */
  public static readonly SETUP_GRAMMARS: Icon = new Icon('ph ph-highlighter');

  /**
   * Gets the Tests panel's mark for a test that passed (#1352).
   */
  public static readonly TEST_PASSED: Icon = new Icon('ph-fill ph-check-circle');

  /**
   * Gets the Tests panel's mark for a test that failed.
   */
  public static readonly TEST_FAILED: Icon = new Icon('ph-fill ph-x-circle');

  /**
   * Gets the Tests panel's mark for a test that could not run: a crash, a timeout, a broken build.
   */
  public static readonly TEST_ERRORED: Icon = new Icon('ph-fill ph-warning-circle');

  /**
   * Gets the Tests panel's mark for a test that was skipped.
   */
  public static readonly TEST_SKIPPED: Icon = new Icon('ph-duotone ph-minus-circle');

  /**
   * Gets the Tests panel's mark for a test that has not run.
   */
  public static readonly TEST_NOT_RUN: Icon = new Icon('ph ph-circle-dashed');

  /**
   * Gets the Tests panel's mark for a test waiting its turn in a run.
   */
  public static readonly TEST_QUEUED: Icon = new Icon('ph ph-clock');

  /**
   * Gets the Tests panel's Run Failed command.
   */
  public static readonly TEST_RUN_FAILED: Icon = new Icon('ph-duotone ph-arrow-counter-clockwise');

  /**
   * Gets the icon of the setup wizard's AI providers step.
   */
  public static readonly SETUP_AI_PROVIDER: Icon = new Icon('ph ph-brain');

  /**
   * Gets the icon of the setup wizard's security step.
   */
  public static readonly SETUP_SECURITY: Icon = new Icon('ph ph-shield');

  /**
   * Gets the icon of the setup wizard's terminal step.
   */
  public static readonly SETUP_TERMINAL: Icon = new Icon('ph ph-terminal-window');

  /**
   * Gets the setup wizard's version-control plugin step: the tool that reads repositories (#818).
   */
  public static readonly SETUP_VERSION_CONTROL: Icon = new Icon('ph ph-git-fork');

  /**
   * Gets the setup wizard's hosting plugin step: where repositories are hosted (#820).
   */
  public static readonly SETUP_HOSTING: Icon = new Icon('ph ph-git-pull-request');

  /**
   * Gets the mark against something the setup wizard's summary could not find.
   */
  public static readonly SETUP_MISSING: Icon = new Icon('ph ph-x-circle');

  /**
   * Gets the mark against something present but incompletely set up, or that could not be checked.
   */
  public static readonly SETUP_WARNING: Icon = new Icon('ph ph-warning-circle');

  /**
   * Gets the mark against something the setup wizard's summary reports as simply not set — nothing
   * installed in a category, no forge signed in to. Not a problem, so neither a cross nor a warning.
   */
  public static readonly SETUP_NOT_SET: Icon = new Icon('ph ph-minus-circle');

  /**
   * Gets the arrow leading the setup wizard's Back button, mirroring Next's.
   */
  public static readonly ARROW_LEFT: Icon = new Icon('ph-bold ph-arrow-left');

  /**
   * Gets the arrow trailing the setup wizard's Next button.
   */
  public static readonly ARROW_RIGHT: Icon = new Icon('ph-bold ph-arrow-right');

  /**
   * Gets the arrow against a line that moves something to the start of its row (a tab, in its strip).
   */
  public static readonly MOVE_TO_START: Icon = new Icon('ph ph-arrow-line-left');

  /**
   * Gets the arrow against a line that moves something to the end of its row.
   */
  public static readonly MOVE_TO_END: Icon = new Icon('ph ph-arrow-line-right');

  // --- Status bar ---

  /**
   * Gets the notches icon pinned to the trailing edge of the status bar.
   */
  public static readonly NOTCHES: Icon = new Icon('ph-bold ph-notches');

  // --- Shared affordances ---

  /**
   * Gets the split-layout (toggle layout) icon.
   */
  public static readonly LAYOUT_SPLIT: Icon = new Icon('ph ph-columns');

  /**
   * Gets the add (plus) icon.
   */
  public static readonly PLUS: Icon = new Icon('ph ph-plus');

  /**
   * Gets the delete (trash) icon.
   */
  public static readonly TRASH: Icon = new Icon('ph ph-trash');

  /**
   * Gets the delete icon in the duotone weight, for a filled destructive button — the tinted body
   * keeps the bin legible against the button's own fill.
   */
  public static readonly TRASH_DUOTONE: Icon = new Icon('ph-duotone ph-trash');

  /**
   * Gets the delete icon in its lidless form, for a destructive action stated as a button beside other
   * buttons, where the lidded bin's extra detail reads as noise at button size.
   */
  public static readonly TRASH_SIMPLE: Icon = new Icon('ph ph-trash-simple');

  /**
   * Gets the download icon, used for actions that fetch something over the network.
   */
  public static readonly DOWNLOAD: Icon = new Icon('ph ph-download-simple');

  /**
   * Gets the download icon in the duotone weight, for a filled button that installs or updates a
   * plugin — the tinted tray keeps it legible against the button's own fill, as the duotone bin does
   * for Remove beside it.
   */
  public static readonly DOWNLOAD_DUOTONE: Icon = new Icon('ph-duotone ph-download');

  /**
   * Gets the upload icon, for an Export action — the counterpart of {@link DOWNLOAD} on Import.
   */
  public static readonly UPLOAD_SIMPLE: Icon = new Icon('ph ph-upload-simple');

  /**
   * Gets the select-all (double check) icon.
   */
  public static readonly SELECT_ALL: Icon = new Icon('ph ph-checks');

  /**
   * Gets the options icon: a checked list, for the menu row gathering a panel's standing switches.
   *
   * Deliberately not the gear, which stands for Settings — these are a panel's own switches, not the
   * application's preferences, and the checked list says so by picturing what the submenu holds.
   */
  public static readonly OPTIONS: Icon = new Icon('ph ph-list-checks');

  /**
   * Gets the downward caret used on menus and split buttons.
   */
  public static readonly CARET_DOWN: Icon = new Icon('ph ph-caret-down');

  /**
   * Gets the bold downward caret, used on the document well's document-list menu button.
   */
  public static readonly CARET_DOWN_BOLD: Icon = new Icon('ph-bold ph-caret-down');

  /**
   * Gets the upward caret used on drop-up menus that open above their trigger.
   */
  public static readonly CARET_UP: Icon = new Icon('ph ph-caret-up');

  /**
   * Gets the leftward caret used on back navigation and collapsed nodes in right-to-left layouts.
   */
  public static readonly CARET_LEFT: Icon = new Icon('ph ph-caret-left');

  /**
   * Gets the rightward caret used on collapsed nodes.
   */
  public static readonly CARET_RIGHT: Icon = new Icon('ph ph-caret-right');

  /**
   * Gets the bold rightward caret on the welcome screen's accordion headers.
   */
  public static readonly CARET_RIGHT_BOLD: Icon = new Icon('ph-bold ph-caret-right');

  /**
   * Gets the filled downward caret used on expanded tree nodes.
   */
  public static readonly CARET_DOWN_FILL: Icon = new Icon('ph-fill ph-caret-down');

  /**
   * Gets the filled upward caret used on expanded tree nodes that open above their trigger.
   */
  public static readonly CARET_UP_FILL: Icon = new Icon('ph-fill ph-caret-up');

  /**
   * Gets the filled leftward caret used on collapsed tree nodes in right-to-left layouts.
   */
  public static readonly CARET_LEFT_FILL: Icon = new Icon('ph-fill ph-caret-left');

  /**
   * Gets the filled rightward caret used on collapsed tree nodes.
   */
  public static readonly CARET_RIGHT_FILL: Icon = new Icon('ph-fill ph-caret-right');

  /**
   * Gets the plus-square glyph used to expand every node in a tree.
   */
  public static readonly PLUS_SQUARE: Icon = new Icon('ph ph-plus-square');

  /**
   * Gets the minus-square glyph used to collapse every node in a tree.
   */
  public static readonly MINUS_SQUARE: Icon = new Icon('ph ph-minus-square');

  /**
   * Gets the duotone plus-square glyph used by the explorer tool strips' expand-all button.
   */
  public static readonly PLUS_SQUARE_DUOTONE: Icon = new Icon('ph-duotone ph-plus-square');

  /**
   * Gets the duotone minus-square glyph used by the explorer tool strips' collapse-all button.
   */
  public static readonly MINUS_SQUARE_DUOTONE: Icon = new Icon('ph-duotone ph-minus-square');

  /**
   * Gets the three-dots glyph used to open an overflow menu of further actions.
   */
  public static readonly DOTS_THREE: Icon = new Icon('ph ph-dots-three');

  /**
   * Gets the bold three-dots glyph used by the explorer tool strips' more-actions menu button, where
   * the regular weight reads too faint beside the strips' duotone icons.
   */
  public static readonly DOTS_THREE_BOLD: Icon = new Icon('ph-bold ph-dots-three');

  /**
   * Gets the vertical three-dots glyph used for a row's overflow menu. Regular weight, as its
   * horizontal counterpart is: the same glyph turned on its side must not read as a heavier one.
   */
  public static readonly DOTS_THREE_VERTICAL: Icon = new Icon('ph ph-dots-three-vertical');

  // --- Image viewer ---

  /**
   * Gets the zoom-in icon shown on the image viewer's View group.
   */
  public static readonly ZOOM_IN: Icon = new Icon('ph-duotone ph-magnifying-glass-plus');

  /**
   * Gets the zoom-out icon shown on the image viewer's View group.
   */
  public static readonly ZOOM_OUT: Icon = new Icon('ph-duotone ph-magnifying-glass-minus');

  /**
   * Gets the fit-to-window icon shown on the image viewer's View group.
   */
  public static readonly ZOOM_FIT: Icon = new Icon('ph-duotone ph-corners-in');

  /**
   * Gets the actual-size (1:1) icon shown on the image viewer's View group.
   */
  public static readonly ZOOM_ACTUAL: Icon = new Icon('ph-duotone ph-number-square-one');

  /**
   * Gets the checkerboard icon shown on the image viewer's background choice for transparency.
   */
  public static readonly CHECKERBOARD: Icon = new Icon('ph-duotone ph-checkerboard');

  /**
   * Gets the light-background icon shown on the image viewer's background choice.
   */
  public static readonly BACKGROUND_LIGHT: Icon = new Icon('ph-duotone ph-sun');

  /**
   * Gets the dark-background icon shown on the image viewer's background choice.
   */
  public static readonly BACKGROUND_DARK: Icon = new Icon('ph-duotone ph-moon');

  /**
   * Gets the rotate-clockwise icon shown on the image viewer's Edit group.
   */
  public static readonly ROTATE_CLOCKWISE: Icon = new Icon('ph-duotone ph-arrow-clockwise');

  /**
   * Gets the rotate-counter-clockwise icon shown on the image viewer's Edit group.
   */
  public static readonly ROTATE_COUNTER_CLOCKWISE: Icon = new Icon(
    'ph-duotone ph-arrow-counter-clockwise',
  );

  /**
   * Gets the flip-horizontal icon shown on the image viewer's Edit group.
   */
  public static readonly FLIP_HORIZONTAL: Icon = new Icon('ph-duotone ph-flip-horizontal');

  /**
   * Gets the flip-vertical icon shown on the image viewer's Edit group.
   */
  public static readonly FLIP_VERTICAL: Icon = new Icon('ph-duotone ph-flip-vertical');

  /**
   * Gets the crop icon shown on the image viewer's Edit group.
   */
  public static readonly CROP: Icon = new Icon('ph-duotone ph-crop');

  /**
   * Gets the resize icon shown on the image viewer's Edit group.
   */
  public static readonly RESIZE: Icon = new Icon('ph-duotone ph-resize');

  /**
   * Gets the export icon shown on the image viewer's Export As action.
   */
  public static readonly EXPORT: Icon = new Icon('ph-duotone ph-export');

  /**
   * Gets the open-source icon shown on the image viewer's action that opens an SVG as text.
   */
  public static readonly OPEN_SOURCE: Icon = new Icon('ph-duotone ph-file-code');

  /**
   * Gets the icon of the About dialog's About section.
   */
  public static readonly ABOUT_OVERVIEW: Icon = new Icon('ph ph-info');

  /**
   * Gets the icon of the About dialog's Licence section.
   */
  public static readonly ABOUT_LICENCE: Icon = new Icon('ph ph-scales');

  /**
   * Gets the icon of the About dialog's Components section.
   */
  public static readonly ABOUT_COMPONENTS: Icon = new Icon('ph ph-cpu');

  /**
   * Gets the icon of the About dialog's Third-Party Software section.
   */
  public static readonly ABOUT_THIRD_PARTY: Icon = new Icon('ph ph-package');

  /**
   * Gets the icon of the About dialog's Fonts and Artwork section.
   */
  public static readonly ABOUT_ARTWORK: Icon = new Icon('ph ph-paint-brush');

  /**
   * Gets the icon of the About dialog's Plugins section.
   */
  public static readonly ABOUT_PLUGINS: Icon = new Icon('ph ph-puzzle-piece');

  /**
   * Gets the icon of a link to a component's source, in the About dialog.
   */
  public static readonly ABOUT_SOURCE: Icon = new Icon('ph ph-code');

  /**
   * Gets the icon of a link to a component's home page, in the About dialog.
   */
  public static readonly ABOUT_HOMEPAGE: Icon = new Icon('ph ph-house');

  /**
   * Initialises a new instance of the {@link Icon} class.
   * @param classList The CSS class list that renders the icon.
   */
  private constructor(public readonly classList: string) {}
}
