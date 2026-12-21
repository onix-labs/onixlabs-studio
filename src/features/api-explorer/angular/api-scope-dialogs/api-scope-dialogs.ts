import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { TabList, TabListTab } from '@shared/angular/components/forms/tab-list/tab-list';
import {
  TextField,
  TextFieldCompleter,
} from '@shared/angular/components/forms/text-field/text-field';
import { Modal } from '@shared/angular/components/modal/modal';
import { PasswordField } from '@shared/angular/components/forms/password-field/password-field';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import {
  PropertyGrid,
  PropertyGridEdit,
  PropertyGridRow,
} from '@shared/angular/components/property-grid/property-grid';
import { ApiFolder, ApiRequest, HttpAuth, HttpField } from '@shared/api/api-client-types';
import type { ApiVariableScope } from '@shared/api/api-variables';
import { ApiAuthEditor, ApiAuthSecretChange } from '../api-auth-editor/api-auth-editor';
import { ApiSecretField } from '../api-secret-field/api-secret-field';
import { withAuthSecret } from '@shared/api/api-secrets';
import { addField, editField, removeField } from '../api-field-edits/api-field-edits';
import { ApiScopeEditor, ApiSetAsVariable } from '../api-scope-editor/api-scope-editor';
import { ApiVariablePrompts } from '../api-variable-prompts/api-variable-prompts';
import { authKindText, variableCompleter } from '../api-variable-text/api-variable-text';
import {
  type ApiEffectiveAuth,
  blankAuth,
  inheritedAuth,
  pathLabel,
} from '../api-workspace/api-request-scopes';

import { type ApiTokenTarget, ApiWorkspace } from '../api-workspace/api-workspace';

/**
 * The sections of a collection's or folder's dialog.
 */
type FolderSection = 'variables' | 'headers' | 'auth';

/**
 * What a variable name may be: what a reference between braces accepts.
 */
const VARIABLE_NAME: RegExp = /^[\w.-]+$/;

/**
 * Represents the API Explorer's variable dialogs (#1667): a collection's or folder's variables,
 * headers and auth; the global variables; Set as Variable; and the questions a request's
 * `{{?Question}}` prompts ask when it is sent.
 *
 * Everything but the last two is edited in place, written to the workspace as it is typed, as a
 * request's fields are. A prompt's answers go to the one send that asked and nowhere else.
 */
