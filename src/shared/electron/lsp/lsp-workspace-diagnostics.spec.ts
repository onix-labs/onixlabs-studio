import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CancellationToken } from 'vscode-jsonrpc/node';

vi.mock('electron', () => ({ app: { getPath: (): string => '/tmp' } }));

const { WorkspaceDiagnosticsPull } = await import('./lsp-workspace-diagnostics');
type WorkspaceDocumentReport = import('./lsp-workspace-diagnostics').WorkspaceDocumentReport;

/**
 * One request the fake server was sent, with the means to answer it.
 */
interface SentRequest {
  readonly params: {
    previousResultIds: { uri: string; value: string }[];
    partialResultToken: string;
  };
  readonly token: CancellationToken;
  answer(result: unknown): void;
  fail(error: Error): void;
}

describe('WorkspaceDiagnosticsPull (#1144)', () => {
  let sent: SentRequest[];
  let delivered: (readonly WorkspaceDocumentReport[])[];
  let resets: number;
  let completions: number;

  /**
   * Builds a pull over a fake server that holds each request until the test answers it.
   * @param exists Says whether a file is on disk; every file is, unless the test says otherwise.
   * @returns Returns the pull.
   */
  function pull(
    exists: (filePath: string) => Promise<boolean> = (): Promise<boolean> => Promise.resolve(true),
  ): InstanceType<typeof WorkspaceDiagnosticsPull> {
    return new WorkspaceDiagnosticsPull(
      {
        sendRequest: (
          _method: string,
          params: unknown,
          token: CancellationToken,
        ): Promise<unknown> =>
          new Promise((resolve: (value: unknown) => void, reject: (error: Error) => void): void => {
            sent.push({
              params: params as SentRequest['params'],
              token,
              answer: resolve,
              fail: reject,
            });
          }),
      },
      (reports: readonly WorkspaceDocumentReport[], reset?: boolean, complete?: boolean): void => {
        if (reset === true) {
          resets += 1;
          return;
        }
        if (complete === true) {
          completions += 1;
          return;
        }
        delivered.push(reports);
      },
      '/root::csharp',
      exists,
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    delivered = [];
    resets = 0;
    completions = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('holdsOneRequest_deliversItsPartialResultsAsTheyCome_andOnlyForItsOwnToken', () => {
    const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull();
    subject.start();
    subject.start();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.params.previousResultIds).toEqual([]);
    const token: string = sent[0].params.partialResultToken;
    expect(subject.owns(token)).toBe(true);
    expect(subject.owns('someone-elses')).toBe(false);

    subject.partial({
      items: [
        { uri: 'file:///root/Broken.cs', kind: 'full', resultId: 'r1', items: [{ message: 'x' }] },
        { uri: 'file:///root/Bad.cs', kind: 'weird' },
      ],
    });

    expect(delivered).toEqual([
      [{ uri: 'file:///root/Broken.cs', kind: 'full', resultId: 'r1', items: [{ message: 'x' }] }],
    ]);
  });

  it('whenARequestCompletes_sendsTheNext_carryingTheResultIdentifiersItHolds', async () => {
    const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull();
    subject.start();
    subject.partial({
      items: [
        { uri: 'file:///root/A.cs', kind: 'full', resultId: 'a1', items: [] },
        { uri: 'file:///root/B.cs', kind: 'full', resultId: 'b0', items: [] },
      ],
    });

    sent[0].answer({
      items: [{ uri: 'file:///root/B.cs', kind: 'unchanged', resultId: 'b1' }],
    });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(sent).toHaveLength(2);
    // The request ran to its end, which is said once its last reports are delivered (#1182).
    expect(completions).toBe(1);
    expect(sent[1]?.params.previousResultIds).toEqual([
      { uri: 'file:///root/A.cs', value: 'a1' },
      { uri: 'file:///root/B.cs', value: 'b1' },
    ]);
    expect(subject.owns(sent[0].params.partialResultToken)).toBe(false);
  });

  it('aRefresh_cancelsTheOpenRequest_andSendsAnother_whoseLateAnswerTheOldOneCannotOvertake', async () => {
    const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull();
    subject.start();
    await vi.advanceTimersByTimeAsync(2_000);

    subject.refresh();

    expect(sent[0]?.token.isCancellationRequested).toBe(true);
    expect(sent).toHaveLength(2);
    sent[0].answer({ items: [{ uri: 'file:///root/Old.cs', kind: 'full', items: [] }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(delivered).toEqual([]);
    expect(sent).toHaveLength(2);
  });

  it('stopping_cancelsTheOpenRequest_andSendsNoMore', async () => {
    const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull();
    subject.start();

    subject.stop();
    sent[0].answer({ items: [] });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(sent[0]?.token.isCancellationRequested).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('retriesAFailedRequest_andGivesUpAfterThreeInARow', async () => {
    const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull();
    subject.start();

    for (let attempt: number = 0; attempt < 3; attempt++) {
      sent.at(-1)!.fail(new Error('boom'));
      await vi.advanceTimersByTimeAsync(5_000);
    }

    expect(sent).toHaveLength(3);
  });

  it('aClosedDocument_isForgotten_soTheNextPullReportsItInFull', async () => {
    const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull();
    subject.start();
    subject.partial({
      items: [
        { uri: 'file:///root/Broken.cs', kind: 'full', resultId: 'b1', items: [] },
        { uri: 'file:///root/A.cs', kind: 'full', resultId: 'a1', items: [] },
      ],
    });
    await vi.advanceTimersByTimeAsync(2_000);

    subject.refresh('file:///root/Broken.cs');

    expect(sent[1]?.params.previousResultIds).toEqual([{ uri: 'file:///root/A.cs', value: 'a1' }]);
  });

  it('aReset_forgetsEverything_tellsTheReceiverToDropWhatItHolds_andPullsAfresh', async () => {
    const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull();
    subject.start();
    subject.partial({
      items: [{ uri: 'file:///root/A.cs', kind: 'full', resultId: 'a1', items: [] }],
    });
    await vi.advanceTimersByTimeAsync(2_000);

    subject.reset();

    expect(resets).toBe(1);
    expect(sent[0]?.token.isCancellationRequested).toBe(true);
    expect(sent[1]?.params.previousResultIds).toEqual([]);
  });

  it('keepsEachDocumentsLatestFullReport_forAWindowThatAttachesLater_andDropsThemOnReset (#1182)', () => {
    const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull();
    subject.start();
    subject.partial({
      items: [
        { uri: 'file:///root/A.cs', kind: 'full', resultId: 'a1', items: [{ message: 'old' }] },
        { uri: 'file:///root/B.cs', kind: 'full', resultId: 'b1', items: [] },
      ],
    });
    subject.partial({
      items: [
        { uri: 'file:///root/A.cs', kind: 'full', resultId: 'a2', items: [{ message: 'new' }] },
        { uri: 'file:///root/B.cs', kind: 'unchanged', resultId: 'b1' },
      ],
    });

    // An unchanged report leaves the last full one standing.
    expect(subject.snapshot()).toEqual([
      { uri: 'file:///root/A.cs', kind: 'full', resultId: 'a2', items: [{ message: 'new' }] },
      { uri: 'file:///root/B.cs', kind: 'full', resultId: 'b1', items: [] },
    ]);

    subject.reset();
    expect(subject.snapshot()).toEqual([]);
  });

  describe('files gone from disk (#1760)', () => {
    /**
     * A diagnostic, as the server reports it.
     */
    const ERROR: unknown = { message: "The type 'LedgerException' could not be found" };

    /**
     * Holds the absolute paths of the files on disk.
     */
    let onDisk: Set<string>;

    /**
     * Says whether a file is on disk.
     * @param filePath The file's absolute path.
     * @returns Returns true when it is.
     */
    function exists(filePath: string): Promise<boolean> {
      return Promise.resolve(onDisk.has(filePath));
    }

    /**
     * Builds a full report with an error in it.
     * @param name The file's path beneath /root.
     * @param resultId The report's result identifier.
     * @returns Returns the report.
     */
    function broken(name: string, resultId: string = `${name}-1`): WorkspaceDocumentReport {
      return { uri: `file:///root/${name}`, kind: 'full', resultId, items: [ERROR] };
    }

    /**
     * Builds the empty full report that drops a file's diagnostics.
     * @param name The file's path beneath /root.
     * @returns Returns the report.
     */
    function dropped(name: string): WorkspaceDocumentReport {
      return { uri: `file:///root/${name}`, kind: 'full', items: [] };
    }

    beforeEach(() => {
      onDisk = new Set<string>();
    });

    it('aDeletedFile_hasItsErrorsDropped_isForgotten_andIsNotGivenToAWindowThatAttachesLater', async () => {
      onDisk.add('/root/Kept.cs');
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(exists);
      subject.start();
      subject.partial({ items: [broken('Gone.cs'), broken('Kept.cs')] });
      delivered = [];

      // The file watcher saw Gone.cs go; the server will never mention it again.
      subject.pathsChanged(['/root/Gone.cs']);
      await vi.advanceTimersByTimeAsync(0);

      expect(delivered).toEqual([[dropped('Gone.cs')]]);
      expect(subject.snapshot()).toEqual([broken('Kept.cs')]);
      sent[0].answer({ items: [] });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sent[1]?.params.previousResultIds).toEqual([
        { uri: 'file:///root/Kept.cs', value: 'Kept.cs-1' },
      ]);
    });

    it('aPullThatDeletesAFolderOfFiles_dropsEveryOneOfThem_inOneBatch', async () => {
      onDisk.add('/root/spikes/Refusal.cs');
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(exists);
      subject.start();
      subject.partial({
        items: [
          broken('spikes/292-root/LedgerException.cs'),
          broken('spikes/292-root/Errors/NotFound.cs'),
          broken('spikes/292-root/Ledger.cs'),
          broken('spikes/Refusal.cs'),
        ],
      });
      delivered = [];

      // A folder removed whole may be reported as the folder alone.
      subject.pathsChanged(['/root/spikes/292-root', '/root/README.md']);
      await vi.advanceTimersByTimeAsync(0);

      expect(delivered).toEqual([
        [
          dropped('spikes/292-root/LedgerException.cs'),
          dropped('spikes/292-root/Errors/NotFound.cs'),
          dropped('spikes/292-root/Ledger.cs'),
        ],
      ]);
      expect(subject.snapshot()).toEqual([broken('spikes/Refusal.cs')]);
    });

    it('aMovedFile_hasItsOldPathDropped_andItsNewPathsReportKept', async () => {
      onDisk.add('/root/Refusals/Refusal.cs');
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(exists);
      subject.start();
      subject.partial({ items: [broken('Refusal.cs')] });
      delivered = [];

      subject.pathsChanged(['/root/Refusal.cs', '/root/Refusals/Refusal.cs']);
      subject.partial({ items: [broken('Refusals/Refusal.cs')] });
      await vi.advanceTimersByTimeAsync(0);

      expect(delivered).toEqual([[broken('Refusals/Refusal.cs')], [dropped('Refusal.cs')]]);
      expect(subject.snapshot()).toEqual([broken('Refusals/Refusal.cs')]);
    });

    it('aFileDeletedThenRecreated_keepsTheReportItWasGivenSince', async () => {
      let answer: (present: boolean) => void = (): void => undefined;
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(
        (): Promise<boolean> =>
          new Promise<boolean>((resolve: (present: boolean) => void): void => {
            answer = resolve;
          }),
      );
      subject.start();
      subject.partial({ items: [broken('A.cs', 'a1')] });
      delivered = [];

      // Looked for while it was gone; it is back, and reported afresh, before the answer lands.
      subject.pathsChanged(['/root/A.cs']);
      subject.partial({ items: [broken('A.cs', 'a2')] });
      answer(false);
      await vi.advanceTimersByTimeAsync(0);

      expect(delivered).toEqual([[broken('A.cs', 'a2')]]);
      expect(subject.snapshot()).toEqual([broken('A.cs', 'a2')]);
    });

    it('aFileThatIsStillThere_keepsItsErrors', async () => {
      onDisk.add('/root/A.cs');
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(exists);
      subject.start();
      subject.partial({ items: [broken('A.cs')] });
      delivered = [];

      subject.pathsChanged(['/root/A.cs']);
      await vi.advanceTimersByTimeAsync(0);

      expect(delivered).toEqual([]);
      expect(subject.snapshot()).toEqual([broken('A.cs')]);
    });

    it('whenAPullCompletes_dropsHeldErrorsOfFilesNoLongerOnDisk_thoughNoWatcherSaidSo', async () => {
      onDisk.add('/root/Kept.cs');
      const looked: string[] = [];
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(
        (filePath: string): Promise<boolean> => {
          looked.push(filePath);
          return exists(filePath);
        },
      );
      subject.start();
      subject.partial({
        items: [
          broken('Gone.cs'),
          broken('Kept.cs'),
          { uri: 'file:///root/Clean.cs', kind: 'full', resultId: 'c1', items: [] },
        ],
      });
      delivered = [];

      sent[0].answer({ items: [] });
      await vi.advanceTimersByTimeAsync(0);

      expect(delivered).toEqual([[dropped('Gone.cs')]]);
      expect(subject.snapshot()).toEqual([
        broken('Kept.cs'),
        { uri: 'file:///root/Clean.cs', kind: 'full', resultId: 'c1', items: [] },
      ]);
      // Only a file with something to show is looked for: the check stays as cheap as the problems.
      expect(looked).toEqual(['/root/Gone.cs', '/root/Kept.cs']);
    });

    it('theCheckOnCompletion_runsAtMostOnceEveryThirtySeconds', async () => {
      onDisk.add('/root/A.cs');
      const looked: string[] = [];
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(
        (filePath: string): Promise<boolean> => {
          looked.push(filePath);
          return exists(filePath);
        },
      );
      subject.start();
      subject.partial({ items: [broken('A.cs')] });

      // A server that answers at once completes a pull every two seconds.
      for (let answered: number = 0; answered < 5; answered++) {
        sent.at(-1)!.answer({ items: [] });
        await vi.advanceTimersByTimeAsync(2_000);
      }
      expect(looked).toEqual(['/root/A.cs']);

      await vi.advanceTimersByTimeAsync(30_000);
      sent.at(-1)!.answer({ items: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(looked).toEqual(['/root/A.cs', '/root/A.cs']);
    });

    it('aFileDroppedThenRestoredUnchanged_whileARequestCarriedItsResultIdentifier_comesBackInFull', async () => {
      onDisk.add('/root/A.cs');
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(exists);
      subject.start();
      subject.partial({ items: [broken('A.cs', 'a1')] });
      sent[0].answer({ items: [] });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sent[1]?.params.previousResultIds).toEqual([
        { uri: 'file:///root/A.cs', value: 'a1' },
      ]);

      // `git switch` takes A away, and `git switch -` puts it back as it was.
      onDisk.delete('/root/A.cs');
      subject.pathsChanged(['/root/A.cs']);
      await vi.advanceTimersByTimeAsync(0);
      onDisk.add('/root/A.cs');
      // The request sent while A was held is answered: A has not changed since a1.
      subject.partial({ items: [{ uri: 'file:///root/A.cs', kind: 'unchanged', resultId: 'a1' }] });
      await vi.advanceTimersByTimeAsync(2_000);

      // The pull is sent again, asking for A in full, so its errors come back.
      expect(sent[1]?.token.isCancellationRequested).toBe(true);
      expect(sent.at(-1)?.params.previousResultIds).toEqual([]);
      sent.at(-1)!.answer({ items: [broken('A.cs', 'a2')] });
      await vi.advanceTimersByTimeAsync(0);
      expect(subject.snapshot()).toEqual([broken('A.cs', 'a2')]);
    });

    it('anUnchangedAnswerForADroppedFile_atTheEndOfARequest_hasTheNextOneAskForItInFull', async () => {
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(exists);
      subject.start();
      subject.partial({ items: [broken('A.cs', 'a1')] });
      subject.pathsChanged(['/root/A.cs']);
      await vi.advanceTimersByTimeAsync(0);
      onDisk.add('/root/A.cs');

      sent[0].answer({ items: [{ uri: 'file:///root/A.cs', kind: 'unchanged', resultId: 'a1' }] });
      await vi.advanceTimersByTimeAsync(2_000);

      expect(sent).toHaveLength(2);
      expect(sent[1]?.params.previousResultIds).toEqual([]);
    });

    it('aCheckStillLookingWhenThePullStops_dropsNothing', async () => {
      let answer: (present: boolean) => void = (): void => undefined;
      const subject: InstanceType<typeof WorkspaceDiagnosticsPull> = pull(
        (): Promise<boolean> =>
          new Promise<boolean>((resolve: (present: boolean) => void): void => {
            answer = resolve;
          }),
      );
      subject.start();
      subject.partial({ items: [broken('A.cs')] });
      delivered = [];

      subject.pathsChanged(['/root/A.cs']);
      // The session ends (or restarts under the same id) before the look comes back.
      subject.stop();
      answer(false);
      await vi.advanceTimersByTimeAsync(0);

      expect(delivered).toEqual([]);
    });
  });
});
