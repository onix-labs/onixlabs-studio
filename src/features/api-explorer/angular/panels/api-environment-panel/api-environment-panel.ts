import { Settings } from '@shared/angular/services/settings/settings';
import { CdkMenuTrigger } from '@angular/cdk/menu';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  Signal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { Menu, MenuItem } from '@shared/angular/components/menu/menu';
import { PanelToolbar } from '@shared/angular/components/panel-toolbar/panel-toolbar';
import {
  PropertyGrid,
  PropertyGridEdit,
  PropertyGridRow,
} from '@shared/angular/components/property-grid/property-grid';
import { Icon } from '@shared/angular/icons/icon';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { ApiEnvironment, HttpField } from '@shared/api/api-client-types';
import { canBuildOn } from '@shared/api/api-variables';
import { ApiEnvironmentEditor } from '../../api-environment-editor/api-environment-editor';
import { ApiPrompts } from '../../api-prompts/api-prompts';
import { ApiScopeEditor } from '../../api-scope-editor/api-scope-editor';
import { ApiWorkspace } from '../../api-workspace/api-workspace';

/**
 * Identifies Duplicate on the strip's menu.
 */
const DUPLICATE: string = 'environment.duplicate';

/**
 * Identifies Delete on the strip's menu.
 */
const DELETE: string = 'environment.delete';

/**
 * Identifies Global Variables on the strip's menu.
 */
const GLOBALS: string = 'environment.globals';

/**
 * The variable editor for an environment — the values every `{{token}}` in a request resolves against
 * while that environment is active. Its tool strip (#882) picks the environment to edit, says whether
 * it is the active one and makes it so, adds one, and copies or deletes the one being edited.
 *
 * Picking an environment to edit does not activate it (#1664): filling in Production's token should
 * not mean sending at Production until you switch back. Until the user picks one, the panel edits the
 * active environment. Activating is the strip's Active button or the explorer tree, which set the same
 * thing — the workspace's active environment — so the places that make that choice always agree.
 *
 * The variables are edited in the shared property grid, the same one the request's parameters, headers
 * and form fields use: they are the same shape of thing, and a variable should not feel different to
 * edit than the header it ends up in.
 */
