import { TestBed } from '@angular/core/testing';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import {
  Notifications,
  NotificationRequest,
} from '@shared/angular/services/notifications/notifications';
import type {
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpOutcome,
} from '@shared/api/api-client-types';
import type { ApiTestReport } from '@shared/api/api-scripts';
import type { FileInfo, FileWriteResult } from '@shared/api/file-channels';
import type { SendOrigin } from '../api-workspace/api-workspace';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiRunner } from './api-runner';
import type { ApiRunReport } from './run-types';
import { aRequest, aResponse } from './run.testing';

/**
 * A stand-in workspace: a collection of two requests, each send answered from a script, and the
 * runtime variables a run sets.
 */
class FakeWorkspace {
  /**
   * Holds each send, as the request's id, who asked, and the runtime variables it saw.
   */
  public readonly sent: { id: string; origin: SendOrigin; runtime: Record<string, string> }[] = [];

  /**
   * Holds the requests cancelled.
   */
  public readonly cancelled: string[] = [];

  /**
   * Holds the runtime variables.
   */
  public runtime: Map<string, string> = new Map<string, string>([['kept', 'yes']]);

  /**
   * Holds what a send answers, by request.
   */
  public answer: (id: string) => HttpOutcome | null = (): HttpOutcome => aResponse();

  /**
   * Holds the results each request's last send had.
   */
  public reports: Map<string, ApiTestReport> = new Map<string, ApiTestReport>();

  /**
   * Gets the folders.
   * @returns Returns them.
   */
  public folders(): readonly ApiFolder[] {
    return [{ id: 'shop', parentId: null, name: 'Shop' }];
  }

  /**
   * Gets the requests.
   * @returns Returns them.
   */
  public requests(): readonly ApiRequest[] {
    return [aRequest({ id: 'login', tags: ['smoke'] }), aRequest({ id: 'list', kind: 'graphql' })];
  }

  /**
   * Gets the active environment.
   * @returns Returns it.
   */
  public activeEnvironment(): ApiEnvironment | null {
    return { id: 'e', name: 'Local', variables: [] };
  }

  /**
   * Gets the runtime variables.
   * @returns Returns them.
   */
  public runtimeVariables(): ReadonlyMap<string, string> {
    return new Map<string, string>(this.runtime);
  }

  /**
   * Sets a runtime variable.
   * @param name Its name.
   * @param value Its value.
   */
  public setRuntimeVariable(name: string, value: string): void {
    this.runtime.set(name, value);
  }

  /**
   * Forgets every runtime variable.
   */
  public clearRuntimeVariables(): void {
    this.runtime = new Map<string, string>();
  }

  /**
   * Records a send and answers it.
   * @param id The request.
   * @param origin Who asked.
   * @returns Returns a promise resolving the answer.
   */
  public send(id: string, origin: SendOrigin): Promise<HttpOutcome | null> {
    this.sent.push({ id, origin, runtime: Object.fromEntries(this.runtime) });
    return Promise.resolve(this.answer(id));
  }

  /**
   * Gets a request's last results.
   * @param id The request.
   * @returns Returns them, or undefined.
   */
  public testReport(id: string): ApiTestReport | undefined {
    return this.reports.get(id);
  }

  /**
   * Writes a text as it may be shown.
   * @param text The text.
   * @returns Returns it, marked.
   */
  public preview(text: string): string {
    return `shown:${text}`;
  }

  /**
   * Records a cancel.
   * @param id The request.
   */
  public cancel(id: string): void {
    this.cancelled.push(id);
  }
}

