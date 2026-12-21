import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type * as MonacoApi from 'monaco-editor';
import type {
  ApiHistoryEntry,
  ApiRequest,
  HttpOutcome,
  HttpResponse,
} from '@shared/api/api-client-types';
import {
  type ApiVariableReference,
  type ApiVariableSources,
  referencesIn,
  substituteVariables,
} from '@shared/api/api-variables';
import { ApiFind } from '../../api-find/api-find';
import { ApiRequestOpener } from '../../api-request-opener/api-request-opener';
import { ApiVariableUse, ApiWorkspace } from '../../api-workspace/api-workspace';
import { ApiRequestPanel } from './api-request-panel';

/**
 * The panel's handlers, which its template binds. The template itself is left out: its body editors
 * are Monaco, which jsdom cannot host.
 */
interface PanelHandlers {
  onBodyEditor(editor: MonacoApi.editor.ICodeEditor): void;
  request(): ApiRequest | undefined;
  sending(): boolean;
  outcome(): HttpOutcome | null;
  response(): HttpResponse | null;
  responseVisible(): boolean;
  resolvedUrl(): readonly { text: string; title: string; missing: boolean }[];
  undefinedVariables(): string;
  variableUses(): readonly ApiVariableUse[];
  inheritedAuth(): { kind: string | null; from: string | null };
  setAsVariable(): void;
  editVariable(edit: object): void;
  addVariable(row: object): void;
  removeVariable(id: string): void;
  send(): void;
  rename(name: string): void;
  updateField(list: string, edit: object): void;
  addField(list: string, row: object): void;
  removeField(list: string, id: string): void;
  setBodyKind(kind: string): void;
  setAuthKind(kind: string): void;
  updateAuth(changes: Record<string, string>): void;
  formatSize(bytes: number): string;
  firstByteText(response: HttpResponse): string;
  wireSizeText(response: HttpResponse): string | null;
  setTimeoutChoice(value: string): void;
  setTags(text: string): void;
  tagsText(tags: readonly string[] | undefined): string;
  setRedirectChoice(value: string): void;
  setHttp2Choice(value: string): void;
  statusTone(status: number): string;
  bodyLanguage(kind: string): string;
  keepExample(response: HttpResponse): void;
  cookieJar(request: ApiRequest): string | null;
}

/**
 * The workspace, over one request.
 */
class FakeWorkspace {
  public readonly requests: WritableSignal<readonly ApiRequest[]>;
  public readonly inFlight: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  public readonly activeEnvironment: WritableSignal<string | null> = signal<string | null>(null);
  public outcomes: Map<string, HttpOutcome> = new Map<string, HttpOutcome>();
  public sent: string[] = [];
  public cancelled: string[] = [];
  public variables: Map<string, string> = new Map<string, string>();

  public constructor(request: ApiRequest) {
    this.requests = signal<readonly ApiRequest[]>([request]);
  }

  public updateRequest(id: string, changes: Partial<ApiRequest>): void {
    this.requests.update((requests: readonly ApiRequest[]): readonly ApiRequest[] =>
      requests.map((request: ApiRequest): ApiRequest =>
        request.id === id ? { ...request, ...changes } : request,
      ),
    );
  }

  public outcome(id: string): HttpOutcome | null {
    return this.outcomes.get(id) ?? null;
  }

  public cookieJarOf(): string | null {
    return 'doc:collection';
  }

  public readonly history: WritableSignal<readonly ApiHistoryEntry[]> = signal<
    readonly ApiHistoryEntry[]
  >([]);

  public substitute(text: string): string {
    return this.variables.get(text) ?? text;
  }

  /**
   * Gets the scopes the fake resolves against: one environment, named by the active one, holding
   * {@link values}. Reads the active environment, so a preview tracks it.
   * @returns Returns the sources.
   */
  private sources(): ApiVariableSources {
    return {
      layers: [
        {
          scope: 'environment',
          label: this.activeEnvironment() ?? '',
          variables: [...this.values].map(([name, value]: [string, string]) => ({ name, value })),
        },
      ],
    };
  }

