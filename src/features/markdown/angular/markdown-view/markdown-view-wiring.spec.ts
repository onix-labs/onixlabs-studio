import {
  ChangeDetectionStrategy,
  Component,
  forwardRef,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  WritableSignal,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { history, undoDepth } from '@milkdown/kit/prose/history';
import { Schema } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { MockInstance } from 'vitest';

import { MarkdownDocument } from '@features/markdown/angular/markdown-document/markdown-document';
import { MarkdownPanels } from '@features/markdown/angular/markdown-panels/markdown-panels';
import { Review } from '@features/markdown/angular/markdown-review/markdown-review';
import { MarkdownStatus } from '@features/markdown/angular/markdown-status/markdown-status';
import { Documents } from '@shared/angular/services/documents/documents';
import { AgentHosts } from '@shared/angular/services/agent-hosts/agent-hosts';
import { TabDocks } from '@shared/angular/services/dock-layout/tab-docks';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { MarkdownCommands } from '@shared/angular/services/markdown-commands/markdown-commands';
import { MarkdownView } from './markdown-view';

/**
 * The smallest schema a selection needs.
 */
const schema: Schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'text*' },
    text: {},
  },
});

/**
 * A view as far as the markdown view reads one.
 */
interface StateHolder {
  state: EditorState;
}

/**
 * Stands in for the document composition, which would boot Crepe: a pane over a real editor state.
 */
@Component({
  selector: 'app-markdown-document',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: MarkdownDocument, useExisting: forwardRef((): unknown => StubMarkdownDocument) },
  ],
})
class StubMarkdownDocument {
  public readonly documentId: InputSignal<string> = input.required<string>();
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);
  public readonly ready: OutputEmitterRef<void> = output<void>();
  public readonly contentChange: OutputEmitterRef<void> = output<void>();
  public readonly stateChange: OutputEmitterRef<EditorState> = output<EditorState>();
  public readonly scroller: HTMLElement = document.createElement('div');
  public readonly state: EditorState = EditorState.create({
    doc: schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('one two')]),
      schema.node('paragraph', null, [schema.text('three')]),
    ]),
    plugins: [history()],
  });

  public view: StateHolder | null = { state: this.state };

  public getPane(): unknown {
    return {
      getEditorView: (): EditorView | null => this.view as unknown as EditorView | null,
      getScrollContainer: (): HTMLElement => this.scroller,
    };
  }
}

