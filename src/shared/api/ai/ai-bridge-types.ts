// Shared AI-agent bridge contract (main-process capability requests and the renderer's replies),
// platform-neutral (types only) so both the Electron back-end and the Angular front-end can import it.

import type { AgentSurface } from './ai-tool-surface';
import type { WorkspacePermissionSettings } from './workspace-permissions';

/**
 * Says which run a capability request comes from: the tab (or workspace view) the agent is docked
 * to, its surface, and the workspace it acts within.
 *
 * ⛔ Stamped by the main process from the run's own request, NEVER from tool input. The model and a
 * harness plugin decide what goes in `input`; they cannot decide this. It is what lets a renderer
 * capability resolve "this agent's workspace" rather than "whichever workspace is focused" — the
 * difference between workspace isolation and an agent in one workspace reading another's terminals.
 */
export interface AiBridgeScope {
  /**
   * Gets the id the run's agent is docked to: a tab id, or — for an agent docked in a workspace — the
   * workspace view's scope id. Null
   * when the run named no owner.
   */
  readonly owningTabId: string | null;

  /**
   * Gets the surface the run acts on.
   */
  readonly surface: AgentSurface;

  /**
   * Gets the workspace root the run acts within, or null for none.
   */
  readonly workspaceRoot: string | null;
}

/**
 * The scope a capability sees when a request carries none — a renderer talking to an older main
 * process, or a test. It owns nothing, so nothing scoped resolves through it.
 */
export const UNSCOPED_BRIDGE_REQUEST: AiBridgeScope = {
  owningTabId: null,
  surface: 'project',
  workspaceRoot: null,
};

/**
 * A request from the main process for the renderer to fulfil an in-app capability (read/write a
 * document, etc.). Correlated with its reply by {@link requestId}.
 */
export interface AiBridgeRequest {
  /**
   * Gets the correlation identifier the reply must echo.
   */
  readonly requestId: string;

  /**
   * Gets the name of the capability to invoke.
   */
  readonly capability: string;

  /**
   * Gets the capability's input.
   */
  readonly input: unknown;

  /**
   * Gets the run the request comes from (see {@link AiBridgeScope}).
   */
  readonly scope?: AiBridgeScope;
}

/**
 * The renderer's reply to an {@link AiBridgeRequest}.
 */
export interface AiBridgeReply {
  /**
   * Gets the correlation identifier of the request being answered.
   */
  readonly requestId: string;

  /**
   * Gets a value indicating whether the capability succeeded.
   */
  readonly ok: boolean;

  /**
   * Gets the capability's result, when successful.
   */
  readonly result?: unknown;

  /**
   * Gets the error message, when it failed.
   */
  readonly error?: string;
}

/**
 * How long a granted permission is remembered by the broker: for the rest of the app session, for
 * the current workspace (persisted), or everywhere (persisted). A grant with no remember scope
 * applies to this one tool use only.
 */
export type AiPermissionRemember = 'session' | 'workspace' | 'always';

/**
 * Describes one remembered permission grant, as Settings lists it (#1164).
 */
export interface AiPermissionGrant {
  /**
   * Gets the rule key the grant is held under, which is what revoking it names.
   */
  readonly key: string;

  /**
   * Gets the tool's display name.
   */
  readonly tool: string;

  /**
   * Gets the exact command a command tool's grant covers, or null for a grant covering the whole tool.
   */
  readonly command: string | null;

  /**
   * Gets the workspace the grant applies to, or null for one that applies everywhere.
   */
  readonly workspaceRoot: string | null;

  /**
   * Gets when the grant was made, as an ISO date, or null for one older than the record.
   */
  readonly grantedAt: string | null;
}

/**
 * Names the remembered grant to revoke.
 */
export interface AiRevokePermissionGrant {
  /**
   * Gets the grant's rule key.
   */
  readonly key: string;

  /**
   * Gets the workspace the grant applies to, or null for one that applies everywhere.
   */
  readonly workspaceRoot: string | null;
}

/**
 * Describes a workspace's excluded commands (#1163): the commands its agents run outside the sandbox.
 * The global list lives in settings; these are the two lists kept for one workspace.
 */
export interface AiWorkspaceExclusions {
  /**
   * Gets the workspace these are for.
   */
  readonly workspaceRoot: string;

  /**
   * Gets the patterns only this user excludes in the workspace, kept in Studio's own data.
   */
  readonly private: readonly string[];

  /**
   * Gets the patterns the repository shares in `.studio/workspace.json`, whether or not they apply.
   */
  readonly shared: readonly string[];

