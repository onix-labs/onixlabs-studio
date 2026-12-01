import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Table, TableColumn, TableRow, TableRowDef } from '@shared/angular/components/table/table';
import { TooltipTrigger } from '@shared/angular/components/tooltip/tooltip-trigger';
import { Icon } from '@shared/angular/icons/icon';
import { filterLicences } from '@shared/angular/services/licences/filter-licences';
import type { LicenceEntry } from '@shared/angular/services/licences/licence-entry';
import { Licences } from '@shared/angular/services/licences/licences';
import { Shell } from '@shared/angular/services/shell/shell';

/**
 * Identifies an entry as a table row: its name and version, which the build lists once each.
 * @param entry The entry.
 * @returns Returns the row's identifier.
 */
function rowId(entry: LicenceEntry): string {
  return `${entry.name}@${entry.version ?? ''}`;
}

/**
 * The About dialog's Third-Party Software section (#1614): everything Studio ships that someone else
 * wrote, as the build listed it, in a table that a search narrows, with the full licence text of the
 * row chosen beneath it.
 *
 * The list runs to several hundred rows, so the table renders only those in view. Names, versions,
 * licences and texts are the authors' own, and are not translated.
 */
@Component({
  selector: 'app-about-third-party',
  imports: [AppIcon, Table, TableRowDef, TextField, TooltipTrigger],
  templateUrl: './about-third-party.html',
  styleUrl: './about-third-party.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AboutThirdParty {
  /**
   * Holds the third-party list.
   */
  protected readonly licences: Licences = inject(Licences);

  /**
   * Holds the shell client, which opens a row's links.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets or sets the search.
   */
  protected readonly query: WritableSignal<string> = signal<string>('');

  /**
   * Holds the identifier of the row chosen, or null when none is.
   */
  private readonly selectedId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the table's columns.
   */
  protected readonly columns: readonly TableColumn[] = [
    { id: 'name', header: $localize`:The About dialog's third-party table column:Dependency` },
    {
      id: 'version',
      header: $localize`:The About dialog's third-party table column:Version`,
      width: '7rem',
    },
    {
      id: 'licence',
      header: $localize`:The About dialog's third-party table column:Licence`,
      width: '9rem',
    },
    {
      id: 'links',
      header: $localize`:The About dialog's third-party table column:Links`,
      width: '4.5rem',
      align: 'end',
    },
  ];

  /**
   * Gets what the table says when the search matches nothing.
   */
  protected readonly emptyText: string = $localize`:Shown when a search of the About dialog's third-party software matches nothing:Nothing matches this search.`;

  /**
   * Gets the search field's placeholder and accessible name.
   */
  protected readonly searchPlaceholder: string = $localize`:The placeholder of the About dialog's third-party software search:Filter by name, version or licence…`;

  /**
   * Gets the tooltip of a row's link to its source.
   */
  protected readonly sourceLabel: string = $localize`:The About dialog's link to a dependency's source code:Source`;

  /**
   * Gets the tooltip of a row's link to its home page.
   */
  protected readonly homepageLabel: string = $localize`:The About dialog's link to a dependency's home page:Home page`;

  /**
   * Gets the entries the search matches.
   */
  protected readonly shown: Signal<readonly LicenceEntry[]> = computed(
    (): readonly LicenceEntry[] => filterLicences(this.licences.entries(), this.query()),
  );

  /**
   * Gets the table's rows.
   */
  protected readonly rows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] =>
    this.shown().map((entry: LicenceEntry): TableRow => ({ id: rowId(entry), data: entry })),
  );

  /**
   * Gets the row chosen, as a set, as the table takes its selection.
   */
  protected readonly selectedIds: Signal<ReadonlySet<string>> = computed(
    (): ReadonlySet<string> => {
      const id: string | null = this.selectedId();
      return new Set<string>(id === null ? [] : [id]);
    },
  );

  /**
   * Gets the entry chosen, or undefined when none is. It stays chosen when a search hides its row.
   */
  protected readonly selected: Signal<LicenceEntry | undefined> = computed(
    (): LicenceEntry | undefined =>
      this.licences
        .entries()
        .find((entry: LicenceEntry): boolean => rowId(entry) === this.selectedId()),
  );

  /**
   * Gets the chosen entry's texts as one, each separated from the next by a blank line.
   */
  protected readonly selectedText: Signal<string> = computed(
    (): string => this.selected()?.texts.join('\n\n') ?? '',
  );

  /**
   * Reads a row's entry.
   * @param row The row.
   * @returns Returns the entry.
   */
  protected entryOf(row: TableRow): LicenceEntry {
    return row.data as LicenceEntry;
  }

  /**
   * Chooses a row, to show its licence text.
   * @param row The row.
   */
  protected choose(row: TableRow): void {
    this.selectedId.set(row.id);
  }

  /**
   * Opens one of a row's links in the browser. The URLs come from the packages' own metadata, so they
   * are opened as content rather than as one of Studio's own links.
   * @param url The link.
   */
  protected open(url: string): void {
    void this.shell.openExternal(url, 'content');
  }
}
