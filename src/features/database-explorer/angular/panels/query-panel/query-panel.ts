import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  InputSignal,
  Signal,
  signal,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import { CdkContextMenuTrigger, CdkMenuTrigger } from '@angular/cdk/menu';
import type * as MonacoApi from 'monaco-editor';
import { Menu, MenuChoice, MenuItem } from '@shared/angular/components/menu/menu';
import { MenuSubject } from '@shared/angular/components/menu/menu-subject';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { FileWriteResult } from '@shared/api/file-channels';
import {
  CsvOptions,
  ExportFormat,
  toCellText,
  toCsv,
  toJson,
  toMarkdown,
  toTsv,
  toXlsx,
} from '../../database-export/result-export';
import { ExportRows } from '../../database-workspace/database-workspace';
import {
  DatabaseEngineInfo,
  DatabaseNode,
  DatabaseValue,
  ExecuteOutcome,
  PlanNode,
  QueryMessage,
  QueryPlan,
  ResultColumn,
  ResultColumnKey,
  ResultColumnKeyKind,
  ResultSet,
} from '@shared/api/database-engine-protocol';
import { DatabaseConnection, DatabaseQuery } from '@shared/api/database-document';
import { Button } from '@shared/angular/components/forms/button/button';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { SplitDivider } from '@shared/angular/components/split-panel/split-divider/split-divider';
import { SplitPane } from '@shared/angular/components/split-panel/split-pane/split-pane';
import { SplitPanel } from '@shared/angular/components/split-panel/split-panel/split-panel';
import { PanelToolbar } from '@shared/angular/components/panel-toolbar/panel-toolbar';
import {
  Table,
  TableColumn,
  TableRow,
  TableRowDef,
  TableRowSelect,
} from '@shared/angular/components/table/table';
import { TabList, TabListTab } from '@shared/angular/components/forms/tab-list/tab-list';
import { TextEditor, TextEditorCursor } from '@shared/angular/components/text-editor/text-editor';
import {
  DocumentStatus,
  DocumentStatusInfo,
  StatusChip,
} from '@shared/angular/services/document-status/document-status';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { Settings } from '@shared/angular/services/settings/settings';
import {
  DatabaseCsvDelimiter,
  DatabaseGridlines,
  DatabaseGridlineTone,
  DatabaseResultView,
} from '@shared/angular/services/settings/settings-registry';
import { Icon } from '@shared/angular/icons/icon';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { findStackOfPanel } from '@shared/angular/services/dock-layout/dock-tree';
import { Monaco } from '@shared/angular/services/monaco/monaco';
import { markStudioProvider } from '@shared/angular/services/monaco/monaco-editor-capabilities';
import { CompletionNameKind } from '@shared/api/database-engine-protocol';
import {
  DatabaseCompletions,
  QueryCompletion,
} from '../../database-completions/database-completions';
import { CellFormat, CellText, cellText, holdsGraph } from '../../database-values';
import { DatabasePrompts } from '../../database-prompts/database-prompts';
import { DatabaseQueryOpener } from '../../database-query-opener/database-query-opener';
import {
  destructiveStatements,
  StatementSpan,
  statementAt,
} from '../../database-statements/database-statements';
import {
  DatabaseWorkspace,
  NodeChildren,
  nodeKey,
  PlanOutcome,
} from '../../database-workspace/database-workspace';
import { GraphPick, GraphView } from '../../graph-view/graph-view';
import { ResultEditDialogs } from '../../database-edits/result-edit-dialogs/result-edit-dialogs';
import { ResultEditor } from '../../database-edits/result-editor';
import { PendingCell } from '../../database-edits/result-edits';
import { PlanPick, PlanView, PlanViewMode } from '../../plan-view/plan-view';

/**
 * The fraction of the panel the results pane opens at.
 */
const RESULTS_FRACTION: number = 0.45;

/**
 * The marker owner the query's error squiggles are filed under.
 */
const MARKER_OWNER: string = 'database-explorer';

/**
 * The display names of the languages a query is written in, for the status strip.
 */
const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  sql: 'SQL',
  pgsql: 'PostgreSQL',
  mysql: 'MySQL',
  cypher: 'Cypher',
};

/**
 * Formats how long a query took: milliseconds under a second, seconds above.
 * @param ms The elapsed time in milliseconds.
 * @returns Returns the text.
 */