  /**
   * Gets whether the shared list applies: true only when the user has reviewed exactly this list in
   * this workspace. A list the repository brought, or one changed since, is ignored until reviewed.
   */
  readonly sharedReviewed: boolean;
}

/**
 * Asks the main process to replace one of a workspace's own exclusion lists (#1163).
 */
export interface AiSetWorkspaceExclusions {
  /**
   * Gets the workspace.
   */
  readonly workspaceRoot: string;

  /**
   * Gets the new list.
   */
  readonly patterns: readonly string[];
}

/**
 * Describes a workspace's own agent permissions as this computer applies them (#1167): what its
 * `.studio/workspace.json` sets, and which of the values that would widen the global permissions the
 * user here has accepted.
 */
export interface AiWorkspacePermissions {
  /**
   * Gets the workspace these are for.
   */
  readonly workspaceRoot: string;

  /**
   * Gets a value indicating whether the user trusts the folder. Nothing in an untrusted folder's file
   * widens anything, accepted or not.
   */
  readonly trusted: boolean;

  /**
   * Gets what the workspace's file sets, read defensively; empty when it sets nothing.
   */
  readonly settings: WorkspacePermissionSettings;

  /**
   * Gets the widening values in the file that the user here has accepted for the folder.
   */
  readonly accepted: readonly string[];

  /**
   * Gets the widening values that apply: those accepted, while the folder is trusted.
   */
  readonly applying: readonly string[];

  /**
   * Gets the widening values in the file that a workspace may never allow, accepted or not: a write
   * path as wide as the home folder or into a configuration folder, or a host pattern covering
   * strangers' hosts. A user who means one sets it in Settings.
   */
  readonly refused: readonly string[];

  /**
   * Gets the user's home folder, which decides which write paths are refused.
   */
  readonly homeFolder: string;
}

/**
 * Asks the main process to accept, or stop accepting, widening values of a workspace's own permissions
 * for the folder on this computer (#1167).
 */
export interface AiWorkspacePermissionConsent {
  /**
   * Gets the workspace.
   */
  readonly workspaceRoot: string;

  /**
   * Gets the values to accept. Only those the workspace's file holds right now are recorded.
   */
  readonly accept: readonly string[];

  /**
   * Gets the values to stop accepting.
   */
  readonly forget: readonly string[];
}

/**
 * The renderer's answer to a permission request carried by an `AiPermissionEvent`.
 */
export interface AiPermissionReply {
  /**
   * Gets the identifier of the permission request being answered.
   */
  readonly permissionId: string;

  /**
   * Gets a value indicating whether the user granted permission.
   */
  readonly granted: boolean;

  /**
   * Gets how long the broker remembers a grant (undefined for this one use only). Ignored on a
   * denial — refusals are never remembered, so a mis-click can never silently brick a tool.
   */
  readonly remember?: AiPermissionRemember;
}

/**
 * The user's decision on a staged edit preview: apply it, apply it and auto-accept further edits for
 * the rest of the session, or reject it.
 */
export type AiEditDecision = 'yes' | 'yes-auto' | 'no';

/**
 * The renderer's answer to an edit-decision request carried by an `AiEditDecisionEvent`.
 */
export interface AiEditDecisionReply {
  /**
   * Gets the identifier of the edit decision being answered.
   */
  readonly decisionId: string;

  /**
   * Gets the user's decision.
   */
  readonly choice: AiEditDecision;
}

/**
 * Identifies a task to stop: the conversation running it, and the provider's task id.
 */
export interface AiStopTaskRequest {
  /**
   * Gets the conversation whose session owns the task.
   */
  readonly agentSessionId: string;

  /**
   * Gets the provider's identifier for the task.
   */
  readonly taskId: string;
}

/**
 * A request to inject a user message into an in-flight run (mid-run steering). Accepted only when the
 * run's provider supports streaming input (the Claude Agent SDK); the manager answers whether the
 * message was taken, so the renderer can queue it for after the run instead.
 */
export interface AiSteerRequest {
  /**
   * Gets the identifier of the run to steer.
   */
  readonly requestId: string;

  /**
   * Gets the user message to inject.
   */
  readonly text: string;
}

/**
 * The renderer's answer to a question carried by an `AiInputRequestEvent`.
 */
export interface AiInputReply {
  /**
   * Gets the identifier of the input request being answered.
   */
  readonly inputId: string;

  /**
   * Gets the user's answer, or null when they declined to answer (the agent is told and continues
   * without one).
   */
  readonly answer: string | null;
}
