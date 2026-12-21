import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { ApiRequest } from '@shared/api/api-client-types';
import { ApiGraphqlSchemas, GraphqlSchemaState } from '../../../api-graphql/api-graphql-schemas';
import {
  GraphqlArgument,
  GraphqlField,
  GraphqlSchema,
  GraphqlType,
  orderedTypes,
} from '../../../api-graphql/graphql-schema';

/**
 * A GraphQL request's Schema section: the endpoint's types, roots first, each with its fields and their
 * arguments (or an input's fields, or an enum's values), and a filter that narrows them by name. It
 * shows the schema the Query section fetched; it fetches nothing on its own.
 */
@Component({
  selector: 'app-api-graphql-schema-view',
  imports: [Button, TextField],
  templateUrl: './api-graphql-schema-view.html',
  styleUrl: './api-graphql-schema-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiGraphqlSchemaView {
  /**
   * Gets the request whose endpoint's schema is shown.
   */
  public readonly request: InputSignal<ApiRequest> = input.required<ApiRequest>();

  /**
   * Holds the schemas fetched in this tab.
   */
  private readonly schemas: ApiGraphqlSchemas = inject(ApiGraphqlSchemas);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the filter typed, matched against type and field names.
   */
  protected readonly filter: WritableSignal<string> = signal<string>('');

  /**
   * Gets the texts of the section, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<'filter' | 'empty' | 'fetch' | 'noMatch' | 'types', string>
  > = {
    filter: $localize`:Placeholder of the filter over a GraphQL schema's types and fields:Filter types and fields`,
    empty: $localize`:Shown in the Schema tab before a GraphQL schema has been fetched:No schema yet. Fetch it from the Query tab, or here.`,
    fetch: $localize`:Button that fetches a GraphQL endpoint's schema:Fetch Schema`,
    noMatch: $localize`:Shown when the filter over a GraphQL schema matches nothing:Nothing matches the filter.`,
    types: $localize`:Accessible name of the list of a GraphQL schema's types:Schema types`,
  };

  /**
   * Gets how fetching the schema stands.
   */
  protected readonly state: Signal<GraphqlSchemaState | undefined> = computed(
    (): GraphqlSchemaState | undefined => this.schemas.stateOf(this.request()),
  );

  /**
   * Gets the types shown: every one, or those whose name, or a field's, has the filter in it — the
   * latter showing only the fields that do.
   */
  protected readonly types: Signal<readonly GraphqlType[]> = computed(
    (): readonly GraphqlType[] => {
      const state: GraphqlSchemaState | undefined = this.state();
      if (state?.kind !== 'ready') {
        return [];
      }
      const schema: GraphqlSchema = state.schema;
      const needle: string = this.filter().trim().toLowerCase();
      if (needle === '') {
        return orderedTypes(schema);
      }
      return orderedTypes(schema).flatMap((type: GraphqlType): GraphqlType[] => {
        if (type.name.toLowerCase().includes(needle)) {
          return [type];
        }
        const fields: readonly GraphqlField[] = type.fields.filter((field: GraphqlField): boolean =>
          field.name.toLowerCase().includes(needle),
        );
        return fields.length === 0 ? [] : [{ ...type, fields }];
      });
    },
  );

  /**
   * Fetches the endpoint's schema.
   */
  protected fetchSchema(): void {
    void this.schemas.fetch(this.request());
  }

  /**
   * Writes a field's arguments as GraphQL does: `(id: ID!, first: Int)`.
   * @param field The field.
   * @returns Returns the text, or an empty string for a field with none.
   */
  protected argumentsText(field: GraphqlField): string {
    return field.args.length === 0
      ? ''
      : `(${field.args.map((arg: GraphqlArgument): string => `${arg.name}: ${arg.type}`).join(', ')})`;
  }
}
