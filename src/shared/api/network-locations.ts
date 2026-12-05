/**
 * Host names that are refused whatever the user has configured. A cloud metadata service is the classic
 * pivot from "the agent can make a request" to "the agent has your cloud credentials": it answers only
 * from inside an instance, needs no authentication, and hands out role credentials. Nobody points an
 * API client at it deliberately, so denying it costs nothing and closes the sharpest edge. The
 * addresses are refused by {@link isAlwaysDeniedHost}, however they are spelled.
 *
 * Loopback is deliberately NOT here. Testing a service on localhost is the API Explorer's most common
 * use, and the agent helping with it is the point of the feature.
 *
 * ⚠️ A name is refused only as written. Another DNS name that resolves into the link-local range cannot
 * be caught here, because nothing in Studio resolves it first; the OS sandbox's deny list and the
 * network it runs on are what stand behind that.
 */
const ALWAYS_DENIED_NAMES: readonly string[] = [
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
];

/**
 * Matches one label of an address some resolver would read as IPv4: decimal, octal with a leading
 * zero, or hexadecimal. Single classes and no nesting, so it cannot backtrack.
 */
const NUMERIC_LABEL: RegExp = /^(?:0x[0-9a-f]*|[0-9]+)$/;

/**
 * Matches one octet written the one way accepted: plain decimal with no leading zero.
 */
const PLAIN_OCTET: RegExp = /^(?:0|[1-9][0-9]{0,2})$/;

/**
 * Matches one IPv6 group.
 */
const HEXTET: RegExp = /^[0-9a-f]{1,4}$/;

/**
 * The hosts the agent's sandbox reaches without asking on a fresh install (#1161): the code host, the
 * package registries the toolchains Studio supports download from, and the host Studio's plugin index
 * is served from (`raw.githubusercontent.com`). Without them every `gh`, `git push` and `npm install`
 * stopped to ask, and the agent left the sandbox to avoid asking.
 *
 * They are a setting of their own, `ai.developmentHosts`, never mixed into the user's allowed list. A
 * consumer that reads an empty allowed list as "anywhere" (the API tools, and a harness whose network
 * is a single switch) must be narrowed only by hosts the user chose, and once the two are mixed which
 * hosts those are cannot be told apart by name.
 */
export const DEVELOPMENT_HOSTS: readonly string[] = [
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'codeload.github.com',
  'raw.githubusercontent.com',
  'registry.npmjs.org',
  'api.nuget.org',
  'pkgs.dev.azure.com',
  'pypi.org',
  'files.pythonhosted.org',
  'crates.io',
  'static.crates.io',
  'proxy.golang.org',
  'repo.maven.apache.org',
  'plugins.gradle.org',
];

/**
 * Determines whether a host is refused whatever the user has configured: a cloud metadata name, an
 * address in the IPv4 or IPv6 link-local ranges, or another metadata address, in any spelling.
 *
 * An IPv4 address not written as four plain decimal octets (`2852039166`, `0xa9fea9fe`,
 * `0251.0376.0251.0376`) is refused outright rather than decoded, because resolvers disagree on how to
 * read one. An IPv6 address is read in full, so a mapped (`::ffff:169.254.169.254`), translated
 * (`64:ff9b::a9fe:a9fe`) or expanded spelling is judged by the address it carries, and one that cannot
 * be read is refused.
 * @param value The host, without a scheme or port; brackets and a trailing dot are allowed.
 * @returns Returns true when the host may never be reached or allowed.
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
 * Determines whether an IPv4 address is a metadata address: the link-local range, where every cloud's
 * service and a container task's credentials endpoint live, or Alibaba Cloud's, which sits outside it.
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
 * Matches a label that is part of an IPv4 address rather than a name: decimal, octal or hex digits.
 */
const ADDRESS_LABEL: RegExp = /^(?:[0-9]+|0x[0-9a-f]*)$/;

/**
 * Determines whether a wildcard pattern could cover a host that is always refused. It does when it
 * covers an always-denied name, such as `*.google.internal`, judged by the loosest reading any matcher
 * gives a wildcard (a prefix and a suffix of the whole name), or when what it fixes looks like part of
 * an address (`*.169.254`, `16*.254.169.254`, `*.100.100.200`): a matcher that takes a wildcard as a
 * suffix would read it as covering a metadata address, and no host anyone means is spelt that way.
 * @param pattern The pattern, lower-cased.
 * @returns Returns true when it could cover one.
 */
