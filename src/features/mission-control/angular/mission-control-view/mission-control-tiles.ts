import { inject, Injectable } from '@angular/core';
import { Settings } from '@shared/angular/services/settings/settings';
import { TileScrollMode } from '@shared/angular/services/settings/settings-registry';

/**
 * A view-scoped registry mapping each live agent host id to its rendered tile element, so the Agents
 * list can scroll an agent's group into view. Provided at the
 * {@link import('./mission-control-view').MissionControlView} level: every tile registers its root
 * element on mount and unregisters on destroy, and the list calls {@link reveal} when a row is clicked.
 * Scoping it to the view keeps the element references tied to this Mission Control instance and
 * collected with it.
 *
 * The groups are lanes of the view's dock (#1689), which scroll sideways once they reach their minimum
 * width. The scroll follows the `missionControl.tileScrollMode` setting: `into-view` performs the minimal
 * scroll to reveal the group; `absolute-left` aligns the group's leading edge to the start of the row. In
 * `absolute-left` mode the row is given just enough room past its last group for the one revealed to
 * reach the leading edge, leaving the empty space at the end that left-alignment implies.
 */
@Injectable()
export class MissionControlTiles {
  /**
   * Holds the settings service the scroll mode is read from.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the registered tile elements, keyed by host id.
   */
  private readonly elements: Map<string, HTMLElement> = new Map<string, HTMLElement>();

  /**
   * Registers a host's tile element, returning a function that unregisters it. A later registration for
   * the same id wins; the unregister is a no-op if the entry has already been replaced.
   * @param id The host id the tile mirrors.
   * @param element The tile's root element.
   * @returns Returns the unregister function.
   */
  public register(id: string, element: HTMLElement): () => void {
    this.elements.set(id, element);
    return (): void => {
      if (this.elements.get(id) === element) {
        this.elements.delete(id);
      }
    };
  }

  /**
   * Scrolls the group of the given host id into view within the row, following the configured scroll
   * mode. A no-op if the agent's group is not shown.
   * @param id The host id whose group to reveal.
   */
  public reveal(id: string): void {
    const element: HTMLElement | undefined = this.elements.get(id);
    if (element === undefined) {
      return;
    }
    const lane: HTMLElement | null = element.closest<HTMLElement>('app-split-pane');
    const row: HTMLElement | null = element.closest<HTMLElement>('.split-panel--scrolls');
    if (this.scrollMode() !== 'absolute-left' || lane === null || row === null) {
      (lane ?? element).scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      return;
    }
    // Make room past the last group first, so even the last can be scrolled to the leading edge, then
    // align this group's leading edge to the row's.
    const offset: number =
      lane.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
    const padding: number = Number.parseFloat(row.style.paddingInlineEnd) || 0;
    const content: number = row.scrollWidth - padding;
    const room: number = Math.max(0, row.clientWidth - (content - offset));
    row.style.paddingInlineEnd = content > row.clientWidth && room > 0 ? `${room}px` : '';
    row.scrollTo({ left: offset, behavior: 'smooth' });
  }

  /**
   * Reads the current scroll mode from settings.
   * @returns Returns the configured scroll mode.
   */
  private scrollMode(): TileScrollMode {
    return this.settings.missionControlTileScrollMode();
  }
}
