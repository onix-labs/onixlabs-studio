// The hosting protocol shared between the Electron main process and every hosting plugin (#804, #819).
// Keep this module platform-neutral (no Node or DOM dependencies) so both compilation targets can import
// it.
//
// Where a repository is hosted is a plugin like every other seam: Studio defines what a code host can be
// asked, and a plugin — GitHub first; GitLab, Bitbucket and self-hosted forges later — answers. Core
// talks to no host of its own.
//
// Two layers, because there are two consumers (decided on #819, 2026-10-05):
// - the **shared vocabulary** below — accounts, repositories, pull requests, issues, CI runs — which
//   Studio's own panels draw and which means the same on every host;
// - **agent tools**, which a plugin describes itself (name, description, input schema) so it can offer
//   agents everything its host's API can do without core having to understand any of it.
//
// The transport is newline-delimited JSON over standard streams, exactly as for version control: one
// request per line in, one response per line out, correlated by `id`. One addition: a plugin may ask
// Studio for a host's credential mid-request (`{ request: 'credential' }`), as a harness asks for an API
// key, so a secret is handed over only when needed and never stored by the plugin.
//
// ⛔ This is Studio's own route to a host. An agent's *own* tools — `gh` or `git` in a shell, its
// provider's built-ins — are a different route and are untouched by this seam.

/**
 * Holds the protocol version this build speaks. A plugin announcing a different major version is
 * refused rather than spoken to: one that misreads a request may act on the user's account in a way
 * they did not ask for.
 */
// 1.2 (#805) adds optional repository details — language, stars, forks, open issues, topics, licence,
// homepage, last push, fork, archived, starred — and the
// `listStarredRepositories` request, so a repository browser can offer views on them. Both are
// additions, so a 1.1 plugin is still understood.
// 1.3 (#890) adds the `duplicate` close reason, with `duplicateOf` naming the original issue. Studio
// only asks a 1.3 plugin to close as a duplicate, so a 1.2 plugin is still understood.
// 1.4 (#1156) adds the edits an agent otherwise reached for the host's CLI to make: `listLabels`,
// `updateIssue` (title, body, labels, assignees, milestone), `addSubIssue` and `removeSubIssue`, and
// `updatePullRequest` (title, body, base, draft), behind the `editIssue`, `editSubIssues` and
// `editPullRequest` capabilities. Studio asks only a plugin that declares them, so a 1.3 plugin is still
// understood.
// 1.5 (#887) adds a pull request's optional `headSha`, the commit its head pointed at, so a local
// branch can be told merged by its pull request only while it still sits at that commit. An addition: a
// 1.4 plugin sends none, and no branch is marked merged by its pull request.
// 1.6 (#1634) adds issue types: `listIssueTypes`, an issue's optional `type`, and setting or clearing a
// type through `createIssue` and `updateIssue`, all behind the `issueTypes` capability. Studio sends a
// `type` only to a plugin that declares it, so a 1.5 plugin is still understood, and is never handed a
// field it would drop without a word.
// 1.7 (#1693) adds an issue's optional `blockedBy`, the open issues blocking it, so a board can show
// work waiting on other work. An addition: a 1.6 plugin sends none, and nothing reads as blocked.
// 1.8 (#1679) adds a pull request's optional `closesIssues`, the issues it says it closes, and
// `fromFork`, whether its head branch lives in another repository, so a board can link a pull request
// to its issue when no agent named the branch, and never by a fork's branch of the same name. Both are
// additions: a 1.7 plugin sends neither, and pull requests link by branch name alone, as before. It also
// adds the list option `brief`, which leaves out checks and blockers for a list read only for its states;
// a 1.7 plugin reads them anyway.
// 1.9 (#1681) adds project boards (GitHub Projects): `listProjects`, `readProject`, `createProject`,
// `addProjectFields`, `addProjectItem` and `setProjectItemFields`, all behind the `projects`
// capability, so Studio can show its agent work board on the host. Studio asks only a plugin that
// declares it, so a 1.8 plugin is still understood.
export const HOSTING_PROTOCOL_VERSION: string = '1.9';

/**
 * Names one optional capability a hosting plugin can advertise.
 *
 * Capabilities exist at two levels. A plugin declares in its manifest what it can do at all, and the
 * handshake confirms it. A repository then narrows that further: GitHub lets an owner turn Issues or
 * Actions off, the user may lack permission to re-run a workflow, and a self-hosted server's version
 * decides what its API offers — so {@link HostingOperations.describeRepository} says what *that*
 * repository allows, and Studio offers only what both levels allow.
 */
export type HostingCapability =
  /**
   * Listing the accounts the signed-in user can act as: themselves and their organisations.
   */
  | 'accounts'

  /**
   * Listing an account's repositories.
   */
  | 'listRepositories'

  /**
   * Creating a repository under an account.
   */
  | 'createRepository'

  /**
   * Listing pull (merge) requests and their checks.
   */
  | 'pullRequests'

  /**
   * Opening a pull (merge) request.
   */
  | 'createPullRequest'

  /**
   * Listing issues and their comments.
   */
  | 'issues'

  /**
   * Opening an issue.
   */
  | 'createIssue'

  /**
   * Commenting on an issue or a pull request — one conversation on most hosts.
   */
  | 'commentOnIssue'

  /**
   * Closing or reopening an issue.
   */
  | 'setIssueState'

  /**
   * Editing an issue, or the issue side of a pull request: its title, body, labels, assignees and
   * milestone (since protocol 1.4).
   */
  | 'editIssue'

  /**
   * Listing an issue's sub-issues.
   */
  | 'subIssues'

  /**
   * Adding an issue to another as a sub-issue, and removing it again (since protocol 1.4).
   */
  | 'editSubIssues'

  /**
   * Editing a pull (merge) request: its title, body, base branch and whether it is a draft (since
   * protocol 1.4).
   */
  | 'editPullRequest'

  /**
   * Listing a repository's issue types, and setting or clearing an issue's type when opening or
   * editing it (since protocol 1.6).
   */
  | 'issueTypes'

  /**
   * Listing CI runs.
   */
  | 'ciRuns'

  /**
   * Re-running a finished CI run.
   */
  | 'ciRerun'

  /**
   * Cancelling a CI run in progress. Separate from re-running because a host, or the user's
   * permissions, may allow one without the other.
   */
  | 'ciCancel'

  /**
   * Listing, reading and creating project boards, adding fields and items to them, and setting their
   * items' fields (since protocol 1.9). On GitHub, Projects; the sign-in needs the `project`
   * permission.
   */
  | 'projects'

  /**
   * Offering agents tools of the plugin's own describing — the host-specific layer.
   */
  | 'agentTools';

