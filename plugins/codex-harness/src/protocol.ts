// The wire shapes an agent harness exchanges with Studio.
//
// Deliberately declared here rather than imported from the application's `@shared/api`: a harness is a
// separate program whose contract with Studio is the protocol, not shared TypeScript. A third-party
// harness would write these from the documented protocol, and a first-party one taking a shortcut into
// `src/` would quietly make itself unextractable — and would let a change in the app break a shipped
// plugin without anything noticing.
//
// This is the same rule `plugins/protocol/listing.ts` follows for decoders, and the in-repo stand-in
// for what would eventually be a published protocol package.

import type { AuthAction, AuthState } from './codex-account';

/**
 * The protocol version this harness speaks. Studio refuses a harness whose major differs, or whose
 * minor is newer than the build's.
 */
export const PROTOCOL_VERSION: string = '1.7.0';

/**
 * The Studio protocol version that draws the card for a run outside the sandbox (1.18.0, #1159): a
 * `permission` request named `Run outside the sandbox` whose detail is the whole command, remembered
 * at most for that command and this session.
 *
 * ⚠️ Why the version above stays where it is. Studio refuses a harness declaring a newer minor than its
 * own, and a plugin release reaches every Studio already installed. What this harness uses from later
 * versions is optional on the wire, so it is offered by reading Studio's `initialize` instead: an older
 * Studio would draw the request as an ordinary tool, and offer to allow it always.
 */
export const UNSANDBOXED_CARD_PROTOCOL: string = '1.18.0';

/**
 * Determines whether a declared protocol version is at least a given one, by major, minor and patch.
 * @param declared The version declared, such as Studio's at the handshake.
 * @param floor The version required.
 * @returns Returns true when the declared version is the floor or later; false when either is unreadable.
 */
export function speaksAtLeast(declared: string, floor: string): boolean {
  const pattern: RegExp = /^(\d+)\.(\d+)\.(\d+)$/;
  const left: RegExpExecArray | null = pattern.exec(declared);
  const right: RegExpExecArray | null = pattern.exec(floor);
  if (left === null || right === null) {
    return false;
  }
  for (let part: number = 1; part <= 3; part += 1) {
    const difference: number = Number(left[part]) - Number(right[part]);
    if (difference !== 0) {
      return difference > 0;
    }
  }
  return true;
}

/**
 * What a harness declares it can do, once, at the handshake.
 *
 * `answers` lists the optional host messages this harness replies to; Studio sends nothing absent
 * from it. It replaced the per-feature `steering` and `remoteControl` flags in 1.5.0.
 */
export interface Capabilities {
  readonly protocolVersion: string;
  readonly sessionModel: 'live-harness' | 'stateless';
  readonly answers: readonly string[];
  readonly images: boolean;
  readonly efforts: readonly string[];
  readonly resumable: boolean;
  /** Whether every reported model's context window is the provider's own figure (protocol 1.13.0). */
  readonly guaranteedContextWindows?: boolean;
}

/**
 * The turn envelope Studio sends. Mirrors its `AgentRunContext` minus everything that cannot cross a
 * wire — the abort signal, the bridge and the callbacks are all messages instead.
 */
export interface TurnRequest {
  readonly requestId: string;
  readonly prompt: string;
  readonly workspaceRoot: string | null;
  readonly model: string;
  readonly agentSessionId: string | null;
  readonly effort: string | null;
  readonly mode: 'chat' | 'agent';
  readonly surface: string;
  /**
   * Whether this harness's own tools are offered (protocol 1.16.0, #965). `'none'` asks for Studio's
   * tools alone; Codex cannot drop its shell, so the turn runs read-only instead.
   */
  readonly builtInTools?: 'all' | 'none';
  readonly allowedWritePaths: readonly string[];
  readonly deniedWritePaths: readonly string[];
  readonly allowedNetworkLocations: readonly string[];
  /**
   * Hosts reached without asking on top of the allowed list (protocol 1.22.0, #1161). They only ever
   * widen, so they never turn Codex's one network switch off; absent from an older Studio.
   */
  readonly trustedNetworkLocations?: readonly string[];
  readonly deniedNetworkLocations: readonly string[];
  /**
   * The command patterns the user declared may run outside the sandbox (protocol 1.19.0, #1163);
   * absent from an older Studio, which means none. Codex runs one outside only when it asks to.
   */
  readonly excludedCommands?: readonly string[];
  readonly tokenCap: number;
  readonly resumeSessionId: string | null;
  readonly forkSession: boolean;
  readonly resumeSessionAt: string | null;
  readonly permissionPosture: 'prompt' | 'auto-edits' | 'auto-all';
  readonly toolPolicies: Readonly<Record<string, 'allow' | 'ask' | 'deny'>>;
  readonly images: readonly { readonly mediaType: string; readonly data: string }[];
  readonly contextPaths: readonly {
    readonly path: string;
    readonly kind: 'file' | 'folder' | 'selection';
    readonly content?: string;
    readonly origin?: 'repository';
  }[];
  readonly remoteControl: 'off' | 'mirror' | 'control';
  readonly agentShell: string | null;
  readonly owningTabId: string | null;
  readonly providerSettings: Readonly<Record<string, unknown>>;
}

