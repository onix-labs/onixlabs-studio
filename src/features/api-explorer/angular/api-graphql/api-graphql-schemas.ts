import { inject, Service, signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { ApiRequest, HttpOutcome } from '@shared/api/api-client-types';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { GraphqlSchema, INTROSPECTION_QUERY, readIntrospection } from './graphql-schema';

/**
 * Where fetching an endpoint's schema stands.
 */
export type GraphqlSchemaState =
  | { readonly kind: 'fetching' }
  | { readonly kind: 'ready'; readonly schema: GraphqlSchema; readonly at: number }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * The GraphQL schemas fetched in this tab, by the address they were fetched from, so completion and
 * the schema view have something to go on. A schema is fetched only when the user asks — introspecting
 * a server is a request of its own, and some servers turn it off — and kept in memory for the tab, never
 * written to the document.
 */
@Service()
export class ApiGraphqlSchemas {
  /**
   * Holds the API workspace, which sends the introspection with the request's own settings.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds each address's schema, or how fetching it went.
   */
  private readonly states: WritableSignal<ReadonlyMap<string, GraphqlSchemaState>> = signal<
    ReadonlyMap<string, GraphqlSchemaState>
  >(new Map<string, GraphqlSchemaState>());

  /**
   * Gets the address a request's schema is kept under: its URL after variables, so two requests to
   * one endpoint share a schema and a change of environment finds the other endpoint's.
   * @param request The request.
   * @returns Returns the address.
   */
  public keyOf(request: ApiRequest): string {
    return this.workspace.substitute(request.url, request).trim();
  }

  /**
   * Gets how fetching a request's schema stands. Reactive.
   * @param request The request.
   * @returns Returns the state, or undefined when it hasn't been fetched.
   */
  public stateOf(request: ApiRequest): GraphqlSchemaState | undefined {
    return this.states().get(this.keyOf(request));
  }

  /**
   * Gets a request's schema, when one has been fetched. Reactive.
   * @param request The request.
   * @returns Returns the schema, or null.
   */
  public schemaOf(request: ApiRequest): GraphqlSchema | null {
    const state: GraphqlSchemaState | undefined = this.stateOf(request);
    return state?.kind === 'ready' ? state.schema : null;
  }

  /**
   * Fetches a request's schema by introspection: the request as it is — its address, headers, auth
   * and settings — with the introspection query in place of its own.
   * @param request The request.
   * @returns Returns a promise resolving once the fetch has finished, either way.
   */
  public async fetch(request: ApiRequest): Promise<void> {
    const key: string = this.keyOf(request);
    this.set(key, { kind: 'fetching' });
    try {
      const outcome: HttpOutcome = await this.workspace.fetch({
        ...request,
        kind: 'graphql',
        graphql: { query: INTROSPECTION_QUERY, variables: '', operationName: 'IntrospectionQuery' },
      });
      this.set(key, this.read(outcome));
    } catch (error: unknown) {
      // Never left fetching: the button would spin for good.
      this.set(key, {
        kind: 'failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
    this.log.info('api-explorer.graphql', 'Fetched a schema', {
      url: key,
      state: this.states().get(key)?.kind,
    });
  }

  /**
   * Reads an introspection's outcome as a schema, or as why there is none.
   * @param outcome The outcome.
   * @returns Returns the state.
   */
  private read(outcome: HttpOutcome): GraphqlSchemaState {
    if (outcome.kind === 'failure') {
      return { kind: 'failed', message: outcome.message };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(outcome.body);
    } catch {
      return {
        kind: 'failed',
        message: $localize`:Shown when a GraphQL schema could not be fetched; the placeholder is the HTTP status:The server answered ${outcome.status}:status: without a schema.`,
      };
    }
    const schema: GraphqlSchema | null = readIntrospection(parsed);
    if (schema === null) {
      const errors: unknown = (parsed as { errors?: unknown } | null)?.errors;
      const first: unknown = Array.isArray(errors)
        ? (errors[0] as { message?: unknown })?.message
        : undefined;
      return {
        kind: 'failed',
        message:
          typeof first === 'string'
            ? first
            : $localize`:Shown when a GraphQL server's answer to introspection held no schema:The server's answer held no schema. It may have introspection turned off.`,
      };
    }
    return { kind: 'ready', schema, at: Date.now() };
  }

  /**
   * Records how an address's schema stands.
   * @param key The address.
   * @param state The state.
   */
  private set(key: string, state: GraphqlSchemaState): void {
    this.states.update(
      (states: ReadonlyMap<string, GraphqlSchemaState>): ReadonlyMap<string, GraphqlSchemaState> =>
        new Map<string, GraphqlSchemaState>([...states, [key, state]]),
    );
  }
}