  public values: Map<string, string> = new Map<string, string>();

  public preview(text: string): string {
    return substituteVariables(text, this.sources(), { preview: true });
  }

  public variableUses(texts: readonly string[]): readonly ApiVariableUse[] {
    const sources: ApiVariableSources = this.sources();
    return texts
      .flatMap((text: string): readonly ApiVariableReference[] => referencesIn(text))
      .map((reference: ApiVariableReference): ApiVariableUse => {
        const value: string | undefined = this.values.get(reference.name);
        return {
          reference,
          resolved:
            value === undefined || sources.layers.length === 0
              ? undefined
              : {
                  name: reference.name,
                  value,
                  origin: 'environment',
                  label: this.activeEnvironment() ?? '',
                  secret: false,
                },
        };
      });
  }

  public undefinedVariables(request: ApiRequest): readonly string[] {
    this.activeEnvironment();
    return referencesIn(request.url)
      .map((reference: ApiVariableReference): string => reference.name)
      .filter((name: string): boolean => !this.values.has(name));
  }

  public requestTexts(request: ApiRequest): readonly string[] {
    return [request.url];
  }

  public effectiveAuth(request: ApiRequest): { auth: ApiRequest['auth']; from: null } {
    return { auth: request.auth, from: null };
  }

  public folderPath(): readonly never[] {
    return [];
  }

  public request(id: string): ApiRequest | undefined {
    return this.requests().find((candidate: ApiRequest): boolean => candidate.id === id);
  }

  public variableNames(): readonly never[] {
    return [];
  }

  public async send(id: string): Promise<null> {
    this.sent.push(id);
    return Promise.resolve(null);
  }

  public cancel(id: string): void {
    this.cancelled.push(id);
  }
}

/**
 * A response with the given type and body.
 */
function jsonResponse(body: string, type: string = 'application/json'): HttpResponse {
  return {
    kind: 'response',
    status: 200,
    headers: { 'content-type': type },
    body,
  } as unknown as HttpResponse;
}

