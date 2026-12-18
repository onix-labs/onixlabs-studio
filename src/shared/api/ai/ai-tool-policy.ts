// The names of the permissions that are not tools of their own, shared so the Settings UI, the run
// request and the main-process gates agree on them. The permissions themselves, and how a level becomes
// a per-tool policy, are in `agent-permissions.ts`.

import { AiToolPolicy } from './ai-run-types';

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
 * The permission an agent's writes to the code host go through (#1168): opening an issue, re-running a
 * check, a hosting plugin's own writing tools. Not a tool of its own: the hosting write gate reads it
 * when the write's own tool has no policy, so one level covers every write, however many tools the
 * plugins offer.
 */
export const CODE_HOST_WRITES: string = 'Code-host writes';

/**
 * The default policy for any tool with no explicit user setting: preserve today's posture-driven
 * behaviour.
 */
export const DEFAULT_TOOL_POLICY: AiToolPolicy = 'ask';