function formatElapsed(ms: number): string {
  return ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(2)} s`;
}

/**
 * The character each CSV Delimiter choice writes.
 */
const CSV_DELIMITERS: Readonly<Record<DatabaseCsvDelimiter, string>> = {
  comma: ',',
  semicolon: ';',
  tab: '\t',
};

/**
 * How a result is shown.
 */
type ResultView = DatabaseResultView;

/**
 * How the grid's columns are sized: sharing the grid's width (`view`), or each as wide as its values
 * (`data`).
 */
type ColumnFit = 'view' | 'data';

/**
 * How many rows Fit to Data reads to size the columns: enough to be representative, few enough that a
 * large result sizes at once.
 */
const FIT_SAMPLE_ROWS: number = 5000;

/**
 * The most characters Fit to Data widens a column to: room for any hash, key, timestamp or ordinary
 * text in full, while a multi-kilobyte value (a JSON document) cannot make its column screens wide.
 */
const FIT_MAX_CHARS: number = 256;

/**
 * The grid's character width, its row-number column's width and a cell's horizontal padding, in rem:
 * what Fit to View and Fit to Data reckon a column's width from.
 */
const GRID_CHAR_REM: number = 0.48;
const INDEX_COLUMN_REM: number = 3.25;
const CELL_INSET_REM: number = 1.25;

/**
 * A cell's padding and its splitter, added to its text's width.
 */
const CELL_INSET: string = `${CELL_INSET_REM}rem + 1px`;

/**
 * How many of the grid's characters a header's key marks take, for Fit to Data: the first icon, each
 * one stacked over it, and the gap before the name. The grid's characters are 0.48rem wide.
 */
const KEY_ICON_CHARS: number = 0.875 / GRID_CHAR_REM;
const KEY_STACK_CHARS: number = 0.375 / GRID_CHAR_REM;
const KEY_GAP_CHARS: number = 0.35 / GRID_CHAR_REM;

/**
 * How each kind of key is named in a column header's tooltip.
 */
const KEY_LABELS: Readonly<Record<ResultColumnKeyKind, string>> = {
  primary: 'Primary key',
  unique: 'Unique key',
  foreign: 'Foreign key',
};

/**
 * The tabs of the results pane.
 */
type ResultsTab = 'results' | 'messages' | 'plan';

/**
 * The results' export and copy text, marked for translation once and shared by the tool strip's menu
 * and the grid's right-click menu.
 */
interface ResultText {
  readonly exportCsv: string;
  readonly exportXlsx: string;
  readonly exportJson: string;
  readonly exportMarkdown: string;
  readonly export: string;
  readonly copyCell: string;
  readonly copyRows: string;
  readonly copyRowsHeaders: string;
  readonly editCell: string;
  readonly revertCell: string;
  readonly revertAll: string;
  readonly review: string;
}

/**
 * A grid cell a right-click menu opened on: its row's id and its column's index.
 */
interface GridCell {
  readonly row: string;
  readonly column: number;
}

/**
 * The Plan tab's own text, marked for translation once and bound by the template.
 */
interface PlanText {
  readonly tree: string;
  readonly treeTitle: string;
  readonly raw: string;
  readonly rawTitle: string;
  readonly views: string;
  readonly explaining: string;
  readonly empty: string;
  readonly noPlan: string;
  readonly noActuals: string;
  readonly failed: string;
}

/**
 * Determines whether any step of a plan reports what actually happened.
 * @param node The top step.
 * @returns Returns true when one has actual rows or a time.
 */
function hasActuals(node: PlanNode): boolean {
  return node.actualRows !== undefined || node.time !== undefined || node.children.some(hasActuals);
}

/**
 * One grid row, its cells already formatted.
 */
interface GridRow {
  readonly index: number;
  readonly cells: readonly CellText[];

  /**
   * Gets the indexes of the cells showing a pending edit rather than the value the query read.
   */
  readonly edited?: ReadonlySet<number>;
}

/**
 * One query open in the Database Explorer's well: the editor over its Results and Messages, the way a
 * query window is in SSMS. Its tool strip names the connection (and, for an engine that reaches several,
 * the database) it runs against, and Execute.
 *
 * Execute runs the selection when there is one and the whole document otherwise — SSMS's F5 rule — and
 * ⌘↵ does the same from the keyboard. An error is marked in the editor at the line the engine reported,
 * and clicking a message's line number jumps there.
 */
@Component({
  selector: 'app-query-panel',
  imports: [
    AppIcon,
    SplitDivider,
    SplitPane,
    SplitPanel,
    TabList,
    Button,
    CdkContextMenuTrigger,
    CdkMenuTrigger,
    Menu,
    MenuSubject,
    Dropdown,
    GraphView,
    PanelToolbar,
    PlanView,
    ResultEditDialogs,
    Table,
    TableRowDef,
    TextEditor,
  ],
  providers: [ResultEditor],
  templateUrl: './query-panel.html',
  styleUrl: './query-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QueryPanel {
  /**
   * Gets the dock panel this component is projected into; its id is the query's id.
   */
  public readonly panel: InputSignal<DockPanel> = input.required<DockPanel>();

  private readonly workspace: DatabaseWorkspace = inject(DatabaseWorkspace);
  private readonly fileSystem: FileSystem = inject(FileSystem);
  private readonly notifications: Notifications = inject(Notifications);
  private readonly opener: DatabaseQueryOpener = inject(DatabaseQueryOpener);
  private readonly dockState: DockState = inject(DockState);
  private readonly monaco: Monaco = inject(Monaco);
  private readonly documentStatus: DocumentStatus = inject(DocumentStatus);
  private readonly settings: Settings = inject(Settings);
  private readonly keybindings: Keybindings = inject(Keybindings);
  private readonly prompts: DatabasePrompts = inject(DatabasePrompts);

  /**
   * Gets the panel's cell editor (#1100): the pending changes, and the dialogs that set and apply them.
   */
  protected readonly edits: ResultEditor = inject(ResultEditor);

  /**
   * Gets the font the results grid is drawn in: Code's.
   */
  protected readonly gridFont: Signal<string> = this.settings.value('textEditor.global.fontFamily');

  /**
   * Gets how the grid shows a value, from the user's settings.
   */
  private readonly cellFormat: Signal<CellFormat> = computed((): CellFormat => ({
    nullText: this.settings.value('databaseExplorer.nullText')(),
    local: this.settings.value('databaseExplorer.valueFormat')() === 'local',
  }));

  /**
   * Gets what the graph's captions are remembered against: the database the query runs on.
   */
  protected readonly captionScope: Signal<string> = computed(
    (): string => `${this.query()?.connectionId ?? ''}\u0000${this.query()?.database ?? ''}`,
  );

  /**
   * Gets Execute's tooltip, naming the shortcut in force.
   */
  protected readonly executeTooltip: Signal<string> = computed((): string => {
    const chord: string | null = this.keybindings.chordFor('database.execute');
    const keys: string = chord === null ? '' : ` (${this.keybindings.formatChord(chord)})`;
    return `Run the selection, or the whole query${keys}`;
  });

  /**
   * Gets which rules the results grid draws between its cells, from the user's setting.
   */
  protected readonly gridlines: Signal<DatabaseGridlines> = this.settings.databaseGridlines;

  /**
   * Gets how strongly the results grid draws its gridlines, from the user's setting.
   */
  protected readonly gridlineTone: Signal<DatabaseGridlineTone> =
    this.settings.databaseGridlineTone;

  /**
   * Holds the editor's caret, for the well's status strip.
   */
  private readonly cursor: WritableSignal<TextEditorCursor | null> =
    signal<TextEditorCursor | null>(null);
  protected readonly Icon: typeof Icon = Icon;
  protected readonly resultsFraction: number = RESULTS_FRACTION;

  /**
   * Holds the editor, once it has rendered.
   */
  private readonly editor: Signal<TextEditor | undefined> = viewChild<TextEditor>(TextEditor);

  /**
   * Gets the result area's tabs: Results with how many sets came back, Messages with how many errors,
   * and Plan where the engine can explain a query or a plan is showing.
   */
  protected readonly resultTabs: Signal<readonly TabListTab[]> = computed(
    (): readonly TabListTab[] => {
      const sets: number = this.outcome()?.resultSets.length ?? 0;
      const errors: number = this.errorCount();
      return [
        { value: 'results', label: 'Results', ...(sets > 0 ? { badge: sets } : {}) },
        {
          value: 'messages',
          label: 'Messages',
          ...(errors > 0 ? { badge: errors, badgeTone: 'error' as const } : {}),
        },
        ...(this.canExplain() || this.plan() !== null
          ? [
              {
                value: 'plan',
                label: $localize`:The results pane's tab showing how the database runs a query:Plan`,
                ...(this.plan()?.failed === true ? { badge: 1, badgeTone: 'error' as const } : {}),
              },
            ]
          : []),
      ];
    },
  );

  /**
   * Holds which tab of the results pane is showing.
   */
  protected readonly tab: WritableSignal<ResultsTab> = signal<ResultsTab>('results');

  /**
   * Holds how the Plan tab shows its plan: the tree table, or the engine's own text.
   */
  protected readonly planView: WritableSignal<PlanViewMode> = signal<PlanViewMode>('tree');

  /**
   * Gets the query's latest plan, or null before it has been explained.
   */
  protected readonly plan: Signal<PlanOutcome | null> = computed(
    (): PlanOutcome | null => this.workspace.plans().get(this.panel().id) ?? null,
  );

  /**
   * Gets whether the query is being explained.
   */
  protected readonly explaining: Signal<boolean> = computed((): boolean =>
    this.workspace.explaining().has(this.panel().id),
  );

  /**
   * Gets whether the connection's engine can explain a query (protocol 1.5).
   */
  protected readonly canExplain: Signal<boolean> = computed(
    (): boolean => this.engine()?.capabilities.includes('explain') === true,
  );

  /**
   * Gets whether Explain can be pressed: the engine can explain, and the query is neither running nor
   * being explained.
   */
  protected readonly explainEnabled: Signal<boolean> = computed(
    (): boolean => this.canExplain() && !this.running() && !this.explaining(),
  );

  /**
   * Gets whether an analyzed plan came back without a single actual figure — SQLite measures nothing —
   * so the Plan tab can say the figures are only estimates.
   */
  protected readonly planHasNoActuals: Signal<boolean> = computed((): boolean => {
    const plan: PlanOutcome | null = this.plan();
    return (
      plan !== null &&
      plan.analyzed &&
      plan.plans.length > 0 &&
      !plan.plans.some((each: QueryPlan): boolean => hasActuals(each.root))
    );
  });

  /**
   * Gets whether the plan showing has any statement's plan to draw, so the Tree and Raw views are
   * offered.
   */
  protected readonly hasPlans: Signal<boolean> = computed(
    (): boolean => (this.plan()?.plans.length ?? 0) > 0,
  );

  /**
   * Gets the Explain button's accessible name.
   */
  protected readonly explainLabel: string = $localize`:A button or menu item showing a query's plan without running it:Explain`;

  /**
   * Gets the Explain button's tooltip.
   */
  protected readonly explainTooltip: string = $localize`:Tooltip on the query tool strip's Explain button:Explain — show how the database would run the selection, or the whole query, without running it`;

  /**
   * Gets the Plan tab's labels: its views, and what it says when there is nothing to draw.
   */
  protected readonly planText: PlanText = {
    tree: $localize`:The Plan tab's view showing the plan as an expandable tree table:Tree`,
    treeTitle: $localize`:Tooltip on the Plan tab's Tree view:Show the plan as a tree of steps`,
    raw: $localize`:The Plan tab's view showing the database's own plan text:Raw`,
    rawTitle: $localize`:Tooltip on the Plan tab's Raw view:Show the plan as the database wrote it`,
    views: $localize`:The group of buttons choosing how the plan is shown:Show the plan as`,
    explaining: $localize`:Shown on the Plan tab while a query is being explained:Explaining…`,
    empty: $localize`:Shown on the Plan tab before the query has been explained:Explain the query to see how the database would run it.`,
    noPlan: $localize`:Shown on the Plan tab when the database answered with no plan:The database returned no plan for this text.`,
    noActuals: $localize`:Shown on the Plan tab when an analyzed plan holds only estimates:The database reports no actual figures for this plan, only its estimates.`,
    failed: $localize`:Introduces why a statement could not be explained, on the Plan tab:The plan could not be made:`,
  };

  /**
   * Gets the export and copy items' text.
   */
  private readonly resultText: ResultText = {
    exportCsv: $localize`:A menu item exporting a result set to a CSV file:Export to CSV`,
    exportXlsx: $localize`:A menu item exporting a result set to an Excel workbook:Export to XLSX`,
    exportJson: $localize`:A menu item exporting a result set to a JSON file:Export to JSON`,
    exportMarkdown: $localize`:A menu item exporting a result set to a Markdown table:Export to Markdown`,
    export: $localize`:The results grid's right-click submenu of the formats a result set is exported to:Export`,
    copyCell: $localize`:A results grid right-click item copying the one value clicked:Copy Value`,
    copyRows: $localize`:A menu item copying the selected result rows as tab-separated text:Copy Selected Rows`,
    copyRowsHeaders: $localize`:A menu item copying the selected result rows with a row of the column names first:Copy Selected Rows with Headers`,
    editCell: $localize`:A results grid right-click item opening the editor for the value clicked:Edit Value…`,
    revertCell: $localize`:A results grid right-click item undoing the unsaved change to the value clicked:Revert Value`,
    revertAll: $localize`:Undoes every unsaved change to the results grid's values:Revert All`,
    review: $localize`:Opens the review of the statements that save the grid's changed values:Review and Apply…`,
  };

  /**
   * Gets the pending-changes bar's button labels: the grid menu's own.
   */
  protected readonly editText: { readonly review: string; readonly revertAll: string } = {
    review: this.resultText.review,
    revertAll: this.resultText.revertAll,
  };

  /**
   * Gets the pending-changes bar's count of the cells changed and not yet saved.
   */
  protected readonly pendingText: Signal<string> = computed((): string => {
    const count: number = this.edits.count();
    return count === 1
      ? $localize`:The results grid's count of values changed but not yet saved, for one:1 unsaved change`
      : $localize`:The results grid's count of values changed but not yet saved, for several:${count}:count: unsaved changes`;
  });

  /**
   * Holds which result set is showing, by index.
   */
  protected readonly resultIndex: WritableSignal<number> = signal<number>(0);

  /**
   * Gets how the result is shown: what was last chosen for this query, remembered with it; null until
   * then, when a graph result opens as a graph.
   */
  private readonly chosenView: Signal<ResultView | null> = computed(
    (): ResultView | null =>
      this.settings.value('databaseExplorer.resultViews')()[this.panel().id] ?? null,
  );

  /**
   * Holds how the grid's columns are sized: the Column Sizing setting, until the buttons above the grid
   * change it for this query.
   */
  protected readonly columnFit: WritableSignal<ColumnFit> = signal<ColumnFit>(
    this.settings.get('databaseExplorer.columnSizing'),
  );

  /**
   * Holds the selected grid rows: one by a click, more with ⌘ or Ctrl (one at a time) and Shift (a
   * range from the anchor).
   */
  protected readonly selectedRows: WritableSignal<ReadonlySet<string>> = signal<
    ReadonlySet<string>
  >(new Set<string>());

  /**
   * Holds the row a Shift-click extends the selection from: the last row clicked without Shift.
   */
  private selectionAnchor: number | null = null;

  /**
   * Gets the query, or undefined once it has been deleted from under the tab.
   */
  protected readonly query: Signal<DatabaseQuery | undefined> = computed(
    (): DatabaseQuery | undefined =>
      this.workspace
        .queries()
        .find((query: DatabaseQuery): boolean => query.id === this.panel().id),
  );

  /**
   * Gets the connection the query runs against.
   */
  private readonly connection: Signal<DatabaseConnection | undefined> = computed(
    (): DatabaseConnection | undefined =>
      this.workspace.connection(this.query()?.connectionId ?? null),
  );

  /**
   * Gets the engine of that connection.
   */
  private readonly engine: Signal<DatabaseEngineInfo | undefined> = computed(
    (): DatabaseEngineInfo | undefined => {
      const connection: DatabaseConnection | undefined = this.connection();
      return connection === undefined ? undefined : this.workspace.engine(connection.engine);
    },
  );

  /**
   * Gets the language the editor highlights.
   */
  protected readonly language: Signal<string> = computed(
    (): string => this.engine()?.language ?? 'sql',
  );

  /**
   * Gets whether this query is the active document in its well, so its editor lays out and focuses.
   */
  protected readonly isActive: Signal<boolean> = computed((): boolean => {
    const id: string = this.panel().id;
    return findStackOfPanel(this.dockState.layout(), id)?.active === id;
  });

  /**
   * Gets the connections offered by the connection picker.
   */
  protected readonly connectionOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] =>
      this.workspace.connections().map((connection: DatabaseConnection): DropdownOption => ({
        value: connection.id,
        label: connection.name,
      })),
  );

  /**
   * Gets the databases offered by the database picker: those the connection's tree lists, for an
   * engine that reaches several. Empty — and the picker hidden — otherwise.
   */
  protected readonly databaseOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => {
      const connection: DatabaseConnection | undefined = this.connection();
      if (
        connection === undefined ||
        this.engine()?.capabilities.includes('multipleDatabases') !== true
      ) {
        return [];
      }
      const top: NodeChildren | undefined = this.workspace
        .children()
        .get(nodeKey(connection.id, null));
      const nodes: readonly DatabaseNode[] = top?.state === 'loaded' ? top.nodes : [];
      const names: string[] = nodes
        .map((node: DatabaseNode): string | undefined => node.database)
        .filter((name: string | undefined): name is string => name !== undefined);
      const current: string | undefined = this.query()?.database;
      if (current !== undefined && !names.includes(current)) {
        names.unshift(current);
      }
      return [
        { value: '', label: 'Default database' },
        ...names.map((name: string): DropdownOption => ({ value: name, label: name })),
      ];
    },
  );

  /**
   * Gets whether the query is running.
   */
  protected readonly running: Signal<boolean> = computed((): boolean =>
    this.workspace.running().has(this.panel().id),
  );

  /**
   * Gets whether the query can run (or, while running, be cancelled).
   */
  protected readonly canRun: Signal<boolean> = computed((): boolean => {
    if (this.running()) {
      return this.engine()?.capabilities.includes('cancel') === true;
    }
    return this.connection() !== undefined;
  });

  /**
   * Gets the query's latest outcome.
   */
  protected readonly outcome: Signal<ExecuteOutcome | null> = computed(
    (): ExecuteOutcome | null => {
      this.workspace.running();
      return this.workspace.outcomes().get(this.panel().id) ?? null;
    },
  );

  /**
   * Gets whether the results pane is showing: once the query has run or been explained, or while it
   * is doing either.
   */
  protected readonly resultsVisible: Signal<boolean> = computed(
    (): boolean =>
      this.running() || this.outcome() !== null || this.explaining() || this.plan() !== null,
  );

  /**
   * Gets the tool strip's menu: Explain and Explain Analyze where the engine can explain, then the
   * exports of the result set showing, offered once there is one.
   */
  protected readonly moreItems: Signal<readonly MenuItem[]> = computed((): readonly MenuItem[] => {
    const none: boolean = this.resultSet() === undefined || this.running();
    const explain: readonly MenuItem[] = this.canExplain()
      ? [
          {
            id: EXPLAIN,
            label: this.explainLabel,
            icon: Icon.DATABASE_EXPLAIN,
            disabled: !this.explainEnabled(),
          },
          {
            id: EXPLAIN_ANALYZE,
            label: $localize`:A button or menu item running a query to show its plan with actual figures:Explain Analyze`,
            icon: Icon.DATABASE_EXPLAIN_ANALYZE,
            disabled: !this.explainEnabled(),
          },
          { id: 'explain-separator', label: '', separator: true },
        ]
      : [];
    return [...explain, ...this.exportItems(none), ...this.copyRowItems(none)];
  });

  /**
   * Gets whether the result set showing can be exported: there is one, and the query is not running.
   */
  private readonly canExport: Signal<boolean> = computed(
    (): boolean => this.resultSet() !== undefined && !this.running(),
  );

  /**
   * Gets whether there are selected rows to copy.
   */
  private readonly canCopy: Signal<boolean> = computed(
    (): boolean => this.canExport() && this.selectedRows().size > 0,
  );

  /**
   * Builds the grid's right-click menu for the cell it opened on: Copy Value for that cell, the copies
   * of the selected rows (which the right-click has made include the cell's row), then Export.
   *
   * Bound as a value rather than called from the template, because it is handed to the menu as its
   * `itemsFor`, which the menu calls with the subject each time it opens.
   * @param data The cell, as the trigger's subject.
   * @returns Returns the menu's items.
   */
  protected readonly gridMenuFor: (data: unknown) => readonly MenuItem[] = (
    data: unknown,
  ): readonly MenuItem[] => {
    const none: boolean = !this.canExport();
    return [
      ...(isGridCell(data)
        ? [{ id: COPY_CELL, label: this.resultText.copyCell, icon: Icon.COPY, disabled: none }]
        : []),
      ...this.copyRowItems(none),
      ...this.editItems(data),
      { id: 'export-separator', label: '', separator: true },
      {
        id: 'export',
        label: this.resultText.export,
        icon: Icon.EXPORT,
        disabled: none,
        children: this.exportItems(none),
      },
    ];
  };

  /**
   * Gets the result set showing.
   */
  protected readonly resultSet: Signal<ResultSet | undefined> = computed(
    (): ResultSet | undefined => {
      const sets: readonly ResultSet[] = this.outcome()?.resultSets ?? [];
      return sets[Math.min(this.resultIndex(), sets.length - 1)];
    },
  );

  /**
   * Gets whether the result set holds graph values, so the Graph view is offered.
   */
  protected readonly graphCapable: Signal<boolean> = computed((): boolean =>
    (this.resultSet()?.rows ?? []).some((row: readonly DatabaseValue[]): boolean =>
      row.some(holdsGraph),
    ),
  );

  /**
   * Gets how the result is shown: as chosen, or as a graph when it holds one.
   */
  protected readonly resultView: Signal<ResultView> = computed((): ResultView => {
    const chosen: ResultView | null = this.chosenView();
    if (chosen === 'graph' && !this.graphCapable()) {
      return 'table';
    }
    return chosen ?? (this.graphCapable() ? 'graph' : 'table');
  });

  /**
   * Gets the grid's columns: a row number, then the result's own.
   */
  protected readonly columns: Signal<readonly TableColumn[]> = computed(
    (): readonly TableColumn[] => [
      { id: '#', header: '', width: `${INDEX_COLUMN_REM}rem`, align: 'end' },
      ...(this.resultSet()?.columns ?? []).map(
        (column: ResultColumn, index: number): TableColumn => ({
          id: `${index}`,
          header: column.name,
          ...this.columnWidth(index),
          align: this.numericColumns().has(index) ? 'end' : 'start',
          headerTooltip: [
            column.type === undefined ? column.name : `${column.name} — ${column.type}`,
            ...(column.keys ?? []).map(
              (key: ResultColumnKey): string => `${KEY_LABELS[key.kind]} ${key.name}`,
            ),
          ].join(' · '),
          headerIcons: (column.keys ?? []).map((key: ResultColumnKey): Icon =>
            key.kind === 'primary' ? Icon.DATABASE_PRIMARY_KEY : Icon.DATABASE_SECONDARY_KEY,
          ),
        }),
      ),
    ],
  );

  /**
   * Gets a result column's stated width under the chosen sizing, or none to share what is left.
   * @param index The column's index in the result.
   * @returns Returns the width to spread into its column.
   */
  private columnWidth(index: number): { readonly width?: string } {
    const width: string | undefined =
      this.columnFit() === 'data'
        ? `calc(${this.dataChars()[index] ?? 0}ch + ${CELL_INSET})`
        : this.viewWidths()[index];
    return width === undefined ? {} : { width };
  }

  /**
   * Gets each result column's natural width in the grid's characters: its longest value or its name
   * (with its key marks), whichever is wider, up to {@link FIT_MAX_CHARS}. The grid's font is
   * monospaced, so a count of characters in `ch` is the text's width exactly.
   */
  private readonly dataChars: Signal<readonly number[]> = computed((): readonly number[] => {
    const columns: readonly ResultColumn[] = this.resultSet()?.columns ?? [];
    // The rows as read, so a pending edit does not resize its column under the pointer.
    const rows: readonly GridRow[] = this.readRows()
      .slice(0, FIT_SAMPLE_ROWS)
      .map((row: TableRow): GridRow => row.data as GridRow);
    return columns.map((column: ResultColumn, index: number): number => {
      const keys: number = column.keys?.length ?? 0;
      let chars: number =
        column.name.length +
        (keys === 0 ? 0 : KEY_ICON_CHARS + (keys - 1) * KEY_STACK_CHARS + KEY_GAP_CHARS);
      for (const row of rows) {
        chars = Math.max(chars, row.cells[index]?.text.length ?? 0);
        if (chars >= FIT_MAX_CHARS) {
          chars = FIT_MAX_CHARS;
          break;
        }
      }
      return Math.ceil(chars);
    });
  });

  /**
   * Holds the grid, whose width Fit to View shares out.
   */
  private readonly grid: Signal<ElementRef<HTMLElement> | undefined> = viewChild(Table, {
    read: ElementRef,
  });

  /**
   * Holds the grid's width in pixels, or 0 before it has been measured.
   */
  private readonly gridWidth: WritableSignal<number> = signal<number>(0);

  /**
   * Gets each result column's Fit to View width: the grid's width shared out so it never scrolls
   * sideways, without giving a short column more than it needs. Any column whose values (or name) fit
   * in an equal share keeps its natural width, and what that frees is shared again among the rest,
   * until every remaining column is wider than its share — those are left unstated, so the table
   * divides the remainder between them exactly. When every column fits, the spare room is handed out in
   * proportion to their natural widths, so the grid is still filled edge to edge.
   */
  private readonly viewWidths: Signal<readonly (string | undefined)[]> = computed(
    (): readonly (string | undefined)[] => {
      const chars: readonly number[] = this.dataChars();
      const width: number = this.gridWidth();
      if (width <= 0 || chars.length === 0) {
        return chars.map((): undefined => undefined);
      }
      const rem: number = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const inset: number = CELL_INSET_REM * rem + 1;
      const natural: readonly number[] = chars.map(
        (count: number): number => count * GRID_CHAR_REM * rem + inset,
      );
      const room: number = width - INDEX_COLUMN_REM * rem;
      const total: number = natural.reduce((sum: number, each: number): number => sum + each, 0);
      if (total <= room) {
        // Everything fits: each column grows in proportion, and the last takes the rounding.
        return natural.map((each: number, index: number): string | undefined =>
          index === natural.length - 1 ? undefined : `${Math.floor((each * room) / total)}px`,
        );
      }
      const fixed: Set<number> = new Set<number>();
      let changed: boolean = true;
      while (changed) {
        changed = false;
        const used: number = [...fixed].reduce((sum: number, at: number) => sum + natural[at], 0);
        const share: number = (room - used) / (natural.length - fixed.size);
        natural.forEach((each: number, at: number): void => {
          if (!fixed.has(at) && each <= share) {
            fixed.add(at);
            changed = true;
          }
        });
      }
      return natural.map((each: number, at: number): string | undefined =>
        fixed.has(at) ? `${Math.ceil(each)}px` : undefined,
      );
    },
  );

  /**
   * Gets the indexes of the columns whose first value is a number, so they align to the right as
   * figures do.
   */
  private readonly numericColumns: Signal<ReadonlySet<number>> = computed(
    (): ReadonlySet<number> => {
      const set: ResultSet | undefined = this.resultSet();
      const numeric: Set<number> = new Set<number>();
      set?.columns.forEach((_column, index: number): void => {
        const first: DatabaseValue | undefined = set.rows
          .map((row: readonly DatabaseValue[]): DatabaseValue => row[index] ?? null)
          .find((value: DatabaseValue): boolean => value !== null);
        if (first !== undefined && cellText(first).kind === 'number') {
          numeric.add(index);
        }
      });
      return numeric;
    },
  );

  /**
   * Gets the grid's rows as the query read them, formatted once per result rather than once per change
   * detection.
   */
  private readonly readRows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] => {
    const format: CellFormat = this.cellFormat();
    return (this.resultSet()?.rows ?? []).map(
      (row: readonly DatabaseValue[], index: number): TableRow => ({
        id: `${index}`,
        data: {
          index: index + 1,
          cells: row.map((value: DatabaseValue): CellText => cellText(value, format)),
        } satisfies GridRow,
      }),
    );
  });

  /**
   * Gets the grid's rows: as the query read them, with each pending edit shown in its cell and marked.
   * Only the rows with edits are formatted again.
   */
  protected readonly gridRows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] => {
    const rows: readonly TableRow[] = this.readRows();
    const pending: ReadonlyMap<string, PendingCell> = this.edits.pending();
    if (pending.size === 0) {
      return rows;
    }
    const format: CellFormat = this.cellFormat();
    const changed: Map<number, PendingCell[]> = new Map<number, PendingCell[]>();
    for (const cell of pending.values()) {
      changed.set(cell.row, [...(changed.get(cell.row) ?? []), cell]);
    }
    return rows.map((row: TableRow, index: number): TableRow => {
      const cells: readonly PendingCell[] | undefined = changed.get(index);
      if (cells === undefined) {
        return row;
      }
      const data: GridRow = row.data as GridRow;
      const shown: CellText[] = [...data.cells];
      for (const cell of cells) {
        shown[cell.column] = cellText(cell.value, format);
      }
      return {
        ...row,
        data: {
          ...data,
          cells: shown,
          edited: new Set<number>(cells.map((cell: PendingCell): number => cell.column)),
        } satisfies GridRow,
      };
    });
  });

  /**
   * Gets whether the connection's engine can edit a result's cells (protocol 1.6). An engine plugin
   * older than that never says so, and its results stay read-only.
   */
  private readonly canEditResults: Signal<boolean> = computed(
    (): boolean => this.engine()?.capabilities.includes('edit') === true,
  );

  /**
   * Gets the result as JSON, for the Raw view.
   */
  protected readonly rawJson: Signal<string> = computed((): string => {
    const set: ResultSet | undefined = this.resultSet();
    if (set === undefined) {
      return '';
    }
    // The JSON export's own text, so what Raw shows is what Export to JSON writes.
    return toJson(set.columns, set.rows).trimEnd();
  });

  /**
   * Gets how many error messages the outcome holds, for the Messages tab's badge.
   */
  protected readonly errorCount: Signal<number> = computed(
    (): number =>
      (this.outcome()?.messages ?? []).filter(
        (message: QueryMessage): boolean => message.severity === 'error',
      ).length,
  );

  /**
   * Holds the editor's ⌘↵ command, so it is added once.
   */
  private commandAdded: boolean = false;

  /**
   * Holds the completions the editor is offered from the connection's engine (#1098).
   */
  private readonly completions: DatabaseCompletions = inject(DatabaseCompletions);

  /**
   * Holds the editor's completion providers, one per query language, disposed with the panel.
   */
  private completionProviders: readonly MonacoApi.IDisposable[] = [];

  /**
   * Wires the panel's height observer, and keeps the editor's error squiggles in step with the outcome.
   */
  public constructor() {
    const destroyRef: DestroyRef = inject(DestroyRef);
    this.edits.attach({
      queryId: computed((): string => this.panel().id),
      resultSet: this.resultSet,
      canEdit: this.canEditResults,
    });
    // The well's status strip (#882), while this query is the active document: how its last run went,
    // what the result showing holds, where the caret is, and the language.
    effect((): void => {
      const id: string = this.panel().id;
      if (!this.isActive() || this.query() === undefined) {
        untracked((): void => this.documentStatus.clear(id, this));
        return;
      }
      const info: DocumentStatusInfo = this.statusInfo();
      untracked((): void => this.documentStatus.set(id, info, this));
    });
    destroyRef.onDestroy((): void => this.documentStatus.clear(this.panel().id, this));
    destroyRef.onDestroy((): void => {
      for (const provider of this.completionProviders) {
        provider.dispose();
      }
    });

    // The ribbon's Execute runs this panel exactly as its own button does, selection and all.
    effect((onCleanup: (cleanup: () => void) => void): void => {
      const detach: () => void = this.opener.attach(
        this.panel().id,
        (): void => this.execute(),
        (): void => this.executeStatement(),
      );
      onCleanup(detach);
    });
    // The ribbon's and the menu's Explain explain this panel exactly as its own button does.
    effect((onCleanup: (cleanup: () => void) => void): void => {
      onCleanup(
        this.opener.attachExplain(this.panel().id, (analyze: boolean): void =>
          this.explain(analyze),
        ),
      );
    });
    // The ribbon's Export and Copy act on this panel exactly as its own menus do.
    effect((onCleanup: (cleanup: () => void) => void): void => {
      onCleanup(
        this.opener.attachResults(this.panel().id, {
          canExport: this.canExport,
          canCopy: this.canCopy,
          exportResult: (format: ExportFormat): void => void this.exportResult(format),
          copyRows: (header: boolean): void => void this.copySelectedRows(header),
        }),
      );
    });
    // A new plan opens the Plan tab. A panel opened again over a plan it already had opens on it only
    // when the query has no results to show instead.
    const planId: Signal<string | null> = computed((): string | null => this.plan()?.id ?? null);
    let seenPlan: string | null | undefined = undefined;
    effect((): void => {
      const id: string | null = planId();
      untracked((): void => {
        if (id !== null && id !== seenPlan && (seenPlan !== undefined || this.outcome() === null)) {
          this.tab.set('plan');
        }
        seenPlan = id;
      });
    });
    // Fit to View shares out the grid's width, so it follows the grid as the panel is resized.
    effect((onCleanup: (cleanup: () => void) => void): void => {
      const grid: HTMLElement | undefined = this.grid()?.nativeElement;
      if (grid === undefined || typeof ResizeObserver === 'undefined') {
        return;
      }
      const observer: ResizeObserver = new ResizeObserver((): void =>
        this.gridWidth.set(grid.clientWidth),
      );
      observer.observe(grid);
      onCleanup((): void => observer.disconnect());
    });
    // A new outcome: show its first result, open on Messages when it failed with nothing to show, and
    // mark its errors in the editor.
    // Keyed on the execution's id, so fetching more rows into the same outcome changes nothing here.
    const executionId: Signal<string | null> = computed(
      (): string | null => this.outcome()?.id ?? null,
    );
    effect((): void => {
      executionId();
      untracked((): void => {
        const outcome: ExecuteOutcome | null = this.outcome();
        this.resultIndex.set(0);
        this.selectedRows.set(new Set<string>());
        // A new run's rows are not the ones the pending edits were made to.
        this.edits.reset();
        if (outcome !== null) {
          this.tab.set(outcome.resultSets.length === 0 ? 'messages' : 'results');
        }
        this.markErrors(outcome);
      });
    });
  }

  /**
   * Records where the editor's caret is.
   * @param cursor The caret.
   */
  protected onCursor(cursor: TextEditorCursor): void {
    this.cursor.set(cursor);
  }

  /**
   * Builds what the well's status strip shows for this query.
   * @returns Returns the status.
   */
  private statusInfo(): DocumentStatusInfo {
    const outcome: ExecuteOutcome | null = this.outcome();
    const set: ResultSet | undefined = this.resultSet();
    const sets: number = outcome?.resultSets.length ?? 0;
    const cursor: TextEditorCursor | null = this.cursor();
    const details: { readonly text: string; readonly title: string }[] = [];
    if (!this.running() && outcome !== null) {
      if (set !== undefined) {
        if (sets > 1) {
          details.push({
            text: `Result ${this.resultIndex() + 1} of ${sets}`,
            title: 'The result set showing',
          });
        }
        details.push({
          text:
            set.rows.length < set.totalRows
              ? `${set.rows.length.toLocaleString()} of ${set.totalRows.toLocaleString()} rows`
              : `${set.totalRows.toLocaleString()} ${set.totalRows === 1 ? 'row' : 'rows'}`,
          title: 'Rows the result set returned, and how many are loaded',
        });
        details.push({
          text: `${set.columns.length} ${set.columns.length === 1 ? 'column' : 'columns'}`,
          title: 'Columns in the result set',
        });
        if (this.edits.target() !== undefined) {
          details.push({
            text: $localize`:A status-strip note that the result's values can be changed:Editable`,
            title: $localize`:Hover text of the status-strip Editable note:Double-click a value to change it. Nothing is saved until you review the changes and apply them.`,
          });
        } else if (this.canEditResults()) {
          details.push({
            text: $localize`:A status-strip note that this result's values cannot be changed, though others' can:Read-only`,
            title: $localize`:Hover text of the status-strip Read-only note, saying which results can be edited:Only a result read from one table, once, with its whole primary key can be edited. A join, a calculated result, a temporary or attached table, and a result read inside an open transaction stay read-only.`,
          });
        }
      }
      details.push({ text: formatElapsed(outcome.elapsedMs), title: 'How long the query took' });
    }
    return {
      chip: this.statusChip(outcome),
      details,
      ...(cursor === null ? {} : { line: cursor.line, column: cursor.column }),
      language: LANGUAGE_NAMES[this.language()] ?? this.language(),
    };
  }

  /**
   * Gets the chip summing up the query's state.
   * @param outcome The latest outcome.
   * @returns Returns the chip, or undefined before the query has run.
   */
  private statusChip(outcome: ExecuteOutcome | null): StatusChip | undefined {
    if (this.running()) {
      return { text: 'Running', tone: 'info', title: 'The query is running' };
    }
    if (outcome === null) {
      return undefined;
    }
    if (outcome.cancelled) {
      return { text: 'Cancelled', tone: 'warning', title: 'The last run was cancelled' };
    }
    return outcome.failed
      ? { text: 'Failed', tone: 'danger', title: 'The last run stopped on an error; see Messages' }
      : { text: 'Completed', tone: 'success', title: 'The last run completed' };
  }

  /**
   * Binds Execute to the editor once it is ready. The chord is matched on the editor's own key-down,
   * ahead of Monaco's keybindings (⌘↵ is its "insert line below"), and read from the keyboard
   * catalogue on every press, so a shortcut changed on Database Explorer › Keyboard applies at once.
   */
  protected onEditorReady(): void {
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null =
      this.editor()?.getEditor() ?? null;
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (editor === null || monaco === undefined || this.commandAdded) {
      return;
    }
    this.commandAdded = true;
    editor.onKeyDown((event: MonacoApi.IKeyboardEvent): void => {
      if (this.keybindings.matches(event.browserEvent, 'database.execute')) {
        event.preventDefault();
        event.stopPropagation();
        this.execute();
      } else if (this.keybindings.matches(event.browserEvent, 'database.executeStatement')) {
        event.preventDefault();
        event.stopPropagation();
        this.executeStatement();
      }
    });
    this.completionProviders = QUERY_LANGUAGES.map((language: string): MonacoApi.IDisposable =>
      monaco.languages.registerCompletionItemProvider(language, this.completionProvider(monaco)),
    );
    this.markErrors(this.outcome());
  }

  /**
   * Builds the provider that completes this panel's query from its connection's engine. It answers for
   * this editor's model only — every query panel registers one — and is marked as Studio's, so its
   * names replace the words Monaco would otherwise guess from the text.
   * @param monaco The Monaco API.
   * @returns Returns the provider.
   */
  private completionProvider(monaco: typeof MonacoApi): MonacoApi.languages.CompletionItemProvider {
    const provider: MonacoApi.languages.CompletionItemProvider = {
      triggerCharacters: ['.', ':'],
      provideCompletionItems: async (
        model: MonacoApi.editor.ITextModel,
        position: MonacoApi.Position,
      ): Promise<MonacoApi.languages.CompletionList | undefined> => {
        // Read the editor afresh: the text editor can rebuild its Monaco editor, so one held from
        // when the provider was made can be a model behind.
        if (model !== this.editor()?.getEditor()?.getModel()) {
          return undefined;
        }
        const items: readonly QueryCompletion[] = await this.completions.complete(
          this.panel().id,
          model.getValue(),
          model.getOffsetAt(position),
        );
        if (items.length === 0) {
          return undefined;
        }
        const word: MonacoApi.editor.IWordAtPosition = model.getWordUntilPosition(position);
        const range: MonacoApi.IRange = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };
        return {
          suggestions: items.map(
            (item: QueryCompletion, index: number): MonacoApi.languages.CompletionItem => ({
              label: {
                label: item.label,
                ...(item.detail === undefined ? {} : { description: item.detail }),
              },
              kind: completionKind(monaco, item.kind),
              insertText: item.insertText,
              filterText: item.label,
              // Kept in the engine's order — a referenced table's columns before everything else.
              sortText: String(index).padStart(6, '0'),
              range,
            }),
          ),
        };
      },
    };
    markStudioProvider(provider);
    return provider;
  }

  /**
   * Runs an item from the tool strip's menu.
   * @param id The item's id.
   */
  protected onMoreAction(id: string): void {
    const format: ExportFormat | undefined = EXPORT_FORMATS[id];
    if (format !== undefined) {
      void this.exportResult(format);
    } else if (id === COPY_ROWS || id === COPY_ROWS_HEADERS) {
      void this.copySelectedRows(id === COPY_ROWS_HEADERS);
    } else if (id === EXPLAIN || id === EXPLAIN_ANALYZE) {
      this.explain(id === EXPLAIN_ANALYZE);
    }
  }

  /**
   * Runs an item from the grid's right-click menu.
   * @param choice The item, with the cell the menu opened on.
   */
  protected onGridMenu(choice: MenuChoice): void {
    const cell: GridCell | undefined = isGridCell(choice.data) ? choice.data : undefined;
    switch (choice.id) {
      case COPY_CELL:
        if (cell !== undefined) {
          void this.copyCell(cell);
        }
        return;
      case EDIT_CELL:
        if (cell !== undefined) {
          this.edits.open(Number(cell.row), cell.column);
        }
        return;
      case REVERT_CELL:
        if (cell !== undefined) {
          this.edits.revert(Number(cell.row), cell.column);
        }
        return;
      case REVERT_ALL:
        this.edits.revertAll();
        return;
      case REVIEW_EDITS:
        void this.edits.startReview();
        return;
      default:
        this.onMoreAction(choice.id);
    }
  }

  /**
   * Opens the cell editor on a double-clicked cell, when the cell can be edited and the query is not
   * running.
   * @param row The cell's row.
   * @param column The cell's column index.
   */
  protected onCellDoubleClick(row: TableRow, column: number): void {
    if (!this.running()) {
      this.edits.open(Number(row.id), column);
    }
  }

  /**
   * Gets the grid menu's editing items, when the result can be edited: Edit Value and Revert Value for
   * the cell it opened on, then Review and Apply and Revert All for every pending change.
   * @param data The menu's subject: a cell, or a row number.
   * @returns Returns the items, or none for a read-only result.
   */
  private editItems(data: unknown): readonly MenuItem[] {
    if (this.edits.target() === undefined || this.running()) {
      return [];
    }
    const cell: GridCell | undefined = isGridCell(data) ? data : undefined;
    const pending: boolean = this.edits.count() > 0;
    const cellItems: readonly MenuItem[] =
      cell === undefined
        ? []
        : [
            {
              id: EDIT_CELL,
              label: this.resultText.editCell,
              icon: Icon.PENCIL,
              disabled: !this.edits.canEdit(Number(cell.row), cell.column),
            },
            {
              id: REVERT_CELL,
              label: this.resultText.revertCell,
              icon: Icon.UNDO,
              disabled: this.edits.pendingAt(Number(cell.row), cell.column) === undefined,
            },
          ];
    return [
      { id: 'edit-separator', label: '', separator: true },
      ...cellItems,
      { id: REVIEW_EDITS, label: this.resultText.review, icon: Icon.CHECK, disabled: !pending },
      { id: REVERT_ALL, label: this.resultText.revertAll, icon: Icon.UNDO, disabled: !pending },
    ];
  }

  /**
   * Readies the grid for a right-click on a cell: a row outside the selection becomes the selection,
   * as a file explorer's does, so the menu's row copies act on the row clicked; a row already in it
   * leaves the selection as it is.
   * @param row The row clicked.
   */
  protected onCellContextMenu(row: TableRow): void {
    if (!this.selectedRows().has(row.id)) {
      this.selectionAnchor = Number(row.id);
      this.onRowClick(row);
    }
  }

  /**
   * Copies one cell's value to the clipboard, as the grid holds it before any local formatting.
   * @param cell The cell.
   */
  private async copyCell(cell: GridCell): Promise<void> {
    const value: DatabaseValue | undefined =
      this.resultSet()?.rows[Number(cell.row)]?.[cell.column];
    if (value === undefined) {
      return;
    }
    try {
      await navigator.clipboard.writeText(toCellText(value, this.csvOptions().nullText));
    } catch {
      this.notifications.notify({
        severity: 'error',
        title: $localize`:Notification when a result value could not be put on the clipboard:The value could not be copied`,
      });
    }
  }

  /**
   * Gets the export items, one per format.
   * @param disabled Whether they are inert.
   * @returns Returns the items.
   */
  private exportItems(disabled: boolean): readonly MenuItem[] {
    return [
      { id: EXPORT_CSV, label: this.resultText.exportCsv, icon: Icon.EXPORT, disabled },
      { id: EXPORT_XLSX, label: this.resultText.exportXlsx, icon: Icon.EXPORT, disabled },
      { id: EXPORT_JSON, label: this.resultText.exportJson, icon: Icon.EXPORT, disabled },
      { id: EXPORT_MARKDOWN, label: this.resultText.exportMarkdown, icon: Icon.EXPORT, disabled },
    ];
  }

  /**
   * Gets the items copying the selected rows, without and with a header row; inert with no selection.
   * @param disabled Whether they are inert regardless.
   * @returns Returns the items.
   */
  private copyRowItems(disabled: boolean): readonly MenuItem[] {
    const inert: boolean = disabled || this.selectedRows().size === 0;
    return [
      { id: COPY_ROWS, label: this.resultText.copyRows, icon: Icon.COPY, disabled: inert },
      {
        id: COPY_ROWS_HEADERS,
        label: this.resultText.copyRowsHeaders,
        icon: Icon.COPY,
        disabled: inert,
      },
    ];
  }

  /**
   * Copies the selected rows to the clipboard as tab-separated text, as a spreadsheet pastes it, in
   * the order they appear in the grid.
   * @param header Whether a header row of the column names comes first.
   */
  private async copySelectedRows(header: boolean): Promise<void> {
    const set: ResultSet | undefined = this.resultSet();
    if (set === undefined) {
      return;
    }
    const rows: readonly (readonly DatabaseValue[])[] = [...this.selectedRows()]
      .map(Number)
      .sort((a: number, b: number): number => a - b)
      .map((index: number): readonly DatabaseValue[] | undefined => set.rows[index])
      .filter(
        (row: readonly DatabaseValue[] | undefined): row is readonly DatabaseValue[] =>
          row !== undefined,
      );
    if (rows.length === 0) {
      return;
    }
    try {
      await navigator.clipboard.writeText(
        toTsv(set.columns, rows, this.csvOptions().nullText, header),
      );
    } catch {
      this.notifications.notify({ severity: 'error', title: 'The rows could not be copied' });
    }
  }

  /**
   * Exports the result set showing — every row of it, not only the page on screen — to a file the
   * user chooses, and says how it went.
   * @param format The file format.
   */
  private async exportResult(format: ExportFormat): Promise<void> {
    const resultSet: ResultSet | undefined = this.resultSet();
    const title: string = this.query()?.title ?? 'Results';
    if (resultSet === undefined) {
      return;
    }
    const path: string | null = await this.fileSystem.saveDialog(`${title}.${format}`);
    if (path === null) {
      return;
    }
    const gathered: ExportRows | null = await this.workspace.exportRows(
      this.panel().id,
      resultSet.id,
    );
    if (gathered === null) {
      return;
    }
    const result: FileWriteResult =
      format === 'csv'
        ? // A byte-order mark, so Excel reads the file as UTF-8 rather than guessing.
          await this.fileSystem.write(
            path,
            toCsv(gathered.columns, gathered.rows, this.csvOptions()),
            this.settings.get('databaseExplorer.csvByteOrderMark'),
          )
        : format === 'json'
          ? await this.fileSystem.write(path, toJson(gathered.columns, gathered.rows))
          : format === 'md'
            ? await this.fileSystem.write(
                path,
                toMarkdown(gathered.columns, gathered.rows, this.csvOptions().nullText),
              )
            : await this.fileSystem.writeBytes(path, await toXlsx(gathered.columns, gathered.rows));
    const rows: string = `${gathered.rows.length.toLocaleString()} row${gathered.rows.length === 1 ? '' : 's'}`;
    if (!result.success) {
      this.notifications.notify({
        severity: 'error',
        title: `The export to ${FORMAT_NAMES[format]} failed`,
        detail: result.error ?? path,
      });
      return;
    }
    this.notifications.notify({
      severity: gathered.complete ? 'info' : 'warning',
      title: `Exported ${rows} to ${FORMAT_NAMES[format]}`,
      detail: gathered.complete
        ? path
        : `${path} — only the rows already loaded: the connection closed before the rest could be read.`,
    });
  }

  /**
   * Gets how a CSV export is written, from the user's settings.
   * @returns Returns the options.
   */
  private csvOptions(): CsvOptions {
    return {
      delimiter: CSV_DELIMITERS[this.settings.get('databaseExplorer.csvDelimiter')],
      header: this.settings.get('databaseExplorer.csvHeaderRow'),
      nullText:
        this.settings.get('databaseExplorer.csvNull') === 'text'
          ? this.settings.get('databaseExplorer.nullText')
          : '',
      guardFormulas: this.settings.get('databaseExplorer.csvFormulaGuard'),
    };
  }

  /**
   * Runs the selection, or the whole query when nothing is selected; cancels it when it is running.
   */
  public execute(): void {
    const id: string = this.panel().id;
    if (this.running()) {
      this.workspace.cancel(id);
      return;
    }
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null =
      this.editor()?.getEditor() ?? null;
    const model: MonacoApi.editor.ITextModel | null = editor?.getModel() ?? null;
    const selection: MonacoApi.Selection | null = editor?.getSelection() ?? null;
    if (model !== null && selection !== null && !selection.isEmpty()) {
      void this.run(model.getValueInRange(selection), selection.startLineNumber);
      return;
    }
    void this.run(this.query()?.text ?? '', 1);
  }

  /**
   * Runs the statement the caret is in, and only that. The selection plays no part, as Execute covers
   * it.
   */
  public executeStatement(): void {
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null =
      this.editor()?.getEditor() ?? null;
    const model: MonacoApi.editor.ITextModel | null = editor?.getModel() ?? null;
    const position: MonacoApi.Position | null = editor?.getPosition() ?? null;
    if (this.running() || model === null || position === null) {
      return;
    }
    const span: StatementSpan | undefined = statementAt(
      model.getValue(),
      model.getOffsetAt(position),
      this.language() === 'cypher',
    );
    if (span !== undefined) {
      void this.run(span.text, span.line);
    }
  }

  /**
   * Runs some of the query's text, first asking about any statement that cannot be taken back when the
   * user wants that.
   * @param text The text.
   * @param line The document line it starts on.
   */
  private async run(text: string, line: number): Promise<void> {
    if (this.settings.get('databaseExplorer.confirmDestructive')) {
      const statements: readonly string[] = destructiveStatements(text, this.language());
      if (statements.length > 0 && !(await this.prompts.confirmDestructive(statements))) {
        return;
      }
    }
    await this.workspace.execute(this.panel().id, text, line);
  }

  /**
   * Explains the selection, or the whole query when nothing is selected, as Execute would run it.
   * Analyzing runs the statements, so it asks about any that cannot be taken back as Execute does.
   * @param analyze Whether to run the statements and report what actually happened.
   */
  public explain(analyze: boolean = false): void {
    if (!this.explainEnabled()) {
      return;
    }
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null =
      this.editor()?.getEditor() ?? null;
    const model: MonacoApi.editor.ITextModel | null = editor?.getModel() ?? null;
    const selection: MonacoApi.Selection | null = editor?.getSelection() ?? null;
    if (model !== null && selection !== null && !selection.isEmpty()) {
      void this.explainText(model.getValueInRange(selection), selection.startLineNumber, analyze);
      return;
    }
    void this.explainText(this.query()?.text ?? '', 1, analyze);
  }

  /**
   * Explains some of the query's text, first asking about any statement that cannot be taken back when
   * analyzing would run it and the user wants that.
   * @param text The text.
   * @param line The document line it starts on.
   * @param analyze Whether to run the statements.
   */
  private async explainText(text: string, line: number, analyze: boolean): Promise<void> {
    if (analyze && this.settings.get('databaseExplorer.confirmDestructive')) {
      const statements: readonly string[] = destructiveStatements(text, this.language());
      if (statements.length > 0 && !(await this.prompts.confirmDestructive(statements))) {
        return;
      }
    }
    this.tab.set('plan');
    await this.workspace.explain(this.panel().id, text, line, analyze);
  }

  /**
   * Shows a picked plan step in Properties.
   * @param pick The step.
   */
  protected onPlanPick(pick: PlanPick): void {
    this.workspace.select({ kind: 'graph', title: pick.title, properties: pick.properties });
  }

  /**
   * Records an edit to the query's text.
   * @param text The editor's text.
   */
  protected onText(text: string): void {
    this.workspace.updateQuery(this.panel().id, { text });
  }

  /**
   * Points the query at another connection, dropping a database the new one may not have.
   * @param id The connection's id.
   */
  protected setConnection(id: string): void {
    this.workspace.updateQuery(this.panel().id, {
      connectionId: id === '' ? null : id,
      database: undefined,
    });
    if (id !== '' && this.workspace.sessions().has(id) === false) {
      void this.workspace.connect(id);
    }
  }

  /**
   * Points the query at another database.
   * @param name The database, or empty for the connection's default.
   */
  protected setDatabase(name: string): void {
    this.workspace.updateQuery(this.panel().id, { database: name === '' ? undefined : name });
  }

  /**
   * Shows the result another way.
   * @param view The view.
   */
  protected chooseView(view: ResultView): void {
    this.settings.set('databaseExplorer.resultViews', {
      ...this.settings.get('databaseExplorer.resultViews'),
      [this.panel().id]: view,
    });
  }

  /**
   * Shows another result set.
   * @param index Its index.
   */
  protected chooseResult(index: number): void {
    this.resultIndex.set(index);
    this.selectedRows.set(new Set<string>());
    this.selectionAnchor = null;
  }

  /**
   * Selects grid rows from a click: the row alone, or with ⌘ or Ctrl added to or removed from the
   * selection, or with Shift the range from the anchor to it. The clicked row shows in Properties.
   * @param select The click.
   */
  protected onRowSelect(select: TableRowSelect): void {
    const index: number = Number(select.row.id);
    if (select.range && this.selectionAnchor !== null) {
      const from: number = Math.min(this.selectionAnchor, index);
      const to: number = Math.max(this.selectionAnchor, index);
      this.selectedRows.set(
        new Set<string>(
          Array.from(
            { length: to - from + 1 },
            (_value: unknown, at: number): string => `${from + at}`,
          ),
        ),
      );
    } else if (select.toggle) {
      const next: Set<string> = new Set<string>(this.selectedRows());
      if (!next.delete(select.row.id)) {
        next.add(select.row.id);
      }
      this.selectedRows.set(next);
      this.selectionAnchor = index;
    } else {
      this.selectionAnchor = index;
    }
    this.onRowClick(select.row, select.range || select.toggle);
  }

  /**
   * Shows a clicked grid row in Properties, selecting it alone unless the click extended the selection.
   * @param row The clicked row.
   * @param extending Whether the click added to the selection rather than replacing it.
   */
  protected onRowClick(row: TableRow, extending: boolean = false): void {
    if (!extending) {
      this.selectedRows.set(new Set<string>([row.id]));
    }
    const set: ResultSet | undefined = this.resultSet();
    const cells: readonly DatabaseValue[] | undefined = set?.rows[Number(row.id)];
    if (set === undefined || cells === undefined) {
      return;
    }
    this.workspace.select({
      kind: 'graph',
      title: `Row ${Number(row.id) + 1}`,
      properties: set.columns.map((column, index: number) => ({
        name: column.name,
        value: cellText(cells[index] ?? null, this.cellFormat()).text,
      })),
    });
  }

  /**
   * Shows a graph pick in Properties.
   * @param pick What was picked.
   */
  protected onGraphPick(pick: GraphPick): void {
    this.workspace.select({ kind: 'graph', title: pick.title, properties: pick.properties });
  }

  /**
   * Fetches the next page of the showing result set.
   */
  protected loadMore(): void {
    const set: ResultSet | undefined = this.resultSet();
    if (set !== undefined) {
      void this.workspace.fetchMore(this.panel().id, set.id);
    }
  }

  /**
   * Moves the editor's caret to a message's line.
   * @param message The message.
   */
  protected reveal(message: QueryMessage): void {
    if (message.line !== undefined) {
      this.editor()?.reveal(message.line, 1);
      this.editor()?.focus();
    }
  }

  /**
   * Gets a message's icon.
   * @param message The message.
   * @returns Returns the icon.
   */
  protected messageIcon(message: QueryMessage): Icon {
    return message.severity === 'error'
      ? Icon.ERROR
      : message.severity === 'warning'
        ? Icon.WARNING
        : Icon.INFO;
  }

  /**
   * Gets a result set's chip label.
   * @param set The result set.
   * @param index Its index.
   * @returns Returns the label.
   */
  protected resultLabel(set: ResultSet, index: number): string {
    return `Result ${index + 1} · ${set.totalRows.toLocaleString()} row${set.totalRows === 1 ? '' : 's'}`;
  }

  /**
   * Marks the outcome's errors in the editor as squiggles on their lines.
   * @param outcome The outcome, or null to clear them.
   */
  private markErrors(outcome: ExecuteOutcome | null): void {
    const model: MonacoApi.editor.ITextModel | null = this.editor()?.getModel() ?? null;
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (model === null || monaco === undefined) {
      return;
    }
    const markers: MonacoApi.editor.IMarkerData[] = (outcome?.messages ?? [])
      .filter(
        (message: QueryMessage): boolean =>
          message.severity === 'error' && message.line !== undefined,
      )
      .map((message: QueryMessage): MonacoApi.editor.IMarkerData => {
        const line: number = Math.min(Math.max(1, message.line ?? 1), model.getLineCount());
        return {
          severity: monaco.MarkerSeverity.Error,
          message: message.text,
          startLineNumber: line,
          startColumn: model.getLineFirstNonWhitespaceColumn(line) || 1,
          endLineNumber: line,
          endColumn: model.getLineMaxColumn(line),
        };
      });
    monaco.editor.setModelMarkers(model, MARKER_OWNER, markers);
  }
}

