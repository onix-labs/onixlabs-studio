import { beforeEach, describe, expect, it } from 'vitest';
import { computed, Signal, signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DockFocus } from '@shared/angular/services/dock-layout/dock-focus';
import { DockPanelRegistry } from '@shared/angular/services/dock-layout/dock-panel-registry';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { DatabaseWorkspace } from '../database-workspace/database-workspace';
import { ExportFormat } from '../database-export/result-export';
import { DatabaseQueryOpener, QueryResultActions } from './database-query-opener';

/**
 * A panel's result actions, recording what the ribbon asked of it.
 */
class RecordingActions implements QueryResultActions {
  /**
   * Holds every action taken, in order.
   */
  public readonly calls: string[] = [];

  public readonly canExport: WritableSignal<boolean> = signal<boolean>(false);
  public readonly canCopy: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Records an export.
   * @param format The format.
   */
  public exportResult(format: ExportFormat): void {
    this.calls.push(`export:${format}`);
  }

  /**
   * Records a copy.
   * @param header Whether a header row came first.
   */
  public copyRows(header: boolean): void {
    this.calls.push(header ? 'copyWithHeader' : 'copy');
  }
}

describe('DatabaseQueryOpener results', () => {
  let opener: DatabaseQueryOpener;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        DatabaseQueryOpener,
        { provide: DockPanelRegistry, useValue: {} },
        { provide: DockState, useValue: {} },
        { provide: DockFocus, useValue: {} },
        { provide: DatabaseWorkspace, useValue: {} },
      ],
    });
    opener = TestBed.inject(DatabaseQueryOpener);
  });

  it('results_followAPanelAttachingAndDetaching_reactively', () => {
    const actions: RecordingActions = new RecordingActions();
    const canExport: Signal<boolean> = computed(
      (): boolean => opener.results('q1')?.canExport() ?? false,
    );
    expect(canExport()).toBe(false);

    const detach: () => void = opener.attachResults('q1', actions);
    actions.canExport.set(true);
    expect(canExport()).toBe(true);

    detach();
    expect(canExport()).toBe(false);
  });

  it('results_reachThePanelsOwnActions', () => {
    const actions: RecordingActions = new RecordingActions();
    opener.attachResults('q1', actions);

    opener.results('q1')?.exportResult('md');
    opener.results('q1')?.copyRows(true);

    expect(actions.calls).toEqual(['export:md', 'copyWithHeader']);
    expect(opener.results('q2')).toBeUndefined();
  });

  it('detach_ofAStalePanel_keepsTheOneThatReplacedIt', () => {
    // A panel destroyed after its replacement attached must not unhook the replacement.
    const first: RecordingActions = new RecordingActions();
    const second: RecordingActions = new RecordingActions();
    const detachFirst: () => void = opener.attachResults('q1', first);
    opener.attachResults('q1', second);

    detachFirst();

    expect(opener.results('q1')).toBe(second);
  });
});
