import type { EditorConfigProperties } from '@shared/api/editor-config-channels';
import type { TextEncoding } from '@shared/api/text-encodings';
import { ChipTone } from '@shared/angular/components/chip/chip';
import { computed, inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';

/**
 * Names a status strip segment an `.editorconfig` can decide.
 */
export type EditorConfigSegment = 'indent' | 'eol' | 'encoding';

/**
 * Holds what a segment says when an `.editorconfig` decided its value.
 */
export const SET_BY_EDITOR_CONFIG: string = 'Set by .editorconfig';

/**
 * Lists the status strip segments an `.editorconfig` decides.
 * @param config The properties in force, or null.
 * @returns Returns the segments.
 */
export function governedByEditorConfig(
  config: EditorConfigProperties | null,
): readonly EditorConfigSegment[] {
  if (config === null) {
    return [];
  }
  return [
    ...(config.indentStyle !== undefined ||
    config.indentSize !== undefined ||
    config.tabWidth !== undefined
      ? (['indent'] as const)
      : []),
    ...(config.endOfLine === 'lf' || config.endOfLine === 'crlf' ? (['eol'] as const) : []),
    ...(config.charset !== undefined ? (['encoding'] as const) : []),
  ];
}

/**
 * Describes a document's status shown as a chip on the well status strip (#882).
 */
export interface StatusChip {
  /**
   * Gets the chip's text (for example "Modified").
   */
  readonly text: string;

  /**
   * Gets the chip's tone.
   */
  readonly tone: ChipTone;

  /**
   * Gets the chip's tooltip, or undefined for none.
   */
  readonly title?: string;
}

/**
 * Describes one plain fact shown on the well status strip: its text and the tooltip explaining it.
 */
export interface StatusDetail {
  /**
   * Gets the segment's text (for example "640 × 480").
   */
  readonly text: string;

  /**
   * Gets the segment's tooltip (for example "Pixel dimensions").
   */
  readonly title: string;
}

/**
 * Describes the status a document contributes to the well status strip. Every field beyond the
 * language is optional because different surfaces publish different shapes: a code document publishes
 * its caret position, end-of-line sequence and encoding, while a prose (markdown) document publishes
 * its word count and read time. The strip renders only the segments the publication carries.
 */
export interface DocumentStatusInfo {
  /**
   * Gets the one-based line number of the caret, for documents with a line-oriented caret.
   */
  readonly line?: number;

  /**
   * Gets the one-based column number of the caret, for documents with a line-oriented caret.
   */
  readonly column?: number;

  /**
   * Gets the number of whitespace-separated words in the document, for prose documents.
   */
  readonly words?: number;

  /**
   * Gets the document's estimated read time in minutes, for prose documents (zero when empty, in
   * which case no read-time segment is shown).
   */
  readonly readMinutes?: number;

  /**
   * Gets the number of changed regions in a comparison, for a diff document. Zero is meaningful and
   * is shown — "no changes" is the answer to the question the strip is being asked, and is quite
   * different from a document that is not a comparison at all.
   */
  readonly changes?: number;

  /**
   * Gets the one-based index of the changed region the caret is in or has last passed, for a diff
   * document. Undefined while the caret sits above the first change, which is where it starts.
   */
  readonly currentChange?: number;

  /**
   * Gets the number of lines the comparison adds, for a diff document.
   */
  readonly linesAdded?: number;

  /**
   * Gets the number of lines the comparison removes, for a diff document.
   */
  readonly linesRemoved?: number;

  /**
   * Gets facts about the document that are neither text positions nor settings — an image's pixel
   * dimensions, file size and zoom — each shown as its own plain segment before the language.
   */
  readonly details?: readonly StatusDetail[];

  /**
   * Gets the document's status as a chip — a diff's "Modified", an issue's "Open" — shown first among
   * its details (#882). What a document IS belongs on the status strip; the tool strip is for what can
   * be done with it.
   */
  readonly chip?: StatusChip;

  /**
   * Gets the document's language identifier (for example "csharp"), its format for a document that
   * is not text (for example "PNG"), or undefined for one that has neither (an issue).
   */
  readonly language?: string;

  /**
   * Gets whether the document is one a language server checks — source code — so the strip shows
   * the error and warning counts beside it. Absent for a picture, a prose file or a comparison,
   * which the counts say nothing about (#882).
   */
  readonly diagnostics?: boolean;

  /**
   * Gets the document's end-of-line sequence (for example "LF" or "CRLF").
   */
  readonly eol?: string;

  /**
   * Gets the document's encoding label (for example "UTF-8" or "UTF-8 with BOM").
   */
  readonly encoding?: string;

  /**
   * Gets the indentation in force (for example "Spaces: 4").
   */
  readonly indent?: string;

  /**
   * Gets the segments an `.editorconfig` decided, so the strip can say where a surprise came from.
   */
  readonly editorConfig?: readonly EditorConfigSegment[];

  /**
   * Gets what the strip's end-of-line and encoding segments can do to the document, or undefined when
   * they only show it (#1236).
   */
  readonly actions?: DocumentStatusActions;
}

/**
 * Describes what a document's status strip may do to it: reopen or save it in another encoding, and
 * change its line endings. A segment whose action is absent shows its value only.
 */
export interface DocumentStatusActions {
  /**
   * Reopens the document's file in an encoding, or is absent when it has no file to reopen.
   */
  readonly reopenWithEncoding?: (encoding: TextEncoding) => void;

  /**
   * Saves the document in an encoding, or is absent when it cannot be saved.
   */
  readonly saveWithEncoding?: (encoding: TextEncoding) => void;

  /**
   * Converts the document's line endings, or is absent when they cannot be changed.
   */
  readonly setEol?: (eol: 'LF' | 'CRLF') => void;
}

/**
 * Holds the active document's status for a dock well's status strip.
 *
 * The active document surface publishes its status here and the shared {@link DockStatusStrip} renders
 * it, so the dock (which must not know about any feature) stays generic. Publications are keyed by an
 * owner id so a deactivating document only clears the strip when it still owns it — never wiping out
 * the document that just became active.
 */
@Service()
export class DocumentStatus {
  /**
   * Holds the current status and the owner that published it, or null when no document is publishing.
   */
  private readonly current: WritableSignal<{
    ownerId: string;
    info: DocumentStatusInfo;
    publisher: object | null;
  } | null> = signal<{
    ownerId: string;
    info: DocumentStatusInfo;
    publisher: object | null;
  } | null>(null);

  /**
   * Gets the active document's status, or null when no document is publishing.
   */
  public readonly info: Signal<DocumentStatusInfo | null> = computed(
    (): DocumentStatusInfo | null => this.current()?.info ?? null,
  );

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Publishes the given owner's document status as the active status.
   * @param ownerId The identifier of the publishing document.
   * @param info The document status.
   * @param publisher The surface publishing it, when the same document can be shown by two at once —
   * the old and new views of a tab moving to another window (#1587) — so the one going clears only its
   * own publication.
   */
  public set(ownerId: string, info: DocumentStatusInfo, publisher: object | null = null): void {
    this.current.set({ ownerId, info, publisher });
  }

  /**
   * Clears the status, but only when the given owner is the one currently shown, so a deactivating
   * document never wipes out the document that just became active.
   * @param ownerId The identifier of the deactivating document.
   * @param publisher The surface that published it, to clear only its own publication, or null for
   * whichever published it.
   */
  public clear(ownerId: string, publisher: object | null = null): void {
    const current: { ownerId: string; publisher: object | null } | null = this.current();
    if (
      current?.ownerId === ownerId &&
      (publisher === null || current.publisher === null || current.publisher === publisher)
    ) {
      this.current.set(null);
      this.log.trace('DocumentStatus', 'Cleared status', ownerId);
    }
  }
}
