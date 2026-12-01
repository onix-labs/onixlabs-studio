import { ChangeDetectionStrategy, Component, computed, inject, Signal } from '@angular/core';
import { RibbonHost } from '@shared/angular/components/ribbon-strip/ribbon-host/ribbon-host';
import { RibbonStripGroup } from '@shared/angular/components/ribbon-strip/ribbon-strip-group/ribbon-strip-group';
import { RibbonStripButton } from '@shared/angular/components/ribbon-strip/ribbon-strip-button/ribbon-strip-button';
import { RibbonStripButtonSmall } from '@shared/angular/components/ribbon-strip/ribbon-strip-button-small/ribbon-strip-button-small';
import { RibbonStripColumn } from '@shared/angular/components/ribbon-strip/ribbon-strip-column/ribbon-strip-column';
import { RibbonStripOverflow } from '@shared/angular/components/ribbon-strip/ribbon-strip-overflow/ribbon-strip-overflow';
import {
  RibbonMenuItem,
  RibbonStripMenuButton,
} from '@shared/angular/components/ribbon-strip/ribbon-strip-menu-button/ribbon-strip-menu-button';
import { Icon } from '@shared/angular/icons/icon';
import { contributeFeatureMenu } from '@shared/angular/services/app-menu/contribute-feature-menu';
import {
  MENU_SEPARATOR,
  MenuContribution,
  MenuEntry,
} from '@shared/angular/services/app-menu/app-menu-model';
import {
  DatabaseExplorerCommands,
  RibbonPanel,
} from '../database-explorer-commands/database-explorer-commands';
import { ExportFormat } from '../database-export/result-export';

/**
 * Identifies the Save-As item in the Save menu button's dropdown.
 */
const VARIANT_SAVE_AS: string = 'save-as';

/**
 * Identifies the passphrase items in the Save menu button's dropdown.
 */
const VARIANT_SET_PASSPHRASE: string = 'set-passphrase';
const VARIANT_UNLOCK: string = 'unlock-passphrase';
const VARIANT_REMOVE_PASSPHRASE: string = 'remove-passphrase';

/**
 * Identifies the Explain Analyze item in the Explain menu button's dropdown.
 */
const VARIANT_EXPLAIN_ANALYZE: string = 'explain-analyze';

/**
 * Identifies the Copy with Headers item in the Copy menu button's dropdown.
 */
const VARIANT_COPY_HEADERS: string = 'copy-headers';

/**
 * The formats the Export menu button's dropdown offers, by item id; the button itself writes CSV.
 */
const EXPORT_VARIANTS: Readonly<Record<string, ExportFormat>> = {
  'export-csv': 'csv',
  'export-xlsx': 'xlsx',
  'export-json': 'json',
  'export-md': 'md',
};

/**
 * The Results group's text, marked for translation once and bound by the template.
 */
interface ResultsText {
  readonly group: string;
  readonly export: string;
  readonly exportTooltip: string;
  readonly copy: string;
  readonly copyTooltip: string;
}

/**
 * The contextual ribbon of a Database Explorer tab (#1102), grouped by what each command acts on:
 * File (Save, its passphrase items), Connection (New, Connect/Disconnect, Refresh, Edit — on the
 * selected connection, else the front query's), Query (New, Execute/Cancel), Results (Export and Copy,
 * on the front query's result set and its selected rows; #1100), and Tools (the agent's
 * toggle; the other panels and Reset Layout are in the View menu). The app menu carries the same commands. Its actions drive the active
 * view through the {@link DatabaseExplorerCommands} registry.
 */
