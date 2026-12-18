// GitHub Projects (ProjectV2) behind the hosting protocol's project requests (#1681), so Studio can keep
// a project board in step with its agent work board. Projects are GraphQL only: the REST API has none
// of what this reads or writes.
import type { Outcome } from './github';
import type {
  HostedProject,
  HostedProjectBoard,
  HostedProjectField,
  HostedProjectFieldKind,
  HostedProjectFieldValue,
  HostedProjectItem,
  HostedProjectOption,
  HostedProjectRef,
  HostedRepositoryRef,
} from './protocol';

/**
 * Performs a GraphQL request against a host, answering its `data` or why it failed.
 */
export type Graphql = (
  host: string,
  query: string,
  variables: Readonly<Record<string, unknown>>,
) => Promise<Outcome<unknown>>;

/**
 * The name of the single-select field GitHub draws a project's columns by.
 */
export const STATUS_FIELD: string = 'Status';

/**
 * How many items one page of a project's items holds: GitHub's most.
 */
const ITEM_PAGE_SIZE: number = 100;

/**
 * How many pages of items are read at most, so a vast project cannot hold a read for ever: 5,000 items.
 * A project with more is read as incomplete, and nothing is added to it, since a card not read may only
 * be beyond the pages read.
 */
const ITEM_PAGE_LIMIT: number = 50;

/**
 * How many projects are listed, of the repository's and of its owner's each.
 */
const PROJECT_LIST_SIZE: number = 50;

/**
 * The longest project title sent.
 */
const TITLE_LIMIT: number = 256;

/**
 * The longest text sent to a text field.
 */
const TEXT_LIMIT: number = 1000;

/**
 * The most column names a new project is given.
 */
const STATUS_LIMIT: number = 20;

/**
 * The most fields one request adds, or one item's change sets.
 */
const FIELD_LIMIT: number = 20;

/**
 * The colours a new project's columns are given, in order, so neighbouring columns differ.
 */
const OPTION_COLOURS: readonly string[] = [
  'GRAY',
  'BLUE',
  'PURPLE',
  'YELLOW',
  'ORANGE',
  'PINK',
  'GREEN',
  'RED',
];

/**
 * Matches a GitHub node identifier: what a project, an item or a field is named by in a write. Checked
 * because one reaches a request Studio sends on the user's behalf.
 */
const NODE_ID: RegExp = /^[A-Za-z0-9_=-]{1,200}$/;

/**
 * What the sign-in lacks when GitHub refuses a project request, and how to give it.
 */
const PROJECT_PERMISSION: string =
  'Studio needs the project permission on your GitHub sign-in to use GitHub Projects. For the GitHub CLI’s login, run `gh auth refresh -s project`; for a token, give it the project scope (Projects: read and write, for a fine-grained token).';

/**
 * The fields a project's single-select and text fields are read with.
 */
const FIELDS_FRAGMENT: string = `fields(first: 50) {
  nodes {
    ... on ProjectV2FieldCommon { id name dataType }
    ... on ProjectV2SingleSelectField { options { id name } }
  }
}`;

/**
 * The values of an item's single-select and text fields, as they are read.
 */
const VALUES_FRAGMENT: string = `fieldValues(first: 30) {
  nodes {
    ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } }
    ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { name } } }
  }
}`;

/**
 * The fields a project is described with.
 */
const PROJECT_FRAGMENT: string = `id number title url closed public
owner { ... on Organization { login } ... on User { login } }`;

/**
 * The raw shape of a project, as much of it as this reads.
 */
interface RawProject {
  readonly id?: unknown;
  readonly number?: unknown;
  readonly title?: unknown;
  readonly url?: unknown;
  readonly closed?: unknown;
  readonly public?: unknown;
  readonly owner?: { readonly login?: unknown } | null;
  readonly fields?: { readonly nodes?: unknown } | null;
  readonly items?: RawItemPage | null;
}

/**
 * The raw shape of a page of a project's items.
 */
interface RawItemPage {
  readonly pageInfo?: { readonly hasNextPage?: unknown; readonly endCursor?: unknown } | null;
  readonly nodes?: unknown;
}

/**
 * The raw shape of a project field.
 */
interface RawField {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly dataType?: unknown;
  readonly options?: unknown;
}

/**
 * The raw shape of a project item.
 */