/**
 * Lists every optional capability. Closed on purpose: a capability is the join between what a plugin
 * says and what a surface checks, so a misspelled one would not fail — it would silently never be
 * offered.
 */
export const HOSTING_CAPABILITIES: readonly HostingCapability[] = [
  'accounts',
  'listRepositories',
  'createRepository',
  'pullRequests',
  'createPullRequest',
  'issues',
  'createIssue',
  'commentOnIssue',
  'setIssueState',
  'editIssue',
  'subIssues',
  'editSubIssues',
  'editPullRequest',
  'issueTypes',
  'ciRuns',
  'ciRerun',
  'ciCancel',
  'projects',
  'agentTools',
];

/**
 * Names how a plugin signs in to a host, which the user chooses in Settings, per host.
 *
 * - `cli`: the host's own command-line login (`gh` for GitHub). The plugin asks the CLI itself — knowing
 *   about `gh` is the GitHub plugin's business, not core's — so Studio, the terminal and agents' own
 *   tools all act as one account.
 * - `studio`: a login Studio keeps in its encrypted store, handed over through the credential request.
 *
 * With no choice made, a plugin uses its CLI when that is signed in and asks Studio otherwise.
 */
export type HostingAuthMode = 'cli' | 'studio';

/**
 * Lists the ways a plugin may sign in.
 */
export const HOSTING_AUTH_MODES: readonly HostingAuthMode[] = ['cli', 'studio'];

/**
 * Names a repository on a host.
 */
export interface HostedRepositoryRef {
  /**
   * Gets the host's name, lowercased, such as `github.com`.
   */
  readonly host: string;

  /**
   * Gets the owning account's name.
   */
  readonly owner: string;

  /**
   * Gets the repository's name.
   */
  readonly name: string;
}

/**
 * Describes who the plugin is signed in as.
 */
export interface HostedIdentity {
  /**
   * Gets the account's login, such as `octocat`.
   */
  readonly login: string;

  /**
   * Gets the account's display name, or null when it has none.
   */
  readonly name: string | null;
}

/**
 * Describes how a plugin is signed in to one host.
 */
export interface HostedAuthStatus {
  /**
   * Gets whether the host accepted the plugin's credential.
   */
  readonly authenticated: boolean;

  /**
   * Gets how the plugin signed in, or null when it could not.
   */
  readonly mode: HostingAuthMode | null;

  /**
   * Gets who it is signed in as, or null when it is not.
   */
  readonly identity: HostedIdentity | null;

  /**
   * Gets what to tell the user — who they are signed in as, or what to do to sign in.
   */
  readonly detail: string;
}

/**
 * Describes an account the signed-in user can act as.
 */
export interface HostedAccount {
  /**
   * Gets the account's login.
   */
  readonly login: string;

  /**
   * Gets the account's display name, or null when it has none.
   */
  readonly name: string | null;

  /**
   * Gets whether the account is the user themselves or an organisation they belong to.
   */
  readonly kind: 'user' | 'organization';
}

/**
 * Describes a repository on a host.
 */
export interface HostedRepository {
  /**
   * Gets where the repository is.
   */
  readonly ref: HostedRepositoryRef;

  /**
   * Gets the repository's description, or null when it has none.
   */
  readonly description: string | null;

  /**
   * Gets whether the repository is private.
   */
  readonly private: boolean;

  /**
   * Gets the default branch, or null for an empty repository.
   */
  readonly defaultBranch: string | null;

  /**
   * Gets the URL to clone it from.
   */
  readonly cloneUrl: string;

  /**
   * Gets the SSH address to clone it from, or undefined when the host gave none.
   */
  readonly sshUrl?: string;

  /**
   * Gets the URL of its page in a browser.
   */
  readonly webUrl: string;

  /**
   * Gets when it last changed, as an ISO 8601 timestamp.
   */
  readonly updatedAt: string;

  /**
   * Gets its main language, or null when the host names none. Absent when the plugin does not say
   * (added in 1.2, like every field below).
   */
  readonly language?: string | null;

  /**
   * Gets how many users starred it. Absent when the plugin does not say.
   */
  readonly stars?: number;

  /**
   * Gets whether it is a fork of another repository. Absent when the plugin does not say.
   */
  readonly fork?: boolean;

  /**
   * Gets whether it is archived (read-only). Absent when the plugin does not say.
   */
  readonly archived?: boolean;

  /**
   * Gets whether the signed-in user starred it. Absent when the plugin does not say.
   */
  readonly starred?: boolean;

  /**
   * Gets how many forks it has. Absent when the plugin does not say.
   */
  readonly forks?: number;

  /**
   * Gets how many issues are open on it. Absent when the plugin does not say. A host may count open
   * pull requests among them, as GitHub does.
   */
  readonly openIssues?: number;

