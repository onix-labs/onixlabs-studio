// The network card's half of the permission gate (#1161): which hosts a sandboxed command may reach,
// which are refused without asking, and which are put to the user as the network card.
//
// Two roads lead here. The CLI's sandbox asks, through `canUseTool`, under its own tool name with the
// one host a command tried to reach: that is the "after the fact" road, and it is the one the CLI
// always takes for a host off the allowed list. And a shell call may name the hosts it needs up front,
// in `allowed_domains`; outside auto mode the CLI does not act on that list, so what the user decides
// about each host is kept for the rest of the turn and answers the sandbox's own question when the
// command reaches the host. Either way one host is one prompt.
//
// ⚠️ The host checks are reproduced from Studio's `network-locations.ts` rather than imported, under
// the rule the whole plugin follows. Studio checks a network request again before drawing the card.

import { expandNetworkLocations } from './confinement';
import type { TurnRequest } from './protocol';

/**
 * Names the tool the CLI's sandbox asks under when a command reaches a host off the allowed list. Its
 * input is `{ host }`.
 */
export const SANDBOX_NETWORK_TOOL: string = 'SandboxNetworkAccess';

/**
 * Names the permission Studio draws as the network card, with one host as its detail.
 */
export const NETWORK_PERMISSION: string = 'Network';

/**
 * Names the shell input that lists the hosts a command needs.
 */
export const REQUESTED_HOSTS: string = 'allowed_domains';

/**
 * Teaches rather than only refuses, when a host may not be reached.
 */
export const HOST_REFUSED: string =
  'The sandbox may not reach this host. Do not leave the sandbox to reach it: tell the user what was ' +
  'refused.';

/**
 * Host names refused whatever the user configured: the cloud metadata services, which hand out an
 * instance's credentials to anything that asks from inside them. The addresses are refused by
 * {@link isAlwaysDeniedHost}, however they are spelled.
 *
 * ⚠️ A name is refused only as written: another DNS name that resolves into the link-local range
 * cannot be caught here, because nothing here resolves it first.
 */
const ALWAYS_DENIED_NAMES: readonly string[] = [
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
];

/**
 * The always-denied hosts the sandbox is told to refuse on its own (#1161), so that an allowed
 * wildcard such as `*.google.internal` cannot let one through without the gate ever being asked. The
 * names with a dot and the metadata addresses as written: the CLI's list takes a domain, a dotted
 * address in that form, or a bracketed IPv6 literal (its own validation message says so), while a
 * bare single label and the other spellings of an address are left to the gate, which refuses them.
 */
export const SANDBOX_DENIED_NAMES: readonly string[] = [
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  '[fd00:ec2::254]',
];

/**
 * Matches one label of an address some resolver would read as IPv4. No nesting, so it cannot
 * backtrack.
 */
const NUMERIC_LABEL: RegExp = /^(?:0x[0-9a-f]*|[0-9]+)$/;

/**
 * Matches one octet written plainly, with no leading zero.
 */
const PLAIN_OCTET: RegExp = /^(?:0|[1-9][0-9]{0,2})$/;

/**
 * Matches one IPv6 group.
 */
const HEXTET: RegExp = /^[0-9a-f]{1,4}$/;

/**
 * The most characters a host name may have.
 */
const MAX_HOST_LENGTH: number = 253;

/**
 * Matches one DNS label. Single-character classes and a bounded repeat, so no input backtracks.
 */
const HOST_LABEL: RegExp = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Matches a bare IPv6 literal's characters.
 */
const IPV6_LITERAL: RegExp = /^[0-9a-f:.]+$/;

/**
 * Determines whether a host is refused whatever the user configured: a cloud metadata name, an address
 * in the IPv4 or IPv6 link-local ranges, or another metadata address, in any spelling. An IPv4 address
 * not written as four plain decimal octets is refused rather than decoded, because resolvers disagree
 * on how to read one; an IPv6 address is read in full, so a mapped, translated or expanded spelling is
 * judged by the address it carries, and one that cannot be read is refused.
 * @param value The host; brackets and a trailing dot are allowed.
 * @returns Returns true when it may never be reached.
 */
export function isAlwaysDeniedHost(value: string): boolean {
  let host: string = value.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (host.endsWith('.')) {
    host = host.slice(0, -1);
  }
  if (ALWAYS_DENIED_NAMES.includes(host)) {
    return true;
  }
  if (host.includes(':')) {
    const groups: readonly number[] | null = ipv6Groups(host);
    return groups === null || isDeniedIpv6(groups);
  }
  if (host.split('.').every((label: string): boolean => NUMERIC_LABEL.test(label))) {
    const octets: readonly number[] | null = plainIpv4(host);
    return octets === null || isDeniedIpv4(octets);
  }
  return false;
}