@Component({
  selector: 'app-database-explorer-ribbon',
  imports: [
    RibbonStripOverflow,
    RibbonStripGroup,
    RibbonStripButton,
    RibbonStripButtonSmall,
    RibbonStripColumn,
    RibbonStripMenuButton,
  ],
  template: `
    <app-ribbon-overflow>
      <app-ribbon-strip-group title="File">
        <app-ribbon-strip-menu-button
          [icon]="Icon.SAVE"
          label="Save"
          [items]="saveItems()"
          (action)="commands.saveDocument()"
          (selected)="onSaveVariant($event)"
        />
      </app-ribbon-strip-group>
      <!-- What the Connection buttons act on: the connection selected in the Object Explorer (or the
           one the selected item belongs to), else the connection of the query in front (#1102). -->
      <app-ribbon-strip-group title="Connection">
        <app-ribbon-strip-button
          [icon]="Icon.DATABASE_CONNECTION"
          label="New"
          (action)="commands.newConnection()"
        />
        <app-ribbon-strip-column>
          <app-ribbon-strip-button-small
            [icon]="
              commands.connectionTarget()?.state === 'open'
                ? Icon.DATABASE_DISCONNECT
                : Icon.DATABASE_CONNECT
            "
            [label]="commands.connectionTarget()?.state === 'open' ? 'Disconnect' : 'Connect'"
            [disabled]="
              commands.connectionTarget() === null ||
              commands.connectionTarget()?.state === 'connecting'
            "
            (action)="commands.toggleConnection()"
          />
          <app-ribbon-strip-button-small
            [icon]="Icon.REFRESH"
            label="Refresh"
            [disabled]="commands.connectionTarget()?.state !== 'open'"
            (action)="commands.refreshConnection()"
          />
          <app-ribbon-strip-button-small
            [icon]="Icon.PENCIL"
            label="Edit"
            [disabled]="commands.connectionTarget() === null"
            (action)="commands.editConnection()"
          />
        </app-ribbon-strip-column>
      </app-ribbon-strip-group>
      <app-ribbon-strip-group title="Query">
        <app-ribbon-strip-button
          [icon]="Icon.DATABASE_QUERY"
          label="New"
          (action)="commands.newQuery()"
        />
        <app-ribbon-strip-button
          [icon]="commands.executing() ? Icon.STOP : Icon.PLAY"
          [label]="commands.executing() ? 'Cancel' : 'Execute'"
          [disabled]="!commands.canExecute()"
          (action)="commands.execute()"
        />
        <app-ribbon-strip-menu-button
          [icon]="Icon.DATABASE_EXPLAIN"
          [label]="explainLabel"
          [tooltip]="explainTooltip"
          [items]="explainItems"
          [disabled]="!commands.canExplain()"
          (action)="commands.explain(false)"
          (selected)="onExplainVariant($event)"
        />
        @if (commands.manualTransactions() || commands.transactionOpen()) {
          <app-ribbon-strip-column>
            <app-ribbon-strip-button-small
              [icon]="Icon.CHECK"
              label="Commit"
              [disabled]="!commands.transactionOpen()"
              (action)="commands.commit()"
            />
            <app-ribbon-strip-button-small
              [icon]="Icon.UNDO"
              label="Rollback"
              [disabled]="!commands.transactionOpen()"
              (action)="commands.rollback()"
            />
          </app-ribbon-strip-column>
        }
      </app-ribbon-strip-group>
      <!-- The front query's results: Export writes the result set showing (CSV, or the format chosen
           from its dropdown), and Copy the grid's selected rows, as tab-separated text (#1100).
           Clipboard actions live on buttons, never on ⌘C (docs/agents.md, rule 5). -->
      <app-ribbon-strip-group [title]="resultsText.group">
        <app-ribbon-strip-menu-button
          [icon]="Icon.EXPORT"
          [label]="resultsText.export"
          [tooltip]="resultsText.exportTooltip"
          [items]="exportItems"
          [disabled]="!commands.canExport()"
          (action)="commands.exportResult('csv')"
          (selected)="onExportVariant($event)"
        />
        <app-ribbon-strip-menu-button
          [icon]="Icon.COPY"
          [label]="resultsText.copy"
          [tooltip]="resultsText.copyTooltip"
          [items]="copyItems"
          [disabled]="!commands.canCopy()"
          (action)="commands.copyRows(false)"
          (selected)="onCopyVariant($event)"
        />
      </app-ribbon-strip-group>
      <!-- The agent's toggle, lit while its panel shows; the other panels, and Reset Layout, are in
           the app's View menu. -->
      <app-ribbon-strip-group title="Tools">
        @if (agentPanel(); as agent) {
          <app-ribbon-strip-button
            [icon]="agent.icon"
            [label]="agent.title"
            [toggle]="true"
            [pressed]="agent.open"
            (action)="commands.togglePanel(agent.id)"
          />
        }
      </app-ribbon-strip-group>
    </app-ribbon-overflow>
  `,
  hostDirectives: [RibbonHost],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DatabaseExplorerRibbon {
  protected readonly Icon: typeof Icon = Icon;
  protected readonly commands: DatabaseExplorerCommands = inject(DatabaseExplorerCommands);

  /**
   * Gets the Explain button's label.
   */
  protected readonly explainLabel: string = $localize`:A button or menu item showing a query's plan without running it:Explain`;

  /**
   * Gets the Explain button's tooltip.
   */
  protected readonly explainTooltip: string = $localize`:Tooltip on the ribbon's Explain button:Show how the database would run the query, without running it`;

  /**
   * Gets the Explain button's dropdown: Explain Analyze, which runs the query to show what actually
   * happened.
   */
  protected readonly explainItems: readonly RibbonMenuItem[] = [
    {
      id: VARIANT_EXPLAIN_ANALYZE,
      label: $localize`:A button or menu item running a query to show its plan with actual figures:Explain Analyze`,
      icon: Icon.DATABASE_EXPLAIN_ANALYZE,
    },
  ];

  /**
   * Gets the Results group's text.
   */
  protected readonly resultsText: ResultsText = {
    group: $localize`:Title of the ribbon group acting on a query's results:Results`,
    export: $localize`:A ribbon button exporting a query's result set to a file:Export`,
    exportTooltip: $localize`:Tooltip on the ribbon's Export button:Export every row of the result set to a CSV file, or choose another format`,
    copy: $localize`:A ribbon button copying the selected result rows:Copy`,
    copyTooltip: $localize`:Tooltip on the ribbon's Copy button:Copy the selected rows as tab-separated text`,
  };

  /**
   * Gets the Export button's dropdown: each format a result set is written to.
   */
  protected readonly exportItems: readonly RibbonMenuItem[] = [
    {
      id: 'export-csv',
      label: $localize`:A menu item exporting a result set to a CSV file:Export to CSV`,
      icon: Icon.EXPORT,
    },
    {
      id: 'export-xlsx',
      label: $localize`:A menu item exporting a result set to an Excel workbook:Export to XLSX`,
      icon: Icon.EXPORT,
    },
    {
      id: 'export-json',
      label: $localize`:A menu item exporting a result set to a JSON file:Export to JSON`,
      icon: Icon.EXPORT,
    },
    {
      id: 'export-md',
      label: $localize`:A menu item exporting a result set to a Markdown table:Export to Markdown`,
      icon: Icon.EXPORT,
    },
  ];

  /**
   * Gets the Copy button's dropdown: the copy with a header row.
   */
  protected readonly copyItems: readonly RibbonMenuItem[] = [
    {
      id: VARIANT_COPY_HEADERS,
      label: $localize`:A menu item copying the selected result rows with a row of the column names first:Copy with Headers`,
      icon: Icon.COPY,
    },
  ];

  /**
   * Gets the agent panel, the one tool panel the ribbon toggles.
   */
  protected readonly agentPanel: Signal<RibbonPanel | null> = computed(
    (): RibbonPanel | null =>
      this.commands.panels().find((panel: RibbonPanel): boolean => panel.id === 'agent') ?? null,
  );

  /**
   * Gets the Save menu button's extra actions.
   */
  protected readonly saveItems: Signal<readonly RibbonMenuItem[]> = computed(
    (): readonly RibbonMenuItem[] => [
      { id: VARIANT_SAVE_AS, label: 'Save As', icon: Icon.SAVE_AS },
      ...(this.commands.locked()
        ? [{ id: VARIANT_UNLOCK, label: 'Unlock Passwords', icon: Icon.DATABASE_UNLOCK }]
        : []),
      {
        id: VARIANT_SET_PASSPHRASE,
        label: this.commands.hasPassphrase() ? 'Change Passphrase' : 'Set Passphrase',
        icon: Icon.DATABASE_PASSPHRASE,
      },
      ...(this.commands.hasPassphrase()
        ? [
            {
              id: VARIANT_REMOVE_PASSPHRASE,
              label: 'Remove Passphrase',
              icon: Icon.DATABASE_REMOVE_PASSPHRASE,
            },
          ]
        : []),
    ],
  );

  /**
   * Contributes this tab's menu while the ribbon is mounted.
   */
  private readonly menu: void = contributeFeatureMenu(
    'database-explorer',
    (): readonly MenuContribution[] => [
      {
        id: 'file',
        label: 'File',
        items: [
          {
            id: 'database.save',
            label: 'Save',
            binding: 'database.save',
            run: (): void => this.commands.saveDocument(),
          },
          {
            id: 'database.saveAs',
            label: 'Save As',
            binding: 'database.saveAs',
            run: (): void => this.commands.saveDocumentAs(),
          },
          MENU_SEPARATOR,
          ...(this.commands.locked()
            ? [
                {
                  id: 'database.unlockPassphrase',
                  label: 'Unlock Passwords',
                  run: (): void => this.commands.unlockPassphrase(),
                },
              ]
            : []),
          {
            id: 'database.setPassphrase',
            label: this.commands.hasPassphrase() ? 'Change Passphrase' : 'Set Passphrase',
            run: (): void => this.commands.setPassphrase(),
          },
          ...(this.commands.hasPassphrase()
            ? [
                {
                  id: 'database.removePassphrase',
                  label: 'Remove Passphrase',
                  run: (): void => this.commands.removePassphrase(),
                },
              ]
            : []),
        ],
      },
      {
        id: 'database',
        label: 'Database',
        items: [
          {
            id: 'database.newConnection',
            label: 'New Connection',
            run: (): void => this.commands.newConnection(),
          },
          {
            id: 'database.toggleConnection',
            label: this.commands.connectionTarget()?.state === 'open' ? 'Disconnect' : 'Connect',
            enabled:
              this.commands.connectionTarget() !== null &&
              this.commands.connectionTarget()?.state !== 'connecting',
            run: (): void => this.commands.toggleConnection(),
          },
          {
            id: 'database.refreshConnection',
            label: 'Refresh Connection',
            enabled: this.commands.connectionTarget()?.state === 'open',
            run: (): void => this.commands.refreshConnection(),
          },
          {
            id: 'database.editConnection',
            label: 'Edit Connection',
            enabled: this.commands.connectionTarget() !== null,
            run: (): void => this.commands.editConnection(),
          },
          MENU_SEPARATOR,
          {
            id: 'database.newQuery',
            label: 'New Query',
            run: (): void => this.commands.newQuery(),
          },
          {
            id: 'database.execute',
            label: this.commands.executing() ? 'Cancel Query' : 'Execute Query',
            enabled: this.commands.canExecute(),
            run: (): void => this.commands.execute(),
          },
          {
            id: 'database.executeStatement',
            label: 'Execute Current Statement',
            enabled: this.commands.canExecute() && !this.commands.executing(),
            run: (): void => this.commands.executeStatement(),
          },
          {
            id: 'database.explain',
            label: $localize`:An application menu item showing a query's plan without running it:Explain Query`,
            enabled: this.commands.canExplain(),
            run: (): void => this.commands.explain(false),
          },
          {
            id: 'database.explainAnalyze',
            label: $localize`:An application menu item running a query to show its plan with actual figures:Explain Analyze Query`,
            enabled: this.commands.canExplain(),
            run: (): void => this.commands.explain(true),
          },
          ...(this.commands.manualTransactions() || this.commands.transactionOpen()
            ? [
                MENU_SEPARATOR,
                {
                  id: 'database.commit',
                  label: 'Commit Transaction',
                  enabled: this.commands.transactionOpen(),
                  run: (): void => this.commands.commit(),
                },
                {
                  id: 'database.rollback',
                  label: 'Roll Back Transaction',
                  enabled: this.commands.transactionOpen(),
                  run: (): void => this.commands.rollback(),
                },
              ]
            : []),
        ],
      },
      {
        id: 'view',
        label: 'View',
        items: [
          ...this.commands.panels().map((panel: RibbonPanel): MenuEntry => ({
            id: `database.panel.${panel.id}`,
            label: panel.title,
            kind: 'checkbox',
            checked: panel.open,
            run: (): void => this.commands.togglePanel(panel.id),
          })),
          MENU_SEPARATOR,
          {
            id: 'database.resetLayout',
            label: 'Reset Layout',
            run: (): void => this.commands.resetLayout(),
          },
        ],
      },
    ],
  );

  /**
   * Runs the action chosen from the Explain menu button's dropdown: Explain Analyze, or a plain
   * Explain for anything else.
   * @param id The chosen variant.
   */
  protected onExplainVariant(id: string): void {
    this.commands.explain(id === VARIANT_EXPLAIN_ANALYZE);
  }

  /**
   * Runs the export chosen from the Export menu button's dropdown: CSV for anything unknown.
   * @param id The chosen variant.
   */
  protected onExportVariant(id: string): void {
    this.commands.exportResult(EXPORT_VARIANTS[id] ?? 'csv');
  }

  /**
   * Runs the copy chosen from the Copy menu button's dropdown.
   * @param id The chosen variant.
   */
  protected onCopyVariant(id: string): void {
    this.commands.copyRows(id === VARIANT_COPY_HEADERS);
  }

  /**
   * Runs the action chosen from the Save menu button's dropdown.
   * @param id The chosen variant.
   */
  protected onSaveVariant(id: string): void {
    switch (id) {
      case VARIANT_SAVE_AS:
        this.commands.saveDocumentAs();
        return;
      case VARIANT_SET_PASSPHRASE:
        this.commands.setPassphrase();
        return;
      case VARIANT_UNLOCK:
        this.commands.unlockPassphrase();
        return;
      case VARIANT_REMOVE_PASSPHRASE:
        this.commands.removePassphrase();
        return;
    }
    this.commands.saveDocument();
  }
}
