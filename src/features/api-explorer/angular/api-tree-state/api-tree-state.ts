import { Service, signal, WritableSignal } from '@angular/core';
import { ApiAddedFolder } from '../api-workspace/api-workspace';

/**
 * Remembers how the API Explorer tree is unfolded, for as long as the tab is open.
 *
 * The tree is a dock panel, and the dock destroys a panel when a sibling is shown or the layout is
 * rebuilt. Held in the panel, the folds were lost each time, and every folder came back open. Held
 * here, at the view's level, a folded folder stays folded.
 */
@Service()
export class ApiTreeState {
  /**
   * Holds the ids of the unfolded rows.
   */
  public readonly expanded: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  /**
   * Holds whether the tree has been shown in this tab and has decided what starts unfolded.
   */
  public started: boolean = false;

  /**
   * Holds the addition the tree last unfolded and selected, so a tree made again does not take the
   * same addition for a new one.
   */
  public handled: ApiAddedFolder | null = null;
}
