import { inject, Injectable, signal, Signal, WritableSignal } from '@angular/core';
import { AgentExclusions } from '@shared/angular/services/agent-exclusions/agent-exclusions';
import { Log } from '@shared/angular/services/log/log';
import {
  WorkspacePermissionChange,
  WorkspacePermissions,
} from '@shared/angular/services/workspace-permissions/workspace-permissions';
import type {
  AgentPermissionId,
  PermissionLevel,
  WorkspaceLevel,
  WorkspacePermissionSettings,
} from '@shared/api/ai-types';
import {
  hasHiddenCharacter,
  isSettingsOnly,
  hostEntry,
  isBroadHost,
  levelEntry,
  normaliseWritePath,
} from '@shared/api/ai-types';
import { isValidExcludedCommand, normaliseExcludedCommand } from '@shared/api/excluded-commands';
import { sanitizeNetworkLocations } from '@shared/api/network-locations';
import { ListRow, RowAction } from './permissions-panel-rows';

/**
 * Names one of the panel's lists.
 */
export type PanelList = 'exclusion' | 'host' | 'path';

/**
 * Describes what went wrong with the last edit, shown under the list it was made in.
 */
export interface PanelEditError {
  /**
   * Gets the list the edit was made in, or `levels` for the permission table.
   */
  readonly list: PanelList | 'levels';

  /**
   * Gets what went wrong, in the user's words.
   */
  readonly text: string;
}

/**
 * The message shown when the workspace's file cannot be changed from here.
 */
const NOT_EDITABLE: string =
  'This workspace’s settings could not be changed. They can be changed only while it is the workspace in front, and only in its own .studio folder.';

/**
 * The message shown for a host too wide for a workspace to allow.
 */
const BROAD_HOST: string =
  'That pattern covers hosts anyone can set up, so a workspace can’t allow it. If you mean it, add it in Settings.';

/**
 * Makes the changes the workspace's Security & Permissions panel (#1167) offers: a permission's level,
 * and the entries of its excluded commands, hosts and write paths. Each change to the workspace's own
 * file is made to what the file holds at that moment, and written with the acceptances it carries: a
 * value the user sets here that would widen what agents may do is accepted on this computer once the
 * write has succeeded, and one the user takes back stops being accepted. A value no workspace may
 * widen to is refused before anything is written.
 */
@Injectable()
export class PermissionsPanelEdits {
  /**
   * Holds each workspace's own permissions.
   */
  private readonly permissions: WorkspacePermissions = inject(WorkspacePermissions);

  /**
   * Holds each workspace's excluded commands.
   */
  private readonly exclusions: AgentExclusions = inject(AgentExclusions);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds what went wrong with the last edit.
   */
  private readonly errorState: WritableSignal<PanelEditError | null> =
    signal<PanelEditError | null>(null);

  /**
   * Gets what went wrong with the last edit, or null when it went through.
   */
  public readonly error: Signal<PanelEditError | null> = this.errorState.asReadonly();

  /**
   * Sets a permission's level for the workspace, or returns it to the default.
   * @param root The workspace root, or null for none.
   * @param level The permission's level here.
   * @param next The new level, or undefined for the default.
   * @returns Returns a promise that settles once it is saved.
   */
  public async setLevel(
    root: string | null,
    level: WorkspaceLevel,
    next: PermissionLevel | undefined,
  ): Promise<void> {
    const id: AgentPermissionId = level.id;
    if (next === 'allow' && isSettingsOnly(id)) {
      this.fail(
        'levels',
        'Only Settings can allow this: what then runs outside the sandbox is decided by files in the repository.',
      );
      return;
    }
    await this.change('levels', root, (current: WorkspacePermissionSettings) => {
      const levels: Partial<Record<AgentPermissionId, PermissionLevel>> = { ...current.levels };
      const previous: PermissionLevel | undefined = levels[id];
      if (next === undefined) {
        delete levels[id];
      } else {
        levels[id] = next;
      }
      return {
        settings: { ...current, levels },
        accept: next === undefined || next === 'deny' ? [] : [levelEntry(id, next)],
        forget:
          previous === undefined || previous === 'deny' || previous === next
            ? []
            : [levelEntry(id, previous)],
      };
    });
  }

