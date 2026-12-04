import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { Settings } from '@shared/angular/services/settings/settings';
import type { ApiFolder, ApiRequest, HttpAuth } from '@shared/api/api-client-types';
import { ApiScopeEditor } from '../api-scope-editor/api-scope-editor';
import { ApiVariablePrompts } from '../api-variable-prompts/api-variable-prompts';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiScopeDialogs } from './api-scope-dialogs';

/**
 * The dialogs' handlers, which their template binds. The template is left out: the dialogs are
 * modals, which open windows of their own.
 */
interface DialogHandlers {
  folderAuth(): HttpAuth;
  inheritLabel(): string;
  inherited(): { readonly kind: string | null; readonly from: string | null };
  setAsOptions(): readonly DropdownOption[];
  setAsName: { set(value: string): void };
  setAsScope: { set(value: string): void };
  setAsValid(): boolean;
  confirmSetAs(): void;
  setFolderAuthKind(kind: string): void;
  updateFolderAuth(changes: Record<string, string>): void;
  addFolderRow(list: 'variables' | 'headers', row: object): void;
  editFolderList(list: 'variables' | 'headers', edit: object): void;
  removeFolderRow(list: 'variables' | 'headers', id: string): void;
  addGlobal(row: object): void;
  answer(question: string, answer: string): void;
  sendAnswers(): void;
}

describe('ApiScopeDialogs (#1667)', () => {
  let fixture: ComponentFixture<ApiScopeDialogs>;
  let dialogs: DialogHandlers;
  let workspace: ApiWorkspace;
  let editor: ApiScopeEditor;
  let collection: ApiFolder;
  let folder: ApiFolder;
  let request: ApiRequest;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    TestBed.overrideComponent(ApiScopeDialogs, { set: { template: '', imports: [] } });
    TestBed.configureTestingModule({
      providers: [ApiWorkspace, ApiScopeEditor, ApiVariablePrompts],
    });
    TestBed.inject(Settings).set('apiExplorer.sampleContent', false);
    workspace = TestBed.inject(ApiWorkspace);
    editor = TestBed.inject(ApiScopeEditor);
    collection = workspace.addCollection('Shop');
    folder = workspace.addFolder(collection.id, 'Orders')!;
    request = workspace.addRequest(folder.id, { url: 'https://shop.test/abc123' });
    fixture = TestBed.createComponent(ApiScopeDialogs);
    dialogs = fixture.componentInstance as unknown as DialogHandlers;
  });

  afterEach(() => {
    globalThis.localStorage?.clear();
  });

  it('folderAuth_ofACollection_isNotSet_untilOneIsChosen', () => {
    editor.editFolder(collection.id);

    expect(dialogs.inheritLabel()).toBe('Not Set');
    expect(dialogs.folderAuth()).toEqual({ kind: 'inherit' });

    dialogs.setFolderAuthKind('bearer');
    dialogs.updateFolderAuth({ token: '{{token}}' });

    expect(workspace.folders()[0].auth).toEqual({ kind: 'bearer', token: '{{token}}' });
  });

  it('folderAuth_ofAFolder_saysWhatItWouldInherit_andWhereFrom', () => {
    workspace.setFolderAuth(collection.id, { kind: 'basic', username: 'u', password: 'p' });
    editor.editFolder(folder.id);

    expect(dialogs.inheritLabel()).toBe('Inherit from Parent');
    expect(dialogs.inherited()).toEqual({ kind: 'Basic', from: 'Shop', token: false });
  });

  it('folderLists_areWrittenToTheFolder', () => {
    editor.editFolder(folder.id);

    dialogs.addFolderRow('variables', { id: 'v1', name: 'page', value: '1' });
    dialogs.addFolderRow('headers', { id: 'h1', name: 'X-Tenant', value: 'shop' });
    dialogs.editFolderList('variables', { id: 'v1', value: '2' });

    const saved: ApiFolder = workspace.folders().find((f: ApiFolder) => f.id === folder.id)!;
    expect(saved.variables).toEqual([{ id: 'v1', name: 'page', value: '2', enabled: true }]);
    expect(saved.headers).toEqual([{ id: 'h1', name: 'X-Tenant', value: 'shop', enabled: true }]);

    dialogs.removeFolderRow('headers', 'h1');

    expect(workspace.folders().find((f: ApiFolder) => f.id === folder.id)).not.toHaveProperty(
      'headers',
    );
  });

  it('globals_areWrittenToStudio', () => {
    dialogs.addGlobal({ id: 'g1', name: 'region', value: 'eu' });

    expect(workspace.globalVariables()).toEqual([
      { id: 'g1', name: 'region', value: 'eu', enabled: true },
    ]);
  });

  it('setAs_offersTheRequestItsFolderItsCollectionTheEnvironmentAndTheGlobals', () => {
    workspace.activateEnvironment(workspace.addEnvironment('Dev').id);
    editor.startSetAs({ value: 'abc123', requestId: request.id, replace: (): void => undefined });

    expect(dialogs.setAsOptions().map((option: DropdownOption): string => option.value)).toEqual([
      'request',
      'folder',
      'collection',
      'environment',
      'global',
    ]);
  });

  it.each(['request', 'folder', 'collection', 'environment', 'global'])(
    'setAs_in_%s_definesTheVariable_andPutsAReferenceWhereTheTextWas',
    (scope: string) => {
      workspace.activateEnvironment(workspace.addEnvironment('Dev').id);
      let replaced: string = '';
      editor.startSetAs({
        value: 'abc123',
        requestId: request.id,
        replace: (reference: string): void => {
          replaced = reference;
        },
      });
      dialogs.setAsName.set('order_id');
      dialogs.setAsScope.set(scope);

      dialogs.confirmSetAs();

      expect(replaced).toBe('{{order_id}}');
      expect(workspace.substitute('{{order_id}}', workspace.request(request.id))).toBe('abc123');
      expect(editor.setAs()).toBeNull();
    },
  );

  it('setAs_withANameThatCantBeOne_doesNothing', () => {
    let replaced: boolean = false;
    editor.startSetAs({
      value: 'x',
      requestId: request.id,
      replace: (): void => {
        replaced = true;
      },
    });
    dialogs.setAsName.set('two words');

    dialogs.confirmSetAs();

    expect(dialogs.setAsValid()).toBe(false);
    expect(replaced).toBe(false);
    expect(editor.setAs()).not.toBeNull();
  });

  it('sendAnswers_answersEveryQuestion_aBlankOneWithNothing', async () => {
    const prompts: ApiVariablePrompts = TestBed.inject(ApiVariablePrompts);
    const asked: Promise<ReadonlyMap<string, string> | null> = prompts.ask(['Code', 'Name']);
    fixture.detectChanges();

    dialogs.answer('Code', '42');
    dialogs.sendAnswers();

    expect(Object.fromEntries((await asked)!)).toEqual({ Code: '42', Name: '' });
    expect(prompts.questions()).toBeNull();
  });
});
