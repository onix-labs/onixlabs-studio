import { Locator } from '@playwright/test';

/**
 * Measures how a conversation bubble is drawn (#1609 item 10): whether anything in it reaches past its
 * edges or past the column it sits in, and how well each kind of text in it reads against what it
 * sits on. Shared by the bubble visuals suite and any suite that adds content to a bubble.
 */

/**
 * The least contrast WCAG's AA level asks of ordinary text.
 */
export const AA_CONTRAST: number = 4.5;

/**
 * What a bubble's measurement found.
 */
export interface BubbleReport {
  /**
   * Gets the bubble's width, in pixels.
   */
  readonly width: number;

  /**
   * Gets how far, in pixels, the bubble reaches past the column it sits in, on either side; 0 or
   * less when it stays inside.
   */
  readonly pastColumn: number;

  /**
   * Gets whether the transcript scrolls sideways, which nothing in it should make it do.
   */
  readonly transcriptScrollsSideways: boolean;

  /**
   * Gets whether the bubble's code block scrolls sideways to show its wide line, rather than clipping
   * it or growing past the bubble.
   */
  readonly codeScrolls: boolean;

  /**
   * Gets the elements that reach past the bubble, or past an ancestor that clips them, so they cannot
   * be seen whole: each as its tag and classes, with how far it reaches, in pixels.
   */
  readonly bleeding: readonly string[];

  /**
   * Gets the lowest contrast found for each kind of text in the bubble, by kind.
   */
  readonly contrast: Readonly<Record<string, number>>;

  /**
   * Gets, for each kind of text, the colours of its lowest contrast: the text's over what it sits on,
   * so a failure says what to change.
   */
  readonly colours: Readonly<Record<string, string>>;

  /**
   * Gets what the measurement could not read (a colour in an unknown form, or text with no opaque
   * background behind it), which would otherwise pass unnoticed.
   */
  readonly unreadable: readonly string[];
}

/**
 * Measures a bubble. The column is the element the bubble is laid out in: a request's message body, or
 * a reply's row.
 * @param bubble The bubble.
 * @param column A selector for the bubble's column, matched from the bubble upwards.
 * @returns Returns what the measurement found.
 */
