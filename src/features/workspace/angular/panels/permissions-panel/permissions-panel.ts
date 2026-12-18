import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  signal,
  Signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import {
  ButtonGroup,
  ButtonGroupOption,
} from '@shared/angular/components/forms/button-group/button-group';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Table, TableColumn, TableRow, TableRowDef } from '@shared/angular/components/table/table';
import { Ai } from '@shared/angular/services/ai/ai';
import { Agent } from '@shared/angular/services/agent/agent';
import { AgentExclusions } from '@shared/angular/services/agent-exclusions/agent-exclusions';
import { AgentHost, AgentHosts } from '@shared/angular/services/agent-hosts/agent-hosts';
import {
  AgentRequestEntry,
  AgentRequests,
} from '@shared/angular/services/agent-requests/agent-requests';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { Settings } from '@shared/angular/services/settings/settings';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import { WorkspacePermissions } from '@shared/angular/services/workspace-permissions/workspace-permissions';
import type {
  AgentPermission,
  AgentPermissionId,
  AgentPosture,
  AiPermissionGrant,
  AiWorkspacePermissions,
  PermissionLevel,
  PermissionLevels,
  WorkspaceLevel,
  WorkspacePermissionLayer,
  WorkspacePermissionSettings,
} from '@shared/api/ai-types';
import {
  AGENT_PERMISSIONS,
  isSettingsOnly,
  levelEntry,
  permissionOutcome,
  resolveWorkspaceLevels,
  workspaceLevels,
} from '@shared/api/ai-types';
import {
  CommandExplanation,
  exclusionRows,
  explainCommand,
  hostRows,
  ListRow,
  pathRows,
  RowAction,
  workspaceGrants,
} from './permissions-panel-rows';
import { PanelList, PermissionsPanelEdits } from './permissions-panel-edits';
import {
  EXCLUSION_STATUS_NAMES,
  LEVEL_NAMES,
  POSTURE_NAMES,
  SOURCE_NAMES,
  STATUS_NAMES,
} from './permissions-panel-words';

/**
 * The value the level picker uses for "use the global level".
 */
const DEFAULT_LEVEL: string = 'default';

/**
 * The options each permission's workspace level is picked from.
 */
const LEVEL_OPTIONS: readonly ButtonGroupOption[] = [
  { value: DEFAULT_LEVEL, label: 'Default' },
  { value: 'allow', label: 'Allowed' },
  { value: 'ask', label: 'Ask' },
  { value: 'deny', label: 'Denied' },
];

/**
 * The options for a permission only Settings may widen: the workspace can only narrow it.
 */
const NARROWING_OPTIONS: readonly ButtonGroupOption[] = LEVEL_OPTIONS.filter(
  (option: ButtonGroupOption): boolean => option.value !== 'allow',
);

/**
 * The columns of the permission table.
 */
const LEVEL_COLUMNS: readonly TableColumn[] = [
  { id: 'permission', header: 'Permission' },
  { id: 'workspace', header: 'This Workspace', width: '19rem' },
  { id: 'global', header: 'Default', width: '6rem' },
  { id: 'effect', header: 'In Effect', width: '14rem' },
];

/**
 * The columns of the three lists.
 */
const LIST_COLUMNS: readonly TableColumn[] = [
  { id: 'value', header: 'Entry' },
  { id: 'status', header: 'Here', width: '10rem' },
  { id: 'source', header: 'From', width: '13rem' },
  { id: 'actions', header: '', width: '12rem', align: 'end' },
];

/**
 * The columns of the remembered permissions.
 */
const GRANT_COLUMNS: readonly TableColumn[] = [
  { id: 'permission', header: 'Permission' },
  { id: 'granted', header: 'Granted', width: '7rem' },
  { id: 'revoke', header: '', width: '5.5rem', align: 'end' },
];

/**
 * The workspace's Security & Permissions panel (#1167): for the open workspace, the posture and each
 * permission's level (the workspace's, the global one it inherits, and which wins), the commands that
 * run outside the sandbox here, the hosts and write paths, the permissions remembered here with Revoke,
 * and a live strip of the agents working here.
 *
 * The workspace's own values live in its `.studio/workspace.json` and travel with the repository, so a
 * value there that would widen what agents may do is shown as ignored until the user uses it here; one
 * that narrows applies at once. Changing a value here writes the file and, for a widening value, accepts
 * it on this computer in the same step.
 */