  /**
   * Gets the topics it is tagged with. Absent when the plugin does not say.
   */
  readonly topics?: readonly string[];

  /**
   * Gets its licence's short name (an SPDX id such as "MIT" where the host knows one), or null when it
   * has none. Absent when the plugin does not say.
   */
  readonly license?: string | null;

  /**
   * Gets its homepage, or null when it has none. Absent when the plugin does not say.
   */
  readonly homepage?: string | null;

  /**
   * Gets when it was last pushed to, as an ISO 8601 timestamp, or null when it never was. Unlike
   * `updatedAt`, which a host may bump for a star or a settings change, this moves only with code.
   * Absent when the plugin does not say.
   */
  readonly pushedAt?: string | null;
}

/**
 * Describes the combined state of a pull request's checks.
 */
export type HostedCheckStatus = 'running' | 'succeeded' | 'failed' | 'none';

/**
 * Carries how much of a list to read and which of it (#1233). Every field is optional, so a host older
 * than these settings sends none and the plugin keeps its own page.
 */
export interface HostingListOptions {
  /**
   * Gets the most items to return (Hosting List Size, grown by Load More); a plugin may read several
   * pages to reach it.
   */
  readonly limit?: number;

  /**
   * Gets which pull requests or issues to list: only open ones, or every state.
   */
  readonly state?: 'open' | 'all';

  /**
   * Gets the branch to list CI runs for (CI Runs Scope: Current Branch), or absent for all.
   */
  readonly branch?: string;

  /**
   * Gets whether to leave out what costs a request per item — a pull request's checks, an issue's
   * blockers — for a list read only for its states (since protocol 1.8). A plugin that predates it
   * reads them anyway.
   */
  readonly brief?: boolean;
}

/**
 * Describes a pull (merge) request.
 */
export interface HostedPullRequest {
  /**
   * Gets its number within the repository.
   */
  readonly number: number;

  /**
   * Gets whether it is open, closed without merging, or merged. Absent from a plugin that predates
   * listing closed pull requests, where every one listed is open.
   */
  readonly state?: 'open' | 'closed' | 'merged';

  /**
   * Gets its title.
   */
  readonly title: string;

  /**
   * Gets its author's login.
   */
  readonly author: string;

  /**
   * Gets the URL of its page in a browser.
   */
  readonly url: string;

  /**
   * Gets whether it is a draft.
   */
  readonly draft: boolean;

  /**
   * Gets the name of the branch it proposes.
   */
  readonly headRef: string;

  /**
   * Gets the commit its head points at — for a merged pull request, the head that was merged (since
   * protocol 1.5). A local branch counts as merged by the pull request only while its tip is this
   * commit: anything committed after would be lost by deleting it.
   */
  readonly headSha?: string;

  /**
   * Gets the ref to fetch from the repository's remote to check its head out — `refs/pull/N/head` on
   * GitHub, `refs/merge-requests/N/head` on GitLab. The host's convention, so the plugin says it.
   */
  readonly fetchRef: string;

  /**
   * Gets the combined state of its checks.
   */
  readonly checks: HostedCheckStatus;

  /**
   * Gets the issues of this repository its description says it closes when merged, by the host's own
   * closing keywords — `Closes #12` on GitHub (since protocol 1.8). Absent when it names none, or from a
   * plugin that predates it.
   */
  readonly closesIssues?: readonly number[];

  /**
   * Gets whether its head branch lives in another repository — a fork, or one since deleted — rather
   * than this one (since protocol 1.8). A fork's branch can share a name with one here, so work is
   * matched to a branch only when this is not true. Absent when the host does not say.
   */
  readonly fromFork?: boolean;
}

/**
 * Describes an issue.
 */
export interface HostedIssue {
  /**
   * Gets its number within the repository.
   */
  readonly number: number;

  /**
   * Gets its title.
   */
  readonly title: string;

  /**
   * Gets its author's login.
   */
  readonly author: string;

  /**
   * Gets the URL of its page in a browser.
   */
  readonly url: string;

  /**
   * Gets its labels' names.
   */
  readonly labels: readonly string[];

  /**
   * Gets its assignees' logins.
   */
  readonly assignees: readonly string[];

  /**
   * Gets whether it is open.
   */
  readonly state: 'open' | 'closed';

  /**
   * Gets its body, as the host's markdown.
   */
  readonly body: string;

  /**
   * Gets when it was opened, as an ISO 8601 timestamp.
   */
  readonly createdAt: string;

  /**
   * Gets when it last changed, as an ISO 8601 timestamp.
   */
  readonly updatedAt: string;

  /**
   * Gets when it was closed, when it is.
   */
  readonly closedAt?: string;

  /**
   * Gets how many comments it has.
   */
  readonly commentCount: number;

  /**
   * Gets its milestone's title, when it has one.
   */
  readonly milestone?: string;

  /**
   * Gets its type's name, such as `Epic` or `Bug`, when it has one (since protocol 1.6).
   */
  readonly type?: string;

  /**
   * Gets the numbers of the open issues blocking it, when the host links issues that way and any do
   * (since protocol 1.7, #1693). Absent when nothing blocks it, or the links could not be read.
   */
  readonly blockedBy?: readonly number[];
}

/**
 * The longest issue type name Studio sends or shows (#1634). GitHub's are a word or two; a longer one
 * is refused rather than let fill the approval prompt.
 */
export const ISSUE_TYPE_NAME_LIMIT: number = 64;

/**
 * Describes a kind of issue a repository's issues can be, such as `Bug` or `Epic` (since protocol 1.6).
 */
export interface HostedIssueType {
  /**
   * Gets its name, which is how an issue names it.
   */
  readonly name: string;

  /**
   * Gets what it is for, when the host says.
   */
  readonly description?: string;
}

