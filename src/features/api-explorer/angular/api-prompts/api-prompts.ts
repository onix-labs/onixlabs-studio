import { computed, inject, Service, Signal, signal, WritableSignal } from '@angular/core';
import { DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { ApiEnvironment, ApiFolder, HttpField } from '@shared/api/api-client-types';
import { Log } from '@shared/angular/services/log/log';
import { ApiWorkspace, newField } from '../api-workspace/api-workspace';

/**
 * The variable an environment's root address is stored as. Requests are written against it, so a new
 * environment with an address is usable by every request that already exists.
 */
const BASE_URL_VARIABLE: string = 'base_url';

/**
 * Owns the dialogs that name a new collection, folder or environment: whether each is open, what has
 * been typed into it, and what confirming it adds to the workspace.
 *
 * It exists because two surfaces raise the same dialogs — the explorer panel's menus and the ribbon's
 * New group — and "New Collection" must mean one thing wherever it is pressed. The
 * state lives here rather than in the panel for a second reason: the panel is a dock panel and can be
 * closed, while the ribbon is always there, so a dialog owned by the panel would be a ribbon command
 * that silently did nothing.
 *
 * Provided by the API Explorer view, which renders the dialogs; it lives as long as the tab.
 */
@Service()
export class ApiPrompts {
  /**
   * Holds the workspace a confirmed dialog adds to.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds whether the new-collection dialog is open.
   */
  private readonly collectionOpenSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds whether the new-environment dialog is open.
   */
  private readonly environmentOpenSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets whether the new-collection dialog is open.
   */
  public readonly collectionOpen: Signal<boolean> = this.collectionOpenSignal.asReadonly();

  /**
   * Gets whether the new-environment dialog is open.
   */
  public readonly environmentOpen: Signal<boolean> = this.environmentOpenSignal.asReadonly();

  /**
   * Holds the collection or folder the new-folder dialog adds to, or null while it is closed.
   */
  private readonly folderParentSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets whether the new-folder dialog is open.
   */
  public readonly folderOpen: Signal<boolean> = computed(
    (): boolean => this.folderParentSignal() !== null,
  );

  /**
   * Gets the collection or folder the new-folder dialog adds to, or null while it is closed.
   */
  public readonly folderParent: Signal<string | null> = this.folderParentSignal.asReadonly();

  /**
   * Holds the name typed into the new-folder dialog.
   */
  public readonly folderName: WritableSignal<string> = signal<string>('');

  /**
   * Gets the places a new folder can go, each named by its path from its collection
   * (`My API / Users`), so two folders of the same name in different places can be told apart.
   */
  public readonly folderParentOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] =>
      this.workspace
        .folders()
        .map((folder: ApiFolder): DropdownOption => ({
          value: folder.id,
          label: this.workspace
            .folderPath(folder.id)
            .map((step: ApiFolder): string => step.name)
            .join(' / '),
        }))
        .filter((option: DropdownOption): boolean => option.label !== '')
        .sort((a: DropdownOption, b: DropdownOption): number => a.label.localeCompare(b.label)),
  );

  /**
   * Holds the name typed into the new-collection dialog.
   */
  public readonly collectionName: WritableSignal<string> = signal<string>('');

  /**
   * Holds the name typed into the new-environment dialog.
   */
  public readonly environmentName: WritableSignal<string> = signal<string>('');

  /**
   * Holds the root address typed into the new-environment dialog, stored as the environment's
   * `base_url` variable.
   */
  public readonly environmentRootUrl: WritableSignal<string> = signal<string>('');

  /**
   * Opens the dialog that names a new collection, on a blank field.
   */
  public promptCollection(): void {
    this.collectionName.set('');
    this.collectionOpenSignal.set(true);
  }

  /**
   * Closes the new-collection dialog without adding anything.
   */
  public cancelCollection(): void {
    this.collectionOpenSignal.set(false);
  }

  /**
   * Adds the named collection and closes the dialog. An empty name is ignored, so the dialog's Add
   * button and the Enter key agree.
   * @returns Returns the new collection, or null when the name was empty.
   */
  public confirmCollection(): ApiFolder | null {
    const name: string = this.collectionName().trim();
    if (name === '') {
      return null;
    }
    this.collectionOpenSignal.set(false);
    this.log.info('api-explorer.prompts', 'Added collection', { name });
    return this.workspace.addCollection(name);
  }

  /**
   * Opens the dialog that names a new folder, on a blank field.
   * @param parentId The collection or folder it goes in, which the dialog lets the user change.
   */
  public promptFolder(parentId: string): void {
    this.folderName.set('');
    this.folderParentSignal.set(parentId);
  }

  /**
   * Moves the new-folder dialog's folder to another collection or folder.
   * @param parentId The collection or folder it goes in.
   */
  public setFolderParent(parentId: string): void {
    if (this.folderParentSignal() !== null) {
      this.folderParentSignal.set(parentId);
    }
  }

  /**
   * Closes the new-folder dialog without adding anything.
   */
  public cancelFolder(): void {
    this.folderParentSignal.set(null);
  }

  /**
   * Adds the named folder where the dialog says and closes the dialog. An empty name is ignored, so
   * the dialog's Add button and the Enter key agree.
   * @returns Returns the new folder, or null when the name was empty or the dialog closed.
   */
  public confirmFolder(): ApiFolder | null {
    const name: string = this.folderName().trim();
    const parentId: string | null = this.folderParentSignal();
    if (name === '' || parentId === null) {
      return null;
    }
    this.folderParentSignal.set(null);
    this.log.info('api-explorer.prompts', 'Added folder', { name });
    return this.workspace.addFolder(parentId, name);
  }

  /**
   * Opens the dialog that names a new environment and gives it a root address, on blank fields.
   */
  public promptEnvironment(): void {
    this.environmentName.set('');
    this.environmentRootUrl.set('');
    this.environmentOpenSignal.set(true);
  }

  /**
   * Closes the new-environment dialog without adding anything.
   */
  public cancelEnvironment(): void {
    this.environmentOpenSignal.set(false);
  }

  /**
   * Adds the named environment, seeding it with the root address as its `base_url` variable — the
   * variable seeded requests are written against, so a new environment is usable straight away.
   * @returns Returns the new environment, or null when the name was empty.
   */
  public confirmEnvironment(): ApiEnvironment | null {
    const name: string = this.environmentName().trim();
    if (name === '') {
      return null;
    }
    const rootUrl: string = this.environmentRootUrl().trim();
    const variables: readonly HttpField[] =
      rootUrl === '' ? [] : [newField(BASE_URL_VARIABLE, rootUrl)];
    this.environmentOpenSignal.set(false);
    this.log.info('api-explorer.prompts', 'Added environment', { name, rooted: rootUrl !== '' });
    return this.workspace.addEnvironment(name, variables);
  }
}
