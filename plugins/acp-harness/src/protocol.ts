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

/**
 * The protocol version this harness speaks. Studio refuses a harness whose major differs, or whose
 * minor is newer than the build's.
 *
 * The current version, and what it promises is kept: a turn whose `projectSettings` is false — a
 * folder the user has not trusted — is refused by the harness itself, with a message saying why,
 * because an ACP agent reads the folder's own configuration and nothing in ACP can stop it. Nothing
 * here sends `turn-started` or asks under `Network`, so the rest of what later versions added needs
 * only to be read, not answered.
 */
export const PROTOCOL_VERSION: string = '1.22.0';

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
   * tools alone; an ACP agent cannot be made to drop its own, so every action it asks for is refused.
   */
  readonly builtInTools?: 'all' | 'none';
  readonly allowedWritePaths: readonly string[];
  readonly deniedWritePaths: readonly string[];
  readonly allowedNetworkLocations: readonly string[];
  /** Hosts reachable without asking on top of the allowed list (1.22.0), which never narrow it. */
  readonly trustedNetworkLocations?: readonly string[];
  readonly deniedNetworkLocations: readonly string[];
  /** Commands the agent may not run (1.11.0), in Bash permission-rule syntax. */
  readonly blockedCommands?: readonly string[];
  /** False when the folder is not trusted and its own configuration must not load (1.20.0). */
  readonly projectSettings?: boolean;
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
  | { readonly type: 'initialize'; readonly protocolVersion: string }
  | { readonly type: 'turn.start'; readonly turn: TurnRequest }
  | { readonly type: 'turn.abort'; readonly requestId: string }
  | { readonly type: 'steer'; readonly requestId: string; readonly text: string }
  | { readonly type: 'answer'; readonly callId: string; readonly answer: Answer }
  | { readonly type: 'remote-control'; readonly mode: 'off' | 'mirror' | 'control' }
  | { readonly type: 'discover'; readonly discoveryId: string };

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
 * MCP's `tools/list` carries, so it reaches the agent unconverted (#854).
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
  | {
      readonly kind: 'permission';
      readonly name: string;
      readonly detail: string;
      /** The file change the action would make (1.15.0), so the prompt can show it. */
      readonly change?: ProposedChange;
    }
  | {
      readonly kind: 'input';
      readonly question: string;
      readonly choices: readonly string[];
      /** How many choices the user may pick (1.14.0); one when omitted. */
      readonly selection?: 'single' | 'multiple';
    }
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
 * A file change a permission request would make (1.15.0): the file, and its replacements in order. An
 * empty `oldText` sets the whole file.
 */
export interface ProposedChange {
  /**
   * Gets the file's absolute path.
   */
  readonly path: string;

  /**
   * Gets the replacements, in order.
   */
  readonly edits: readonly { readonly oldText: string; readonly newText: string }[];
}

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
      /** Whether a command ran inside an OS sandbox (1.18.0); an ACP agent's never does. */
      readonly sandboxed?: boolean;
      /** The tool use the record is for (1.18.0), so the transcript can mark it. */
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
    };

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
