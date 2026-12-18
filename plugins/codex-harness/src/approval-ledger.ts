// What the harness remembers between Codex's notifications and its approvals, and between an approval
// and the audit record written when the action completes: kept apart from `main.ts`, which has side
// effects on load, so the bookkeeping the audit depends on can be tested (#1169).

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type FileChangeRequest, fileChangePaths } from './policy';
import { speaksAtLeast, UNSANDBOXED_CARD_PROTOCOL } from './protocol';

/**
 * Why an action was allowed and where it ran, as its audit record will say.
 */
export interface AuditFacts {
  /**
   * Gets why it was allowed.
   */
  readonly source: string;

  /**
   * Gets whether a command ran inside the sandbox; absent when it cannot be known, or for a file change.
   */
  readonly sandboxed?: boolean;
}

/**
 * Records, per Codex item, what is needed to decide its approval and to audit it.
 */
export class ApprovalLedger {
  /**
   * Holds the protocol version Studio declared at the handshake, which says which cards it draws.
   */
  private studioProtocol: string = '';

  /**
   * Holds whether a Codex rule of the user's could have let a command run outside the sandbox without
   * asking this turn, in which case an unasked command's audit record claims nothing about where it ran.
   */
  private rulesMayApply: boolean = true;

  /**
   * Holds, per item, why its action was allowed.
   */
  private readonly sources: Map<string, string> = new Map<string, string>();

  /**
   * Holds, per command item that asked, where it ran once allowed: false when it certainly left the
   * sandbox, undefined when an approval may have let it.
   */
  private readonly where: Map<string, boolean | undefined> = new Map<string, boolean | undefined>();

  /**
   * Holds, per file-change item, the paths it touches, from the item Codex starts before asking.
   */
  private readonly changes: Map<string, readonly string[] | null> = new Map<
    string,
    readonly string[] | null
  >();

  /**
   * Notes the protocol version Studio declared at the handshake.
   * @param version The version, as Studio sent it.
   */
  public handshake(version: unknown): void {
    this.studioProtocol = typeof version === 'string' ? version : '';
  }

  /**
   * Determines whether Studio draws the card for a run outside the sandbox (protocol 1.18.0).
   * @returns Returns true when it does.
   */
  public drawsUnsandboxedCard(): boolean {
    return speaksAtLeast(this.studioProtocol, UNSANDBOXED_CARD_PROTOCOL);
  }

  /**
   * Notes whether the user's own Codex rules could apply this turn.
   * @param mayApply Whether any rule file exists where Codex reads them.
   */
  public userRules(mayApply: boolean): void {
    this.rulesMayApply = mayApply;
  }

  /**
   * Notes a file-change item as Codex starts it, which is before it asks to apply it.
   * @param itemId The item.
   * @param item The item.
   */
  public fileChangeStarted(itemId: string, item: Readonly<Record<string, unknown>>): void {
    this.changes.set(itemId, fileChangePaths(item));
  }

  /**
   * Gets what a file change is known to touch, for deciding its approval.
   * @param itemId The item.
   * @param params The approval request's parameters.
   * @returns Returns the change; with no paths when Codex has not said.
   */
  public fileChange(itemId: string, params: Readonly<Record<string, unknown>>): FileChangeRequest {
    return { paths: this.changes.get(itemId) ?? null, grantRoot: params['grantRoot'] };
  }

  /**
   * Notes that a file change was allowed, and why.
   * @param itemId The item.
   * @param source Why.
   */
  public fileChangeAllowed(itemId: string, source: string): void {
    this.sources.set(itemId, source);
  }

  /**
   * Notes that a command was allowed, why, and where it then ran. A command asked about twice (once,
   * then again to retry without the sandbox) keeps the later answer: it is the one that let it leave.
   * @param itemId The item.
   * @param source Why.
   * @param sandboxed Where it ran, as far as is known.
   */
  public commandAllowed(itemId: string, source: string, sandboxed: boolean | undefined): void {
    this.sources.set(itemId, source);
    this.where.set(itemId, sandboxed);
  }

  /**
   * Reads, and forgets, what an item's audit record says.
   *
   * A command that never asked ran inside the sandbox: Codex runs its known-safe reads without asking,
   * and asks again before retrying one outside it — unless a Codex rule of the user's allowed it, which
   * can run it outside without asking, so where rule files exist that is not claimed. One that asked
   * says what its answer allowed.
   * @param itemId The item.
   * @param isCommand Whether it is a command.
   * @param posture The turn's posture, the reason an action that never asked was allowed.
   * @returns Returns the facts.
   */
  public audit(itemId: string, isCommand: boolean, posture: string): AuditFacts {
    const source: string =
      this.sources.get(itemId) ?? (posture === 'auto-all' ? 'posture' : 'gated-or-auto');
    const asked: boolean = this.where.has(itemId);
    const sandboxed: boolean | undefined = asked
      ? this.where.get(itemId)
      : this.rulesMayApply
        ? undefined
        : true;
    this.sources.delete(itemId);
    this.where.delete(itemId);
    this.changes.delete(itemId);
    return isCommand && sandboxed !== undefined ? { source, sandboxed } : { source };
  }

  /**
   * Forgets everything about the turn that ended; the handshake is kept.
   */
  public clear(): void {
    this.sources.clear();
    this.where.clear();
    this.changes.clear();
  }
}

/**
 * Determines whether any of the user's own Codex rules could apply to a turn: a `.rules` file in the
 * rules folder of Codex's home, or of the workspace's `.codex` folder. Unreadable counts as present,
 * since the point is never to claim a command stayed inside the sandbox when it may not have.
 * @param codexHome Codex's home folder.
 * @param workspaceRoot The workspace, or null for none.
 * @returns Returns true when a rule may apply.
 */
export function userRulesMayApply(codexHome: string, workspaceRoot: string | null): boolean {
  const folders: readonly string[] = [
    join(codexHome, 'rules'),
    ...(workspaceRoot === null ? [] : [join(workspaceRoot, '.codex', 'rules')]),
  ];
  return folders.some((folder: string): boolean => {
    try {
      return readdirSync(folder).some((name: string): boolean => name.endsWith('.rules'));
    } catch (error: unknown) {
      return (error as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  });
}