/**
 * The languages a query is written in, each of which the panel completes.
 */
const QUERY_LANGUAGES: readonly string[] = ['sql', 'pgsql', 'cypher'];

/**
 * Maps a completion name's kind to the editor's, which decides the icon Studio's list draws.
 * @param monaco The Monaco API.
 * @param kind The name's kind.
 * @returns Returns the editor's kind.
 */
function completionKind(
  monaco: typeof MonacoApi,
  kind: CompletionNameKind,
): MonacoApi.languages.CompletionItemKind {
  const kinds: typeof MonacoApi.languages.CompletionItemKind = monaco.languages.CompletionItemKind;
  switch (kind) {
    case 'schema':
      return kinds.Module;
    case 'table':
      return kinds.Struct;
    case 'view':
      return kinds.Interface;
    case 'function':
      return kinds.Function;
    case 'column':
      return kinds.Field;
    case 'label':
      return kinds.Class;
    case 'relationship':
      return kinds.Event;
    case 'property':
      return kinds.Property;
  }
}

/**
 * The tool strip menu's export items.
 */
const EXPORT_CSV: string = 'export-csv';
const EXPORT_XLSX: string = 'export-xlsx';
const EXPORT_JSON: string = 'export-json';
const EXPORT_MARKDOWN: string = 'export-markdown';
const COPY_ROWS: string = 'copy-rows';
const COPY_ROWS_HEADERS: string = 'copy-rows-headers';

