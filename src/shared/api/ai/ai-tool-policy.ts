// The catalogue of gateable agent tools a per-tool default policy (#309) can be set for. Shared so
// the Settings UI renders the same set the main-process gate keys on, and both agree on display names.

import { AiToolPolicy } from './ai-run-types';

/**
 * Describes one tool a user can set a default {@link AiToolPolicy} for.
 */
export interface GateableTool {
  /**
   * Gets the tool's display name — the key the policy map and the permission prompt use.
   */
  readonly name: string;

  /**
   * Gets a short human label for the Settings row.
   */
  readonly label: string;

  /**
   * Gets a one-line description of what the tool does, for the Settings row.
   */
  readonly description: string;
}

/**
 * The permission to run a shell command outside the OS sandbox (#1159). Not a tool of its own: a
 * shell call that asks to leave the sandbox is decided under this name rather than `Bash`, so nothing
 * that covers the shell covers it. The harness that gates it keeps its own copy of the name, because
 * a harness shares no code with the application.
 */
export const RUN_UNSANDBOXED: string = 'Run outside the sandbox';

/**
 * The prefix of every permission an agent Studio cannot confine asks under (#813) — an Agent Client
 * Protocol agent, which runs its own tools in its own process with the user's full rights. A grant
 * for one is remembered for the session at most, never beyond it, so an "Always" given to one turn's
 * action cannot quietly cover whatever the agent later does under the same name. The harness that asks
 * keeps its own copy of the prefix.
 */
export const UNCONFINED_AGENT_PERMISSION_PREFIX: string = 'ACP: ';

/**
 * The permission a sandboxed command asks under to reach a host that is not on the allowed list
 * (#1161). Not a tool of its own: each prompt names one host as its detail, and a grant is remembered
 * for that host alone, never for the network as a whole. The harness that asks keeps its own copy of
 * the name.
 */
export const NETWORK_PERMISSION: string = 'Network';

/**
 * The permission for sandboxed commands to bind and connect to ports on this machine (#1162). Not a
 * tool of its own: the harness applies it to the OS sandbox when a session opens, and keeps its own
 * copy of the name.
 */
export const LOCAL_NETWORK: string = 'Local network';

/**
 * The permission for sandboxed commands to reach the container engine's socket (#1162). Not a tool of
 * its own: the harness applies it to the OS sandbox when a session opens, and keeps its own copy of the
 * name.
 */
export const DOCKER_SOCKET: string = 'Docker socket';

/**
 * The permission for sandboxed commands to reach macOS's certificate trust service. Go programs (`gh`,
 * `terraform`, `gcloud`, …) verify TLS through it and fail every request without it, which `gh`
 * misreports as an invalid token. Not a tool of its own: the harness applies it to the OS sandbox when
 * a session opens, and keeps its own copy of the name.
 */
export const CERTIFICATE_CHECKS: string = 'Certificate checks';

/**
 * The mutating/exec tools that flow through the permission gate and can therefore carry a default
 * policy. Read-only tools (Read/Glob/Grep) are always allowed and never gated, so they are excluded —
 * a policy on them would not be enforced. Keyed by display name to match `prettyToolName`, the
 * permission prompt, and the remembered-rule store.
 */
export const GATEABLE_TOOLS: readonly GateableTool[] = [
  { name: 'Write', label: 'Write File', description: 'Create or overwrite a file.' },
  { name: 'Edit', label: 'Edit File', description: 'Modify part of an existing file.' },
  {
    name: 'MultiEdit',
    label: 'Multi-Edit File',
    description: 'Apply several edits to a file at once.',
  },
  {
    name: 'NotebookEdit',
    label: 'Edit Notebook',
    description: 'Modify a Jupyter notebook cell.',
  },
  { name: 'Bash', label: 'Run Shell Command', description: 'Execute a shell command.' },
  {
    name: RUN_UNSANDBOXED,
    label: 'Run Outside the Sandbox',
    description:
      'Run a shell command without the OS sandbox, so it can reach any file and any host. Deny runs it sandboxed instead, and Prompt All always asks.',
  },
  {
    name: LOCAL_NETWORK,
    label: 'Local Network',
    description:
      'Let sandboxed commands bind and connect to ports on this machine, which reaches anything listening here. Allow opens them under every posture. Ask keeps them refused, except that Allow All opens them unless Run Outside the Sandbox is denied. Deny keeps them refused and tells the agent not to try. Applies to Claude on macOS.',
  },
  {
    name: DOCKER_SOCKET,
    label: 'Docker Socket',
    description:
      "Let sandboxed commands reach the container engine, which can read and change whatever a container can mount. Allow opens it under every posture. Ask keeps it refused, except that Allow All opens it unless Run Outside the Sandbox is denied. Deny keeps it refused and tells the agent not to try. Finds Docker Desktop's socket and DOCKER_HOST. Applies to Claude on macOS.",
  },
  {
    name: CERTIFICATE_CHECKS,
    label: 'Certificate Checks',
    description:
      "Let sandboxed commands ask macOS's certificate trust service to verify secure connections. Go command-line tools such as gh, terraform and gcloud need it, and fail every request without it. The service is also a path out of the sandbox that its network rules cannot see, which is why it is closed by default. Allow opens it under every posture. Ask keeps it closed, except that Allow All opens it unless Run Outside the Sandbox is denied. Deny keeps it closed and tells the agent not to try. Applies to Claude on macOS.",
  },
  { name: 'WebFetch', label: 'Fetch a URL', description: 'Retrieve the contents of a web page.' },
  { name: 'WebSearch', label: 'Web Search', description: 'Search the web.' },
];

/**
 * The default policy for any tool with no explicit user setting: preserve today's posture-driven
 * behaviour.
 */
export const DEFAULT_TOOL_POLICY: AiToolPolicy = 'ask';
