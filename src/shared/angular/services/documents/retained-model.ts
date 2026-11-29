/**
 * Describes an editor's model of a document: its text, and the undo history the editor keeps in it.
 */
export interface RetainedModel {
  /**
   * Gets whether the model has been disposed.
   * @returns Returns true when it has.
   */
  isDisposed(): boolean;

  /**
   * Disposes the model.
   */
  dispose(): void;
}

/**
 * Holds a document's editor model for as long as the document is open, rather than for as long as an
 * editor shows it. An editor made again — its tab moved to another window (#1587), its panel moved to
 * another group of the dock — takes the same model up again, so undo and redo carry on where they
 * were. The document's owner releases it when the document closes.
 */
export class RetainedModelSlot {
  /**
   * Holds the model, or null before an editor has made one.
   */
  public model: RetainedModel | null = null;

  /**
   * Disposes the model, once the document has closed.
   */
  public release(): void {
    if (this.model !== null && !this.model.isDisposed()) {
      this.model.dispose();
    }
    this.model = null;
  }
}