interface RawItem {
  readonly id?: unknown;
  readonly content?: {
    readonly number?: unknown;
    readonly repository?: { readonly id?: unknown; readonly nameWithOwner?: unknown } | null;
  } | null;
  readonly fieldValues?: { readonly nodes?: unknown } | null;
}

/**
 * The raw shape of the repository a project is read for: its identifier, which its issues on the
 * project are matched by, so a renamed or transferred repository's cards are still its own; and whether
 * it is private.
 */
interface RawRepository {
  readonly id?: unknown;
  readonly isPrivate?: unknown;
}

/**
 * Describes one page of a project as read, and the repository it was read for.
 */
interface ProjectPage {
  /**
   * Gets the project as the page read it.
   */
  readonly project: RawProject;

  /**
   * Gets the repository, or null when GitHub did not describe it.
   */
  readonly repository: RawRepository | null;
}

/**
 * The raw shape of an item's value of one field.
 */
interface RawFieldValue {
  readonly name?: unknown;
  readonly text?: unknown;
  readonly field?: { readonly name?: unknown } | null;
}

/**
 * Speaks GitHub Projects for every host the plugin serves: listing, reading and creating projects,
 * adding fields and issues to them, and setting their items' fields. Failures are returned rather than
 * thrown, and one GitHub answers for a sign-in without the `project` permission says how to give it.
 */
export class GitHubProjects {
  /**
   * Initializes the client.
   * @param graphql Performs a GraphQL request.
   */
  public constructor(private readonly graphql: Graphql) {}

  /**
   * Lists the open projects a repository's work could be shown on: the repository's own, then its
   * owner's, each once, most recently updated first.
   * @param repository The repository.
   * @returns Returns the projects.
   */
  public async list(repository: HostedRepositoryRef): Promise<Outcome<readonly HostedProject[]>> {
    const projects: string = `projectsV2(first: ${PROJECT_LIST_SIZE}, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PROJECT_FRAGMENT} } }`;
    const read: Outcome<unknown> = await this.ask(
      repository.host,
      `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${projects}
    owner { ... on ProjectV2Owner { ${projects} } }
  }
}`,
      { owner: repository.owner, name: repository.name },
    );
    if (!read.ok) {
      return read;
    }
    const raw: {
      readonly projectsV2?: { readonly nodes?: unknown } | null;
      readonly owner?: { readonly projectsV2?: { readonly nodes?: unknown } | null } | null;
    } | null = record(record(read.result)?.['repository']);
    if (raw === null) {
      return notFound(`${repository.owner}/${repository.name} was not found.`);
    }
    const seen: Set<string> = new Set<string>();
    const listed: HostedProject[] = [];
    for (const node of [...nodes(raw.projectsV2), ...nodes(raw.owner?.projectsV2)]) {
      const project: HostedProject | null = projectOf(node as RawProject);
      if (project !== null && !project.closed && !seen.has(project.id)) {
        seen.add(project.id);
        listed.push(project);
      }
    }
    return { ok: true, result: listed };
  }

  /**
   * Reads a project: its fields, and its items with their single-select and text values, a page at a
   * time up to {@link ITEM_PAGE_LIMIT} pages. An item names its issue only when the issue is the
   * repository's, matched by the repository's identifier rather than its name. Says whether the project
   * is public and the repository private, and whether every item was read.
   * @param repository The repository the board is read for.
   * @param reference The project.
   * @returns Returns the board.
   */
  public async read(
    repository: HostedRepositoryRef,
    reference: HostedProjectRef,
  ): Promise<Outcome<HostedProjectBoard>> {
    const items: HostedProjectItem[] = [];
    let cursor: string | null = null;
    let first: ProjectPage | null = null;
    let complete: boolean = false;
    for (let page: number = 0; page < ITEM_PAGE_LIMIT; page++) {
      const read: Outcome<ProjectPage> = await this.readPage(repository, reference, cursor);
      if (!read.ok) {
        return read;
      }
      first ??= read.result;
      items.push(...itemsOf(read.result.project.items, repository, first.repository));
      const info: RawItemPage['pageInfo'] = read.result.project.items?.pageInfo;
      if (info?.hasNextPage !== true || typeof info.endCursor !== 'string') {
        complete = true;
        break;
      }
      cursor = info.endCursor;
    }
    const project: HostedProject | null = first === null ? null : projectOf(first.project);
    if (first === null || project === null) {
      return notFound(`GitHub did not describe project ${reference.number}.`);
    }
    const fields: readonly HostedProjectField[] = fieldsOf(first.project.fields);
    const status: HostedProjectField | undefined = fields.find(
      (field: HostedProjectField): boolean =>
        field.kind === 'singleSelect' && field.name.toLowerCase() === STATUS_FIELD.toLowerCase(),
    );
    const isPrivate: unknown = first.repository?.isPrivate;
    return {
      ok: true,
      result: {
        project,
        fields,
        ...(status === undefined ? {} : { statusField: status.id }),
        items,
        ...(typeof isPrivate === 'boolean' ? { repositoryPrivate: isPrivate } : {}),
        ...(complete ? {} : { complete: false }),
      },
    };
  }

