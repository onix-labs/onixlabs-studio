import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
} from '@angular/core';
import type * as MonacoApi from 'monaco-editor';
import { Button } from '@shared/angular/components/forms/button/button';
import { CodeField } from '@shared/angular/components/forms/code-field/code-field';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { Monaco } from '@shared/angular/services/monaco/monaco';
import { markStudioProvider } from '@shared/angular/services/monaco/monaco-editor-capabilities';
import { ApiGraphql, ApiRequest } from '@shared/api/api-client-types';
import { ApiGraphqlSchemas, GraphqlSchemaState } from '../../../api-graphql/api-graphql-schemas';
import {
  GraphqlCompletion,
  GraphqlCompletionKind,
  graphqlCompletions,
} from '../../../api-graphql/graphql-completion';
import { GraphqlSchema } from '../../../api-graphql/graphql-schema';
import { ApiWorkspace } from '../../../api-workspace/api-workspace';

/**
 * The operation a GraphQL request starts with before anything is written.
 */
export const EMPTY_GRAPHQL: ApiGraphql = { query: '', variables: '', operationName: '' };

/**
 * Maps a completion's kind to Monaco's.
 * @param monaco The Monaco API.
 * @param kind The completion's kind.
 * @returns Returns Monaco's kind.
 */
function completionKind(
  monaco: typeof MonacoApi,
  kind: GraphqlCompletionKind,
): MonacoApi.languages.CompletionItemKind {
  switch (kind) {
    case 'field':
      return monaco.languages.CompletionItemKind.Field;
    case 'argument':
      return monaco.languages.CompletionItemKind.Variable;
    case 'type':
      return monaco.languages.CompletionItemKind.Class;
    case 'keyword':
      return monaco.languages.CompletionItemKind.Keyword;
  }
}

/**
 * A GraphQL request's Query section: the operation's name, the button that fetches the endpoint's
 * schema, and the document itself, coloured as GraphQL and completed from the schema once it has been
 * fetched. The schema is fetched only on the button, never by itself: introspection is a request to
 * the server like any other.
 */
@Component({
  selector: 'app-api-graphql-editor',
  imports: [Button, CodeField, TextField],
  templateUrl: './api-graphql-editor.html',
  styleUrl: './api-graphql-editor.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiGraphqlEditor {
  /**
   * Gets the request being edited.
   */
  public readonly request: InputSignal<ApiRequest> = input.required<ApiRequest>();

  /**
   * Emits the query editor once it exists, so the explorer's Find can search it.
   */
  public readonly editorCreated: OutputEmitterRef<MonacoApi.editor.ICodeEditor> =
    output<MonacoApi.editor.ICodeEditor>();

  /**
   * Holds the API workspace the request is written to.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the schemas fetched in this tab.
   */
  private readonly schemas: ApiGraphqlSchemas = inject(ApiGraphqlSchemas);

  /**
   * Holds the Monaco service, for registering completion.
   */
  private readonly monaco: Monaco = inject(Monaco);

  /**
   * Holds the completion provider registered for the query editor, released with the component.
   */
  private provider: MonacoApi.IDisposable | null = null;

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the texts of the section, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<'operation' | 'fetch' | 'fetchTitle' | 'query' | 'fetching' | 'none', string>
  > = {
    operation: $localize`:Placeholder of a GraphQL request's operation name field:Operation name (optional)`,
    fetch: $localize`:Button that fetches a GraphQL endpoint's schema:Fetch Schema`,
    fetchTitle: $localize`:Tooltip of the button that fetches a GraphQL endpoint's schema:Ask the server for its schema, for completion and the Schema tab`,
    query: $localize`:Accessible name of a GraphQL request's query editor:GraphQL query`,
    fetching: $localize`:Shown while a GraphQL schema is being fetched:Fetching the schema…`,
    none: $localize`:Shown beside the Fetch Schema button before a schema has been fetched:No schema yet: completion starts once it is fetched.`,
  };

  /**
   * Gets the request's operation.
   */
  protected readonly graphql: Signal<ApiGraphql> = computed(
    (): ApiGraphql => this.request().graphql ?? EMPTY_GRAPHQL,
  );

  /**
   * Gets how fetching the request's schema stands.
   */
  protected readonly state: Signal<GraphqlSchemaState | undefined> = computed(
    (): GraphqlSchemaState | undefined => this.schemas.stateOf(this.request()),
  );

  /**
   * Gets a line saying how the schema stands.
   */
  protected readonly status: Signal<string> = computed((): string => {
    const state: GraphqlSchemaState | undefined = this.state();
    if (state === undefined) {
      return this.text.none;
    }
    if (state.kind === 'fetching') {
      return this.text.fetching;
    }
    if (state.kind === 'failed') {
      return state.message;
    }
    const count: number = state.schema.types.size;
    return $localize`:Shown when a GraphQL schema has been fetched; the placeholder is how many types it has:Schema fetched: ${count}:count: types.`;
  });

  /**
   * Releases the completion provider with the component.
   */
  public constructor() {
    inject(DestroyRef).onDestroy((): void => {
      this.provider?.dispose();
      this.provider = null;
    });
  }

  /**
   * Changes part of the operation.
   * @param changes The parts to change.
   */
  protected change(changes: Partial<ApiGraphql>): void {
    this.workspace.updateRequest(this.request().id, {
      graphql: { ...this.graphql(), ...changes },
    });
  }

  /**
   * Fetches the endpoint's schema.
   */
  protected fetchSchema(): void {
    void this.schemas.fetch(this.request());
  }

  /**
   * Registers completion for the query editor once it exists: one provider for this editor's model
   * alone, reading the schema afresh each time so one fetched later completes at once.
   * @param editor The editor.
   */
  protected onEditor(editor: MonacoApi.editor.ICodeEditor): void {
    this.editorCreated.emit(editor);
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (monaco === undefined || this.provider !== null) {
      return;
    }
    const provider: MonacoApi.languages.CompletionItemProvider = {
      triggerCharacters: ['{', '(', ' '],
      provideCompletionItems: (
        model: MonacoApi.editor.ITextModel,
        position: MonacoApi.Position,
      ): MonacoApi.languages.CompletionList | undefined => {
        const schema: GraphqlSchema | null = this.schemas.schemaOf(this.request());
        if (model !== editor.getModel() || schema === null) {
          return undefined;
        }
        const items: readonly GraphqlCompletion[] = graphqlCompletions(
          schema,
          model.getValue(),
          model.getOffsetAt(position),
        );
        const word: MonacoApi.editor.IWordAtPosition = model.getWordUntilPosition(position);
        const range: MonacoApi.IRange = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };
        return {
          suggestions: items.map(
            (item: GraphqlCompletion, index: number): MonacoApi.languages.CompletionItem => ({
              label: {
                label: item.label,
                ...(item.detail === '' ? {} : { description: item.detail }),
              },
              kind: completionKind(monaco, item.kind),
              insertText: item.label,
              ...(item.documentation === '' ? {} : { documentation: item.documentation }),
              // Kept in the schema's order.
              sortText: String(index).padStart(6, '0'),
              range,
            }),
          ),
        };
      },
    };
    markStudioProvider(provider);
    this.provider = monaco.languages.registerCompletionItemProvider('graphql', provider);
  }
}
