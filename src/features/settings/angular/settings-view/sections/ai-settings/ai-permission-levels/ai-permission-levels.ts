import { ChangeDetectionStrategy, Component, computed, inject, Signal } from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import {
  ButtonGroup,
  ButtonGroupOption,
} from '@shared/angular/components/forms/button-group/button-group';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { Table, TableColumn, TableRow, TableRowDef } from '@shared/angular/components/table/table';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import type {
  AgentPermission,
  AgentPosture,
  PermissionLevel,
  PermissionLevels,
} from '@shared/api/ai-types';
import { AGENT_PERMISSIONS, permissionOutcome } from '@shared/api/ai-types';

/**
 * The three levels each permission can be set to, from the most to the least permissive.
 */
const LEVEL_OPTIONS: readonly ButtonGroupOption[] = [
  { value: 'allow', label: 'Allowed' },
  { value: 'ask', label: 'Ask' },
  { value: 'deny', label: 'Denied' },
];

/**
 * The postures by the names the ribbon gives them, for the column that says what each one comes to.
 */
const POSTURE_NAMES: Readonly<Record<AgentPosture, string>> = {
  prompt: 'Prompt All',
  custom: 'Custom',
  'auto-all': 'Allow All',
};

/**
 * Represents the table of agent permissions on the AI › Security & Permissions page (#1168): every
 * permission with its level, Allowed, Ask or Denied, and what that comes to under the posture now in
 * force, so one screen says exactly what an agent may do without asking. The levels are the global
 * ones; a workspace overrides them in its own panel (#1167).
 */
@Component({
  selector: 'app-ai-permission-levels',
  imports: [Button, ButtonGroup, SettingRow, Table, TableRowDef],
  templateUrl: './ai-permission-levels.html',
  styleUrl: './ai-permission-levels.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AiPermissionLevels {
  /**
   * Gets the options each row's level is picked from.
   */
  protected readonly levelOptions: readonly ButtonGroupOption[] = LEVEL_OPTIONS;

  /**
   * Holds the settings service the levels and posture are read from and written to.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Gets the posture in force.
   */
  private readonly posture: Signal<AgentPosture> = this.settings.aiPermissionPosture;

  /**
   * Gets every permission's level.
   */
  private readonly levels: Signal<PermissionLevels> = this.settings.aiPermissionLevels;

  /**
   * Gets the tools denied outright by an earlier version that no permission covers, listed under the
   * table so a Deny the migration kept can be found and taken back.
   */
  protected readonly deniedTools: Signal<readonly string[]> = this.settings.aiDeniedTools;

  /**
   * Gets the table's columns; the last is headed with the posture its answers are for.
   */
  protected readonly columns: Signal<readonly TableColumn[]> = computed(
    (): readonly TableColumn[] => [
      { id: 'permission', header: 'Permission' },
      { id: 'level', header: 'Level', width: '15rem' },
      { id: 'now', header: `Under ${POSTURE_NAMES[this.posture()]}`, width: '9rem' },
    ],
  );

  /**
   * Gets the table's rows, one per permission.
   */
  protected readonly rows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] =>
    AGENT_PERMISSIONS.map((permission: AgentPermission): TableRow => ({
      id: permission.id,
      data: permission,
    })),
  );

  /**
   * Gets a permission's level.
   * @param permission The permission.
   * @returns Returns its level.
   */
  protected levelOf(permission: AgentPermission): PermissionLevel {
    return this.levels()[permission.id];
  }

  /**
   * Says what a permission comes to under the posture in force: whether an agent goes ahead, asks, or
   * is refused. Worked out from what a run carries and the gates' own rules, so it never says more than
   * the gates do. A permission that opens part of the sandbox has no prompt, so for it the answers are
   * open or closed.
   * @param permission The permission.
   * @returns Returns the answer, in the user's words.
   */
  protected outcome(permission: AgentPermission): string {
    const decision: PermissionLevel = permissionOutcome(
      this.posture(),
      this.levels(),
      permission.id,
      {
        deniedTools: this.settings.aiDeniedTools(),
        autoAllowSandboxedShell: this.settings.get('ai.autoAllowSandboxedShell'),
      },
    );
    if (decision === 'deny') {
      return 'Refused';
    }
    if (permission.gate === 'sandbox') {
      return decision === 'allow' ? 'Open' : 'Closed';
    }
    return decision === 'allow' ? 'Without asking' : 'Asks first';
  }

  /**
   * Sets a permission's level.
   * @param permission The permission.
   * @param level The picked level.
   */
  protected setLevel(permission: AgentPermission, level: string): void {
    this.log.info('settings.ai', 'Permission level changed', permission.id, level);
    this.settings.setAiPermissionLevel(permission.id, level as PermissionLevel);
  }

  /**
   * Stops denying a tool that was kept from an earlier version.
   * @param tool The tool.
   */
  protected removeDenied(tool: string): void {
    this.log.info('settings.ai', 'Denied tool removed', tool);
    this.settings.setAiDeniedTools(
      this.deniedTools().filter((candidate: string): boolean => candidate !== tool),
    );
  }
}