  /**
   * Creates a project under the repository's owner, linked to the repository, whose Status options are
   * the columns given, in order.
   * @param repository The repository.
   * @param title The project's title.
   * @param statuses The names of its columns.
   * @returns Returns the project.
   */
  public async create(
    repository: HostedRepositoryRef,
    title: string,
    statuses: readonly string[],
  ): Promise<Outcome<HostedProject>> {
    const name: string = title.trim();
    const columns: readonly string[] = [
      ...new Set<string>(statuses.map((status: string): string => status.trim())),
    ].filter((status: string): boolean => status.length > 0);
    if (name.length === 0 || name.length > TITLE_LIMIT) {
      return refused(`A project needs a title of 1 to ${TITLE_LIMIT} characters.`);
    }
    if (columns.length === 0 || columns.length > STATUS_LIMIT) {
      return refused(`A project needs 1 to ${STATUS_LIMIT} columns.`);
    }
    const ids: Outcome<unknown> = await this.ask(
      repository.host,
      'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id owner { id } } }',
      { owner: repository.owner, name: repository.name },
    );
    if (!ids.ok) {
      return ids;
    }
    const raw: { readonly id?: unknown; readonly owner?: { readonly id?: unknown } | null } | null =
      record(record(ids.result)?.['repository']);
    if (typeof raw?.id !== 'string' || typeof raw.owner?.id !== 'string') {
      return notFound(`${repository.owner}/${repository.name} was not found.`);
    }
    const created: Outcome<unknown> = await this.ask(
      repository.host,
      `mutation($owner: ID!, $repository: ID!, $title: String!) {
  createProjectV2(input: { ownerId: $owner, repositoryId: $repository, title: $title }) {
    projectV2 { ${PROJECT_FRAGMENT} field(name: "${STATUS_FIELD}") { ... on ProjectV2SingleSelectField { id } } }
  }
}`,
      { owner: raw.owner.id, repository: raw.id, title: name },
    );
    if (!created.ok) {
      return created;
    }
    const node: (RawProject & { readonly field?: { readonly id?: unknown } | null }) | null =
      record(record(record(created.result)?.['createProjectV2'])?.['projectV2']);
    const project: HostedProject | null = node === null ? null : projectOf(node);
    if (project === null) {
      return { ok: false, error: 'GitHub did not say which project it created.' };
    }
    const statusField: unknown = node?.field?.id;
    if (typeof statusField !== 'string') {
      return {
        ok: false,
        error: `GitHub created ${project.title} without a ${STATUS_FIELD} field, so its columns could not be set.`,
      };
    }
    const columnsSet: Outcome<unknown> = await this.ask(
      repository.host,
      'mutation($field: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]) { updateProjectV2Field(input: { fieldId: $field, singleSelectOptions: $options }) { clientMutationId } }',
      {
        field: statusField,
        options: columns.map((column: string, index: number) => ({
          name: column,
          color: OPTION_COLOURS[index % OPTION_COLOURS.length],
          description: '',
        })),
      },
    );
    return columnsSet.ok ? { ok: true, result: project } : columnsSet;
  }