/**
 * Describes a label a repository's issues and pull requests can carry (since protocol 1.4).
 */
export interface HostedLabel {
  /**
   * Gets its name, which is how an issue names it.
   */
  readonly name: string;

  /**
   * Gets what it is for, when the repository says.
   */
  readonly description?: string;
}

/**
 * Describes an edit to an issue, or to the issue side of a pull request (since protocol 1.4). Every
 * field is optional and only what is present changes: labels and assignees are added and removed by
 * name rather than replaced, so an edit cannot drop one it did not mention.
 */
export interface HostedIssueEdit {
  /**
   * Gets the new title.
   */
  readonly title?: string;

  /**
   * Gets the new body, as the host's markdown.
   */
  readonly body?: string;

  /**
   * Gets the labels to add, by name. A plugin refuses a label the repository does not have rather than
   * creating it.
   */
  readonly addLabels?: readonly string[];

  /**
   * Gets the labels to remove, by name.
   */
  readonly removeLabels?: readonly string[];

  /**
   * Gets the logins to assign.
   */
  readonly addAssignees?: readonly string[];

  /**
   * Gets the logins to unassign.
   */
  readonly removeAssignees?: readonly string[];

  /**
   * Gets the milestone to set, by title, or null to clear it.
   */
  readonly milestone?: string | null;

  /**
   * Gets the type to set, by name, or null to clear it (since protocol 1.6, behind `issueTypes`). A
   * plugin refuses a type the repository does not have.
   */
  readonly type?: string | null;
}

/**
 * Describes an edit to a pull (merge) request itself (since protocol 1.4). Every field is optional and
 * only what is present changes. Its labels, assignees and milestone are edited as an issue's are.
 */
export interface HostedPullRequestEdit {
  /**
   * Gets the new title.
   */
  readonly title?: string;

  /**
   * Gets the new description, as the host's markdown.
   */
  readonly body?: string;

  /**
   * Gets the branch it should now merge into.
   */
  readonly base?: string;

  /**
   * Gets whether it should be a draft: true converts it to one, false marks it ready for review.
   */
  readonly draft?: boolean;
}

/**
 * Says why an issue was closed: its work is done, it will not be done, or it repeats another issue
 * (since protocol 1.3).
 */
export type HostedCloseReason = 'completed' | 'notPlanned' | 'duplicate';

/**
 * Describes a comment on an issue.
 */
export interface HostedIssueComment {
  /**
   * Gets its identifier, unique within the host.
   */
  readonly id: string;

  /**
   * Gets its author's login.
   */
  readonly author: string;

  /**
   * Gets its body, as the host's markdown.
   */
  readonly body: string;

  /**
   * Gets when it was written, as an ISO 8601 timestamp.
   */
  readonly createdAt: string;

  /**
   * Gets the URL of the comment in a browser.
   */
  readonly url: string;
}

/**
 * Describes where a CI run is.
 */
export type HostedCiRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/**
 * Describes one CI run — a GitHub Actions workflow run, a GitLab pipeline.
 */
export interface HostedCiRun {
  /**
   * Gets its identifier, unique within the repository.
   */
  readonly id: string;

  /**
   * Gets the name of what ran.
   */
  readonly name: string;

  /**
   * Gets where it is.
   */
  readonly status: HostedCiRunStatus;

  /**
   * Gets the URL of its page in a browser.
   */
  readonly url: string;

  /**
   * Gets the branch it ran on, or null when it ran on none.
   */
  readonly branch: string | null;

  /**
   * Gets what started it, in the host's words (`push`, `pull_request`, `schedule`).
   */
  readonly event: string;

  /**
   * Gets when it started, as an ISO 8601 timestamp.
   */
  readonly startedAt: string;
}

/**
 * Describes a tool a plugin offers agents.
 *
 * The plugin's own describing, so it can offer everything its host's API can do — releases, projects,
 * discussions, repository settings — without core knowing what any of it is.
 */
export interface HostingAgentTool {
  /**
   * Gets the tool's name, unique within the plugin, such as `create_release`.
   */
  readonly name: string;

  /**
   * Gets what the tool does, written for the agent choosing it.
   */
  readonly description: string;

  /**
   * Gets the JSON Schema of the tool's input.
   */
  readonly inputSchema: Readonly<Record<string, unknown>>;

  /**
   * Gets whether the tool changes anything on the host. A tool that does goes through the run's
   * permission posture and per-tool policies; one that only reads does not.
   */
  readonly writes: boolean;
}

/**
 * Names a project board by its owning account and its number there, as its address does
 * (`github.com/orgs/<owner>/projects/<number>`) (since protocol 1.9).
 */
export interface HostedProjectRef {
  /**
   * Gets the login of the account that owns it: an organisation or a person.
   */
  readonly owner: string;

  /**
   * Gets its number within that account.
   */
  readonly number: number;
}

/**
 * Describes a project board (since protocol 1.9).
 */
export interface HostedProject extends HostedProjectRef {
  /**
   * Gets the host's identifier for it, which the requests that change it name.
   */
  readonly id: string;

  /**
   * Gets its title.
   */
  readonly title: string;

  /**
   * Gets the URL of its page in a browser.
   */
  readonly url: string;

  /**
   * Gets whether it is closed.
   */
  readonly closed: boolean;

  /**
   * Gets whether anyone may see it, or undefined when the host does not say. Studio will not show a
   * private repository's work on a public project unless the user says so.
   */
  readonly public?: boolean;
}

/**
 * Names the kinds of project field Studio reads and writes: a choice of one of several options, a line
 * of text, or any other kind, which Studio leaves alone.
 */
export type HostedProjectFieldKind = 'singleSelect' | 'text' | 'other';

/**
 * Describes one of a single-select field's options.
 */
