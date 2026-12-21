import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiUploadFile, HttpFilePart } from '@shared/api/api-client-bytes';
import type { HttpBody } from '@shared/api/api-client-types';
import { ApiHttp } from '../../api-http/api-http';
import { ApiBodyFiles } from './api-body-files';

/**
 * The editor's members the specs reach, which its template binds.
 */
interface EditorMembers {
  parts(): readonly HttpFilePart[];
  nameOf(path: string | undefined): string;
  chooseBodyFile(): Promise<void>;
  addPart(): Promise<void>;
  choosePartFile(id: string): Promise<void>;
  editPart(id: string, changes: Partial<HttpFilePart>): void;
  removePart(id: string): void;
}

describe('ApiBodyFiles', () => {
  let fixture: ComponentFixture<ApiBodyFiles>;
  let editor: EditorMembers;
  let emitted: HttpBody[];
  let picks: (ApiUploadFile | null)[];

  /**
   * Shows a body.
   * @param body The body.
   */
  function show(body: HttpBody): void {
    fixture.componentRef.setInput('body', body);
    fixture.detectChanges();
  }

  beforeEach(() => {
    emitted = [];
    picks = [];
    TestBed.overrideComponent(ApiBodyFiles, { set: { template: '', imports: [] } });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ApiHttp,
          useValue: {
            pickUploadFile: (): Promise<ApiUploadFile | null> =>
              Promise.resolve(picks.shift() ?? null),
          },
        },
      ],
    });
    fixture = TestBed.createComponent(ApiBodyFiles);
    fixture.componentInstance.bodyChange.subscribe((body: HttpBody): void => {
      emitted.push(body);
    });
    editor = fixture.componentInstance as unknown as EditorMembers;
  });

  it('chooseBodyFile_setsTheFile_onlyWhenOneIsChosen', async () => {
    show({ kind: 'binary', text: '', fields: [] });
    picks = [null, { path: '/a/cat.png', name: 'cat.png', size: 3 }];

    await editor.chooseBodyFile();
    await editor.chooseBodyFile();

    expect(emitted).toEqual([{ kind: 'binary', text: '', fields: [], file: '/a/cat.png' }]);
  });

  it('addPart_addsAPartForTheChosenFile', async () => {
    show({ kind: 'form', text: '', fields: [] });
    picks = [{ path: '/a/doc.pdf', name: 'doc.pdf', size: 3 }];

    await editor.addPart();

    const added: readonly HttpFilePart[] = emitted[0].files ?? [];
    expect(added.map((part: HttpFilePart): string => `${part.name} ${part.path}`)).toEqual([
      'file /a/doc.pdf',
    ]);
  });

  it('editsRenamesRechoosesAndRemovesParts', async () => {
    const part: HttpFilePart = { id: 'p', name: 'f', path: '/a', enabled: true };
    show({ kind: 'form', text: '', fields: [], files: [part] });
    picks = [{ path: '/b', name: 'b', size: 1 }];

    editor.editPart('p', { name: 'upload', enabled: false });
    await editor.choosePartFile('p');
    editor.removePart('p');

    expect(
      emitted.map((body: HttpBody): readonly HttpFilePart[] | undefined => body.files),
    ).toEqual([[{ ...part, name: 'upload', enabled: false }], [{ ...part, path: '/b' }], []]);
  });

  it('nameOf_showsTheFilesName_orThatNoneIsChosen', () => {
    show({ kind: 'binary', text: '', fields: [] });

    expect(editor.nameOf('/x/y/report.pdf')).toBe('report.pdf');
    expect(editor.nameOf(undefined)).toBe('No file chosen');
    expect(editor.parts()).toEqual([]);
  });
});