  /**
   * Adds text fields to a project, by name; a name it already has, in any case, is left as it is.
   * @param host The host.
   * @param projectId The project.
   * @param names The fields' names.
   * @returns Returns every field the project then has.
   */
  public async addFields(
    host: string,
    projectId: string,
    names: readonly string[],
  ): Promise<Outcome<readonly HostedProjectField[]>> {
    if (!NODE_ID.test(projectId) || names.length > FIELD_LIMIT) {
      return refused('addProjectFields was sent a project or names it cannot use.');
    }
    const read: Outcome<readonly HostedProjectField[]> = await this.fieldsOfProject(
      host,
      projectId,
    );
    if (!read.ok) {
      return read;
    }
    const have: ReadonlySet<string> = new Set<string>(
      read.result.map((field: HostedProjectField): string => field.name.toLowerCase()),
    );
    const missing: readonly string[] = [
      ...new Set<string>(names.map((name: string): string => name.trim())),
    ].filter((name: string): boolean => name.length > 0 && !have.has(name.toLowerCase()));
    if (missing.length === 0) {
      return read;
    }
    for (const name of missing) {
      const added: Outcome<unknown> = await this.ask(
        host,
        'mutation($project: ID!, $name: String!) { createProjectV2Field(input: { projectId: $project, dataType: TEXT, name: $name }) { clientMutationId } }',
        { project: projectId, name: name.slice(0, TITLE_LIMIT) },
      );
      if (!added.ok) {
        return added;
      }
    }
    return this.fieldsOfProject(host, projectId);
  }

  /**
   * Adds one of the repository's issues to a project. GitHub answers an issue already on it with its
   * existing item, so the item's values are read back with it: one already on the project keeps its
   * column rather than being taken for a new card in none.
   * @param repository The repository.
   * @param projectId The project.
   * @param issue The issue's number.
   * @returns Returns the item, with its values.
   */
  public async addItem(
    repository: HostedRepositoryRef,
    projectId: string,
    issue: number,
  ): Promise<Outcome<HostedProjectItem>> {
    if (!NODE_ID.test(projectId) || !Number.isInteger(issue) || issue <= 0) {
      return refused('addProjectItem was sent a project or issue it cannot use.');
    }
    const found: Outcome<unknown> = await this.ask(
      repository.host,
      'query($owner: String!, $name: String!, $issue: Int!) { repository(owner: $owner, name: $name) { issue(number: $issue) { id } } }',
      { owner: repository.owner, name: repository.name, issue },
    );
    if (!found.ok) {
      return found;
    }
    const content: unknown = record(record(record(found.result)?.['repository'])?.['issue'])?.[
      'id'
    ];
    if (typeof content !== 'string') {
      return notFound(`Issue #${issue} was not found in ${repository.owner}/${repository.name}.`);
    }
    const added: Outcome<unknown> = await this.ask(
      repository.host,
      `mutation($project: ID!, $content: ID!) { addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id ${VALUES_FRAGMENT} } } }`,
      { project: projectId, content },
    );
    if (!added.ok) {
      return added;
    }
    const item: RawItem | null = record<RawItem>(
      record(record(added.result)?.['addProjectV2ItemById'])?.['item'],
    );
    return typeof item?.id === 'string'
      ? { ok: true, result: { id: item.id, issue, values: valuesOf(item) } }
      : { ok: false, error: `GitHub did not say which card it made for #${issue}.` };
  }

  /**
   * Sets fields of one of a project's items in one request: an option chosen, a text set, or a text
   * cleared. Every value is sent as a variable, never written into the request itself.
   * @param host The host.
   * @param projectId The project.
   * @param item The item.
   * @param values The values.
   * @returns Returns nothing on success.
   */
  public async setFields(
    host: string,
    projectId: string,
    item: string,
    values: readonly HostedProjectFieldValue[],
  ): Promise<Outcome<Readonly<Record<string, never>>>> {
    if (
      !NODE_ID.test(projectId) ||
      !NODE_ID.test(item) ||
      values.length === 0 ||
      values.length > FIELD_LIMIT ||
      !values.every(isUsableValue)
    ) {
      return refused('setProjectItemFields was sent a project, card or value it cannot use.');
    }
    const declarations: string[] = ['$project: ID!', '$item: ID!'];
    const changes: string[] = [];
    const variables: Record<string, unknown> = { project: projectId, item };
    values.forEach((value: HostedProjectFieldValue, index: number): void => {
      declarations.push(`$f${index}: ID!`);
      variables[`f${index}`] = value.field;
      if ('text' in value && value.text === null) {
        changes.push(
          `c${index}: clearProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $f${index} }) { clientMutationId }`,
        );
        return;
      }
      declarations.push(`$v${index}: ProjectV2FieldValue!`);
      variables[`v${index}`] =
        'option' in value
          ? { singleSelectOptionId: value.option }
          : { text: (value.text ?? '').slice(0, TEXT_LIMIT) };
      changes.push(
        `v${index}: updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $f${index}, value: $v${index} }) { clientMutationId }`,
      );
    });
    const sent: Outcome<unknown> = await this.ask(
      host,
      `mutation(${declarations.join(', ')}) {\n${changes.join('\n')}\n}`,
      variables,
    );
    return sent.ok ? { ok: true, result: {} } : sent;
  }