describe('ApiRequestPanel', () => {
  const request: ApiRequest = {
    id: 'request-1',
    name: 'Get things',
    method: 'GET',
    url: '{{base}}/things',
    params: [{ id: 'p1', name: 'page', value: '1', enabled: true }],
    headers: [],
    auth: { kind: 'none' },
    body: { kind: 'json', text: '{}', fields: [] },
  } as unknown as ApiRequest;

  let workspace: FakeWorkspace;
  let retitled: string[];
  let attached: [string, MonacoApi.editor.ICodeEditor][];
  let fixture: ComponentFixture<ApiRequestPanel>;
  let panel: PanelHandlers;

  beforeEach(() => {
    workspace = new FakeWorkspace(request);
    retitled = [];
    attached = [];
    TestBed.overrideComponent(ApiRequestPanel, { set: { template: '', imports: [] } });
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiWorkspace, useValue: workspace },
        {
          provide: ApiFind,
          useValue: {
            attach: (id: string, editor: MonacoApi.editor.ICodeEditor): void =>
              void attached.push([id, editor]),
          },
        },
        {
          provide: ApiRequestOpener,
          useValue: { retitle: (_id: string, name: string): void => void retitled.push(name) },
        },
      ],
    });
    fixture = TestBed.createComponent(ApiRequestPanel);
    fixture.componentRef.setInput('panel', { id: 'request-1' });
    panel = fixture.componentInstance as unknown as PanelHandlers;
  });

  describe('docs (#1675)', () => {
    it('sectionTabs_offerDocs_beforeSettings', () => {
      const tabs: readonly { readonly value: string }[] = (
        fixture.componentInstance as unknown as {
          sectionTabs: () => readonly { readonly value: string }[];
        }
      ).sectionTabs();
      const ids: readonly string[] = tabs.map(
        (tab: { readonly value: string }): string => tab.value,
      );

      expect(ids.indexOf('docs')).toBe(ids.indexOf('settings') - 1);
    });
  });

  describe('sending', () => {
    it('send_sendsTheRequest', () => {
      panel.send();

      expect(workspace.sent).toEqual(['request-1']);
    });

    it('send_whileSending_cancelsInstead', () => {
      workspace.inFlight.set(new Set<string>(['request-1']));

      panel.send();

      expect(workspace.cancelled).toEqual(['request-1']);
      expect(workspace.sent).toEqual([]);
      expect(panel.responseVisible()).toBe(true);
    });

    it('anotherRequestSending_doesNotMarkThisOne', () => {
      workspace.inFlight.set(new Set<string>(['other']));

      expect(panel.sending()).toBe(false);
      expect(panel.responseVisible()).toBe(false);
    });

    it('outcome_refreshesWhenTheSendSettles', () => {
      workspace.inFlight.set(new Set<string>(['request-1']));
      expect(panel.outcome()).toBeNull();

      workspace.outcomes.set('request-1', jsonResponse('{}'));
      workspace.inFlight.set(new Set<string>());

      expect(panel.response()?.status).toBe(200);
    });

    it('aFailure_isNoResponse', () => {
      workspace.outcomes.set('request-1', { kind: 'failure', message: 'refused' } as HttpOutcome);
      workspace.inFlight.set(new Set<string>());

      expect(panel.outcome()).not.toBeNull();
      expect(panel.response()).toBeNull();
    });
  });

  describe('the url preview', () => {
    /**
     * Gets the preview as the text it shows.
     * @returns Returns the text.
     */
    function shown(): string {
      return panel
        .resolvedUrl()
        .map((piece: { text: string }): string => piece.text)
        .join('');
    }

    it('resolvedUrl_ofAnUndefinedVariable_showsItAsWritten_markedMissing_andWarns', () => {
      expect(shown()).toBe('{{base}}/things');
      expect(panel.resolvedUrl()[0]).toMatchObject({ missing: true });
      expect(panel.resolvedUrl()[0].title).toContain('base');
      expect(panel.undefinedVariables()).toBe('{{base}}');
    });

    it('resolvedUrl_showsTheValue_withAHoverSayingWhereItCameFrom', () => {
      workspace.values.set('base', 'https://x.test');
      workspace.activeEnvironment.set('production');

      expect(shown()).toBe('https://x.test/things');
      expect(panel.resolvedUrl()[0]).toMatchObject({ missing: false });
      expect(panel.resolvedUrl()[0].title).toBe(
        'base = https://x.test — From the environment production',
      );
      expect(panel.undefinedVariables()).toBe('');
    });

    it('resolvedUrl_ofAUrlWithNoReference_isEmpty', () => {
      workspace.updateRequest(request.id, { url: 'https://plain.test' });

      expect(panel.resolvedUrl()).toEqual([]);
    });

    it('resolvedUrl_ofARequestThatHasGone_isEmpty', () => {
      workspace.requests.set([]);

      expect(panel.resolvedUrl()).toEqual([]);
    });
  });

  describe('its own variables (#1667)', () => {
    it('variables_areAdded_edited_andRemoved_onTheRequest', () => {
      panel.addVariable({ id: 'v1', name: 'page', value: '1' });
      panel.editVariable({ id: 'v1', value: '2' });

      expect(panel.request()?.variables).toEqual([
        { id: 'v1', name: 'page', value: '2', enabled: true },
      ]);

      panel.removeVariable('v1');

      expect(panel.request()?.variables).toEqual([]);
    });

    it('variableUses_listsEachReferenceTheRequestMakes', () => {
      expect(panel.variableUses().map((use: ApiVariableUse): string => use.reference.name)).toEqual(
        ['base'],
      );
    });

    it('authKind_inherit_isOffered_andSaysNothingIsInheritedWhenNothingIsAbove', () => {
      panel.setAuthKind('inherit');

      expect(panel.request()?.auth).toEqual({ kind: 'inherit' });
      expect(panel.inheritedAuth()).toEqual({ kind: null, from: null, token: false });
    });
  });

  describe('editing', () => {
    it('rename_retitlesTheTabToo', () => {
      panel.rename('Renamed');

      expect(panel.request()?.name).toBe('Renamed');
      expect(retitled).toEqual(['Renamed']);
    });

    it('field_edit_changesOnlyWhatChanged', () => {
      panel.updateField('params', { id: 'p1', value: '2' });

      expect(panel.request()?.params[0]).toMatchObject({ name: 'page', value: '2', enabled: true });
    });

    it('field_emptied_isRemoved', () => {
      panel.updateField('params', { id: 'p1', name: '', value: '' });

      expect(panel.request()?.params).toEqual([]);
    });

    it('field_added_isEnabledUnlessSaidOtherwise', () => {
      panel.addField('headers', { id: 'h1', name: 'Accept', value: '*/*' });
      panel.addField('headers', { id: 'h2', name: 'X', value: 'y', enabled: false });

      expect(
        panel.request()?.headers.map((field: { enabled: boolean }): boolean => field.enabled),
      ).toEqual([true, false]);
    });

    it('field_inTheBody_keepsTheRestOfTheBody', () => {
      panel.addField('body', { id: 'b1', name: 'a', value: 'b' });

      expect(panel.request()?.body).toMatchObject({ kind: 'json', text: '{}' });
      expect(panel.request()?.body.fields).toHaveLength(1);

      panel.removeField('body', 'b1');

      expect(panel.request()?.body.fields).toEqual([]);
    });

    it('edits_toARequestThatHasGone_doNothing', () => {
      workspace.requests.set([]);

      panel.addField('params', { id: 'x', name: 'a', value: 'b' });
      panel.setBodyKind('text');
      panel.updateAuth({ token: 'x' });

      expect(workspace.requests()).toEqual([]);
    });

    it('bodyKind_keepsTheTextForSwitchingBack', () => {
      panel.setBodyKind('xml');

      expect(panel.request()?.body).toMatchObject({ kind: 'xml', text: '{}' });
    });

    it('authKind_startsEachSchemeBlank_andAnUnknownOneIsNone', () => {
      panel.setAuthKind('basic');
      expect(panel.request()?.auth).toEqual({ kind: 'basic', username: '', password: '' });

      panel.updateAuth({ username: 'me' });
      expect(panel.request()?.auth).toMatchObject({ kind: 'basic', username: 'me' });

      panel.setAuthKind('nonsense');
      expect(panel.request()?.auth).toEqual({ kind: 'none' });
    });

    it('timeoutChoice_blankMeansTheSetting_zeroMeansNoLimit', () => {
      panel.setTimeoutChoice('0');
      expect(panel.request()?.timeoutSeconds).toBe(0);

      panel.setTimeoutChoice('');
      expect(panel.request()?.timeoutSeconds).toBeUndefined();
    });

    it('setTags_keepsTheTagsTyped_andNoneAsNone (#1670)', () => {
      panel.setTags(' smoke, orders,, smoke');
      expect(panel.request()?.tags).toEqual(['smoke', 'orders']);
      expect(panel.tagsText(panel.request()?.tags)).toBe('smoke, orders');

      panel.setTags(' , ');
      expect(panel.request()?.tags).toBeUndefined();
    });

    it('redirectChoice_blankMeansTheSetting', () => {
      panel.setRedirectChoice('report');
      expect(panel.request()?.followRedirects).toBe(false);

      panel.setRedirectChoice('follow');
      expect(panel.request()?.followRedirects).toBe(true);

      panel.setRedirectChoice('');
      expect(panel.request()?.followRedirects).toBeUndefined();
    });

    it('http2Choice_blankMeansTheSetting_offMeansHttp11Only', () => {
      panel.setHttp2Choice('off');
      expect(panel.request()?.allowHttp2).toBe(false);

      panel.setHttp2Choice('on');
      expect(panel.request()?.allowHttp2).toBe(true);

      panel.setHttp2Choice('');
      expect(panel.request()?.allowHttp2).toBeUndefined();
    });
  });

  describe('reading a response', () => {
    it('formatSize_picksAUnit', () => {
      expect(panel.formatSize(1023)).toBe('1023 B');
      expect(panel.formatSize(1536)).toBe('1.5 KB');
      expect(panel.formatSize(5 * 1024 * 1024)).toBe('5.0 MB');
    });

    it('wireSizeText_ofACompressedBody_givesTheSizeOnTheWireBesideTheDecodedOne (#1664)', () => {
      const response: HttpResponse = {
        ...jsonResponse('x'.repeat(2048)),
        sizeBytes: 2048,
        wireBytes: 340,
      };

      expect([panel.formatSize(response.sizeBytes), panel.wireSizeText(response)]).toEqual([
        '2.0 KB',
        '340 B on the wire',
      ]);
    });

    it('wireSizeText_ofABodyThatWasNotCompressed_saysNothingMore', () => {
      const plain: HttpResponse = {
        ...jsonResponse('{}'),
        sizeBytes: 2,
        wireBytes: 2,
      };
      const kept: HttpResponse = { ...jsonResponse('{}'), sizeBytes: 2 };

      expect([panel.wireSizeText(plain), panel.wireSizeText(kept)]).toEqual([null, null]);
    });

    it('wireSizeText_ofABodyCutAtTheLimit_saysNothing_sinceOnlyPartOfItCame', () => {
      const cut: HttpResponse = {
        ...jsonResponse('x'),
        sizeBytes: 100,
        wireBytes: 5000,
        truncated: true,
      };

      expect(panel.wireSizeText(cut)).toBeNull();
    });

    it('firstByteText_roundsTheTimeToFirstByte (#1664)', () => {
      const response: HttpResponse = {
        ...jsonResponse('{}'),
        timings: { firstByteMs: 11.6, totalMs: 40 },
      };

      expect(panel.firstByteText(response)).toBe('12 ms to first byte');
    });

    it('statusTone_groupsByClass', () => {
      expect(panel.statusTone(204)).toBe('ok');
      expect(panel.statusTone(304)).toBe('redirect');
      expect(panel.statusTone(500)).toBe('error');
    });

    it('languages_followTheContent', () => {
      expect(panel.bodyLanguage('json')).toBe('json');
    });

    it('keepExample_keepsTheResponseOnTheRequest_withoutItsCookies (#1672)', () => {
      const response: HttpResponse = {
        ...jsonResponse('{"a":1}'),
        headers: { 'content-type': 'application/json', 'set-cookie': 'sid=1' },
      };

      panel.keepExample(response);

      const kept: ApiRequest = workspace.requests()[0];
      expect(kept.examples).toHaveLength(1);
      expect(kept.examples?.[0]).toMatchObject({
        status: 200,
        body: '{"a":1}',
        headers: { 'content-type': 'application/json' },
      });
    });

    it('keepExample_takesTheHistorysMaskedCopy_soNoEchoedSecretReachesTheFile (#1672)', () => {
      const shown: HttpResponse = jsonResponse('{"token":"s3cret"}');
      workspace.history.set([
        {
          id: 'h1',
          requestId: 'request-1',
          name: 'r',
          method: 'GET',
          url: 'https://a.test/',
          at: 0,
          outcome: { ...shown, body: '{"token":"••••"}' },
        },
      ]);

      panel.keepExample(shown);

      expect(workspace.requests()[0].examples?.[0].body).toBe('{"token":"••••"}');
    });

    it('cookieJar_isTheCollections (#1672)', () => {
      expect(panel.cookieJar(workspace.requests()[0])).toBe('doc:collection');
    });
  });

  describe('find', () => {
    it('onBodyEditor_offersTheBodyToTheExplorersFind', () => {
      const editor: MonacoApi.editor.ICodeEditor = {} as MonacoApi.editor.ICodeEditor;

      panel.onBodyEditor(editor);

      expect(attached).toEqual([['request-1', editor]]);
    });
  });
});