/**
 * Reads an IPv4 address written as four plain decimal octets.
 * @param text The text.
 * @returns Returns the octets, or null for any other spelling.
 */
function plainIpv4(text: string): readonly number[] | null {
  const labels: readonly string[] = text.split('.');
  if (labels.length !== 4 || !labels.every((label: string): boolean => PLAIN_OCTET.test(label))) {
    return null;
  }
  const octets: readonly number[] = labels.map((label: string): number => Number(label));
  return octets.every((octet: number): boolean => octet <= 255) ? octets : null;
}

/**
 * Determines whether an IPv4 address is the link-local range or Alibaba Cloud's metadata address.
 * @param octets The address.
 * @returns Returns true when it is refused.
 */
function isDeniedIpv4(octets: readonly number[]): boolean {
  return (
    (octets[0] === 169 && octets[1] === 254) ||
    (octets[0] === 100 && octets[1] === 100 && octets[2] === 100 && octets[3] === 200)
  );
}

/**
 * Reads an IPv6 address into its eight groups, expanding `::` and an IPv4 tail.
 * @param text The address, without brackets.
 * @returns Returns the groups, or null when it is not an IPv6 address.
 */
function ipv6Groups(text: string): readonly number[] | null {
  let body: string = text;
  let tail: readonly number[] = [];
  const last: number = text.lastIndexOf(':');
  if (text.slice(last + 1).includes('.')) {
    const octets: readonly number[] | null = plainIpv4(text.slice(last + 1));
    if (octets === null) {
      return null;
    }
    tail = [octets[0] * 256 + octets[1], octets[2] * 256 + octets[3]];
    body = text.slice(0, last + 1);
    body = body.endsWith('::') ? body : body.slice(0, -1);
  }
  const halves: readonly string[] = body.split('::');
  if (halves.length > 2) {
    return null;
  }
  const head: readonly number[] | null = hextets(halves[0]);
  const rest: readonly number[] | null = halves.length === 2 ? hextets(halves[1]) : [];
  if (head === null || rest === null) {
    return null;
  }
  const missing: number = 8 - tail.length - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return null;
  }
  return [...head, ...new Array<number>(missing).fill(0), ...rest, ...tail];
}

/**
 * Reads colon-separated IPv6 groups.
 * @param text The groups, or an empty string for none.
 * @returns Returns the values, or null when one is not a group.
 */
function hextets(text: string): readonly number[] | null {
  if (text === '') {
    return [];
  }
  const groups: readonly string[] = text.split(':');
  return groups.every((group: string): boolean => HEXTET.test(group))
    ? groups.map((group: string): number => parseInt(group, 16))
    : null;
}

/**
 * Determines whether an IPv6 address is refused: AWS's metadata address, the link-local range, or a
 * refused IPv4 address carried inside one. Any address whose last 32 bits are a refused IPv4 address
 * is refused, which covers the mapped and compatible forms and every NAT64 prefix (RFC 6052 lets an
 * operator choose their own), and 6to4 (2002::/16) is read for the address it carries in its second
 * and third groups. A real address that happens to end that way is refused too; that costs nothing.
 * @param groups The address's eight groups.
 * @returns Returns true when it is refused.
 */
function isDeniedIpv6(groups: readonly number[]): boolean {
  const zeroes: (from: number, to: number) => boolean = (from: number, to: number): boolean =>
    groups.slice(from, to).every((group: number): boolean => group === 0);
  const ipv4In: (high: number, low: number) => readonly number[] = (
    high: number,
    low: number,
  ): readonly number[] => [high >> 8, high & 0xff, low >> 8, low & 0xff];
  const awsMetadata: boolean =
    groups[0] === 0xfd00 && groups[1] === 0xec2 && zeroes(2, 7) && groups[7] === 0x254;
  const linkLocal: boolean = (groups[0] & 0xffc0) === 0xfe80;
  const sixToFour: boolean = groups[0] === 0x2002 && isDeniedIpv4(ipv4In(groups[1], groups[2]));
  return awsMetadata || linkLocal || sixToFour || isDeniedIpv4(ipv4In(groups[6], groups[7]));
}

/**
 * Reads a host an agent or the sandbox names, strictly: anything that is not exactly a host — a
 * scheme, a path, a port, credentials, a wildcard — is refused rather than tidied, because the card
 * must show the user precisely what they are allowing.
 * @param value The value as sent.
 * @returns Returns the host, lower-cased, or null when it is not one.
 */
