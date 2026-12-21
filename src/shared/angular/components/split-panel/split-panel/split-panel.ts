import {
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChildren,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
} from '@angular/core';
import { SPLIT_CONTEXT, SPLIT_PART, SplitContext } from '../split-context';
import { SplitDirection } from '../split-direction';
import type { SplitDivider } from '../split-divider/split-divider';
import { SplitPane } from '../split-pane/split-pane';

/**
 * Represents a split: a row or column of {@link SplitPane}s, with a
 * {@link import('../split-divider/split-divider').SplitDivider} placed between each pair the user may
 * resize. The panes and dividers are the host's own content, in order:
 *
 * ```html
 * <app-split-panel dir="col" (sharesChange)="onShares($event)">
 *   <app-split-pane [share]="shares()[0]">…</app-split-pane>
 *   <app-split-divider />
 *   <app-split-pane [share]="shares()[1]">…</app-split-pane>
 * </app-split-panel>
 * ```
 *
 * Panes sized by share hold no state: dragging a divider between two of them sizes them live and reports
 * every pane's share on release, and the host gives them back through the panes' inputs. A pane sized in
 * pixels keeps its own size, and remembers it under {@link sizesKey} when there is one.
 */
@Component({
  selector: 'app-split-panel',
  templateUrl: './split-panel.html',
  styleUrl: './split-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: SPLIT_CONTEXT, useExisting: SplitPanel }],
  host: {
    '[class.split-panel--row]': "dir() === 'row'",
    '[class.split-panel--col]': "dir() === 'col'",
    '[class.split-panel--scrolls]': 'scrolls()',
  },
})
export class SplitPanel implements SplitContext {
  /**
   * Gets the orientation in which the panes are laid out.
   */
  public readonly dir: InputSignal<SplitDirection> = input.required<SplitDirection>();

  /**
   * Gets the key the panes' pixel sizes are remembered under, shared by every split of one kind: a new
   * split starts at the sizes last set under its key, and the ones already open keep their own. Null
   * remembers nothing.
   */
  public readonly sizesKey: InputSignal<string | null> = input<string | null>(null);

  /**
   * Gets whether the split scrolls rather than squeezing its panes (#1689). The panes sized by share
   * share the room while it is enough for their minimums, and keep their minimums once it is not, the
   * split scrolling to show them. A divider sizes the pane before it in pixels, which it then keeps.
   */
  public readonly scrolls: InputSignal<boolean> = input<boolean>(false);

  /**
   * Emits every pane's share, in order, when a divider between two panes sized by share is released.
   */
  public readonly sharesChange: OutputEmitterRef<readonly number[]> = output<readonly number[]>();

  /**
   * Emits when a divider starts to be dragged.
   */
  public readonly resizeStart: OutputEmitterRef<void> = output<void>();

  /**
   * Emits when a divider's drag ends, always once for each start: before {@link sharesChange} when it
   * was released, and alone when the divider went away under the pointer.
   */
  public readonly resizeEnd: OutputEmitterRef<void> = output<void>();

  /**
   * Gets the split's panes and dividers, in order.
   */
  public readonly parts: Signal<readonly (SplitPane | SplitDivider)[]> =
    contentChildren(SPLIT_PART);

  /**
   * Gets the split's panes, in order.
   */
  public readonly panes: Signal<readonly SplitPane[]> = computed((): readonly SplitPane[] =>
    this.parts().filter(
      (part: SplitPane | SplitDivider): part is SplitPane => part instanceof SplitPane,
    ),
  );

  /**
   * Gets the pane that takes the room left over in a split that scrolls, or null when one sized by share
   * does.
   */
  private readonly filler: Signal<SplitPane | null> = computed((): SplitPane | null => {
    if (!this.scrolls()) {
      return null;
    }
    const shown: readonly SplitPane[] = this.panes().filter((pane: SplitPane): boolean =>
      pane.visible(),
    );
    return shown.some((pane: SplitPane): boolean => !pane.sized())
      ? null
      : (shown[shown.length - 1] ?? null);
  });

  /**
   * Determines whether a pane sized in pixels also takes the room left over.
   * @param pane The pane.
   * @returns Returns true when it does.
   */
  public fills(pane: SplitPane): boolean {
    return this.filler() === pane;
  }
}
