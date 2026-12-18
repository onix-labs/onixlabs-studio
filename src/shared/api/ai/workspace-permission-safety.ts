// What a workspace's own permissions (#1167) may never do by themselves, whatever the user clicks in
// the workspace's panel: name a path that isn't what it looks like, let agents write anywhere outside
// the workspace, or open a host pattern that covers strangers' hosts. Such a value is refused from a
// workspace outright; a user who means it sets it in Settings.
//
// Platform-neutral and pure, so the main process (which refuses) and the panel (which says why) agree.
// Whether a write path really is inside the workspace is decided in the main process, on the disk, with
// links resolved (`workspace-write-paths.ts`); the check here is only the panel's first answer.

import { AiPermissionPosture, AiToolPolicy } from './ai-run-types';
import { RunPermissions } from './agent-permissions';

/**
 * Matches any control or format character: the C0 and C1 controls, and the invisible formatting
 * characters (bidirectional overrides and isolates, zero-width joiners and spaces, the byte-order mark,
 * the soft hyphen) that make a value read differently from what it is. A single character class, so it
 * cannot backtrack.
 */
const HIDDEN_CHARACTER: RegExp = /[\p{Cc}\p{Cf}]/u;

/**
 * The second-level labels registries sell names under (`*.co.uk`, `*.com.au`), which make a two-label
 * wildcard a public suffix rather than one organisation's domain.
 */
const SECOND_LEVELS: ReadonlySet<string> = new Set<string>([
  'ac',
  'co',
  'com',
  'edu',
  'go',
  'gov',
  'ne',
  'net',
  'or',
  'org',
]);

/**
 * Domains under which anyone can get a host of their own: cloud and hosting platforms, and tunnels to
 * someone else's machine. A wildcard under one of them reaches strangers' hosts.
 */
const SHARED_DOMAINS: readonly string[] = [
  'amazonaws.com',
  's3.amazonaws.com',
  'storage.googleapis.com',
  'googleusercontent.com',
  'githubusercontent.com',
  'blogspot.com',
  'azureedge.net',
  'digitaloceanspaces.com',
  'supabase.co',
  'cloudfront.net',
  'azurewebsites.net',
  'blob.core.windows.net',
  'cloudapp.net',
  'appspot.com',
  'run.app',
  'web.app',
  'firebaseapp.com',
  'herokuapp.com',
  'github.io',
  'gitlab.io',
  'pages.dev',
  'workers.dev',
  'r2.dev',
  'vercel.app',
  'netlify.app',
  'fly.dev',
  'onrender.com',
  'repl.co',
  'glitch.me',
  'ngrok.io',
  'ngrok.app',
  'ngrok-free.app',
  'trycloudflare.com',
  'loca.lt',
  'localtunnel.me',
  'serveo.net',
  'localhost.run',
  'lhr.life',
  'pinggy.io',
];

/**
 * How strict each posture a run carries is, the strictest lowest.
 */
const POSTURE_STRICTNESS: Readonly<Record<AiPermissionPosture, number>> = {
  prompt: 0,
  'auto-edits': 1,
  'auto-all': 2,
};

/**
 * Determines whether a value holds a control or format character, which no host or path needs and
 * which can make a value read as something it is not.
 * @param value The value.
 * @returns Returns true when it holds one.
 */
export function hasHiddenCharacter(value: string): boolean {
  return HIDDEN_CHARACTER.test(value);
}

/**
 * Normalises a write path from a workspace's file: `.` and `..` resolved, repeated separators joined,
 * a trailing separator dropped, without Node's `path` so the renderer can do it too.
 * @param value The path as the file holds it.
 * @returns Returns the normalised path, or undefined when it is empty, holds a hidden character, or is
 * relative and climbs out of the folder it is relative to.
 */
export function normaliseWritePath(value: string): string | undefined {
  const trimmed: string = value.trim();
  if (trimmed === '' || hasHiddenCharacter(trimmed)) {
    return undefined;
  }
  const { prefix, rest, separator } = splitRoot(trimmed);
  const segments: string[] = [];
  for (const segment of rest.split(/[\\/]+/)) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment !== '..') {
      segments.push(segment);
    } else if (segments.length > 0) {
      segments.pop();
    } else if (prefix === '') {
      return undefined;
    }
  }
  const joined: string = segments.join(separator);
  if (prefix === '') {
    return joined === '' ? undefined : joined;
  }
  return `${prefix}${joined}`;
}