/**
 * The grid's right-click item copying the one cell clicked.
 */
const COPY_CELL: string = 'copy-cell';

/**
 * The grid's right-click editing items: edit or revert the cell clicked, and review or revert every
 * pending change.
 */
const EDIT_CELL: string = 'edit-cell';
const REVERT_CELL: string = 'revert-cell';
const REVERT_ALL: string = 'revert-all';
const REVIEW_EDITS: string = 'review-edits';

/**
 * The tool strip menu's Explain items.
 */
const EXPLAIN: string = 'explain';
const EXPLAIN_ANALYZE: string = 'explain-analyze';

/**
 * What each export format is called in a notification.
 */
const FORMAT_NAMES: Readonly<Record<ExportFormat, string>> = {
  csv: 'CSV',
  xlsx: 'XLSX',
  json: 'JSON',
  md: 'Markdown',
};

/**
 * The export each menu item writes.
 */
const EXPORT_FORMATS: Readonly<Record<string, ExportFormat>> = {
  [EXPORT_CSV]: 'csv',
  [EXPORT_XLSX]: 'xlsx',
  [EXPORT_JSON]: 'json',
  [EXPORT_MARKDOWN]: 'md',
};

/**
 * Determines whether a right-click menu's subject is a grid cell.
 * @param data The subject.
 * @returns Returns true for a {@link GridCell}.
 */
function isGridCell(data: unknown): data is GridCell {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as Partial<GridCell>).row === 'string' &&
    typeof (data as Partial<GridCell>).column === 'number'
  );
}
