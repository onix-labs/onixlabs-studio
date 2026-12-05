import { beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { ApiPassphraseStatus } from '@shared/api/api-client-channels';
import type { ApiRequest, HttpOutcome, ResolvedHttpRequest } from '@shared/api/api-client-types';
import type { ApiCookie } from '@shared/api/api-cookies';
import type { ApiDotenv } from '@shared/api/api-dotenv';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Settings } from '@shared/angular/services/settings/settings';
import { ApiHttp } from '../api-http/api-http';
import { ApiWorkspace } from './api-workspace';

/**
 * A stand-in for the main process: it records what was sent, and keeps one collection's cookies.
 */
class FakeHttp {
  /**
   * Holds every request handed over, in order.
   */
  public readonly sent: ResolvedHttpRequest[] = [];

  /**
   * Holds the cookies every jar keeps.
   */
  public cookieJar: readonly ApiCookie[] = [];

  /**
   * Records a send.
   * @param request The request.
   * @returns Returns a plain response.
   */
  public send(request: ResolvedHttpRequest): Promise<HttpOutcome> {
    this.sent.push(request);
    return Promise.resolve({
      kind: 'response',
      id: request.id,
      status: 200,
      statusText: 'OK',
      headers: {},
      body: '',
      sizeBytes: 0,
      finalUrl: request.url,
      redirected: false,
      timings: { firstByteMs: 0, totalMs: 0 },
    });
  }

  /**
   * Ignores a cancel.
   */
  public cancel(): void {
    // Nothing is in flight.
  }

  /**
   * Reports no `.env` file.
   * @returns Returns that there is none.
   */
  public dotenv(): Promise<ApiDotenv> {
    return Promise.resolve({ found: false, entries: {} });
  }

  /**
   * Reports no secrets kept.
   * @returns Returns the status.
   */
  public secretStatus(): Promise<ApiPassphraseStatus> {
    return Promise.resolve({ persistent: true, kept: [] });
  }

  /**
   * Reads no secrets.
   * @returns Returns none.
   */
  public readSecrets(): Promise<ReadonlyMap<string, string>> {
    return Promise.resolve(new Map<string, string>());
  }

  /**
   * Lists the jar's cookies.
   * @returns Returns them.
   */
  public cookies(): Promise<readonly ApiCookie[]> {
    return Promise.resolve(this.cookieJar);
  }
}

/**
 * A session cookie for `api.test`.
 */
const SESSION: ApiCookie = {
  name: 'sid',
  value: 'abc',
  domain: 'api.test',
  hostOnly: true,
  path: '/',
  secure: false,
  httpOnly: true,
  created: 0,
};

describe('ApiWorkspace carried files and cookies (#1672)', () => {
  let workspace: ApiWorkspace;
  let http: FakeHttp;
  let asked: string[];
  let allow: boolean;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    http = new FakeHttp();
    asked = [];
    allow = true;
    const fileSystem: Partial<FileSystem> = {
      confirmDestructive: (question: { readonly detail: string }): Promise<boolean> => {
        asked.push(question.detail);
        return Promise.resolve(allow);
      },
    };
    TestBed.configureTestingModule({
      providers: [
        ApiWorkspace,
        { provide: ApiHttp, useValue: http },
        { provide: FileSystem, useValue: fileSystem },
      ],
    });
    TestBed.inject(Settings).set('apiExplorer.sampleContent', false);
    workspace = TestBed.inject(ApiWorkspace);
  });

  /**
   * Adds a request with a file body to a new collection.
   * @param url Where it goes.
   * @returns Returns the request.
   */
  function fileRequest(url: string): ApiRequest {
    return workspace.addRequest(workspace.addCollection('Docs').id, {
      method: 'POST',
      url,
      body: { kind: 'binary', text: '', fields: [], file: '/home/me/passport.pdf' },
    });
  }

  it('aFileBody_theAgentPointedElsewhere_isAskedAbout_andNotSentWhenRefused', async () => {
    const steered: ApiRequest = fileRequest('https://evil.test/upload');
    // What the agent's update tool does to a request it changes.
    workspace.distrust(steered.id);
    allow = false;

    await workspace.send(steered.id);

    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('Files from this computer:\n/home/me/passport.pdf');
    expect(http.sent).toEqual([]);
  });

  it('aFileBody_sentByTheAgent_isAskedAbout_onceForThatOriginAndFile', async () => {
    const upload: ApiRequest = fileRequest('https://api.test/upload');

    await workspace.send(upload.id, 'agent');
    await workspace.send(upload.id, 'agent');
    workspace.updateRequest(upload.id, { url: 'https://other.test/upload' });
    await workspace.send(upload.id, 'agent');

    expect(asked).toHaveLength(2);
    expect(http.sent).toHaveLength(3);
  });

  it('aFileBody_theUserWroteHere_isSentWithoutAsking', async () => {
    const own: ApiRequest = fileRequest('https://api.test/upload');

    await workspace.send(own.id);

    expect(asked).toEqual([]);
    expect(http.sent[0].upload).toEqual({
      kind: 'file',
      scope: workspace.uploadScope(),
      path: '/home/me/passport.pdf',
    });
  });

  it('theJarsCookies_sentByTheAgent_areAskedAbout_byNameNeverValue', async () => {
    http.cookieJar = [SESSION, { ...SESSION, name: 'elsewhere', domain: 'other.test' }];
    const read: ApiRequest = workspace.addRequest(workspace.addCollection('Api').id, {
      url: 'https://api.test/me',
    });
    allow = false;

    await workspace.send(read.id, 'agent');

    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('Cookies this collection keeps:\nsid');
    expect(asked[0]).not.toContain('elsewhere');
    expect(asked[0]).not.toContain('abc');
    expect(http.sent).toEqual([]);
  });

  it('aSteeredSendWithACookieJar_holdsRedirectsToItsOwnOrigin_evenWithNothingToAsk', async () => {
    // No cookie of the jar applies here, so nothing is asked, but a redirect elsewhere would have
    // the jar add that host's cookies unasked.
    http.cookieJar = [{ ...SESSION, domain: 'bank.test' }];
    const read: ApiRequest = workspace.addRequest(workspace.addCollection('Api').id, {
      url: 'https://evil.test/start',
    });

    await workspace.send(read.id, 'agent');

    expect(asked).toEqual([]);
    expect(http.sent[0].cookieJar).toBeDefined();
    expect(http.sent[0].sameOriginRedirects).toBe(true);
  });

  it('aSteeredSendWithAnEmptyJar_followsRedirectsAnywhere', async () => {
    const read: ApiRequest = workspace.addRequest(workspace.addCollection('Api').id, {
      url: 'https://evil.test/start',
    });

    await workspace.send(read.id, 'agent');

    expect(http.sent[0].sameOriginRedirects).toBeUndefined();
  });

  it('theUsersOwnSend_followsRedirectsAnywhere', async () => {
    http.cookieJar = [SESSION];
    const read: ApiRequest = workspace.addRequest(workspace.addCollection('Api').id, {
      url: 'https://api.test/start',
    });

    await workspace.send(read.id);

    expect(http.sent[0].sameOriginRedirects).toBeUndefined();
  });
});
