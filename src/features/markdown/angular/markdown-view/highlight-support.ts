/**
 * Single-character step used when scanning rendered text for the next occurrence of a word.
 */
export const WORD_STEP: number = 1;

/**
 * Divisor that centres a revealed range within the scroll viewport.
 */
export const REVEAL_CENTRE_DIVISOR: number = 2;

/**
 * Determines whether the CSS Custom Highlight API is available for review and read-along highlighting.
 * Both collaborators paint over the rendered text through this API, which is absent under unit tests.
 * @returns Returns true when the API can be used.
 */
export function supportsHighlight(): boolean {
  return typeof Highlight !== 'undefined' && typeof CSS !== 'undefined' && Boolean(CSS.highlights);
}

/**
 * Holds the highlight registries painted into so far: each window has its own, and a markdown tab may
 * be drawn in any of Studio's windows (#1587).
 */
const paintedRegistries: Set<HighlightRegistry> = new Set<HighlightRegistry>();

/**
 * Paints a named highlight over a range, in the registry of the window the range's text is drawn in,
 * replacing the highlight of that name wherever it was painted before.
 * @param name The highlight's name.
 * @param range The range to paint.
 */
export function setHighlight(name: string, range: Range): void {
  const view: (Window & typeof globalThis) | null =
    range.startContainer.ownerDocument?.defaultView ?? null;
  const registry: HighlightRegistry | undefined = view?.CSS?.highlights;
  if (view === null || registry === undefined || typeof view.Highlight === 'undefined') {
    return;
  }
  for (const other of paintedRegistries) {
    if (other !== registry) {
      other.delete(name);
    }
  }
  registry.set(name, new view.Highlight(range));
  paintedRegistries.add(registry);
}

/**
 * Clears a named highlight from every window it was painted in.
 * @param name The highlight's name.
 */
export function clearHighlight(name: string): void {
  for (const registry of paintedRegistries) {
    registry.delete(name);
  }
}