export interface HostedProjectOption {
  /**
   * Gets the host's identifier for it.
   */
  readonly id: string;

  /**
   * Gets its name, as the board shows it.
   */
  readonly name: string;
}

/**
 * Describes one of a project board's fields.
 */
export interface HostedProjectField {
  /**
   * Gets the host's identifier for it.
   */
  readonly id: string;

  /**
   * Gets its name.
   */
  readonly name: string;

  /**
   * Gets its kind.
   */
  readonly kind: HostedProjectFieldKind;

  /**
   * Gets its options, for a single-select field.
   */
  readonly options?: readonly HostedProjectOption[];
}

/**
 * Describes one of a project board's items: a card.
 */
export interface HostedProjectItem {
  /**
   * Gets the host's identifier for it.
   */
  readonly id: string;

  /**
   * Gets the number of the issue it holds, when it holds one of the repository the board was read for;
   * absent for a draft, a pull request or another repository's issue, which Studio leaves alone.
   */
  readonly issue?: number;

  /**
   * Gets its values of the fields Studio reads, by field name: a single-select field's option name, or
   * a text field's text. A field with no value is absent.
   */
  readonly values: Readonly<Record<string, string>>;
}

/**
 * Describes a project board as read: what it is, its fields, and its items.
 */
export interface HostedProjectBoard {
  /**
   * Gets the board.
   */
  readonly project: HostedProject;

  /**
   * Gets its fields.
   */
  readonly fields: readonly HostedProjectField[];

  /**
   * Gets the identifier of the single-select field the host draws its columns by (Status, on GitHub),
   * or undefined when it has none.
   */
  readonly statusField?: string;

  /**
   * Gets its items, as many as the plugin read.
   */
  readonly items: readonly HostedProjectItem[];

  /**
   * Gets false when the board holds more items than the plugin read, so an issue missing from
   * {@link items} may only be beyond them; absent when every item was read.
   */
  readonly complete?: boolean;

  /**
   * Gets whether the repository the board was read for is private, or undefined when the host does not
   * say.
   */
  readonly repositoryPrivate?: boolean;
}

/**
 * Describes a value to give one field of a project item: one of a single-select field's options, or a
 * text field's text, null to clear it.
 */
export type HostedProjectFieldValue =
  | {
      /**
       * Gets the field's identifier.
       */
      readonly field: string;

      /**
       * Gets the identifier of the option to choose.
       */
      readonly option: string;
    }
  | {
      /**
       * Gets the field's identifier.
       */
      readonly field: string;

      /**
       * Gets the text to set, or null to clear the field.
       */
      readonly text: string | null;
    };

/**
 * Describes why a request failed, when the reason is one a surface handles differently from a plain
 * failure.
 *
 * - `unauthorized`: the host refused the credential, or there is none — the user should sign in.
 * - `forbidden`: signed in, but not allowed to do this.
 * - `not-found`: the repository, issue or run does not exist, or is invisible to the user.
 * - `rate-limited`: the host is rationing requests; `retryAt` says when to try again.
 * - `unsupported`: the plugin, or this repository, does not offer it. The host answers this itself.
 * - `refused`: the host would not send the request — an unknown host, a malformed request, or an agent
 *   write the user declined.
 */
export type HostingErrorCode =
  'unauthorized' | 'forbidden' | 'not-found' | 'rate-limited' | 'unsupported' | 'refused';

/**
 * Describes what a plugin says it is, in answer to `initialize`.
 */
export interface HostingDescription {
  /**
   * Gets the protocol version the plugin speaks.
   */
  readonly protocol: string;

  /**
   * Gets the optional capabilities the plugin supports. The host intersects these with what the
   * manifest declared: a manifest is a promise, and this is the plugin itself answering.
   */
  readonly capabilities: readonly HostingCapability[];
}

/**
 * Lists every request, its parameters, and what a successful answer carries.
 */
export interface HostingOperations {
  /**
   * The handshake: sent once, immediately after the process starts. `auth` holds the user's sign-in
   * choice for each host that has one; a host absent from it uses the plugin's default.
   */
  readonly initialize: {
    readonly params: {
      readonly protocol: string;
      readonly auth: Readonly<Record<string, HostingAuthMode>>;
    };
    readonly result: HostingDescription;
  };

  /**
   * Says how the plugin is signed in to a host, checking the credential against it.
   */
  readonly authStatus: {
    readonly params: { readonly host: string };
    readonly result: HostedAuthStatus;
  };

  readonly listAccounts: {
    readonly params: { readonly host: string };
    readonly result: readonly HostedAccount[];
  };

  readonly listRepositories: {
    readonly params: { readonly host: string; readonly account: string };
    readonly result: readonly HostedRepository[];
  };

  /**
   * Lists every repository the signed-in user starred on a host, whoever owns it (1.2, #805). Each is
   * marked `starred`. Gated by `listRepositories`.
   */
  readonly listStarredRepositories: {
    readonly params: { readonly host: string };
    readonly result: readonly HostedRepository[];
  };

  readonly createRepository: {
    readonly params: {
      readonly host: string;
      readonly account: string;
      readonly name: string;
      readonly private: boolean;
      readonly description?: string;
    };
    readonly result: HostedRepository;
  };

  /**
   * Says what one repository allows — the second level of capabilities. A capability the plugin has but
   * the repository does not allow (Issues turned off, no permission to re-run) is left out.
   */
  readonly describeRepository: {
    readonly params: RepositoryParams;
    readonly result: { readonly capabilities: readonly HostingCapability[] };
  };

  readonly listPullRequests: {
    readonly params: RepositoryParams & HostingListOptions;
    readonly result: readonly HostedPullRequest[];
  };

  readonly listIssues: {
    readonly params: RepositoryParams & HostingListOptions;
    readonly result: readonly HostedIssue[];
  };