@Component({
  selector: 'app-permissions-panel',
  imports: [Button, ButtonGroup, NgTemplateOutlet, Table, TableRowDef, TextField],
  templateUrl: './permissions-panel.html',
  styleUrl: './permissions-panel.scss',
  providers: [PermissionsPanelEdits],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PermissionsPanel {
  /**
   * Gets the dock panel descriptor this body renders. Supplied by the dock outlet; unused here because
   * the dock chrome renders the title.
   */
  public readonly panel: InputSignal<DockPanel> = input.required<DockPanel>();

  /**
   * Gets the options each permission's workspace level is picked from.
   */
  protected readonly levelOptions: readonly ButtonGroupOption[] = LEVEL_OPTIONS;

  /**
   * Gets the permission table's columns.
   */
  protected readonly levelColumns: readonly TableColumn[] = LEVEL_COLUMNS;

  /**
   * Gets the lists' columns.
   */
  protected readonly listColumns: readonly TableColumn[] = LIST_COLUMNS;

  /**
   * Gets the remembered permissions' columns.
   */
  protected readonly grantColumns: readonly TableColumn[] = GRANT_COLUMNS;

  /**
   * Holds the edits the panel makes, and what went wrong with the last.
   */
  protected readonly edits: PermissionsPanelEdits = inject(PermissionsPanelEdits);

  /**
   * Holds the workspace the panel is for.
   */
  private readonly workspace: Workspace = inject(Workspace);

  /**
   * Holds the settings the global levels and lists are read from.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds each workspace's own permissions as the main process applies them.
   */
  private readonly permissions: WorkspacePermissions = inject(WorkspacePermissions);

  /**
   * Holds each workspace's excluded commands.
   */
  private readonly exclusions: AgentExclusions = inject(AgentExclusions);

  /**
   * Holds every agent conversation, for the live strip.
   */
  private readonly hosts: AgentHosts = inject(AgentHosts);

  /**
   * Holds the questions agents are waiting on, for the live strip.
   */
  private readonly requests: AgentRequests = inject(AgentRequests);

  /**
   * Holds the AI client remembered permissions are read and revoked through.
   */
  private readonly ai: Ai = inject(Ai);

  /**
   * Holds the notification store, told when a revoke could not be saved.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the remembered permissions as last read.
   */
  private readonly grants: WritableSignal<readonly AiPermissionGrant[]> = signal<
    readonly AiPermissionGrant[]
  >([]);

  /**
   * Gets the command typed into the "why does it run unsandboxed" check.
   */
  protected readonly command: WritableSignal<string> = signal<string>('');

  /**
   * Gets the drafts of the three add fields.
   */
  protected readonly drafts: {
    readonly exclusion: WritableSignal<string>;
    readonly host: WritableSignal<string>;
    readonly path: WritableSignal<string>;
  } = { exclusion: signal<string>(''), host: signal<string>(''), path: signal<string>('') };

  /**
   * Gets the open workspace's root, or null when none is open.
   */
  protected readonly root: Signal<string | null> = computed(
    (): string | null => this.workspace.root()?.path ?? null,
  );

  /**
   * Gets the workspace's permissions as the main process applies them.
   */
  protected readonly applied: Signal<AiWorkspacePermissions | undefined> = computed(
    (): AiWorkspacePermissions | undefined => {
      const root: string | null = this.root();
      return root === null ? undefined : this.permissions.all().get(root);
    },
  );

  /**
   * Gets the workspace's own settings, as the main process last read them from its file.
   */
  private readonly fileSettings: Signal<WorkspacePermissionSettings> = computed(
    (): WorkspacePermissionSettings => this.applied()?.settings ?? {},
  );

  /**
   * Gets the workspace's layer as a run merges it.
   */
  private readonly layer: Signal<WorkspacePermissionLayer> = computed(
    (): WorkspacePermissionLayer => ({
      settings: this.fileSettings(),
      applying: this.applied()?.applying ?? [],
    }),
  );

  /**
   * Gets the posture every agent answers to.
   */
  protected readonly posture: Signal<string> = computed(
    (): string => POSTURE_NAMES[this.settings.aiPermissionPosture()],
  );

  /**
   * Gets each permission's level here: the workspace's, the global one, and which wins.
   */
  protected readonly levels: Signal<readonly WorkspaceLevel[]> = computed(
    (): readonly WorkspaceLevel[] =>
      resolveWorkspaceLevels(this.settings.aiPermissionLevels(), this.layer()),
  );

  /**
   * Gets the permission table's rows.
   */
  protected readonly levelRows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] =>
    this.levels().map((level: WorkspaceLevel): TableRow => ({ id: level.id, data: level })),
  );

  /**
   * Gets how many of the workspace's widening values are ignored until used here.
   */
  protected readonly waitingCount: Signal<number> = computed(
    (): number =>
      this.levels().filter((level: WorkspaceLevel): boolean => level.waiting).length +
      [...this.hostRows(), ...this.pathRows()].filter(
        (row: TableRow): boolean => (row.data as ListRow).status === 'waiting',
      ).length,
  );

  /**
   * Gets the excluded-command rows.
   */
  protected readonly exclusionRows: Signal<readonly TableRow[]> = computed(
    (): readonly TableRow[] => {
      const root: string | null = this.root();
      return tableRows(
        exclusionRows(
          this.settings.aiExcludedCommands(),
          root === null ? undefined : this.exclusions.all().get(root),
        ),
      );
    },
  );

  /**
   * Gets why the command typed into the check does or does not run outside the sandbox.
   */
  protected readonly explanation: Signal<CommandExplanation | null> = computed(
    (): CommandExplanation | null =>
      this.command().trim() === ''
        ? null
        : explainCommand(
            this.command(),
            this.exclusionRows().map((row: TableRow): ListRow => row.data as ListRow),
          ),
  );

  /**
   * Gets the host rows.
   */
  protected readonly hostRows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] =>
    tableRows(
      hostRows({
        development: this.settings.aiDevelopmentHosts(),
        allowed: this.settings.aiAllowedNetworkLocations(),
        denied: this.settings.aiDeniedNetworkLocations(),
        settings: this.fileSettings(),
        applying: this.layer().applying,
        refused: this.applied()?.refused ?? [],
        grants: this.workspaceGrants(true),
      }),
    ),
  );

  /**
   * Gets the write-path rows.
   */
  protected readonly pathRows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] =>
    tableRows(
      pathRows({
        allowed: this.settings.aiAllowedWritePaths(),
        denied: this.settings.aiDeniedWritePaths(),
        settings: this.fileSettings(),
      }),
    ),
  );

  /**
   * Gets the rows of the permissions remembered here that are not hosts.
   */
  protected readonly grantRows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] =>
    this.workspaceGrants(false).map((grant: AiPermissionGrant): TableRow => ({
      id: grant.key,
      data: grant,
    })),
  );

  /**
   * Gets the live strip: how many agents work here, how many are working and waiting, and how many
   * commands they ran outside the sandbox this session.
   */
  protected readonly live: Signal<string> = computed((): string => {
    const root: string | null = this.root();
    const agents: readonly Agent[] = this.hosts
      .hosts()
      .map((host: AgentHost): Agent => host.agent)
      .filter((agent: Agent): boolean => root !== null && agent.runWorkspaceRoot() === root);
    const waiting: ReadonlySet<Agent> = new Set<Agent>(
      this.requests.entries().map((entry: AgentRequestEntry): Agent => entry.agent),
    );
    const working: number = agents.filter((agent: Agent): boolean => agent.isRunning()).length;
    const asking: number = agents.filter((agent: Agent): boolean => waiting.has(agent)).length;
    const unsandboxed: number = agents.reduce(
      (sum: number, agent: Agent): number => sum + agent.unsandboxedRuns(),
      0,
    );
    return [
      agents.length === 1 ? '1 agent here' : `${agents.length} agents here`,
      `${working} working`,
      `${asking} waiting for you`,
      unsandboxed === 1 ? '1 run outside the sandbox' : `${unsandboxed} runs outside the sandbox`,
    ].join(' · ');
  });

  /**
   * Reads what the panel shows for the workspace whenever it changes.
   */
  public constructor() {
    effect((): void => {
      const root: string | null = this.root();
      if (root === null) {
        return;
      }
      untracked((): void => {
        void this.permissions.refresh(root);
        void this.exclusions.refresh(root);
        void this.loadGrants();
      });
    });
  }

  /**
   * Gets the levels a permission can be set to here: for one only Settings may widen, Default, Ask and
   * Denied, since an Allowed from a workspace would never apply.
   * @param level The permission's level here.
   * @returns Returns the options.
   */
  protected optionsFor(level: WorkspaceLevel): readonly ButtonGroupOption[] {
    return isSettingsOnly(level.id) ? NARROWING_OPTIONS : this.levelOptions;
  }

  /**
   * Gets the value a permission's level picker shows.
   * @param level The permission's level here.
   * @returns Returns the workspace's level, or the default marker.
   */
  protected pickerValue(level: WorkspaceLevel): string {
    return level.workspace ?? DEFAULT_LEVEL;
  }

  /**
   * Gets a permission's name and description.
   * @param id The permission.
   * @returns Returns the permission.
   */
  protected permission(id: AgentPermissionId): AgentPermission {
    return AGENT_PERMISSIONS.find((candidate: AgentPermission): boolean => candidate.id === id)!;
  }

  /**
   * Says what a permission comes to here: whether an agent goes ahead, asks or is refused, and which
   * layer decides it.
   * @param level The permission's level here.
   * @returns Returns the answer, in the user's words.
   */
  protected outcome(level: WorkspaceLevel): string {
    const posture: AgentPosture = this.settings.aiPermissionPosture();
    const levels: PermissionLevels = workspaceLevels(
      this.settings.aiPermissionLevels(),
      this.layer(),
    );
    const decision: PermissionLevel = permissionOutcome(posture, levels, level.id, {
      deniedTools: this.settings.aiDeniedTools(),
      autoAllowSandboxedShell: this.settings.get('ai.autoAllowSandboxedShell'),
    });
    const where: string = level.source === 'workspace' ? 'this workspace' : 'Settings';
    if (decision === 'deny') {
      return `Refused · ${where}`;
    }
    if (this.permission(level.id).gate === 'sandbox') {
      return `${decision === 'allow' ? 'Open' : 'Closed'} · ${where}`;
    }
    return `${decision === 'allow' ? 'Without asking' : 'Asks first'} · ${where}`;
  }

  /**
   * Sets a permission's level for this workspace, or returns it to the default.
   * @param level The permission's level here.
   * @param value The picked value.
   * @returns Returns a promise that settles once it is saved.
   */
  protected setLevel(level: WorkspaceLevel, value: string): Promise<void> {
    return this.edits.setLevel(
      this.root(),
      level,
      value === DEFAULT_LEVEL ? undefined : (value as PermissionLevel),
    );
  }

  /**
   * Accepts a workspace level that is waiting, on this computer.
   * @param level The permission's level here.
   * @returns Returns a promise that settles once it is accepted.
   */
  protected useLevelHere(level: WorkspaceLevel): Promise<void> {
    return level.workspace === undefined
      ? Promise.resolve()
      : this.edits.useHere(this.root(), [levelEntry(level.id, level.workspace)]);
  }

  /**
   * Does what a list row's button says.
   * @param list The list the row is in.
   * @param row The row.
   * @param action The action.
   * @returns Returns a promise that settles once it is done.
   */
  protected async act(list: PanelList, row: ListRow, action: RowAction): Promise<void> {
    if (action === 'revoke' && row.grant !== undefined) {
      await this.revoke(row.grant);
      return;
    }
    await this.edits.act(this.root(), list, row, action);
  }

  /**
   * Adds what an add field holds.
   * @param list The list.
   * @param as Whether it is allowed or denied (ignored for excluded commands).
   * @returns Returns a promise that settles once it is added.
   */
  protected async add(list: PanelList, as: 'allow' | 'deny'): Promise<void> {
    const draft: WritableSignal<string> = this.drafts[list];
    if (await this.edits.add(this.root(), list, draft(), as)) {
      draft.set('');
    }
  }

  /**
   * Names a permission's global level.
   * @param level The permission's level here.
   * @returns Returns the level's name.
   */
  protected levelName(level: WorkspaceLevel): string {
    return LEVEL_NAMES[level.global];
  }

  /**
   * Names what a list row's value comes to here.
   * @param list The list the row is in.
   * @param row The row.
   * @returns Returns the words.
   */
  protected statusName(list: PanelList, row: ListRow): string {
    return (list === 'exclusion' ? EXCLUSION_STATUS_NAMES : STATUS_NAMES)[row.status];
  }

  /**
   * Names where a list row's value comes from.
   * @param row The row.
   * @returns Returns the words.
   */
  protected sourceName(row: ListRow): string {
    return SOURCE_NAMES[row.source];
  }

  /**
   * Gets the words for what can be done with a row.
   * @param action The action.
   * @returns Returns the button's label.
   */
  protected actionLabel(action: RowAction): string {
    switch (action) {
      case 'remove':
        return 'Remove';
      case 'revoke':
        return 'Revoke';
      case 'use-here':
        return 'Use Here';
      case 'deny-here':
        return 'Deny Here';
      default:
        return 'Allow Again';
    }
  }

  /**
   * Names what a remembered permission covers.
   * @param grant The grant.
   * @returns Returns the tool, and the exact command when it is for one.
   */
  protected describeGrant(grant: AiPermissionGrant): string {
    return grant.command === null ? `${grant.tool} (any use)` : `${grant.tool}: ${grant.command}`;
  }

  /**
   * Says when a permission was remembered.
   * @param grant The grant.
   * @returns Returns the date, or that it is older than the record.
   */
  protected granted(grant: AiPermissionGrant): string {
    return grant.grantedAt === null
      ? 'Before 2026-11'
      : new Date(grant.grantedAt).toLocaleDateString();
  }

  /**
   * Revokes a remembered permission, then reads them again. One that could not be saved still holds
   * until Studio restarts, and says so.
   * @param grant The grant.
   * @returns Returns a promise that settles once the list is current.
   */
  protected async revoke(grant: AiPermissionGrant): Promise<void> {
    this.log.info('PermissionsPanel', 'Permission grant revoked', grant.tool);
    const saved: boolean | undefined = await this.ai.client?.revokePermissionGrant({
      key: grant.key,
      workspaceRoot: grant.workspaceRoot,
    });
    if (saved === false) {
      this.notifications.notify({
        severity: 'error',
        title: 'The permission could not be revoked for good',
        detail: `${grant.tool} is revoked for now, but it could not be saved and will return when Studio restarts.`,
      });
    }
    await this.loadGrants();
  }

  /**
   * Gets the permissions remembered for this workspace.
   * @param hosts Whether to get the hosts (true) or everything else (false).
   * @returns Returns the grants.
   */
  private workspaceGrants(hosts: boolean): readonly AiPermissionGrant[] {
    const root: string | null = this.root();
    if (root === null) {
      return [];
    }
    const others: readonly AiPermissionGrant[] = workspaceGrants(this.grants(), root);
    return hosts
      ? this.grants().filter(
          (grant: AiPermissionGrant): boolean =>
            grant.workspaceRoot === root && !others.includes(grant),
        )
      : others;
  }

  /**
   * Reads the remembered permissions (no-op without a bridge).
   * @returns Returns a promise that settles once they are read.
   */
  private async loadGrants(): Promise<void> {
    this.grants.set((await this.ai.client?.listPermissionGrants()) ?? []);
  }
}

/**
 * Wraps list rows as table rows.
 * @param rows The list rows.
 * @returns Returns the table rows.
 */
function tableRows(rows: readonly ListRow[]): readonly TableRow[] {
  return rows.map((row: ListRow): TableRow => ({ id: row.id, data: row }));
}