  /**
   * Reads one page of a project's items, with its fields, and the repository it is read for.
   * @param repository The repository.
   * @param reference The project.
   * @param cursor Where the page starts, or null for the first.
   * @returns Returns the project as that page read it.
   */
  private async readPage(
    repository: HostedRepositoryRef,
    reference: HostedProjectRef,
    cursor: string | null,
  ): Promise<Outcome<ProjectPage>> {
    const read: Outcome<unknown> = await this.ask(
      repository.host,
      `query($owner: String!, $number: Int!, $cursor: String, $repositoryOwner: String!, $repositoryName: String!) {
  repository(owner: $repositoryOwner, name: $repositoryName) { id isPrivate }
  repositoryOwner(login: $owner) {
    ... on ProjectV2Owner {
      projectV2(number: $number) {
        ${PROJECT_FRAGMENT}
        ${FIELDS_FRAGMENT}
        items(first: ${ITEM_PAGE_SIZE}, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id
            content { ... on Issue { number repository { id nameWithOwner } } }
            ${VALUES_FRAGMENT}
          }
        }
      }
    }
  }
}`,
      {
        owner: reference.owner,
        number: reference.number,
        cursor,
        repositoryOwner: repository.owner,
        repositoryName: repository.name,
      },
    );
    if (!read.ok) {
      return read;
    }
    const project: RawProject | null = record(
      record(record(read.result)?.['repositoryOwner'])?.['projectV2'],
    );
    return project === null
      ? notFound(`${reference.owner} has no project number ${reference.number} you can see.`)
      : {
          ok: true,
          result: {
            project,
            repository: record<RawRepository>(record(read.result)?.['repository']),
          },
        };
  }

  /**
   * Reads a project's fields by its identifier.
   * @param host The host.
   * @param projectId The project.
   * @returns Returns its fields.
   */
  private async fieldsOfProject(
    host: string,
    projectId: string,
  ): Promise<Outcome<readonly HostedProjectField[]>> {
    const read: Outcome<unknown> = await this.ask(
      host,
      `query($project: ID!) { node(id: $project) { ... on ProjectV2 { ${FIELDS_FRAGMENT} } } }`,
      { project: projectId },
    );
    if (!read.ok) {
      return read;
    }
    const node: RawProject | null = record(record(read.result)?.['node']);
    return node === null
      ? notFound('GitHub did not find the project.')
      : { ok: true, result: fieldsOf(node.fields) };
  }

  /**
   * Sends a request, saying how to give the sign-in the `project` permission when GitHub refuses it.
   * @param host The host.
   * @param query The query or mutation.
   * @param variables Its variables.
   * @returns Returns the answer's data, or why it failed.
   */
  private async ask(
    host: string,
    query: string,
    variables: Readonly<Record<string, unknown>>,
  ): Promise<Outcome<unknown>> {
    const answer: Outcome<unknown> = await this.graphql(host, query, variables);
    if (!answer.ok && answer.code === 'forbidden') {
      return { ...answer, error: `${answer.error} ${PROJECT_PERMISSION}` };
    }
    return answer;
  }
}

/**
 * Reads a value as a record.
 * @param value The value.
 * @returns Returns it, or null when it is not an object.
 */
function record<T = Record<string, unknown>>(value: unknown): T | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as T) : null;
}

/**
 * Reads the nodes of a connection.
 * @param connection The connection.
 * @returns Returns its nodes, or none.
 */
function nodes(connection: { readonly nodes?: unknown } | null | undefined): readonly unknown[] {
  return Array.isArray(connection?.nodes) ? (connection.nodes as readonly unknown[]) : [];
}

/**
 * Reads a project.
 * @param raw The raw project.
 * @returns Returns it, or null when it is missing what names it.
 */
function projectOf(raw: RawProject | null): HostedProject | null {
  const owner: unknown = raw?.owner?.login;
  if (
    raw === null ||
    typeof raw.id !== 'string' ||
    typeof raw.number !== 'number' ||
    typeof owner !== 'string'
  ) {
    return null;
  }
  return {
    id: raw.id,
    owner,
    number: raw.number,
    title: typeof raw.title === 'string' ? raw.title : `Project ${raw.number}`,
    url: typeof raw.url === 'string' ? raw.url : '',
    closed: raw.closed === true,
    ...(typeof raw.public === 'boolean' ? { public: raw.public } : {}),
  };
}