  readonly listIssueComments: {
    readonly params: IssueParams;
    readonly result: readonly HostedIssueComment[];
  };

  readonly listSubIssues: {
    readonly params: IssueParams;
    readonly result: readonly HostedIssue[];
  };

  readonly listCiRuns: {
    readonly params: RepositoryParams & HostingListOptions;
    readonly result: readonly HostedCiRun[];
  };

  /**
   * Lists the labels a repository's issues and pull requests can carry (1.4, #1156), so an edit can
   * choose from them. Gated by `issues`.
   */
  readonly listLabels: {
    readonly params: RepositoryParams;
    readonly result: readonly HostedLabel[];
  };

  /**
   * Lists the types a repository's issues can be (1.6, #1634), so opening or editing one can choose
   * from them. Gated by `issueTypes`.
   */
  readonly listIssueTypes: {
    readonly params: RepositoryParams;
    readonly result: readonly HostedIssueType[];
  };

  /**
   * Opens an issue. Its body is the host's markdown; `type` names its type, which only a plugin
   * declaring `issueTypes` is sent (1.6, #1634).
   */
  readonly createIssue: {
    readonly params: RepositoryParams & {
      readonly title: string;
      readonly body?: string;
      readonly type?: string;
    };
    readonly result: HostedIssue;
  };

  /**
   * Comments on an issue or a pull request, which share one conversation on most hosts.
   */
  readonly commentOnIssue: {
    readonly params: IssueParams & { readonly body: string };
    readonly result: HostedIssueComment;
  };

  /**
   * Closes or reopens an issue. `reason` says why one was closed, where the host records it; a
   * `duplicate` names the original issue's number in `duplicateOf`.
   */
  readonly setIssueState: {
    readonly params: IssueParams & {
      readonly state: 'open' | 'closed';
      readonly reason?: HostedCloseReason;
      readonly duplicateOf?: number;
    };
    readonly result: HostedIssue;
  };

  /**
   * Edits an issue, or the issue side of a pull request, which shares its number (1.4, #1156). Only
   * what the edit names changes.
   */
  readonly updateIssue: {
    readonly params: IssueParams & HostedIssueEdit;
    readonly result: HostedIssue;
  };

  /**
   * Makes one issue a sub-issue of another (1.4, #1156). `issue` is the parent and `subIssue` the
   * child's number; the result is the parent as it now is.
   */
  readonly addSubIssue: {
    readonly params: IssueParams & { readonly subIssue: number };
    readonly result: HostedIssue;
  };

  /**
   * Takes a sub-issue off its parent (1.4, #1156), leaving both issues as they were otherwise. The
   * result is the parent as it now is.
   */
  readonly removeSubIssue: {
    readonly params: IssueParams & { readonly subIssue: number };
    readonly result: HostedIssue;
  };

  /**
   * Edits a pull (merge) request itself (1.4, #1156): title, description, base branch, draft. Its
   * labels, assignees and milestone go through {@link HostingOperations.updateIssue}.
   */
  readonly updatePullRequest: {
    readonly params: RepositoryParams & { readonly pullRequest: number } & HostedPullRequestEdit;
    readonly result: HostedPullRequest;
  };

  /**
   * Opens a pull (merge) request from `head` into `base`. `head` may name another account's fork as
   * `owner:branch`, where the host allows it.
   */
  readonly createPullRequest: {
    readonly params: RepositoryParams & {
      readonly title: string;
      readonly head: string;
      readonly base: string;
      readonly body?: string;
      readonly draft?: boolean;
    };
    readonly result: HostedPullRequest;
  };

  readonly rerunCiRun: { readonly params: RunParams; readonly result: Done };
  readonly cancelCiRun: { readonly params: RunParams; readonly result: Done };

  /**
   * Lists the open project boards a repository's work could be shown on: those linked to it, and its
   * owner's (1.9, #1681). Gated by `projects`.
   */
  readonly listProjects: {
    readonly params: RepositoryParams;
    readonly result: readonly HostedProject[];
  };

  /**
   * Reads a project board: its fields, and its items with the values of their single-select and text
   * fields (1.9, #1681). An item holding one of the repository's issues names it. Gated by `projects`.
   */
  readonly readProject: {
    readonly params: RepositoryParams & { readonly project: HostedProjectRef };
    readonly result: HostedProjectBoard;
  };

  /**
   * Creates a project board under the repository's owner, linked to the repository, whose columns
   * (Status, on GitHub) are `statuses` in order (1.9, #1681). Gated by `projects`.
   */
  readonly createProject: {
    readonly params: RepositoryParams & {
      readonly title: string;
      readonly statuses: readonly string[];
    };
    readonly result: HostedProject;
  };

  /**
   * Adds text fields to a project board, by name; a name it already has is left as it is (1.9, #1681).
   * The result is every field the board then has. Gated by `projects`.
   */
  readonly addProjectFields: {
    readonly params: RepositoryParams & {
      readonly projectId: string;
      readonly names: readonly string[];
    };
    readonly result: readonly HostedProjectField[];
  };

  /**
   * Adds one of the repository's issues to a project board; an issue already on it answers with its
   * item (1.9, #1681). Gated by `projects`.
   */
  readonly addProjectItem: {
    readonly params: IssueParams & { readonly projectId: string };
    readonly result: HostedProjectItem;
  };

  /**
   * Sets fields of one of a project board's items, leaving the others as they are (1.9, #1681). Gated
   * by `projects`.
   */
  readonly setProjectItemFields: {
    readonly params: RepositoryParams & {
      readonly projectId: string;
      readonly item: string;
      readonly values: readonly HostedProjectFieldValue[];
    };
    readonly result: Done;
  };