  /**
   * Accepts values the workspace's file already holds, on this computer.
   * @param root The workspace root, or null for none.
   * @param entries The values.
   * @returns Returns a promise that settles once they are accepted.
   */
  public async useHere(root: string | null, entries: readonly string[]): Promise<void> {
    if (root === null) {
      return;
    }
    this.log.info('PermissionsPanel', 'Used workspace values here', entries.length);
    await this.permissions.decide(root, entries);
  }

  /**
   * Does what a list row's button says.
   * @param root The workspace root, or null for none.
   * @param list The list the row is in.
   * @param row The row.
   * @param action The action.
   * @returns Returns a promise that settles once it is done.
   */
  public async act(
    root: string | null,
    list: PanelList,
    row: ListRow,
    action: RowAction,
  ): Promise<void> {
    if (root === null) {
      return;
    }
    if (list === 'exclusion') {
      await this.removeExclusion(root, row);
      return;
    }
    // Why: only a host is ever accepted; a write path a workspace's file allows never applies.
    const entries: readonly string[] = list === 'host' ? [hostEntry(row.value)] : [];
    if (action === 'use-here') {
      await this.useHere(root, entries);
      return;
    }
    const allowedKey: 'allowedHosts' | 'allowedWritePaths' =
      list === 'host' ? 'allowedHosts' : 'allowedWritePaths';
    const deniedKey: 'deniedHosts' | 'deniedWritePaths' =
      list === 'host' ? 'deniedHosts' : 'deniedWritePaths';
    const removesDenial: boolean =
      action === 'allow-again' || (action === 'remove' && row.status === 'denied');
    const adds: boolean = action === 'deny-here';
    await this.change(
      list,
      root,
      (current: WorkspacePermissionSettings): WorkspacePermissionChange => ({
        settings: {
          ...current,
          [allowedKey]: removesDenial
            ? current[allowedKey]
            : without(current[allowedKey], row.value),
          [deniedKey]: adds
            ? withValue(current[deniedKey], row.value)
            : removesDenial
              ? without(current[deniedKey], row.value)
              : current[deniedKey],
        },
        accept: [],
        forget: removesDenial ? [] : entries,
      }),
    );
  }

  /**
   * Adds what an add field holds: an excluded command for this user, a host allowed or denied in the
   * workspace, or a path denied in it.
   * @param root The workspace root, or null for none.
   * @param list The list.
   * @param draft What was typed.
   * @param as Whether it is allowed or denied (for hosts only).
   * @returns Returns a promise resolving to whether it was added, so the field can be cleared.
   */
  public async add(
    root: string | null,
    list: PanelList,
    draft: string,
    as: 'allow' | 'deny',
  ): Promise<boolean> {
    if (root === null || draft.trim() === '') {
      return false;
    }
    switch (list) {
      case 'exclusion':
        return this.addExclusion(root, draft);
      case 'host':
        return this.addHost(root, draft, as);
      default:
        return this.denyPath(root, draft);
    }
  }

  /**
   * Removes an excluded command: the only thing its button does here, since the repository's list is
   * allowed only in Settings.
   * @param root The workspace root.
   * @param row The row.
   * @returns Returns a promise that settles once it is done.
   */
  private async removeExclusion(root: string, row: ListRow): Promise<void> {
    const lists: { readonly private: readonly string[]; readonly shared: readonly string[] } =
      this.exclusions.of(root) ?? { private: [], shared: [] };
    if (row.source === 'private') {
      await this.exclusions.setPrivate(root, without(lists.private, row.value));
    } else if (row.source === 'workspace') {
      await this.exclusions.setShared(without(lists.shared, row.value));
    }
  }

  /**
   * Excludes a command for this user in the workspace.
   * @param root The workspace root.
   * @param draft What was typed.
   * @returns Returns a promise resolving to whether it was added.
   */
  private async addExclusion(root: string, draft: string): Promise<boolean> {
    const pattern: string = normaliseExcludedCommand(draft);
    if (!isValidExcludedCommand(pattern) || hasHiddenCharacter(pattern)) {
      return this.fail(
        'exclusion',
        'That isn’t a command Studio can exclude: give a command (make build), or a command and :* (npx ng:*).',
      );
    }
    this.errorState.set(null);
    await this.exclusions.excludeForWorkspace(root, pattern);
    return true;
  }