export function measureBubble(bubble: Locator, column: string): Promise<BubbleReport> {
  return bubble.evaluate((element: Element, columnSelector: string): BubbleReport => {
    const unreadable: string[] = [];

    /**
     * Reads a computed colour into red, green and blue (0–255) and alpha (0–1). A translucent mix is
     * computed as `color(srgb r g b / a)` in 0–1 channels; anything else as `rgb()` or `rgba()`.
     * @param value The computed colour.
     * @returns Returns the channels.
     */
    const parse: (value: string) => number[] = (value: string): number[] => {
      const srgb: RegExpExecArray | null =
        /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/.exec(value);
      if (srgb !== null) {
        return [
          Number(srgb[1]) * 255,
          Number(srgb[2]) * 255,
          Number(srgb[3]) * 255,
          Number(srgb[4] ?? 1),
        ];
      }
      const rgb: RegExpExecArray | null =
        /^rgba?\(([\d.]+),? ([\d.]+),? ([\d.]+)(?:[,/] ?([\d.]+))?\)$/.exec(value);
      if (rgb !== null) {
        return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Number(rgb[4] ?? 1)];
      }
      unreadable.push(value);
      return [0, 0, 0, 0];
    };

    /**
     * Lays a colour over an opaque one.
     * @param top The colour on top, with its alpha.
     * @param under The opaque colour under it.
     * @returns Returns the opaque colour seen.
     */
    const over: (top: number[], under: number[]) => number[] = (
      top: number[],
      under: number[],
    ): number[] => [
      ...[0, 1, 2].map((i: number): number => top[i] * top[3] + under[i] * (1 - top[3])),
      1,
    ];

    /**
     * Gets how opaque an element is drawn: its own opacity times that of every ancestor, since an
     * element fades everything inside it, background and text alike.
     * @param from The element.
     * @returns Returns the opacity, 0–1.
     */
    const opacityOf: (from: Element) => number = (from: Element): number => {
      let opacity: number = 1;
      for (let at: Element | null = from; at !== null; at = at.parentElement) {
        opacity *= Number(getComputedStyle(at).opacity);
      }
      return opacity;
    };

    /**
     * Works out the opaque colour behind an element, laying every translucent background between it
     * and the nearest opaque one over each other. A background counts as opaque only when nothing
     * fades it, so one inside a faded ancestor lets what is under it show through.
     * @param from The element.
     * @returns Returns the colour behind it, or null when no opaque background was found, which is
     * reported as unreadable rather than guessed at.
     */
    const backdrop: (from: Element) => number[] | null = (from: Element): number[] | null => {
      const layers: number[][] = [];
      for (let at: Element | null = from; at !== null; at = at.parentElement) {
        const colour: number[] = parse(getComputedStyle(at).backgroundColor);
        const alpha: number = colour[3] * opacityOf(at);
        if (alpha > 0) {
          layers.push([colour[0], colour[1], colour[2], alpha]);
        }
        if (alpha >= 1) {
          const opaque: number[] = layers.pop()!;
          return layers.reduceRight(
            (under: number[], layer: number[]): number[] => over(layer, under),
            opaque,
          );
        }
      }
      return null;
    };

    /**
     * Gets a colour's relative luminance, as WCAG defines it.
     * @param rgb The colour.
     * @returns Returns its luminance, 0–1.
     */
    const luminance: (rgb: number[]) => number = (rgb: number[]): number => {
      const linear: number[] = rgb.slice(0, 3).map((channel: number): number => {
        const c: number = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };

    /**
     * Gets the contrast between two opaque colours, as WCAG defines it.
     * @param a One colour.
     * @param b The other.
     * @returns Returns the ratio, 1–21.
     */
    const contrast: (a: number[], b: number[]) => number = (a: number[], b: number[]): number => {
      const [high, low] = [luminance(a), luminance(b)].sort(
        (x: number, y: number): number => y - x,
      );
      return (high + 0.05) / (low + 0.05);
    };

    /**
     * Names the kind of text an element holds, by the nearest construct it sits in; the first that
     * matches wins, so a link in a quote counts as a link.
     * @param holder The element holding the text.
     * @returns Returns the kind.
     */
    const kindOf: (holder: Element) => string = (holder: Element): string => {
      if (holder.closest('.code-block__pre') !== null) {
        return 'code';
      }
      if (holder.closest('.code-block__footer') !== null) {
        return 'code footer';
      }
      if (holder.closest('a') !== null) {
        return 'link';
      }
      if (holder.closest('code') !== null) {
        return 'inline code';
      }
      const alert: Element | null = holder.closest('[class*="github-alert-"]');
      if (alert !== null) {
        const type: string = /github-alert-(\w+)/.exec(alert.className)?.[1] ?? 'unknown';
        return `${type} alert`;
      }
      if (holder.closest('blockquote blockquote') !== null) {
        return 'nested quote';
      }
      if (holder.closest('blockquote') !== null) {
        return 'quote';
      }
      if (holder.closest('th') !== null) {
        return 'table header';
      }
      if (holder.closest('td') !== null) {
        return 'table cell';
      }
      if (holder.closest('li') !== null) {
        return 'list item';
      }
      return 'text';
    };

    const lowest: Record<string, number> = {};
    const colours: Record<string, string> = {};
    const hex: (rgb: number[]) => string = (rgb: number[]): string =>
      `#${rgb
        .slice(0, 3)
        .map((channel: number): string => Math.round(channel).toString(16).padStart(2, '0'))
        .join('')}`;
    const walker: TreeWalker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node: Node | null = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const holder: Element | null = node.parentElement;
      // An icon is a glyph, not text to read, and a hidden element is not drawn at all.
      if (
        holder === null ||
        node.textContent?.trim() === '' ||
        holder.closest('.alert-icon') !== null ||
        !holder.checkVisibility()
      ) {
        continue;
      }
      const behind: number[] | null = backdrop(holder);
      if (behind === null) {
        unreadable.push(`no opaque background behind ${holder.tagName.toLowerCase()}`);
        continue;
      }
      // The text fades with its ancestors as its background does.
      const ink: number[] = parse(getComputedStyle(holder).color);
      const seen: number[] = over([ink[0], ink[1], ink[2], ink[3] * opacityOf(holder)], behind);
      const ratio: number = Math.round(contrast(seen, behind) * 100) / 100;
      const kind: string = kindOf(holder);
      if (ratio < (lowest[kind] ?? Infinity)) {
        lowest[kind] = ratio;
        colours[kind] = `${hex(seen)} on ${hex(behind)}`;
      }
    }

    const box: DOMRect = element.getBoundingClientRect();
    const columnBox: DOMRect = element
      .parentElement!.closest(columnSelector)!
      .getBoundingClientRect();
    const bleeding: string[] = [];
    for (const child of Array.from(element.querySelectorAll('*'))) {
      const rect: DOMRect = child.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || !child.checkVisibility()) {
        continue;
      }
      // What bounds the element: the nearest ancestor that clips it, or the bubble. Inside a scroller
      // it can be reached by scrolling, so only the scroller itself has to fit.
      let bound: DOMRect = box;
      let scrolled: boolean = false;
      for (let at: Element | null = child.parentElement; at !== null && at !== element;) {
        const overflow: string = getComputedStyle(at).overflowX;
        if (overflow === 'auto' || overflow === 'scroll') {
          scrolled = true;
          break;
        }
        if (overflow === 'hidden' || overflow === 'clip') {
          bound = at.getBoundingClientRect();
          break;
        }
        at = at.parentElement;
      }
      if (scrolled) {
        continue;
      }
      const past: number = Math.max(bound.left - rect.left, rect.right - bound.right);
      if (past > 1) {
        bleeding.push(`${child.tagName.toLowerCase()}.${child.className} by ${Math.round(past)}px`);
      }
    }

    const log: Element = element.closest('[role="log"]')!;
    const pre: Element | null = element.querySelector('.code-block__pre');
    return {
      width: Math.round(box.width),
      pastColumn: Math.round(Math.max(columnBox.left - box.left, box.right - columnBox.right)),
      transcriptScrollsSideways: log.scrollWidth > log.clientWidth + 1,
      codeScrolls: pre !== null && pre.scrollWidth > pre.clientWidth,
      bleeding,
      contrast: lowest,
      colours,
      unreadable,
    };
  }, column);
}
