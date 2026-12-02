import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Settings } from '@shared/angular/services/settings/settings';
import { TileScrollMode } from '@shared/angular/services/settings/settings-registry';
import { MissionControlTiles } from './mission-control-tiles';

/**
 * A row of lanes laid out the way the dock draws Mission Control's (#1689): a scrolling split whose panes
 * each hold a tile, with the geometry jsdom cannot work out given by hand.
 */
interface FakeRow {
  /**
   * Gets the scrolling split.
   */
  readonly row: HTMLElement;

  /**
   * Gets each lane's tile, in order.
   */
  readonly tiles: readonly HTMLElement[];

  /**
   * Gets the arguments of each scroll the row was asked for.
   */
  readonly scrolls: ScrollToOptions[];

  /**
   * Gets the lanes each tile asked to be scrolled into view.
   */
  readonly intoView: HTMLElement[];
}

/**
 * Lays out a row of lanes, each 400 pixels wide, in a row 1000 pixels wide.
 * @param count How many lanes there are.
 * @param scrollLeft How far the row is scrolled.
 * @returns Returns the row.
 */
function layOut(count: number, scrollLeft: number = 0): FakeRow {
  const row: HTMLElement = document.createElement('div');
  row.className = 'split-panel--scrolls';
  const scrolls: ScrollToOptions[] = [];
  const intoView: HTMLElement[] = [];
  Object.defineProperty(row, 'clientWidth', { value: 1000, configurable: true });
  Object.defineProperty(row, 'scrollWidth', {
    get: (): number => count * 400 + (Number.parseFloat(row.style.paddingInlineEnd) || 0),
  });
  Object.defineProperty(row, 'scrollLeft', { value: scrollLeft });
  row.getBoundingClientRect = (): DOMRect => new DOMRect(300, 0, 1000, 800);
  row.scrollTo = ((options: ScrollToOptions): void => void scrolls.push(options)) as never;
  const tiles: HTMLElement[] = [];
  for (let index: number = 0; index < count; index += 1) {
    const lane: HTMLElement = document.createElement('app-split-pane');
    lane.getBoundingClientRect = (): DOMRect =>
      new DOMRect(300 + index * 400 - scrollLeft, 0, 400, 800);
    lane.scrollIntoView = (): void => void intoView.push(lane);
    const tile: HTMLElement = document.createElement('app-mission-control-agent-tile');
    lane.appendChild(tile);
    row.appendChild(lane);
    tiles.push(tile);
  }
  document.body.appendChild(row);
  return { row, tiles, scrolls, intoView };
}

describe('MissionControlTiles', () => {
  let tiles: MissionControlTiles;
  let mode: WritableSignal<TileScrollMode>;

  beforeEach(() => {
    mode = signal<TileScrollMode>('into-view');
    TestBed.configureTestingModule({
      providers: [
        MissionControlTiles,
        { provide: Settings, useValue: { missionControlTileScrollMode: mode } },
      ],
    });
    tiles = TestBed.inject(MissionControlTiles);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('reveal_scrollsTheAgentsLaneIntoView', () => {
    const fake: FakeRow = layOut(3);
    tiles.register('b', fake.tiles[1]);

    tiles.reveal('b');

    expect(fake.intoView).toEqual([fake.tiles[1].parentElement]);
  });

  it('reveal_whenNothingIsRegistered_doesNothing', () => {
    const fake: FakeRow = layOut(3);

    tiles.reveal('b');

    expect(fake.intoView).toEqual([]);
    expect(fake.scrolls).toEqual([]);
  });

  it('register_aLaterRegistrationWins_andTheStaleUnregisterDoesNothing', () => {
    const fake: FakeRow = layOut(3);
    const unregister: () => void = tiles.register('b', fake.tiles[0]);
    tiles.register('b', fake.tiles[1]);

    unregister();
    tiles.reveal('b');

    expect(fake.intoView).toEqual([fake.tiles[1].parentElement]);
  });

  it('unregister_dropsTheTile', () => {
    const fake: FakeRow = layOut(3);
    tiles.register('b', fake.tiles[1])();

    tiles.reveal('b');

    expect(fake.intoView).toEqual([]);
  });

  describe('aligned to the left', () => {
    beforeEach(() => {
      mode.set('absolute-left');
    });

    it('reveal_alignsTheLanesLeadingEdgeToTheRows', () => {
      const fake: FakeRow = layOut(4, 100);
      tiles.register('b', fake.tiles[1]);

      tiles.reveal('b');

      expect(fake.scrolls).toEqual([{ left: 400, behavior: 'smooth' }]);
      expect(fake.row.style.paddingInlineEnd).toBe('');
    });

    it('reveal_ofTheLastLane_makesRoomPastItSoItCanReachTheLeadingEdge', () => {
      const fake: FakeRow = layOut(4);
      tiles.register('d', fake.tiles[3]);

      tiles.reveal('d');

      // 1600 of lanes in a 1000-pixel row: the last starts at 1200, so 600 more lets it reach the edge.
      expect(fake.row.style.paddingInlineEnd).toBe('600px');
      expect(fake.scrolls).toEqual([{ left: 1200, behavior: 'smooth' }]);
    });

    it('clearRoom_takesAwayTheRoomARevealMade', () => {
      const fake: FakeRow = layOut(4);
      tiles.register('d', fake.tiles[3]);
      tiles.reveal('d');

      tiles.clearRoom();

      expect(fake.row.style.paddingInlineEnd).toBe('');
    });

    it('theRoom_goesWhenTheRowIsResized', () => {
      const observers: ResizeObserverCallback[] = [];
      const original: typeof ResizeObserver = globalThis.ResizeObserver;
      globalThis.ResizeObserver = class {
        public constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        public observe(): void {
          // Only the callback is driven here.
        }
        public disconnect(): void {
          // Nothing to let go of.
        }
        public unobserve(): void {
          // Nothing to let go of.
        }
      };
      try {
        const fake: FakeRow = layOut(4);
        tiles.register('d', fake.tiles[3]);
        tiles.reveal('d');
        expect(fake.row.style.paddingInlineEnd).toBe('600px');

        Object.defineProperty(fake.row, 'clientWidth', { value: 800 });
        observers[0]([], {} as ResizeObserver);

        expect(fake.row.style.paddingInlineEnd).toBe('');
      } finally {
        globalThis.ResizeObserver = original;
      }
    });

    it('reveal_whenTheLanesFit_makesNoRoom', () => {
      const fake: FakeRow = layOut(2);
      tiles.register('b', fake.tiles[1]);

      tiles.reveal('b');

      expect(fake.row.style.paddingInlineEnd).toBe('');
    });

    it('reveal_outsideARowOfLanes_scrollsIntoViewInstead', () => {
      const tile: HTMLElement = document.createElement('div');
      const intoView: Element[] = [];
      tile.scrollIntoView = (): void => void intoView.push(tile);
      document.body.appendChild(tile);
      tiles.register('x', tile);

      tiles.reveal('x');

      expect(intoView).toEqual([tile]);
    });
  });
});