  /**
   * Allows or denies a host in the workspace.
   * @param root The workspace root.
   * @param draft What was typed.
   * @param as Whether it is allowed or denied.
   * @returns Returns a promise resolving to whether it was added.
   */
  private addHost(root: string, draft: string, as: 'allow' | 'deny'): Promise<boolean> {
    const host: string | undefined = hasHiddenCharacter(draft)
      ? undefined
      : sanitizeNetworkLocations([draft])[0];
    if (host === undefined) {
      return Promise.resolve(
        this.fail(
          'host',
          'That isn’t a host Studio can use: give a name such as api.example.com or *.example.com.',
        ),
      );
    }
    if (as === 'allow' && isBroadHost(host)) {
      return Promise.resolve(this.fail('host', BROAD_HOST));
    }
    return this.change(
      'host',
      root,
      (current: WorkspacePermissionSettings): WorkspacePermissionChange => ({
        settings: {
          ...current,
          allowedHosts:
            as === 'allow'
              ? withValue(current.allowedHosts, host)
              : without(current.allowedHosts, host),
          deniedHosts:
            as === 'deny'
              ? withValue(current.deniedHosts, host)
              : without(current.deniedHosts, host),
        },
        accept: as === 'allow' ? [hostEntry(host)] : [],
        forget: as === 'deny' ? [hostEntry(host)] : [],
      }),
    );
  }

  /**
   * Denies writing to a path in the workspace. A workspace allows no write paths: extra ones are set in
   * Settings.
   * @param root The workspace root.
   * @param draft The path typed.
   * @returns Returns a promise resolving to whether it was added.
   */
  private denyPath(root: string, draft: string): Promise<boolean> {
    const path: string | undefined = normaliseWritePath(draft);
    if (path === undefined) {
      return Promise.resolve(
        this.fail(
          'path',
          'That isn’t a path Studio can use. A path in the workspace can’t climb out of it.',
        ),
      );
    }
    return this.change(
      'path',
      root,
      (current: WorkspacePermissionSettings): WorkspacePermissionChange => ({
        settings: { ...current, deniedWritePaths: withValue(current.deniedWritePaths, path) },
        accept: [],
        forget: [],
      }),
    );
  }

  /**
   * Says what went wrong with an edit that was not made.
   * @param list The list the edit was made in.
   * @param text What went wrong.
   * @returns Returns false, that nothing was added.
   */
  private fail(list: PanelList | 'levels', text: string): boolean {
    this.errorState.set({ list, text });
    return false;
  }

  /**
   * Writes a change to the workspace's file with its acceptances, and says if it could not be made.
   * @param list The list the change was made in.
   * @param root The workspace root, or null for none.
   * @param edit Makes the change from what the file holds now.
   * @returns Returns a promise resolving to whether it was made.
   */
  private async change(
    list: PanelList | 'levels',
    root: string | null,
    edit: (current: WorkspacePermissionSettings) => WorkspacePermissionChange,
  ): Promise<boolean> {
    if (root === null) {
      return false;
    }
    const made: boolean = await this.permissions.change(root, edit);
    this.errorState.set(made ? null : { list, text: NOT_EDITABLE });
    return made;
  }
}

/**
 * Adds a value to a list, once.
 * @param list The list, or undefined for none.
 * @param value The value.
 * @returns Returns the list with the value.
 */
function withValue(list: readonly string[] | undefined, value: string): readonly string[] {
  return (list ?? []).includes(value) ? (list ?? []) : [...(list ?? []), value];
}

/**
 * Takes a value out of a list.
 * @param list The list, or undefined for none.
 * @param value The value.
 * @returns Returns the list without it.
 */
function without(list: readonly string[] | undefined, value: string): readonly string[] {
  return (list ?? []).filter((candidate: string): boolean => candidate !== value);
}
