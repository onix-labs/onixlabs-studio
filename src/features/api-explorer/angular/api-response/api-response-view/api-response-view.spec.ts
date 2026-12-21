import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { HttpResponse } from '@shared/api/api-client-types';
import type { ApiCookie } from '@shared/api/api-cookies';
import { ApiHttp } from '../../api-http/api-http';
import { ApiResponseView } from './api-response-view';

/**
 * The view's members the specs reach, which its template binds.
 */
interface ViewMembers {
  tab(): string;
  showTab(value: string): void;
  mode: { (): string; set(value: string): void };
  filter: { (): string; set(value: string): void };
  filtering(): boolean;
  toggleFilter(): void;
  shown(): { readonly ok: boolean; readonly text?: string; readonly message?: string };
  preview(): string;
  hex(): string;
  imageUrl(): unknown;
  page(): unknown;
  headerLines(): readonly (readonly [string, string])[];
  timeline(): readonly unknown[];
  jarCookies(): readonly ApiCookie[];
  save(): Promise<void>;
  openPdf(): Promise<void>;
  clearJar(): Promise<void>;
  expiry(cookie: ApiCookie): string;
}

/**
 * Builds a response.
 * @param body The body.
 * @param type The content type.
 * @param extra The rest.
 * @returns Returns the response.
 */
function response(
  body: string,
  type: string = 'application/json',
  extra: Partial<HttpResponse> = {},
): HttpResponse {
  return {
    kind: 'response',
    id: 'r',
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': type },
    body,
    sizeBytes: body.length,
    finalUrl: 'https://a.test/',
    redirected: false,
    timings: { firstByteMs: 1, totalMs: 2 },
    ...extra,
  };
}

/**
 * A cookie a jar keeps.
 */
const COOKIE: ApiCookie = {
  name: 'sid',
  value: 'abc',
  domain: 'a.test',
  hostOnly: true,
  path: '/',
  secure: false,
  httpOnly: false,
  created: 0,
};

describe('ApiResponseView', () => {
  let fixture: ComponentFixture<ApiResponseView>;
  let view: ViewMembers;
  let saved: [string, boolean, string][];
  let pdfs: string[];
  let cleared: string[];
  let jar: ApiCookie[];

  beforeEach(() => {
    saved = [];
    pdfs = [];
    cleared = [];
    jar = [COOKIE];
    TestBed.overrideComponent(ApiResponseView, { set: { template: '', imports: [] } });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ApiHttp,
          useValue: {
            saveResponse: (body: string, base64: boolean, name: string): Promise<boolean> => {
              saved.push([body, base64, name]);
              return Promise.resolve(true);
            },
            openPdf: (base64: string): Promise<void> => {
              pdfs.push(base64);
              return Promise.resolve();
            },
            cookies: (): Promise<readonly ApiCookie[]> => Promise.resolve(jar),
            clearCookies: (name: string): Promise<void> => {
              cleared.push(name);
              jar = [];
              return Promise.resolve();
            },
          },
        },
      ],
    });
    fixture = TestBed.createComponent(ApiResponseView);
    fixture.componentRef.setInput('response', response('{"items":[{"n":1}]}'));
    fixture.componentRef.setInput('requestName', 'List');
    fixture.componentRef.setInput('jar', 'doc:col');
    fixture.detectChanges();
    view = fixture.componentInstance as unknown as ViewMembers;
  });

  it('shown_isPrettyOrRaw_asChosen', () => {
    view.mode.set('pretty');
    const pretty: string | undefined = view.shown().text;
    view.mode.set('raw');

    expect(pretty).toContain('\n');
    expect(view.shown().text).toBe('{"items":[{"n":1}]}');
  });

  it('shown_isFilteredWhenAFilterIsTyped', () => {
    view.filter.set('$.items[*].n');

    expect(view.shown()).toMatchObject({ ok: true, text: '[\n  1\n]' });
  });

  it('toggleFilter_opensTheField_andClosingItClearsTheFilter', () => {
    view.toggleFilter();
    const opened: boolean = view.filtering();
    view.filter.set('$.items');

    view.toggleFilter();

    expect(opened).toBe(true);
    expect(view.filtering()).toBe(false);
    expect(view.filter()).toBe('');
  });

  it('aNewResponse_startsUnfiltered', () => {
    view.filter.set('$.items');

    fixture.componentRef.setInput('response', response('{"b":2}'));
    fixture.detectChanges();

    expect(view.filter()).toBe('');
  });

  it('showTab_remembersTheTab', () => {
    view.showTab('timeline');

    expect(view.tab()).toBe('timeline');
  });

  it('save_savesTextAsText_andBytesAsBase64', async () => {
    await view.save();
    fixture.componentRef.setInput('response', response('', 'image/png', { bodyBase64: 'AAEC' }));
    await view.save();

    expect(saved).toEqual([
      ['{"items":[{"n":1}]}', false, 'List.json'],
      ['AAEC', true, 'List.png'],
    ]);
  });

  it('anImage_isShownFromItsBytes', () => {
    fixture.componentRef.setInput('response', response('', 'image/png', { bodyBase64: 'AAEC' }));

    expect(view.preview()).toBe('image');
    expect(view.imageUrl()).not.toBeNull();
  });

  it('aPdf_isOpenedInTheViewer', async () => {
    fixture.componentRef.setInput(
      'response',
      response('', 'application/pdf', { bodyBase64: 'JVBERi0=' }),
    );

    await view.openPdf();

    expect(view.preview()).toBe('pdf');
    expect(pdfs).toEqual(['JVBERi0=']);
  });

  it('bytes_areShownAsAHexDump', () => {
    fixture.componentRef.setInput(
      'response',
      response('', 'application/octet-stream', { bodyBase64: 'AAEC' }),
    );

    expect(view.preview()).toBe('binary');
    expect(view.hex()).toContain('00 01 02');
  });

  it('aPage_isWrappedInItsPolicy', () => {
    fixture.componentRef.setInput('response', response('<p>hi</p>', 'text/html'));

    expect(view.preview()).toBe('html');
    expect(view.page()).toBeTruthy();
  });

  it('cookies_listTheJar_andClearItWhenAsked', async () => {
    view.showTab('cookies');
    fixture.detectChanges();
    await fixture.whenStable();
    const listed: readonly ApiCookie[] = view.jarCookies();

    await view.clearJar();

    expect(listed).toEqual([COOKIE]);
    expect(cleared).toEqual(['doc:col']);
    expect(view.jarCookies()).toEqual([]);
  });

  it('expiry_saysSessionOrTheDate', () => {
    expect(view.expiry(COOKIE)).toBe('Session');
    expect(view.expiry({ ...COOKIE, expires: 0 })).not.toBe('Session');
  });

  it('headerLinesAndTimeline_comeFromTheResponse', () => {
    fixture.componentRef.setInput(
      'response',
      response('{}', 'application/json', {
        headerLines: [['set-cookie', 'a=1']],
        timeline: [
          {
            method: 'GET',
            url: 'https://a.test/',
            requestHeaders: [],
            requestBytes: 0,
            status: 200,
            statusText: 'OK',
            protocol: 'HTTP/1.1',
            responseHeaders: [],
            elapsedMs: 3,
          },
        ],
      }),
    );

    expect(view.headerLines()).toEqual([['set-cookie', 'a=1']]);
    expect(view.timeline()).toHaveLength(1);
  });
});