export function readRequestedHost(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_HOST_LENGTH) {
    return null;
  }
  const host: string = value.toLowerCase();
  if (host.includes(':')) {
    return IPV6_LITERAL.test(host) && host.split(':').length > 2 ? host : null;
  }
  return host.split('.').every((label: string): boolean => HOST_LABEL.test(label)) ? host : null;
}

/**
 * Determines whether a host matches a configured pattern, by the sandbox's rule: the same number of
 * labels, every label but the leftmost equal, and the leftmost may carry one `*`.
 * @param host The host, lower-cased.
 * @param pattern The pattern, lower-cased.
 * @returns Returns true when the host matches.
 */
function matchesPattern(host: string, pattern: string): boolean {
  const hostLabels: readonly string[] = host.split('.');
  const patternLabels: readonly string[] = pattern.split('.');
  if (hostLabels.length !== patternLabels.length) {
    return false;
  }
  for (let index: number = hostLabels.length - 1; index > 0; index -= 1) {
    if (hostLabels[index] !== patternLabels[index]) {
      return false;
    }
  }
  const parts: readonly string[] = patternLabels[0].split('*');
  if (parts.length === 1 || patternLabels[0].includes('xn--')) {
    return hostLabels[0] === patternLabels[0];
  }
  if (parts.length !== 2) {
    return false;
  }
  return (
    hostLabels[0].length >= parts[0].length + parts[1].length &&
    hostLabels[0].startsWith(parts[0]) &&
    hostLabels[0].endsWith(parts[1])
  );
}

/**
 * Determines whether a host matches any of a list's patterns, the apex of a `*.` pattern included.
 * @param host The host.
 * @param patterns The patterns.
 * @returns Returns true when one matches.
 */
function onList(host: string, patterns: readonly string[]): boolean {
  return expandNetworkLocations(patterns).some((pattern: string): boolean =>
    matchesPattern(host, pattern.toLowerCase()),
  );
}

/**
 * Gets every host a turn's sandbox reaches without asking: the user's allowed list and the hosts
 * that only widen it (protocol 1.22.0), the development hosts and the workspace's remembered ones.
 * @param turn The turn.
 * @returns Returns the hosts.
 */
export function hostsWithoutAsking(
  turn: Pick<TurnRequest, 'allowedNetworkLocations' | 'trustedNetworkLocations'>,
): readonly string[] {
  return [
    ...new Set<string>([...turn.allowedNetworkLocations, ...(turn.trustedNetworkLocations ?? [])]),
  ];
}

/**
 * What the gate does about one host before anyone is asked.
 */
export type HostVerdict = 'refuse' | 'allow' | 'ask';

/**
 * Decides one host from the turn's lists alone: refused when it is always denied or on the denied
 * list, allowed when it is on a list reached without asking, and otherwise put to the user. The lists
 * are read from the live turn rather than the sandbox the session opened with, so a host allowed
 * always since then is not asked about again before the session reopens.
 * @param host The host, already read by {@link readRequestedHost}.
 * @param turn The turn.
 * @returns Returns the verdict.
 */
export function hostVerdict(
  host: string,
  turn: Pick<
    TurnRequest,
    'allowedNetworkLocations' | 'trustedNetworkLocations' | 'deniedNetworkLocations'
  >,
): HostVerdict {
  if (isAlwaysDeniedHost(host) || onList(host, turn.deniedNetworkLocations)) {
    return 'refuse';
  }
  return onList(host, hostsWithoutAsking(turn)) ? 'allow' : 'ask';
}

/**
 * Holds what the user decided about hosts during one turn, so that the sandbox's own question about a
 * host a command named in `allowed_domains` is answered with the user's answer instead of a second
 * card. Forgotten when the turn changes: a host denied in one turn asks again in the next.
 */
export class HostDecisions {
  /**
   * Holds the turn the decisions belong to.
   */
  private requestId: string = '';

  /**
   * Holds the decisions, by host.
   */
  private readonly decisions: Map<string, boolean> = new Map<string, boolean>();

  /**
   * Gets what the user decided about a host this turn.
   * @param requestId The turn asking.
   * @param host The host.
   * @returns Returns true or false for an answer, or undefined when none was given this turn.
   */
  public get(requestId: string, host: string): boolean | undefined {
    return requestId === this.requestId ? this.decisions.get(host) : undefined;
  }

  /**
   * Records what the user decided about a host.
   * @param requestId The turn it was decided in.
   * @param host The host.
   * @param granted Whether it was allowed.
   */
  public set(requestId: string, host: string, granted: boolean): void {
    if (requestId !== this.requestId) {
      this.requestId = requestId;
      this.decisions.clear();
    }
    this.decisions.set(host, granted);
  }
}