function coversAlwaysDenied(pattern: string): boolean {
  const star: number = pattern.indexOf('*');
  if (star < 0) {
    return false;
  }
  const prefix: string = pattern.slice(0, star);
  const suffix: string = pattern.slice(star + 1);
  const fixed: readonly string[] = suffix
    .split('.')
    .filter((label: string): boolean => label !== '');
  if (
    pattern.includes(':') ||
    (fixed.length > 0 && fixed.every((label: string): boolean => ADDRESS_LABEL.test(label)))
  ) {
    return true;
  }
  return ALWAYS_DENIED_NAMES.some(
    (name: string): boolean =>
      name.length >= prefix.length + suffix.length &&
      name.startsWith(prefix) &&
      name.endsWith(suffix),
  );
}

/**
 * The most characters a host name may have (RFC 1035).
 */
const MAX_HOST_LENGTH: number = 253;

/**
 * Matches one DNS label: letters, digits and inner hyphens, at most 63 characters. Single-character
 * classes and a bounded repeat, so no input can make it backtrack.
 */
const HOST_LABEL: RegExp = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Matches a bare IPv6 literal's characters; the shape is not checked further, since the sandbox
 * compares it as written.
 */
const IPV6_LITERAL: RegExp = /^[0-9a-f:.]+$/;

/**
 * Reads a host an agent asks to reach, strictly (#1161). Unlike {@link normaliseNetworkLocation}, which
 * forgives what a person pastes into Settings, this refuses anything that is not already exactly a
 * host: a scheme, a path, a port, credentials or a wildcard is a request to reach something other than
 * the host it seems to name, and the prompt must show the user precisely what they are allowing.
 * @param value The value as the agent or the sandbox sent it.
 * @returns Returns the host, lower-cased, or null when it is not one.
 */
export function readRequestedHost(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_HOST_LENGTH) {
    return null;
  }
  const host: string = value.toLowerCase();
  if (host.includes(':')) {
    // Only an IPv6 literal has colons, and it needs at least two.
    return IPV6_LITERAL.test(host) && host.split(':').length > 2 ? host : null;
  }
  const labels: readonly string[] = host.split('.');
  return labels.every((label: string): boolean => HOST_LABEL.test(label)) ? host : null;
}

/**
 * Reduces a user-typed network location to the host it names, so the same list can be typed as
 * `https://api.example.com/v1`, `api.example.com:8443` or `api.example.com` and mean one thing. A
 * wildcard pattern (`*.example.com`) is preserved as written.
 * @param value The location as the user typed it.
 * @returns Returns the lower-cased host pattern, or an empty string when nothing usable remains.
 */
