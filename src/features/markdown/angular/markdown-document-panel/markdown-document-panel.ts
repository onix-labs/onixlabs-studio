import { Settings } from '@shared/angular/services/settings/settings';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  EnvironmentInjector,
  inject,
  input,
  InputSignal,
  signal,
  Signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import { MarkdownEditor } from '@shared/angular/components/markdown-editor/markdown-editor';
import { MarkdownToolstrip } from '@shared/angular/components/markdown-toolstrip/markdown-toolstrip';
import { CodeDocument, Documents } from '@shared/angular/services/documents/documents';
import { DockPanelSwitch } from '@shared/angular/services/dock-layout/dock-panel';
import { DocumentStatus } from '@shared/angular/services/document-status/document-status';
import { MarkdownDocument } from '@features/markdown/angular/markdown-document/markdown-document';
import {
  computeMarkdownStats,
  MarkdownStats,
} from '@features/markdown/angular/markdown-status/markdown-status';
import { encodingLabel } from '@shared/api/text-encodings';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { codeDocumentActions } from '@shared/angular/services/document-status/document-encoding-actions';

/**
 * Represents the lean markdown surface mounted in a workspace document well: the shared
 * {@link MarkdownDocument} core. Unlike the full markdown tab view it carries no ribbon and no
 * outline/review/reader tool panels — because the well is a secondary editing surface beside the
 * workspace tree — but it does mount the shared {@link MarkdownToolstrip} over the editor, so the
 * basic formatting capabilities the ribbon would otherwise provide are still reachable here. It shows
 * no inline status strip: the dock supplies the tab header and, while this panel is the active
 * document, it publishes its word count, read time, language and encoding to the shared
 * {@link DocumentStatus} so the well's status strip renders them. The editor is fully editable, as in
 * a tab.
 */
@Component({
  selector: 'app-markdown-document-panel',
  imports: [MarkdownDocument, MarkdownToolstrip],
  templateUrl: './markdown-document-panel.html',
  styleUrl: './markdown-document-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MarkdownDocumentPanel {
  /**
   * Holds the document core hosting the shared editor pane.
   */
  private readonly core: Signal<MarkdownDocument | undefined> =
    viewChild<MarkdownDocument>(MarkdownDocument);

  /**
   * Holds the editor pane the toolstrip drives, captured once the pane's editor is ready (and again
   * after a recreate for external content).
   */
  protected readonly pane: WritableSignal<MarkdownEditor | undefined> = signal<
    MarkdownEditor | undefined
  >(undefined);

  /**
   * Captures the ready pane for the toolstrip.
   */
  protected onEditorReady(): void {
    this.pane.set(this.core()?.getPane());
  }

  /**
   * Gets whether the backing document has a file path, and so can also be opened as its own tab.
   */
  /**
   * Gets the document's path, or null while it is untitled, for the strip's file commands.
   */
  protected readonly filePath: Signal<string | null> = computed(
    (): string | null => this.document()?.filePath() ?? null,
  );

  protected readonly hasFilePath: Signal<boolean> = computed(
    (): boolean => (this.document()?.filePath() ?? null) !== null,
  );

  /**
   * Opens the well document as a standalone markdown tab, so it can be edited with the full tab
   * chrome (ribbon and tool panels). The tab is seeded from the LIVE document — not by re-reading
   * the file from disk — so a just-created file (still empty on disk) and unsaved edits carry over
   * instead of opening an empty tab; a tab already showing the file is re-activated.
   */
  protected onOpenInTab(): void {
    const document: CodeDocument | undefined = this.document();
    const path: string | null = document?.filePath() ?? null;
    if (document === undefined || path === null) {
      return;
    }
    const name: string = document.fileName();
    const separator: number = name.lastIndexOf('.');
    // Opened through the ROOT documents service: the tab lives at the top level, outside this
    // workspace's scoped Documents, and must be seeded where its view will look for it.
    this.rootDocuments.openFileInfo(
      {
        path,
        name,
        extension: separator < 0 ? '' : name.slice(separator),
        content: document.content(),
        encoding: document.encoding(),
        hasBom: document.hasBom(),
      },
      'markdown',
    );
  }
  /**
   * Holds the documents service backing the hosted document's content, language and encoding.
   */
  private readonly documents: Documents = inject(Documents);

  /**
   * Holds the settings, which give the reading speed behind the reading time.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the file system, whose native dialog asks before Reopen with Encoding gives up unsaved
   * edits.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the well status strip this panel publishes to while it is the active document.
   */
  private readonly documentStatus: DocumentStatus = inject(DocumentStatus);

  /**
   * Holds the ROOT documents service, which owns the documents behind top-level editor tabs. It is
   * resolved through the environment injector because it must NOT be the instance the ordinary
   * `documents` field holds: the workspace view provides a scoped {@link Documents} for its well,
   * and a top-level markdown tab's view resolves the root instance — a tab seeded into the scoped
   * one mounts against the root one, finds nothing, and opens as an empty "New Document".
   */
  private readonly rootDocuments: Documents = inject(EnvironmentInjector).get(Documents);

  /**
   * Gets the identifier of the document this panel displays (the well panel's id).
   */
  public readonly documentId: InputSignal<string> = input.required<string>();

  /**
   * Gets whether this document is the active one in its well, so the editor relayouts and focuses.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets whether the backing document is released when this panel is destroyed. The workspace owns the
   * document's lifecycle in the well, so this is false: a destroy is a re-parent, not a close.
   */
  public readonly removeOnDestroy: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the switch to this file's diff, shown on the strip, or undefined where there is none (a file
   * outside a workspace's well).
   */
  public readonly documentSwitch: InputSignal<DockPanelSwitch | undefined> = input<
    DockPanelSwitch | undefined
  >(undefined);

  /**
   * Gets the backing document, or undefined before it is registered.
   */
  private readonly document: Signal<CodeDocument | undefined> = computed(
    (): CodeDocument | undefined => this.documents.get(this.documentId()),
  );

  /**
   * Initializes a new instance of the {@link MarkdownDocumentPanel} class, publishing its status to
   * the well status strip while it is the active document and clearing it when it is not or is
   * destroyed.
   */
  public constructor() {
    const destroyRef: DestroyRef = inject(DestroyRef);
    effect((): void => {
      const document: CodeDocument | undefined = this.document();
      if (!this.isActive() || document === undefined) {
        this.documentStatus.clear(this.documentId(), this);
        return;
      }
      const stats: MarkdownStats = computeMarkdownStats(
        document.content(),
        this.settings.get('markdownEditor.readingSpeed'),
      );
      this.documentStatus.set(
        this.documentId(),
        {
          words: stats.words,
          readMinutes: stats.readMinutes,
          language: document.language(),
          encoding: encodingLabel(document.encoding(), document.hasBom()),
          // Reopen and save in another encoding; a prose document shows no line endings to convert.
          actions: codeDocumentActions({
            document,
            documents: this.documents,
            fileSystem: this.fileSystem,
            pane: (): undefined => undefined,
          }),
        },
        this,
      );
    });

    destroyRef.onDestroy((): void => {
      this.documentStatus.clear(this.documentId(), this);
    });
  }
}