describe('MarkdownView, around its document', () => {
  let fixture: ComponentFixture<MarkdownView>;

  /**
   * Selects a range of the stub document.
   */
  function selection(from: number, to: number): TextSelection {
    return TextSelection.create(core().state.doc, from, to);
  }

  beforeEach(() => localStorage.clear());

  /**
   * Gets the stub document.
   */
  function core(): StubMarkdownDocument {
    const found: unknown = fixture.debugElement.query(
      (element: { componentInstance: unknown }): boolean =>
        element.componentInstance instanceof StubMarkdownDocument,
    )?.componentInstance;
    if (!(found instanceof StubMarkdownDocument)) {
      throw new Error('The document did not render');
    }
    return found;
  }

  /**
   * Renders the view.
   */
  async function render(active: boolean = true, ready: boolean = true): Promise<void> {
    fixture = TestBed.createComponent(MarkdownView);
    fixture.componentRef.setInput('tabId', 'tab-1');
    fixture.componentRef.setInput('isActive', active);
    fixture.detectChanges();
    if (ready) {
      core().ready.emit();
    }
    await fixture.whenStable();
  }

  beforeEach(() => {
    TestBed.overrideComponent(MarkdownView, {
      remove: { imports: [MarkdownDocument] },
      add: { imports: [StubMarkdownDocument] },
    });
    TestBed.inject(Documents).ensure('tab-1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('commands', () => {
    it('ready_whileActive_handsTheRibbonToThisDocument', async () => {
      await render();

      expect(TestBed.inject(MarkdownCommands).hasActiveEditor()).toBe(true);
    });

    it('ready_whileInactive_registersNothing', async () => {
      await render(false);

      expect(TestBed.inject(MarkdownCommands).hasActiveEditor()).toBe(false);
    });

    it('losingActivation_handsTheRibbonBack', async () => {
      await render();
      const deactivate: MockInstance<Keybindings['deactivate']> = vi.spyOn(
        TestBed.inject(Keybindings),
        'deactivate',
      );

      fixture.componentRef.setInput('isActive', false);
      await fixture.whenStable();

      expect(TestBed.inject(MarkdownCommands).hasActiveEditor()).toBe(false);
      expect(deactivate).toHaveBeenCalledWith('tab-1');
    });

    it('activation_beforeThePaneIsReady_waitsForIt', async () => {
      await render(true, false);
      expect(TestBed.inject(MarkdownCommands).hasActiveEditor()).toBe(false);

      core().ready.emit();
      await fixture.whenStable();

      expect(TestBed.inject(MarkdownCommands).hasActiveEditor()).toBe(true);
    });

    it('keybindings_toggleFindAndSaveAs', async () => {
      const bound: MockInstance<Keybindings['register']> = vi.spyOn(
        TestBed.inject(Keybindings),
        'register',
      );
      const toggle: MockInstance<MarkdownPanels['toggle']> = vi.spyOn(
        TestBed.inject(MarkdownPanels),
        'toggle',
      );
      const saveAs: MockInstance<Documents['saveActiveAs']> = vi
        .spyOn(TestBed.inject(Documents), 'saveActiveAs')
        .mockResolvedValue(true);
      await render();

      for (const binding of bound.mock.calls[0]?.[1] ?? []) {
        binding.command();
      }

      expect(toggle).toHaveBeenCalledWith('find');
      expect(saveAs).toHaveBeenCalledOnce();
    });
  });

  describe('editing', () => {
    it('contentChange_refreshesTheHistoryStateAndTellsTheReview', async () => {
      await render();
      const notify: MockInstance<Review['notifySourceChanged']> = vi.spyOn(
        TestBed.inject(Review),
        'notifySourceChanged',
      );
      const edited: EditorState = core().state.apply(core().state.tr.insertText('edit ', 1));
      core().view = { state: edited };
      expect(undoDepth(edited)).toBe(1);

      core().contentChange.emit();

      expect(TestBed.inject(MarkdownCommands).canUndo()).toBe(true);
      expect(notify).toHaveBeenCalledOnce();
    });

    it('contentChange_whileInactive_isIgnored', async () => {
      await render(false);
      const notify: MockInstance<Review['notifySourceChanged']> = vi.spyOn(
        TestBed.inject(Review),
        'notifySourceChanged',
      );

      core().contentChange.emit();

      expect(notify).not.toHaveBeenCalled();
    });

    it('historyRead_duringTheFirstLoad_doesNotReachTheTransaction', async () => {
      await render(true, false);
      // A state without the history plugin, as during the initial content transaction.
      core().view = { state: EditorState.create({ schema }) };

      core().ready.emit();
      await fixture.whenStable();

      expect(TestBed.inject(MarkdownCommands).canUndo()).toBe(false);
    });

    it('recreatedEditor_refreshesItsDerivedState', async () => {
      await render();
      const notify: MockInstance<Review['notifySourceChanged']> = vi.spyOn(
        TestBed.inject(Review),
        'notifySourceChanged',
      );

      core().ready.emit();

      expect(notify).toHaveBeenCalledOnce();
    });
  });

  describe('status', () => {
    /**
     * Reads what the status strip would show.
     */
    function published(): unknown {
      return fixture.debugElement.injector.get(MarkdownStatus).context();
    }

    it('beforeThePaneIsReady_publishesNothing', async () => {
      await render(true, false);

      expect(published()).toBeNull();
    });

    it('ready_publishesTheTextTheEditorShows', async () => {
      await render();

      expect(published()).toMatchObject({ text: 'one two\nthree', selectedText: null });
    });

    it('selection_publishesTheSelectedText', async () => {
      await render();

      core().stateChange.emit(core().state.apply(core().state.tr.setSelection(selection(1, 4))));

      expect(published()).toMatchObject({ selectedText: 'one' });
    });

    it('stateChange_publishesTheHistoryOfTheStateItBrings_notTheViewsOlderOne', async () => {
      await render();
      const edited: EditorState = core().state.apply(core().state.tr.insertText('edit ', 1));

      core().stateChange.emit(edited);

      expect(TestBed.inject(MarkdownCommands).canUndo()).toBe(true);
    });

    it('stateChange_publishesTheFormatAtTheSelection', async () => {
      await render();

      core().stateChange.emit(core().state.apply(core().state.tr.setSelection(selection(1, 4))));

      expect(TestBed.inject(MarkdownCommands).activeFormat()).toMatchObject({
        blockType: 'paragraph',
        bold: false,
      });
    });

    it('selection_whileInactive_stillCounts_butLeavesTheRibbonAlone', async () => {
      await render(false);
      const setFormat: MockInstance<MarkdownCommands['setActiveFormat']> = vi.spyOn(
        TestBed.inject(MarkdownCommands),
        'setActiveFormat',
      );

      core().stateChange.emit(core().state.apply(core().state.tr.setSelection(selection(1, 4))));

      expect(published()).toMatchObject({ selectedText: 'one' });
      expect(setFormat).not.toHaveBeenCalled();
    });

    it('withoutAnEditorDocument_fallsBackToTheSource', async () => {
      await render(true, false);
      core().view = null;
      TestBed.inject(Documents).setContent('tab-1', '# source');

      core().ready.emit();
      await fixture.whenStable();

      expect(published()).toMatchObject({ text: '# source' });
    });
  });

  describe('going away', () => {
    it('destroy_forgetsTheCommandsAndTheDock', async () => {
      await render();
      const docks: TabDocks = TestBed.inject(TabDocks);
      docks.open('tab-1', 'outline');
      expect(docks.isOpen('tab-1', 'outline')).toBe(true);

      fixture.destroy();

      expect(TestBed.inject(MarkdownCommands).hasActiveEditor()).toBe(false);
      expect(docks.isOpen('tab-1', 'outline')).toBe(false);
    });

    it('destroy_beforeThePaneWasReady_doesNotThrow', async () => {
      await render(true, false);

      expect((): void => {
        fixture.destroy();
      }).not.toThrow();
    });
  });

  describe('the panels', () => {
    /**
     * Reads what is written on the dock's tabs.
     * @returns Returns the labels, in order.
     */
    function tabs(): readonly string[] {
      return [...(fixture.nativeElement as HTMLElement).querySelectorAll('.dock-tab__label')].map(
        (label: Element): string => (label.textContent ?? '').trim(),
      );
    }

    it('areTabbedTogether_asTheRibbonOpensThem', async () => {
      await render();
      const panels: MarkdownPanels = TestBed.inject(MarkdownPanels);

      panels.toggle('reader');
      panels.toggle('outline');
      await fixture.whenStable();

      expect(tabs()).toEqual(['Outline', 'Reader']);
      expect([...panels.active()]).toEqual(['outline', 'reader']);
    });

    it('theAgent_isRegistered_whetherOrNotItsPanelIsOpen', async () => {
      await render();

      expect(TestBed.inject(AgentHosts).hosts()[0]?.tabId).toBe('tab-1');
    });

    it('find_keepsWhatWasTyped_behindAnotherTab_andForgetsItOnceClosed', async () => {
      await render();
      const panels: MarkdownPanels = TestBed.inject(MarkdownPanels);
      const host: HTMLElement = fixture.nativeElement as HTMLElement;
      core().view = null;
      const parts: { findText: WritableSignal<string> } = fixture.componentInstance as never;
      panels.open('find');
      await fixture.whenStable();
      parts.findText.set('needle');
      await fixture.whenStable();

      panels.open('outline');
      await fixture.whenStable();
      expect(host.querySelector('app-find-panel')).toBeNull();
      panels.open('find');
      await fixture.whenStable();
      expect(
        host.querySelector<HTMLInputElement>('app-find-panel .find-panel__input input')?.value,
      ).toBe('needle');

      panels.close('find');
      await fixture.whenStable();
      expect(parts.findText()).toBe('');
    });
  });
});