/**
 * Determines whether a path reads as inside a folder, by its segments once normalised. Only the panel's
 * first answer: a link on the way can still lead out, which the main process checks on the disk.
 * @param path The path.
 * @param folder The folder.
 * @returns Returns true when the path is the folder or reads as inside it.
 */
export function isLexicallyInside(path: string, folder: string): boolean {
  const target: readonly string[] = segmentsOf(path);
  const container: readonly string[] = segmentsOf(folder);
  return (
    target.length >= container.length &&
    container.every((segment: string, index: number): boolean => segment === target[index])
  );
}

/**
 * Determines whether a host pattern from a workspace's file is too wide for it to allow: a wildcard over
 * a public suffix (`*.co.uk`), or over, or as, a domain anyone can get a host under (`*.amazonaws.com`,
 * `*.ngrok.io`, `vercel.app`).
 * @param host The normalised host pattern.
 * @returns Returns true when a workspace may not allow it.
 */
export function isBroadHost(host: string): boolean {
  const wildcard: boolean = host.startsWith('*.');
  const suffix: string = wildcard ? host.slice(2) : host;
  const labels: readonly string[] = suffix.split('.');
  if (
    SHARED_DOMAINS.some(
      (domain: string): boolean => suffix === domain || suffix.endsWith(`.${domain}`),
    )
  ) {
    return wildcard || SHARED_DOMAINS.includes(suffix);
  }
  return (
    wildcard &&
    (labels.length < 2 ||
      (labels.length === 2 && labels[1].length === 2 && SECOND_LEVELS.has(labels[0])))
  );
}

/**
 * Combines two accounts of what a run carries into the strictest of both: the stricter posture, and for
 * each tool the stricter policy, a tool one of them leaves out being Ask. The main process uses it to
 * hold a run to what it works out itself, whatever the window sent.
 * @param left One account.
 * @param right The other.
 * @returns Returns what the run carries.
 */
export function strictestRun(left: RunPermissions, right: RunPermissions): RunPermissions {
  const permissionPosture: AiPermissionPosture =
    POSTURE_STRICTNESS[left.permissionPosture] <= POSTURE_STRICTNESS[right.permissionPosture]
      ? left.permissionPosture
      : right.permissionPosture;
  const toolPolicies: Record<string, AiToolPolicy> = {};
  for (const tool of new Set<string>([
    ...Object.keys(left.toolPolicies),
    ...Object.keys(right.toolPolicies),
  ])) {
    const a: AiToolPolicy = Object.hasOwn(left.toolPolicies, tool)
      ? left.toolPolicies[tool]
      : 'ask';
    const b: AiToolPolicy = Object.hasOwn(right.toolPolicies, tool)
      ? right.toolPolicies[tool]
      : 'ask';
    const policy: AiToolPolicy =
      a === 'deny' || b === 'deny' ? 'deny' : a === 'ask' || b === 'ask' ? 'ask' : 'allow';
    if (policy !== 'ask') {
      toolPolicies[tool] = policy;
    }
  }
  return { permissionPosture, toolPolicies };
}

/**
 * Splits a path into its root and the rest.
 * @param path The trimmed path.
 * @returns Returns the root as written (empty for a relative path), the rest, and the separator to
 * join the rest with.
 */
function splitRoot(path: string): {
  readonly prefix: string;
  readonly rest: string;
  readonly separator: string;
} {
  const drive: RegExpExecArray | null = /^([A-Za-z]:)[\\/]/.exec(path);
  if (drive !== null) {
    return { prefix: `${drive[1]}\\`, rest: path.slice(3), separator: '\\' };
  }
  if (path.startsWith('\\\\')) {
    return { prefix: '\\\\', rest: path.slice(2), separator: '\\' };
  }
  if (path.startsWith('/')) {
    return { prefix: '/', rest: path.slice(1), separator: '/' };
  }
  return { prefix: '', rest: path, separator: '/' };
}

/**
 * Splits a normalised path into its segments, the root counted as a segment of its own.
 * @param path The path.
 * @returns Returns the segments.
 */
function segmentsOf(path: string): readonly string[] {
  const normalised: string = normaliseWritePath(path) ?? path;
  const { prefix, rest } = splitRoot(normalised);
  return [prefix, ...rest.split(/[\\/]+/).filter((segment: string): boolean => segment !== '')];
}