@Component({
  selector: 'app-api-environment-panel',
  imports: [Button, CdkMenuTrigger, Dropdown, Menu, PanelToolbar, PropertyGrid, SettingRow],
  templateUrl: './api-environment-panel.html',
  styleUrl: './api-environment-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiEnvironmentPanel {
  /**
   * Gets the dock panel this component is projected into.
   */
  public readonly panel: InputSignal<DockPanel> = input.required<DockPanel>();

  /**
   * Holds the API workspace the environment is read from and written to.
   */
  protected readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds which environment is being edited, which outlives this panel.
   */
  protected readonly editor: ApiEnvironmentEditor = inject(ApiEnvironmentEditor);

  /**
   * Holds the settings, which say whether a delete asks first.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the prompts, whose New Environment dialog the strip opens.
   */
  protected readonly prompts: ApiPrompts = inject(ApiPrompts);

  /**
   * Holds the file system, whose confirmation guards Delete.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the variable dialogs, whose global variables the strip's menu opens.
   */
  private readonly scopes: ApiScopeEditor = inject(ApiScopeEditor);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the variable syntax shown in the hint. A literal in the component rather than in the
   * template, because the template would read it as an interpolation of its own.
   */
  protected readonly variableSyntax: string = '{{name}}';

  /**
   * Gets the texts of the strip, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'picker'
      | 'placeholder'
      | 'active'
      | 'activeOn'
      | 'activeOff'
      | 'base'
      | 'baseDescription'
      | 'noBase'
      | 'globals',
      string
    >
  > = {
    base: $localize`:Label of the picker choosing the environment another builds on:Builds On`,
    baseDescription: $localize`:Description of the Builds On picker:A variable this environment doesn't define is taken from this one.`,
    noBase: $localize`:Builds On choice for an environment that builds on no other:Nothing`,
    globals: $localize`:Menu command that opens the global API variables:Global Variables…`,
    picker: $localize`:Accessible name of the list that picks which environment's variables are edited:Environment to edit`,
    placeholder: $localize`:Shown in the environment picker before an environment is chosen to edit:Choose an environment`,
    active: $localize`:Button that makes the environment being edited the one requests are sent with:Active`,
    activeOn: $localize`:Tooltip of the Active button while the edited environment is the active one:Requests are sent with this environment. Click to send without one.`,
    activeOff: $localize`:Tooltip of the Active button while the edited environment is not the active one:Send requests with this environment`,
  };

  /**
   * Gets the picker's choices: every environment by name, the active one marked.
   */
  protected readonly environmentOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => {
      const activeId: string | null = this.workspace.activeEnvironmentId();
      return this.workspace.environments().map((environment: ApiEnvironment): DropdownOption => ({
        value: environment.id,
        label:
          environment.id === activeId
            ? $localize`:An environment's name in the picker, marked as the one requests are sent with:${environment.name}:name: (active)`
            : environment.name,
      }));
    },
  );

  /**
   * Gets the environments the one being edited can build on: any but itself and those that already
   * build on it, which would make a loop.
   */
  protected readonly baseOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => {
      const editing: ApiEnvironment | null = this.editor.editing();
      const environments: readonly ApiEnvironment[] = this.workspace.environments();
      return [
        { value: '', label: this.text.noBase },
        ...environments
          .filter(
            (environment: ApiEnvironment): boolean =>
              editing !== null &&
              environment.id !== editing.id &&
              canBuildOn(environments, editing.id, environment.id),
          )
          .map((environment: ApiEnvironment): DropdownOption => ({
            value: environment.id,
            label: environment.name,
          })),
      ];
    },
  );

  /**
   * Gets whether the environment being edited is the active one.
   */
  protected readonly editingActive: Signal<boolean> = computed((): boolean => {
    const editing: ApiEnvironment | null = this.editor.editing();
    return editing !== null && editing.id === this.workspace.activeEnvironmentId();
  });

  /**
   * Gets the strip's menu, whose commands act on the environment being edited and so are disabled
   * while there is none.
   */
  protected readonly menuItems: Signal<readonly MenuItem[]> = computed((): readonly MenuItem[] => {
    const none: boolean = this.editor.editing() === null;
    return [
      { id: DUPLICATE, label: 'Duplicate', icon: Icon.COPY, disabled: none },
      { id: GLOBALS, label: this.text.globals, icon: Icon.API_VARIABLE },
      { id: 'environment.sep', label: '', separator: true },
      { id: DELETE, label: 'Delete', icon: Icon.TRASH, disabled: none },
    ];
  });

  /**
   * Picks the environment to edit, leaving the active one as it is.
   * @param id The chosen environment's identifier.
   */
  protected choose(id: string): void {
    this.editor.choose(id);
  }

  /**
   * Makes the environment being edited the active one, or — when it already is — sends without one.
   */
  protected toggleActive(): void {
    const editing: ApiEnvironment | null = this.editor.editing();
    if (editing === null) {
      return;
    }
    const active: boolean = this.editingActive();
    // Keep editing it once it is no longer active, rather than following the active one away to none.
    this.editor.choose(editing.id);
    this.workspace.activateEnvironment(active ? null : editing.id);
  }

  /**
   * Runs a command chosen from the strip's menu, on the environment being edited. A copy is edited
   * next but not activated: it is made in order to change it, and sending with it before then would
   * quietly send somewhere the user hasn't set up yet.
   * @param id The chosen item's identifier.
   */
  protected async onMenu(id: string): Promise<void> {
    if (id === GLOBALS) {
      this.scopes.editGlobals();
      return;
    }
    const environment: ApiEnvironment | null = this.editor.editing();
    if (environment === null) {
      return;
    }
    if (id === DUPLICATE) {
      const copy: ApiEnvironment | null = this.workspace.duplicateEnvironment(environment.id);
      if (copy !== null) {
        this.editor.choose(copy.id);
      }
      return;
    }
    if (id === DELETE) {
      const confirmed: boolean =
        !this.settings.get('apiExplorer.confirmDelete') ||
        (await this.fileSystem.confirmDestructive({
          title: 'Delete Environment',
          message: `Delete "${environment.name}"?`,
          detail: 'This cannot be undone.',
          confirmLabel: 'Delete',
        }));
      if (confirmed) {
        this.workspace.removeEnvironment(environment.id);
      }
    }
  }

  /**
   * Makes the environment being edited build on another, or on none.
   * @param baseId The chosen environment's identifier, or an empty string for none.
   */
  protected chooseBase(baseId: string): void {
    const environment: ApiEnvironment | null = this.editor.editing();
    if (environment !== null) {
      this.workspace.setEnvironmentBase(environment.id, baseId === '' ? null : baseId);
    }
  }

  /**
   * Applies an edit to one variable, dropping a row the user has blanked out entirely.

   * @param edit The edit reported by the grid.
   */
  protected updateVariable(edit: PropertyGridEdit): void {
    this.writeVariables((variables: readonly HttpField[]): readonly HttpField[] =>
      variables
        .map((variable: HttpField): HttpField =>
          variable.id === edit.id
            ? {
                ...variable,
                ...(edit.name !== undefined ? { name: edit.name } : {}),
                ...(edit.value !== undefined ? { value: edit.value } : {}),
                ...(edit.enabled !== undefined ? { enabled: edit.enabled } : {}),
              }
            : variable,
        )
        .filter((variable: HttpField): boolean => variable.name !== '' || variable.value !== ''),
    );
  }

  /**
   * Stores a variable the user has started typing into the grid's blank row.
   * @param row The new row, under the identity the grid handed over.
   */
  protected addVariable(row: PropertyGridRow): void {
    this.writeVariables((variables: readonly HttpField[]): readonly HttpField[] => [
      ...variables,
      { id: row.id, name: row.name, value: row.value, enabled: row.enabled !== false },
    ]);
  }

  /**
   * Removes a variable.
   * @param id The row identifier.
   */
  protected removeVariable(id: string): void {
    this.writeVariables((variables: readonly HttpField[]): readonly HttpField[] =>
      variables.filter((variable: HttpField): boolean => variable.id !== id),
    );
  }

  /**
   * Applies a transformation to the edited environment's variables and writes them back.
   * @param transform The transformation to apply.
   */
  private writeVariables(
    transform: (variables: readonly HttpField[]) => readonly HttpField[],
  ): void {
    const environment: ApiEnvironment | null = this.editor.editing();
    if (environment !== null) {
      this.workspace.setVariables(environment.id, transform(environment.variables));
    }
  }
}