/**
 * Reads a project's fields.
 * @param connection The fields' connection.
 * @returns Returns the fields that name themselves.
 */
function fieldsOf(
  connection: { readonly nodes?: unknown } | null | undefined,
): HostedProjectField[] {
  const fields: HostedProjectField[] = [];
  for (const node of nodes(connection)) {
    const raw: RawField | null = record<RawField>(node);
    if (typeof raw?.id !== 'string' || typeof raw.name !== 'string') {
      continue;
    }
    const kind: HostedProjectFieldKind =
      raw.dataType === 'SINGLE_SELECT'
        ? 'singleSelect'
        : raw.dataType === 'TEXT'
          ? 'text'
          : 'other';
    const options: readonly HostedProjectOption[] = (
      Array.isArray(raw.options) ? (raw.options as readonly unknown[]) : []
    )
      .map(
        (option: unknown): { readonly id?: unknown; readonly name?: unknown } =>
          record(option) ?? {},
      )
      .filter(
        (option: { readonly id?: unknown; readonly name?: unknown }): boolean =>
          typeof option.id === 'string' && typeof option.name === 'string',
      )
      .map((option: { readonly id?: unknown; readonly name?: unknown }): HostedProjectOption => ({
        id: option.id as string,
        name: option.name as string,
      }));
    fields.push({
      id: raw.id,
      name: raw.name,
      kind,
      ...(kind === 'singleSelect' ? { options } : {}),
    });
  }
  return fields;
}

/**
 * Reads a page of a project's items.
 * @param page The page.
 * @param repository The repository whose issues are named.
 * @param home The repository as GitHub described it, whose identifier its issues are matched by; or null
 * when it was not described, and they are matched by name.
 * @returns Returns the items.
 */
function itemsOf(
  page: RawItemPage | null | undefined,
  repository: HostedRepositoryRef,
  home: RawRepository | null,
): HostedProjectItem[] {
  const homeId: unknown = home?.id;
  const homeName: string = `${repository.owner}/${repository.name}`.toLowerCase();
  const items: HostedProjectItem[] = [];
  for (const node of nodes(page)) {
    const raw: RawItem | null = record<RawItem>(node);
    if (typeof raw?.id !== 'string') {
      continue;
    }
    const content: RawItem['content'] = raw.content;
    // By identifier where it is known: a renamed or transferred repository keeps it, not its name.
    const ours: boolean =
      typeof homeId === 'string'
        ? content?.repository?.id === homeId
        : String(content?.repository?.nameWithOwner).toLowerCase() === homeName;
    const issue: number | undefined =
      typeof content?.number === 'number' && ours ? content.number : undefined;
    items.push({ id: raw.id, ...(issue === undefined ? {} : { issue }), values: valuesOf(raw) });
  }
  return items;
}

/**
 * Reads an item's values of its single-select and text fields, by field name.
 * @param raw The item.
 * @returns Returns the values.
 */
function valuesOf(raw: RawItem): Record<string, string> {
  const values: Record<string, string> = {};
  for (const value of nodes(raw.fieldValues)) {
    const read: RawFieldValue | null = record<RawFieldValue>(value);
    const field: unknown = read?.field?.name;
    const text: unknown = read?.name ?? read?.text;
    if (typeof field === 'string' && typeof text === 'string') {
      values[field] = text;
    }
  }
  return values;
}

/**
 * Determines whether a value to set is one this sends: its field and option named by identifiers, and
 * any text a string.
 * @param value The value.
 * @returns Returns true when it is.
 */
function isUsableValue(value: HostedProjectFieldValue): boolean {
  if (typeof value !== 'object' || value === null || !NODE_ID.test(String(value.field))) {
    return false;
  }
  if ('option' in value) {
    return NODE_ID.test(String(value.option));
  }
  return 'text' in value && (value.text === null || typeof value.text === 'string');
}

/**
 * Builds the failure for something GitHub does not have, or the user cannot see.
 * @param error What to say.
 * @returns Returns the failure.
 */
function notFound(error: string): Outcome<never> {
  return { ok: false, error, code: 'not-found' };
}

/**
 * Builds the failure for a request this will not send.
 * @param error What to say.
 * @returns Returns the failure.
 */
function refused(error: string): Outcome<never> {
  return { ok: false, error, code: 'refused' };
}