  /**
   * Lists the tools the plugin offers agents, for a repository or for none.
   */
  readonly listAgentTools: {
    readonly params: { readonly repository?: HostedRepositoryRef };
    readonly result: readonly HostingAgentTool[];
  };

  /**
   * Runs one of the plugin's agent tools. `output` is what the agent is shown.
   */
  readonly invokeAgentTool: {
    readonly params: {
      readonly name: string;
      readonly input: unknown;
      readonly repository?: HostedRepositoryRef;
    };
    readonly result: { readonly output: string; readonly isError?: boolean };
  };
}

/**
 * Names one request.
 */
export type HostingOp = keyof HostingOperations;

/**
 * Gets the parameters of a request.
 */
export type HostingParams<Op extends HostingOp> = HostingOperations[Op]['params'];

/**
 * Gets what a successful answer to a request carries.
 */
export type HostingResult<Op extends HostingOp> = HostingOperations[Op]['result'];

/**
 * Parameters naming a repository.
 */
interface RepositoryParams {
  readonly repository: HostedRepositoryRef;
}

/**
 * Parameters naming an issue.
 */
interface IssueParams extends RepositoryParams {
  readonly issue: number;
}

/**
 * Parameters naming a CI run.
 */
interface RunParams extends RepositoryParams {
  readonly runId: string;
}

/**
 * The result of an operation that only succeeds or fails.
 */
type Done = Readonly<Record<string, never>>;

/**
 * The requests that name a repository in `params.repository`, which the host checks against the hosts
 * the plugin serves and against what that repository allows.
 */
export const HOSTING_REPOSITORY_OPS: readonly HostingOp[] = [
  'describeRepository',
  'listPullRequests',
  'listIssues',
  'listIssueComments',
  'listSubIssues',
  'listCiRuns',
  'listLabels',
  'listIssueTypes',
  'rerunCiRun',
  'cancelCiRun',
  'createIssue',
  'commentOnIssue',
  'setIssueState',
  'updateIssue',
  'addSubIssue',
  'removeSubIssue',
  'createPullRequest',
  'updatePullRequest',
  'listProjects',
  'readProject',
  'createProject',
  'addProjectFields',
  'addProjectItem',
  'setProjectItemFields',
];

/**
 * The requests that change something on the host. One the user makes from Studio's own controls is the
 * user acting, and is sent as asked; one an agent makes goes through the run's permission posture and
 * per-tool policies first. `invokeAgentTool` is one only when the tool says it writes.
 */
export const HOSTING_WRITE_OPS: readonly HostingOp[] = [
  'createRepository',
  'rerunCiRun',
  'cancelCiRun',
  'createIssue',
  'commentOnIssue',
  'setIssueState',
  'updateIssue',
  'addSubIssue',
  'removeSubIssue',
  'createPullRequest',
  'updatePullRequest',
  'createProject',
  'addProjectFields',
  'addProjectItem',
  'setProjectItemFields',
];

/**
 * The requests that only read. Identical concurrent reads are answered by one request — several
 * surfaces poll the same repository.
 */
export const HOSTING_READ_OPS: readonly HostingOp[] = [
  'authStatus',
  'listAccounts',
  'listRepositories',
  'listStarredRepositories',
  'describeRepository',
  'listPullRequests',
  'listIssues',
  'listIssueComments',
  'listSubIssues',
  'listCiRuns',
  'listLabels',
  'listIssueTypes',
  'listProjects',
  'readProject',
  'listAgentTools',
];

/**
 * The capability each optional request needs. A request absent from this table needs none.
 */
export const HOSTING_OP_CAPABILITY: Readonly<Partial<Record<HostingOp, HostingCapability>>> = {
  listAccounts: 'accounts',
  listRepositories: 'listRepositories',
  listStarredRepositories: 'listRepositories',
  createRepository: 'createRepository',
  listPullRequests: 'pullRequests',
  listIssues: 'issues',
  listIssueComments: 'issues',
  listSubIssues: 'subIssues',
  listCiRuns: 'ciRuns',
  listLabels: 'issues',
  listIssueTypes: 'issueTypes',
  rerunCiRun: 'ciRerun',
  cancelCiRun: 'ciCancel',
  createIssue: 'createIssue',
  commentOnIssue: 'commentOnIssue',
  setIssueState: 'setIssueState',
  updateIssue: 'editIssue',
  addSubIssue: 'editSubIssues',
  removeSubIssue: 'editSubIssues',
  createPullRequest: 'createPullRequest',
  updatePullRequest: 'editPullRequest',
  listProjects: 'projects',
  readProject: 'projects',
  createProject: 'projects',
  addProjectFields: 'projects',
  addProjectItem: 'projects',
  setProjectItemFields: 'projects',
  listAgentTools: 'agentTools',
  invokeAgentTool: 'agentTools',
};

/**
 * Lists the capabilities one request needs: its operation's, and `issueTypes` as well when opening or
 * editing an issue names a type (#1634). A plugin that predates types would drop the field without a
 * word, so a request naming one is refused before it is sent rather than half-done.
 * @param op The operation.
 * @param params Its parameters.
 * @returns Returns the capabilities, empty when it needs none.
 */
export function hostingCapabilitiesNeeded(
  op: HostingOp,
  params: unknown,
): readonly HostingCapability[] {
  const needed: HostingCapability | undefined = HOSTING_OP_CAPABILITY[op];
  const namesType: boolean =
    (op === 'createIssue' || op === 'updateIssue') &&
    typeof params === 'object' &&
    params !== null &&
    (params as { readonly type?: unknown }).type !== undefined;
  return [...(needed === undefined ? [] : [needed]), ...(namesType ? ['issueTypes' as const] : [])];
}

/**
 * Describes a request sent to a plugin.
 */