describe('ApiRunner', () => {
  let runner: ApiRunner;
  let workspace: FakeWorkspace;
  let fileSystem: FileSystem;
  let notified: NotificationRequest[];

  beforeEach(() => {
    workspace = new FakeWorkspace();
    notified = [];
    TestBed.configureTestingModule({
      providers: [
        ApiRunner,
        { provide: ApiWorkspace, useValue: workspace },
        {
          provide: Notifications,
          useValue: { notify: (request: NotificationRequest): number => notified.push(request) },
        },
      ],
    });
    runner = TestBed.inject(ApiRunner);
    fileSystem = TestBed.inject(FileSystem);
  });

  it('open_showsTheOptionsOfARunOfTheFolder', () => {
    expect(runner.open('shop')).toBe(true);

    expect(runner.stage()).toBe('setup');
    expect(runner.target()).toEqual({ folderId: 'shop', name: 'Shop' });
  });

  it('open_ofNoSuchFolder_doesNothing', () => {
    expect(runner.open('missing')).toBe(false);
    expect(runner.stage()).toBe('closed');
  });

  it('start_sendsEachRequestThroughTheWorkspace_asTheUsers', async () => {
    runner.open('shop');
    workspace.reports.set('login', { assertions: [], tests: [{ name: 't', passed: true }] });

    const report: ApiRunReport | null = await runner.start();

    expect(workspace.sent.map((send) => `${send.id}:${send.origin}`)).toEqual([
      'login:user',
      'list:user',
    ]);
    expect(report?.steps.map((step) => [step.method, step.url, step.tests.length])).toEqual([
      ['GET', 'shown:https://api.example.com/login', 1],
      ['POST', 'shown:https://api.example.com/list', 0],
    ]);
    expect(runner.stage()).toBe('results');
    expect(runner.running()).toBe(false);
    expect(runner.planned()).toBe(2);
  });

  it('start_withTags_runsOnlyTheRequestsThatHaveOne', async () => {
    runner.open('shop');
    runner.tags.set('Smoke');

    await runner.start();

    expect(workspace.sent.map((send) => send.id)).toEqual(['login']);
  });

  it('start_withAFailedSend_keepsNoStaleResultsForIt', async () => {
    runner.open('shop');
    workspace.reports.set('login', { assertions: [], tests: [{ name: 'old', passed: true }] });
    workspace.answer = (id: string): HttpOutcome => ({
      kind: 'failure',
      id,
      message: 'ECONNREFUSED',
      cancelled: false,
      durationMs: 1,
    });

    const report: ApiRunReport | null = await runner.start();

    expect(report?.steps[0]).toMatchObject({ tests: [], error: 'ECONNREFUSED', passed: false });
  });

  it('start_withARequestDeletedMidRun_saysSo', async () => {
    runner.open('shop');
    workspace.answer = (): null => null;

    const report: ApiRunReport | null = await runner.start();

    expect(report?.steps[0].error).toContain('no longer');
  });

  it('start_withData_setsEachRowAsRuntimeVariables_thenPutsThemBack', async () => {
    vi.spyOn(fileSystem, 'pickPath').mockResolvedValue('/data/users.csv');
    vi.spyOn(fileSystem, 'readWithinLimit').mockResolvedValue({
      name: 'users.csv',
      content: 'user,kept\nann,no\nbob,no\n',
    } as FileInfo);
    runner.open('shop');
    await runner.chooseData();

    await runner.start();

    expect(runner.data()?.rows).toHaveLength(2);
    expect(workspace.sent.map((send) => send.runtime['user'])).toEqual([
      'ann',
      'ann',
      'bob',
      'bob',
    ]);
    expect(Object.fromEntries(workspace.runtime)).toEqual({ kept: 'yes' });
  });

  it('start_withData_keepsWhatAScriptSetSince', async () => {
    vi.spyOn(fileSystem, 'pickPath').mockResolvedValue('/data/users.json');
    vi.spyOn(fileSystem, 'readWithinLimit').mockResolvedValue({
      name: 'users.json',
      content: '[{"token":"from-data"}]',
    } as FileInfo);
    workspace.answer = (id: string): HttpOutcome => {
      workspace.runtime.set('token', 'from-script');
      return { ...aResponse(), id };
    };
    runner.open('shop');
    await runner.chooseData();

    await runner.start();

    expect(workspace.runtime.get('token')).toBe('from-script');
  });

  it('chooseData_withAFileThatCantBeUsed_saysWhy', async () => {
    vi.spyOn(fileSystem, 'pickPath').mockResolvedValue('/data/users.json');
    vi.spyOn(fileSystem, 'readWithinLimit').mockResolvedValue({
      name: 'users.json',
      content: '{}',
    } as FileInfo);

    await runner.chooseData();

    expect(runner.data()).toBeNull();
    expect(runner.dataError()).toContain('list of objects');
  });

  it('chooseData_withAFilePastTheLimit_refusesItUnread', async () => {
    vi.spyOn(fileSystem, 'pickPath').mockResolvedValue('/data/huge.csv');
    vi.spyOn(fileSystem, 'readWithinLimit').mockResolvedValue({
      path: '/data/huge.csv',
      tooLarge: true,
    } as never);

    await runner.chooseData();

    expect(runner.dataError()).toContain('10 MB');
  });

  it('start_recordsWhoseRunItWas', async () => {
    runner.open('shop');
    await runner.start();
    expect(runner.ranByAgent()).toBe(false);

    await runner.runForAgent('shop', { iterations: 1, delayMs: 0, bail: false, tags: [] });
    expect(runner.ranByAgent()).toBe(true);
  });

  it('chooseData_withAFileThatCantBeRead_saysSo', async () => {
    vi.spyOn(fileSystem, 'pickPath').mockResolvedValue('/data/gone.csv');
    vi.spyOn(fileSystem, 'readWithinLimit').mockResolvedValue(null);

    await runner.chooseData();

    expect(runner.dataError()).toContain('couldn');
  });

  it('chooseData_cancelled_changesNothing_andClearDataForgetsTheFile', async () => {
    vi.spyOn(fileSystem, 'pickPath').mockResolvedValue(null);

    await runner.chooseData();
    runner.clearData();

    expect(runner.data()).toBeNull();
    expect(runner.dataError()).toBeNull();
  });

  it('cancel_stopsTheRun_andTheRequestBeingSent', async () => {
    runner.open('shop');
    workspace.answer = (id: string): HttpOutcome => {
      runner.cancel();
      return { kind: 'failure', id, message: 'Cancelled', cancelled: true, durationMs: 0 };
    };

    const report: ApiRunReport | null = await runner.start();

    expect(report?.end).toBe('cancelled');
    expect(workspace.cancelled).toEqual(['login']);
  });

  it('runForAgent_sendsAsTheAgent_andShowsTheResults', async () => {
    const report: ApiRunReport | string = await runner.runForAgent('shop', {
      iterations: 1,
      delayMs: 0,
      bail: false,
      tags: [],
    });

    expect(typeof report).not.toBe('string');
    expect(workspace.sent.every((send) => send.origin === 'agent')).toBe(true);
    expect(runner.stage()).toBe('results');
  });

  it('runForAgent_ofNoSuchFolder_saysSo', async () => {
    const report: ApiRunReport | string = await runner.runForAgent('missing', {
      iterations: 1,
      delayMs: 0,
      bail: false,
      tags: [],
    });

    expect(report).toContain('missing');
  });

  it('runForAgent_whileARunIsUnderWay_refuses', async () => {
    let release: () => void = (): void => undefined;
    workspace.answer = (): HttpOutcome => aResponse();
    const held: Promise<void> = new Promise<void>((resolve: () => void): void => {
      release = resolve;
    });
    const original: (id: string, origin: SendOrigin) => Promise<HttpOutcome | null> =
      workspace.send.bind(workspace);
    workspace.send = async (id: string, origin: SendOrigin): Promise<HttpOutcome | null> => {
      await held;
      return original(id, origin);
    };
    runner.open('shop');
    const first: Promise<ApiRunReport | null> = runner.start();

    const second: ApiRunReport | string = await runner.runForAgent('shop', {
      iterations: 1,
      delayMs: 0,
      bail: false,
      tags: [],
    });
    release();
    await first;

    expect(second).toContain('already under way');
  });

  it('again_goesBackToTheOptions_andCloseClosesTheDialog', async () => {
    runner.open('shop');
    await runner.start();

    runner.again();
    expect(runner.stage()).toBe('setup');
    runner.close();
    expect(runner.stage()).toBe('closed');
  });

  it('saveReport_writesTheReportWhereTheUserChooses', async () => {
    runner.open('shop');
    await runner.start();
    const saveDialog: ReturnType<typeof vi.spyOn> = vi
      .spyOn(fileSystem, 'saveDialog')
      .mockResolvedValue('/out/shop.xml');
    const write: ReturnType<typeof vi.spyOn> = vi
      .spyOn(fileSystem, 'write')
      .mockResolvedValue({ success: true } satisfies FileWriteResult);

    expect(await runner.saveReport('junit')).toBe(true);

    expect(saveDialog).toHaveBeenCalledWith('Shop.junit.xml');
    expect(write).toHaveBeenCalledWith(
      '/out/shop.xml',
      expect.stringContaining('<testsuites name="Shop"'),
    );
  });

  it('saveReport_thatCantBeWritten_saysSo', async () => {
    runner.open('shop');
    await runner.start();
    vi.spyOn(fileSystem, 'saveDialog').mockResolvedValue('/out/shop.json');
    vi.spyOn(fileSystem, 'write').mockRejectedValue(new Error('disk full'));

    expect(await runner.saveReport('json')).toBe(false);

    expect(notified[0].severity).toBe('error');
  });

  it('saveReport_beforeARun_orCancelled_writesNothing', async () => {
    expect(await runner.saveReport('html')).toBe(false);
    runner.open('shop');
    await runner.start();
    vi.spyOn(fileSystem, 'saveDialog').mockResolvedValue(null);

    expect(await runner.saveReport('html')).toBe(false);
  });
});