/**
 * A message Studio sends this harness.
 */
export type HostMessage =
  | {
      readonly type: 'initialize';
      readonly protocolVersion: string;
      // Settings Studio holds on this plugin's behalf; `codexExecutable` is the one read here, for a
      // sign-in or a discovery, which carry no turn envelope to bring it.
      readonly settings?: Readonly<Record<string, unknown>>;
    }
  | { readonly type: 'turn.start'; readonly turn: TurnRequest }
  | { readonly type: 'turn.abort'; readonly requestId: string }
  | { readonly type: 'steer'; readonly requestId: string; readonly text: string }
  | { readonly type: 'answer'; readonly callId: string; readonly answer: Answer }
  | { readonly type: 'remote-control'; readonly mode: 'off' | 'mirror' | 'control' }
  | { readonly type: 'discover'; readonly discoveryId: string }
  // Sign in, check, or sign out (Studio 1.17.0, #1080). Answered with `auth` messages under the same
  // id; the last one, `signed-in` or `signed-out`, settles it.
  | { readonly type: 'auth'; readonly authId: string; readonly action: AuthAction };

/**
 * The answer to a blocking question.
 *
 * ⚠️ Every one has a shape for "the user did not answer", because a turn can be aborted with a prompt
 * open. A harness must handle a refusal for everything it asks.
 */
export type Answer =
  | { readonly kind: 'permission'; readonly granted: boolean }
  | { readonly kind: 'input'; readonly answer: string | null }
  | { readonly kind: 'edit-decision'; readonly decision: 'yes' | 'no' }
  | { readonly kind: 'bridge'; readonly result: unknown; readonly error: string | null }
  | { readonly kind: 'credential'; readonly apiKey: string | null }
  | {
      readonly kind: 'tools';
      readonly tools: readonly StudioTool[];
      readonly systemPrompt: string;
    }
  | { readonly kind: 'tool'; readonly result: string | null; readonly error: string | null };

/**
 * One of Studio's own tools, as it describes it (1.6.0): the input shape is JSON Schema, which is what
 * MCP's `tools/list` carries, so it reaches Codex unconverted (#854).
 */
export interface StudioTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

/**
 * A blocking question this harness asks Studio.
 */
export type Request =
  | { readonly kind: 'permission'; readonly name: string; readonly detail: string }
  | { readonly kind: 'input'; readonly question: string; readonly choices: readonly string[] }
  | {
      readonly kind: 'edit-decision';
      readonly name: string;
      readonly detail: string;
      readonly hasDiff: boolean;
    }
  | { readonly kind: 'credential' }
  | { readonly kind: 'tools'; readonly omit?: readonly string[] }
  | { readonly kind: 'tool'; readonly name: string; readonly input: unknown };

/**
 * A message this harness sends Studio.
 *
 * `event` carries Studio's own `AiEvent` unchanged — the eighteen kinds its transcript already renders
 * — which is why a harness needs no output vocabulary of its own.
 */
export type HarnessMessage =
  | { readonly type: 'ready'; readonly capabilities: Capabilities }
  | { readonly type: 'event'; readonly event: Record<string, unknown> }
  | {
      readonly type: 'request';
      readonly callId: string;
      readonly requestId: string;
      readonly request: Request;
    }
  | {
      readonly type: 'audit';
      readonly requestId: string;
      readonly name: string;
      readonly detail: string;
      readonly source: string;
      // Whether a shell command ran inside the sandbox (1.18.0, #1159), and the tool use it records
      // (#1160). Optional, so an older Studio reads the record as before.
      readonly sandboxed?: boolean;
      readonly toolId?: string;
    }
  | {
      readonly type: 'turn.completed';
      readonly requestId: string;
      readonly sessionId: string | null;
    }
  | { readonly type: 'turn.failed'; readonly requestId: string; readonly error: string }
  | {
      readonly type: 'models';
      readonly discoveryId: string;
      readonly models: readonly HarnessModel[];
      readonly detail?: string;
    }
  | { readonly type: 'auth'; readonly authId: string; readonly state: AuthState };

/**
 * A model this harness reports the account can run.
 */
export interface HarnessModel {
  readonly id: string;
  readonly label?: string;

  /**
   * The model's context window in tokens, or undefined when the harness does not know.
   */
  readonly contextWindow?: number;
}