export function normaliseNetworkLocation(value: string): string {
  const trimmed: string = value.trim().toLowerCase();
  if (trimmed === '') {
    return '';
  }
  // Strip a scheme, then any path, query or fragment, then credentials, then a port. Done textually
  // rather than with `URL`, because the entries are patterns (`*.example.com`) that `URL` rejects.
  const withoutScheme: string = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  const hostAndPort: string = withoutScheme.split(/[/?#]/)[0].split('@').pop() ?? '';
  const host: string = hostAndPort.startsWith('[')
    ? // An IPv6 literal keeps its brackets' contents; a trailing :port sits outside them.
      (/^\[([^\]]*)\]/.exec(hostAndPort)?.[1] ?? '')
    : hostAndPort.split(':')[0];
  return host;
}

/**
 * Cleans a configured list of network locations, dropping anything that does not name a host.
 * @param value The configured value, from settings or an untrusted request.
 * @returns Returns the normalised host patterns, without blanks or duplicates.
 */
export function sanitizeNetworkLocations(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const hosts: string[] = value
    .filter((entry: unknown): entry is string => typeof entry === 'string')
    .map((entry: string): string => normaliseNetworkLocation(entry))
    .filter((entry: string): boolean => isValidNetworkLocation(entry));
  return [...new Set<string>(hosts)];
}

/**
 * Determines whether a configured pattern is one this application will accept.
 *
 * The rules are the sandbox's, because a pattern it rejects is a pattern that would be saved here and
 * quietly do nothing there: a bare `*` and a pattern with only one fixed label (`*.com`) are too broad
 * to be a boundary at all, a wildcard belongs in the leftmost label only, and no label may be empty.
 * Note that a public suffix of two labels (`*.co.uk`) passes this test and is still far too broad — the
 * check is the sandbox's rule, not a public-suffix list.
 * @param pattern The normalised pattern.
 * @returns Returns true when the pattern may be stored and handed to the sandbox.
 */
export function isValidNetworkLocation(pattern: string): boolean {
  if (pattern === '' || pattern.includes(' ')) {
    return false;
  }
  // An always-denied host, or a wildcard that would cover one, would hand the sandbox something to
  // open that is refused everywhere else; dropped from both lists, the deny list needing no copy.
  if (isAlwaysDeniedHost(pattern) || coversAlwaysDenied(pattern)) {
    return false;
  }
  const labels: readonly string[] = pattern.split('.');
  if (labels.some((label: string): boolean => label === '')) {
    return false;
  }
  // A wildcard may appear once, in the leftmost label, and never as the whole pattern.
  if (labels.slice(1).some((label: string): boolean => label.includes('*'))) {
    return false;
  }
  if (labels[0].includes('*')) {
    return labels[0].split('*').length === 2 && labels.length >= 3;
  }
  return labels.length >= 2 || !pattern.includes('*');
}

/**
 * Expands the configured patterns into the set handed to a matcher, which is where this application's
 * one convenience over the sandbox lives: `*.example.com` is taken to mean the sub-domains **and** the
 * domain itself, because that is what a person writing it means. The sandbox cannot express that in a
 * single pattern (it matches label-for-label), so the apex is added as a second entry and both sides
 * then agree.
 * @param patterns The configured patterns.
 * @returns Returns the patterns to match against, apexes included.
 */
export function expandNetworkLocations(patterns: readonly string[]): readonly string[] {
  const expanded: string[] = [];
  for (const pattern of patterns) {
    expanded.push(pattern);
    if (pattern.startsWith('*.')) {
      expanded.push(pattern.slice(2));
    }
  }
  return [...new Set<string>(expanded)];
}

/**
 * Determines whether a host matches a configured pattern, by the sandbox's own rule: the host and the
 * pattern must have the same number of labels, every label but the leftmost must be equal, and the
 * leftmost may carry a single `*` standing for any run of characters within that one label.
 *
 * It is deliberately this strict rather than a suffix test. `*.example.com` therefore matches
 * `api.example.com` but not `deep.api.example.com` — and it does not match `example.com` either, which
 * is what {@link expandNetworkLocations} exists to add back. A suffix test would be friendlier and
 * would disagree with the sandbox, which is worse than being strict: one list must mean one thing
 * wherever it is enforced.
 * @param host The host to test, lower-cased.
 * @param pattern The configured pattern, lower-cased.
 * @returns Returns true when the host matches.
 */
export function matchesNetworkLocation(host: string, pattern: string): boolean {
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
  const hostLabel: string = hostLabels[0];
  const patternLabel: string = patternLabels[0];
  // A punycode label is matched literally, as the sandbox does: a `*` inside one is not a wildcard.
  if (!patternLabel.includes('*') || patternLabel.includes('xn--')) {
    return hostLabel === patternLabel;
  }
  const parts: readonly string[] = patternLabel.split('*');
  if (parts.length !== 2) {
    return false;
  }
  const [prefix, suffix]: readonly string[] = parts;
  return (
    hostLabel.length >= prefix.length + suffix.length &&
    hostLabel.startsWith(prefix) &&
    hostLabel.endsWith(suffix)
  );
}

/**
 * Decides whether a request to a URL is permitted by the configured lists.
 *
 * The shape mirrors the write paths, because it is the same decision in a different medium: the
 * allow list **widens** (empty means "anywhere", which is the behaviour Studio has always had), the
 * deny list **narrows** and wins over the allow list, and a short built-in deny list holds regardless.
 * A URL that cannot be parsed is refused: an engine that cannot tell where a request is going cannot
 * claim it is allowed.
 * @param url The absolute URL the request is addressed to.
 * @param allowed The configured allowed locations, already sanitized.
 * @param denied The configured denied locations, already sanitized.
 * @returns Returns true when the request may proceed.
 */
export function isNetworkLocationAllowed(
  url: string,
  allowed: readonly string[],
  denied: readonly string[],
): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  // An IPv6 hostname arrives bracketed from `URL`; the configured form is bare.
  const bare: string = host.startsWith('[') ? host.slice(1, -1) : host;
  if (isAlwaysDeniedHost(bare)) {
    return false;
  }
  if (
    expandNetworkLocations(denied).some((pattern: string): boolean =>
      matchesNetworkLocation(bare, pattern),
    )
  ) {
    return false;
  }
  if (allowed.length === 0) {
    return true;
  }
  return expandNetworkLocations(allowed).some((pattern: string): boolean =>
    matchesNetworkLocation(bare, pattern),
  );
}

/**
 * Describes why a request was refused, for the message the agent is handed back. It names the
 * setting to change rather than only the fact of the refusal, because the boundary is configuration:
 * exactly as with the write paths, the agent cannot widen it by asking.
 * @param url The refused URL.
 * @returns Returns the explanation.
 */
export function networkLocationRefusal(url: string): string {
  return (
    `Blocked: "${url}" is not in the agent's allowed network locations. This is a fixed safety ` +
    `boundary — add the host to Settings › Artificial Intelligence › Allowed network locations to ` +
    `permit it.`
  );
}