/**
 * What the network card's half of the gate needs from the rest of it.
 */
export interface HostAsker {
  /**
   * Gets whether Studio draws the network card (protocol 1.22.0). An older Studio would offer to
   * remember a grant for the network as a whole, so it is not asked under the network's name.
   */
  readonly drawsCard: boolean;

  /**
   * Puts one host to the user.
   * @param host The host.
   * @returns Returns true when the user allowed it.
   */
  readonly ask: (host: string) => Promise<boolean>;
}

/**
 * Decides the sandbox's question about one host a command reached.
 * @param input The question's input, carrying `host`.
 * @param turn The turn running.
 * @param decisions What the user already decided this turn.
 * @param asker How to put a host to the user.
 * @returns Returns `allow` or `deny`, or `continue` to leave an older Studio's prompt as it was.
 */
export async function decideReachedHost(
  input: Readonly<Record<string, unknown>>,
  turn: TurnRequest,
  decisions: HostDecisions,
  asker: HostAsker,
): Promise<'allow' | 'deny' | 'continue'> {
  const host: string | null = readRequestedHost(input['host']);
  if (host === null) {
    return 'deny';
  }
  const verdict: HostVerdict = hostVerdict(host, turn);
  if (verdict !== 'ask') {
    return verdict === 'allow' ? 'allow' : 'deny';
  }
  const decided: boolean | undefined = decisions.get(turn.requestId, host);
  if (decided !== undefined) {
    return decided ? 'allow' : 'deny';
  }
  if (turn.permissionPosture === 'auto-all') {
    return 'allow';
  }
  if (!asker.drawsCard) {
    return 'continue';
  }
  const granted: boolean = await asker.ask(host);
  decisions.set(turn.requestId, host, granted);
  return granted ? 'allow' : 'deny';
}

/**
 * Reviews the hosts a shell call names in `allowed_domains`, before the command itself is decided.
 *
 * Anything that is not exactly a host, or is refused, is struck without asking; a host the turn
 * already reaches stays without asking; every other host is put to the user once, and one they deny is
 * struck, so the command runs without it. A call that leaves the sandbox loses the list outright: the
 * CLI refuses a list on a command the sandbox would not enforce it on.
 * @param input The shell call's input.
 * @param turn The turn running.
 * @param decisions What the user already decided this turn; updated with each answer.
 * @param asker How to put a host to the user.
 * @param leaves Whether the call leaves the sandbox.
 * @returns Returns the input to run the call with.
 */
export async function reviewRequestedHosts(
  input: Readonly<Record<string, unknown>>,
  turn: TurnRequest,
  decisions: HostDecisions,
  asker: HostAsker,
  leaves: boolean,
): Promise<Record<string, unknown>> {
  const requested: unknown = input[REQUESTED_HOSTS];
  if (requested === undefined) {
    return { ...input };
  }
  const kept: string[] = [];
  if (!leaves && Array.isArray(requested)) {
    for (const entry of requested as readonly unknown[]) {
      const host: string | null = readRequestedHost(entry);
      if (host === null || kept.includes(host) || !(await mayReach(host, turn, decisions, asker))) {
        continue;
      }
      kept.push(host);
    }
  }
  const reviewed: Record<string, unknown> = { ...input };
  if (kept.length === 0) {
    delete reviewed[REQUESTED_HOSTS];
  } else {
    reviewed[REQUESTED_HOSTS] = kept;
  }
  return reviewed;
}

/**
 * Decides whether one named host stays on a shell call's list.
 * @param host The host.
 * @param turn The turn running.
 * @param decisions What the user already decided this turn.
 * @param asker How to put a host to the user.
 * @returns Returns true when it stays.
 */
async function mayReach(
  host: string,
  turn: TurnRequest,
  decisions: HostDecisions,
  asker: HostAsker,
): Promise<boolean> {
  const verdict: HostVerdict = hostVerdict(host, turn);
  if (verdict !== 'ask') {
    return verdict === 'allow';
  }
  const decided: boolean | undefined = decisions.get(turn.requestId, host);
  if (decided !== undefined) {
    return decided;
  }
  // Allow All, or a Studio that cannot draw the card: the list is left as the model wrote it, and the
  // sandbox's own question decides the host when the command reaches it, as it always has.
  if (turn.permissionPosture === 'auto-all' || !asker.drawsCard) {
    return true;
  }
  const granted: boolean = await asker.ask(host);
  decisions.set(turn.requestId, host, granted);
  return granted;
}