@Component({
  selector: 'app-api-scope-dialogs',
  imports: [
    ApiAuthEditor,
    ApiSecretField,
    Button,
    ButtonRow,
    Dropdown,
    Modal,
    ModalContent,
    PasswordField,
    PropertyGrid,
    TabList,
    TextField,
  ],
  templateUrl: './api-scope-dialogs.html',
  styleUrl: './api-scope-dialogs.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiScopeDialogs {
  /**
   * Holds which dialog is open and what it is for.
   */
  protected readonly editor: ApiScopeEditor = inject(ApiScopeEditor);

  /**
   * Holds the questions a send is asking.
   */
  protected readonly prompts: ApiVariablePrompts = inject(ApiVariablePrompts);

  /**
   * Holds the workspace the dialogs write to, and whose global variables the template lists.
   */
  protected readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the section the folder dialog shows.
   */
  protected readonly section: WritableSignal<FolderSection> = signal<FolderSection>('variables');

  /**
   * Holds the answers typed into the prompt dialog, by question.
   */
  protected readonly answers: WritableSignal<ReadonlyMap<string, string>> = signal<
    ReadonlyMap<string, string>
  >(new Map<string, string>());

  /**
   * Holds the name typed into Set as Variable.
   */
  protected readonly setAsName: WritableSignal<string> = signal<string>('');

  /**
   * Holds the scope chosen in Set as Variable.
   */
  protected readonly setAsScope: WritableSignal<string> = signal<string>('request');

  /**
   * Gets the texts the dialogs show, marked here because a binding can't be.
   */
  protected readonly text: Readonly<Record<string, string>> = {
    folderLabel: $localize`:Accessible name of a collection's or folder's variables, headers and auth dialog:Variables, headers and auth`,
    variables: $localize`:Tab of a collection's or folder's dialog listing its variables:Variables`,
    headers: $localize`:Tab of a collection's or folder's dialog listing the headers it sends:Headers`,
    auth: $localize`:Tab of a collection's or folder's dialog for the auth it gives its requests:Auth`,
    variable: $localize`:Column heading in a list of API variables:Variable`,
    value: $localize`:Column heading of a variable's or header's value:Value`,
    header: $localize`:Column heading in a list of headers:Header`,
    done: $localize`:Button that closes a dialog whose changes are already saved:Done`,
    globalsLabel: $localize`:Accessible name of the global variables dialog:Global variables`,
    notSet: $localize`:Auth choice for a collection that sets no auth of its own:Not Set`,
    inherit: $localize`:Auth choice that takes the auth of the folder or collection above:Inherit from Parent`,
    setAsLabel: $localize`:Accessible name of the Set as Variable dialog:Set as variable`,
    name: $localize`:Label of the field naming a new variable:Variable Name`,
    scope: $localize`:Label of the picker saying where a new variable is kept:Keep It In`,
    set: $localize`:Button that makes the chosen text a variable:Set`,
    cancel: $localize`:Button that closes a dialog without doing anything:Cancel`,
    promptLabel: $localize`:Accessible name of the dialog asking for a request's prompt variables:Values for this request`,
    send: $localize`:Button that sends a request once its questions are answered:Send`,
  };

  /**
   * Gets the folder dialog's sections.
   */
  protected readonly sectionTabs: readonly TabListTab[] = [
    { value: 'variables', label: this.text['variables'] },
    { value: 'headers', label: this.text['headers'] },
    { value: 'auth', label: this.text['auth'] },
  ];

  /**
   * Gets the collection or folder being edited, or null.
   */
  protected readonly folder: Signal<ApiFolder | null> = computed((): ApiFolder | null => {
    const id: string | null = this.editor.folder();
    return this.workspace.folders().find((folder: ApiFolder): boolean => folder.id === id) ?? null;
  });

  /**
   * Gets the collection or folder's name, by its path from its collection.
   */
  protected readonly folderName: Signal<string> = computed((): string => {
    const folder: ApiFolder | null = this.folder();
    return folder === null ? '' : pathLabel(this.workspace.folderPath(folder.id));
  });

  /**
   * Gets the auth the folder gives its requests, as the editor shows it.
   */
  protected readonly folderAuth: Signal<HttpAuth> = computed(
    (): HttpAuth => this.folder()?.auth ?? { kind: 'inherit' },
  );

  /**
   * Gets what the auth picker calls passing the question up: a collection has nothing above it, so
   * for one it is simply not set.
   */
  protected readonly inheritLabel: Signal<string> = computed((): string =>
    this.folder()?.parentId === null ? this.text['notSet'] : this.text['inherit'],
  );

  /**
   * Gets what the folder would inherit, from the folders above it: the scheme's name and where it
   * comes from, or nulls when nothing above sets one, and whether it is OAuth 2.0, whose token row
   * an inheriting folder then shows too.
   */
  protected readonly inherited: Signal<{
    readonly kind: string | null;
    readonly from: string | null;
    readonly token: boolean;
  }> = computed(
    (): { readonly kind: string | null; readonly from: string | null; readonly token: boolean } => {
      const folder: ApiFolder | null = this.folder();
      if (folder?.parentId == null) {
        return { kind: null, from: null, token: false };
      }
      const found: ApiEffectiveAuth = inheritedAuth(this.workspace.folderPath(folder.parentId));
      return found.from === null
        ? { kind: null, from: null, token: false }
        : {
            kind: authKindText(found.auth),
            from: pathLabel(this.workspace.folderPath(found.from.id)),
            token: found.auth.kind === 'oauth2',
          };
    },
  );

  /**
   * Gets the folder whose OAuth 2.0 token the auth tab's token row is for, or null with no folder.
   */
  protected readonly folderTokenTarget: Signal<ApiTokenTarget | null> = computed(
    (): ApiTokenTarget | null => {
      const folder: ApiFolder | null = this.folder();
      return folder === null ? null : { folderId: folder.id };
    },
  );

  /**
   * Gets what offers variable names in the dialogs' value fields.
   */
  protected readonly completer: TextFieldCompleter = variableCompleter(() =>
    this.workspace.variableNames(),
  );

  /**
   * Gets the scopes Set as Variable offers for the request it was started in: the request itself, the
   * folder it is in, its collection, the active environment, and the globals.
   */
  protected readonly setAsOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => {
      const setAs: ApiSetAsVariable | null = this.editor.setAs();
      const request: ApiRequest | undefined =
        setAs === null ? undefined : this.workspace.request(setAs.requestId);
      if (request === undefined) {
        return [];
      }
      const path: readonly ApiFolder[] = this.workspace.folderPath(request.parentId);
      const environment: string | undefined = this.workspace.activeEnvironment()?.name;
      return [
        {
          value: 'request',
          label: $localize`:Set as Variable choice, the request's own variables:This Request`,
        },
        ...(path.length > 1
          ? [
              {
                value: 'folder',
                label: $localize`:Set as Variable choice, naming the folder:Folder ${pathLabel(path)}:folder:`,
              },
            ]
          : []),
        ...(path.length > 0
          ? [
              {
                value: 'collection',
                label: $localize`:Set as Variable choice, naming the collection:Collection ${path[0].name}:collection:`,
              },
            ]
          : []),
        ...(environment === undefined
          ? []
          : [
              {
                value: 'environment',
                label: $localize`:Set as Variable choice, naming the active environment:Environment ${environment}:environment:`,
              },
            ]),
        {
          value: 'global',
          label: $localize`:Set as Variable choice, the global variables:Globals`,
        },
      ];
    },
  );

  /**
   * Gets whether the name typed into Set as Variable can be one.
   */
  protected readonly setAsValid: Signal<boolean> = computed((): boolean =>
    VARIABLE_NAME.test(this.setAsName().trim()),
  );

  /**
   * Initializes a new instance of the {@link ApiScopeDialogs} class, starting each dialog blank when it
   * opens.
   */
  public constructor() {
    effect((): void => {
      if (this.prompts.questions() !== null) {
        this.answers.set(new Map<string, string>());
      }
    });
    effect((): void => {
      if (this.editor.setAs() !== null) {
        this.setAsName.set('');
        this.setAsScope.set('request');
      }
    });
    effect((): void => {
      if (this.editor.folder() !== null) {
        this.section.set('variables');
      }
    });
  }

  /**
   * Applies an edit to one of the folder's lists.
   * @param list Which list.
   * @param edit The edit the grid reported.
   */
  protected editFolderList(list: 'variables' | 'headers', edit: PropertyGridEdit): void {
    this.writeFolderList(list, (fields: readonly HttpField[]): readonly HttpField[] =>
      editField(fields, edit),
    );
  }

  /**
   * Adds a row to one of the folder's lists.
   * @param list Which list.
   * @param row The row.
   */
  protected addFolderRow(list: 'variables' | 'headers', row: PropertyGridRow): void {
    this.writeFolderList(list, (fields: readonly HttpField[]): readonly HttpField[] =>
      addField(fields, row),
    );
  }

  /**
   * Removes a row from one of the folder's lists.
   * @param list Which list.
   * @param id The row.
   */
  protected removeFolderRow(list: 'variables' | 'headers', id: string): void {
    this.writeFolderList(list, (fields: readonly HttpField[]): readonly HttpField[] =>
      removeField(fields, id),
    );
  }

  /**
   * Switches the folder's auth to another scheme, blank.
   * @param kind The scheme.
   */
  protected setFolderAuthKind(kind: string): void {
    const folder: ApiFolder | null = this.folder();
    if (folder !== null) {
      this.workspace.setFolderAuth(folder.id, blankAuth(kind));
    }
  }

  /**
   * Changes fields of the folder's auth.
   * @param changes The fields.
   */
  protected updateFolderAuth(changes: Record<string, string | boolean>): void {
    const folder: ApiFolder | null = this.folder();
    if (folder !== null) {
      this.workspace.setFolderAuth(folder.id, { ...this.folderAuth(), ...changes });
    }
  }

  /**
   * Names the keychain entry of one of the folder's secret auth fields.
   * @param field The field.
   * @returns Returns the key.
   */
  protected readonly folderAuthSecretKey: (field: string) => string = (field: string): string =>
    this.workspace.authSecretKey(this.folder()?.id ?? '', field);

  /**
   * Marks a field of the folder's auth secret, or plain again.
   * @param change The field and whether it is a secret.
   */
  protected setFolderAuthSecret(change: ApiAuthSecretChange): void {
    const folder: ApiFolder | null = this.folder();
    if (folder !== null) {
      this.workspace.setFolderAuth(
        folder.id,
        withAuthSecret(this.folderAuth(), change.field, change.secret),
      );
    }
  }

  /**
   * Applies an edit to the global variables.
   * @param edit The edit the grid reported.
   */
  protected editGlobal(edit: PropertyGridEdit): void {
    this.workspace.setGlobalVariables(editField(this.workspace.globalVariables(), edit));
  }

  /**
   * Adds a global variable.
   * @param row The row.
   */
  protected addGlobal(row: PropertyGridRow): void {
    this.workspace.setGlobalVariables(addField(this.workspace.globalVariables(), row));
  }

  /**
   * Removes a global variable.
   * @param id The row.
   */
  protected removeGlobal(id: string): void {
    this.workspace.setGlobalVariables(removeField(this.workspace.globalVariables(), id));
  }

  /**
   * Records an answer typed into the prompt dialog.
   * @param question The question.
   * @param answer The answer.
   */
  protected answer(question: string, answer: string): void {
    this.answers.set(new Map<string, string>([...this.answers(), [question, answer]]));
  }

  /**
   * Sends with the answers given; a question left blank is answered with nothing.
   */
  protected sendAnswers(): void {
    const questions: readonly string[] = this.prompts.questions() ?? [];
    this.prompts.reply(
      new Map<string, string>(
        questions.map((question: string): [string, string] => [
          question,
          this.answers().get(question) ?? '',
        ]),
      ),
    );
  }

  /**
   * Makes the chosen text a variable in the chosen scope, and puts a reference to it where the text
   * was.
   */
  protected confirmSetAs(): void {
    const setAs: ApiSetAsVariable | null = this.editor.setAs();
    const name: string = this.setAsName().trim();
    if (setAs === null || !this.setAsValid()) {
      return;
    }
    const scope: ApiVariableScope = this.setAsScope() as ApiVariableScope;
    if (
      this.workspace.defineVariable(scope, this.setAsTarget(setAs, scope), {
        name,
        value: setAs.value,
      })
    ) {
      setAs.replace(`{{${name}}}`);
    }
    this.editor.endSetAs();
  }

  /**
   * Works out what holds the scope Set as Variable writes to.
   * @param setAs The Set as Variable in progress.
   * @param scope The scope chosen.
   * @returns Returns the request, folder, collection or environment's identifier, or null for a scope
   * held by nothing in the document.
   */
  private setAsTarget(setAs: ApiSetAsVariable, scope: ApiVariableScope): string | null {
    const request: ApiRequest | undefined = this.workspace.request(setAs.requestId);
    const path: readonly ApiFolder[] =
      request === undefined ? [] : this.workspace.folderPath(request.parentId);
    switch (scope) {
      case 'request':
        return setAs.requestId;
      case 'folder':
        return path[path.length - 1]?.id ?? null;
      case 'collection':
        return path[0]?.id ?? null;
      case 'environment':
        return this.workspace.activeEnvironmentId();
      default:
        return null;
    }
  }

  /**
   * Applies a change to one of the folder's lists and writes it back.
   * @param list Which list.
   * @param transform The change.
   */
  private writeFolderList(
    list: 'variables' | 'headers',
    transform: (fields: readonly HttpField[]) => readonly HttpField[],
  ): void {
    const folder: ApiFolder | null = this.folder();
    if (folder === null) {
      return;
    }
    if (list === 'variables') {
      this.workspace.setFolderVariables(folder.id, transform(folder.variables ?? []));
    } else {
      this.workspace.setFolderHeaders(folder.id, transform(folder.headers ?? []));
    }
  }
}