export interface HostingRequest<Op extends HostingOp = HostingOp> {
  /**
   * Gets the request correlation identifier.
   */
  readonly id: number;

  /**
   * Gets the operation requested.
   */
  readonly op: Op;

  /**
   * Gets the operation's parameters.
   */
  readonly params: HostingParams<Op>;
}

/**
 * Describes a plugin's answer to a request: the result on success, or the reason it failed.
 */
export type HostingResponse<Op extends HostingOp = HostingOp> =
  | {
      /**
       * Gets the correlation identifier of the request this answers.
       */
      readonly id: number;

      /**
       * Discriminates the success case.
       */
      readonly ok: true;

      /**
       * Gets the operation's result.
       */
      readonly result: HostingResult<Op>;
    }
  | {
      /**
       * Gets the correlation identifier of the request this answers.
       */
      readonly id: number;

      /**
       * Discriminates the failure case.
       */
      readonly ok: false;

      /**
       * Gets a human-readable reason the request failed, suitable for showing to the user.
       */
      readonly error: string;

      /**
       * Gets the reason's code, when the outcome is one a surface handles differently.
       */
      readonly code?: HostingErrorCode;

      /**
       * Gets when to try again, as an ISO 8601 timestamp, when the host is rationing requests.
       */
      readonly retryAt?: string;
    };

/**
 * Describes a plugin asking Studio for a host's credential, mid-request. Written to stdout like a
 * response, and told apart from one by `request`.
 */
export interface HostingCredentialRequest {
  /**
   * Discriminates the message.
   */
  readonly request: 'credential';

  /**
   * Gets the correlation identifier the answer carries back.
   */
  readonly callId: number;

  /**
   * Gets the host whose credential is wanted. Studio answers only for a host the plugin's manifest
   * declares, and only when the user's choice for it is not `cli`.
   */
  readonly host: string;
}

/**
 * Describes Studio's answer to a credential request, written to the plugin's stdin.
 */
export interface HostingCredentialAnswer {
  /**
   * Discriminates the message.
   */
  readonly answer: 'credential';

  /**
   * Gets the correlation identifier of the request this answers.
   */
  readonly callId: number;

  /**
   * Gets the credential, or null when Studio holds none for the host or will not hand it over.
   */
  readonly token: string | null;
}

/**
 * Determines whether a plugin's announced protocol version is compatible with this build's: the same
 * major version.
 * @param announced The version the plugin announced.
 * @returns Returns true when the plugin may be spoken to.
 */
export function isCompatibleHostingProtocol(announced: unknown): boolean {
  if (typeof announced !== 'string' || !/^\d+(\.\d+)*$/.test(announced)) {
    return false;
  }
  const major: (version: string) => string = (version: string): string => version.split('.')[0];
  return major(announced) === major(HOSTING_PROTOCOL_VERSION);
}

/**
 * Determines whether a plugin's announced protocol version is at least a given one, for what a minor
 * version added (closing as a duplicate arrived in 1.3).
 * @param announced The version the plugin announced.
 * @param minimum The version that added the feature.
 * @returns Returns true when the plugin speaks that version or later.
 */
export function hostingProtocolAtLeast(announced: string, minimum: string): boolean {
  const parts: (version: string) => number[] = (version: string): number[] =>
    version.split('.').map((part: string): number => Number.parseInt(part, 10) || 0);
  const [have, want] = [parts(announced), parts(minimum)];
  for (let index: number = 0; index < Math.max(have.length, want.length); index += 1) {
    const difference: number = (have[index] ?? 0) - (want[index] ?? 0);
    if (difference !== 0) {
      return difference > 0;
    }
  }
  return true;
}

/**
 * Determines whether a value is a known optional capability.
 * @param value The candidate.
 * @returns Returns true when the value names a capability.
 */
export function isHostingCapability(value: unknown): value is HostingCapability {
  return typeof value === 'string' && (HOSTING_CAPABILITIES as readonly string[]).includes(value);
}

/**
 * Determines whether a value is a known sign-in mode.
 * @param value The candidate.
 * @returns Returns true when the value names a mode.
 */
export function isHostingAuthMode(value: unknown): value is HostingAuthMode {
  return typeof value === 'string' && (HOSTING_AUTH_MODES as readonly string[]).includes(value);
}

/**
 * Matches the SCP-like remote form git accepts, `user@host:owner/name.git`.
 */
const SCP_LIKE: RegExp = /^[^@/\s]+@([^:/\s]+):(.+)$/;

/**
 * Reads where a git remote URL points: its host, lowercased, and the `owner/name` path after it. What
 * decides which hosting plugin serves a repository — the plugin whose manifest lists the host — so core
 * names no host itself.
 *
 * Accepts `https://`, `ssh://` and `git://` URLs and the SCP-like `git@host:owner/name` form, with or
 * without a trailing `.git`. A path that is not exactly two segments (a GitLab subgroup, a bare host) is
 * not one this vocabulary names, and reads as null.
 * @param remoteUrl The remote's URL.
 * @returns Returns the repository it names, or null when it names none.
 */
export function parseRemoteUrl(remoteUrl: string): HostedRepositoryRef | null {
  const trimmed: string = remoteUrl.trim();
  let host: string;
  let pathPart: string;
  const scp: RegExpExecArray | null = SCP_LIKE.exec(trimmed);
  if (scp !== null && !trimmed.includes('://')) {
    host = scp[1];
    pathPart = scp[2];
  } else {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) {
      return null;
    }
    host = url.hostname;
    pathPart = url.pathname;
  }
  const segments: readonly string[] = pathPart
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/, '')
    .split('/');
  if (segments.length !== 2 || segments.some((segment: string): boolean => segment.length === 0)) {
    return null;
  }
  return { host: host.toLowerCase(), owner: segments[0], name: segments[1] };
}
