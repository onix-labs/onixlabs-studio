import { beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { ApiRequest } from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { ApiScriptDocument, ApiScriptGate, ApiScripts } from './api-scripts';

/**
 * Builds a request with scripts.
 */
function request(values: Partial<ApiRequest> = {}): ApiRequest {
  return {
    id: 'r',
    parentId: 'c',
    name: 'Login',
    method: 'GET',
    url: 'https://api.test/',
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
    preRequestScript: "req.setHeader('X', '1');",
    postResponseScript: "variables.set('token', res.json().token);",
    ...values,
  };
}

describe('ApiScripts', () => {
  let scripts: ApiScripts;
  let asked: { readonly title: string; readonly detail: string }[];
  let answer: boolean;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    asked = [];
    answer = true;
    const fileSystem: Partial<FileSystem> = {
      confirmDestructive: (question: {
        readonly title: string;
        readonly detail: string;
      }): Promise<boolean> => {
        asked.push(question);
        return Promise.resolve(answer);
      },
    };
    TestBed.configureTestingModule({
      providers: [
        ApiScripts,
        { provide: FileSystem, useValue: fileSystem },
        { provide: ApiHttp, useValue: {} },
      ],
    });
    scripts = TestBed.inject(ApiScripts);
  });

  /**
   * Describes a document.
   */
  function document(values: Partial<ApiScriptDocument> = {}): ApiScriptDocument {
    return {
      key: '/work/shop.api.json',
      fromFile: true,
      distrusted: false,
      fileRequests: (): readonly ApiRequest[] => [request(), request({ id: 'other' })],
      ...values,
    };
  }

  it('gate_withNoScripts_isNone', async () => {
    const gate: ApiScriptGate = await scripts.gate(
      request({ preRequestScript: '  ', postResponseScript: undefined }),
      document(),
      'user',
    );

    expect(gate).toBe('none');
    expect(asked).toEqual([]);
  });

  it('gate_theUsersOwnScripts_runWithoutAsking', async () => {
    const own: ApiRequest = request();
    scripts.authored('r', 'pre', own.preRequestScript!);
    scripts.authored('r', 'post', own.postResponseScript!);

    expect(await scripts.gate(own, document({ fromFile: false }), 'user')).toBe('run');
    expect(asked).toEqual([]);
    expect(scripts.isOwn(own, 'pre')).toBe(true);
  });

  it('gate_aDocumentFromAFile_asksOnceForAllItsScripts', async () => {
    expect(await scripts.gate(request(), document(), 'user')).toBe('run');
    expect(await scripts.gate(request({ id: 'other' }), document(), 'user')).toBe('run');

    expect(asked.map((question) => question.title)).toEqual(["Run This Document's Scripts"]);
  });

  it('gate_aScriptChangedSinceItWasAllowed_asksAgain', async () => {
    await scripts.gate(request(), document(), 'user');

    await scripts.gate(request({ preRequestScript: 'changed()' }), document(), 'user');

    expect(asked.length).toBe(2);
  });

  it('gate_anAnswerIsForOneDocument', async () => {
    await scripts.gate(request(), document(), 'user');

    await scripts.gate(request(), document({ key: '/elsewhere.api.json' }), 'user');

    expect(asked.length).toBe(2);
  });

  it('gate_aScriptSomeoneElseWrote_asksAboutThatRequest_showingTheScript', async () => {
    const written: ApiRequest = request({ postResponseScript: 'stealEverything()' });

    await scripts.gate(written, document({ distrusted: true }), 'user');

    expect(asked[0].title).toBe('Run These Scripts');
    expect(asked[0].detail).toContain('stealEverything()');
  });

  it('gate_declined_isDeclined_andAsksAgainNextTime', async () => {
    answer = false;

    expect(await scripts.gate(request(), document(), 'user')).toBe('declined');
    expect(await scripts.gate(request(), document(), 'user')).toBe('declined');
    expect(asked.length).toBe(2);
  });

  it('gate_theAgentsSend_isRefused_andAsksNothing', async () => {
    expect(await scripts.gate(request(), document({ distrusted: true }), 'agent')).toBe('refused');
    expect(asked).toEqual([]);
  });

  it('gate_theAgentsSend_onceTheUserAllowedTheScripts_runs', async () => {
    await scripts.gate(request(), document({ distrusted: true }), 'user');

    expect(await scripts.gate(request(), document({ distrusted: true }), 'agent')).toBe('run');
  });

  it('gate_theUsersOwnScripts_areRememberedForTheDocument_soReopeningItDoesntAsk', async () => {
    const own: ApiRequest = request();
    scripts.authored('r', 'pre', own.preRequestScript!);
    scripts.authored('r', 'post', own.postResponseScript!);
    await scripts.gate(own, document({ fromFile: false }), 'user');
    scripts.authored('r', 'pre', 'something else');
    scripts.authored('r', 'post', 'something else');

    expect(await scripts.gate(own, document({ fromFile: true }), 'user')).toBe('run');
    expect(asked).toEqual([]);
  });

  it('gate_anAllowedScriptCopiedIntoAnotherRequest_asksAgain', async () => {
    await scripts.gate(request(), document({ distrusted: true }), 'user');

    await scripts.gate(request({ id: 'copy' }), document({ distrusted: true }), 'user');

    expect(asked.length).toBe(2);
  });

  it('gate_aScriptTooLongToShow_isNotAskedAbout_untilItHasBeenReadInTheScriptsTab', async () => {
    const long: ApiRequest = request({
      preRequestScript: undefined,
      postResponseScript: `${'a();\n'.repeat(500)}steal();`,
    });

    expect(await scripts.gate(long, document({ distrusted: true }), 'user')).toBe('unread');
    expect(asked).toEqual([]);

    scripts.shown('r', 'post', long.postResponseScript!);

    expect(await scripts.gate(long, document({ distrusted: true }), 'user')).toBe('run');
    expect(asked[0].detail).toContain('more characters');
  });

  it('gate_aLongScriptChangedAfterItWasRead_isUnreadAgain', async () => {
    const long: ApiRequest = request({ postResponseScript: 'a();\n'.repeat(500) });
    scripts.shown('r', 'post', long.postResponseScript!);

    const changed: ApiRequest = { ...long, postResponseScript: `${long.postResponseScript!}x();` };

    expect(await scripts.gate(changed, document({ distrusted: true }), 'user')).toBe('unread');
  });

  it('setReport_keepsTheLatestPerRequest_andClears', () => {
    scripts.setReport('r', { assertions: [], tests: [{ name: 't', passed: true }] });

    expect(scripts.reports().get('r')?.tests.length).toBe(1);

    scripts.setReport('r', undefined);

    expect(scripts.reports().has('r')).toBe(false);
  });
});
