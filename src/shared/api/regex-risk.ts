// A lint for the regular expressions a plugin grammar carries (#765). Monarch tokenizes on the
// interface's thread, so one pattern that backtracks catastrophically on a long line freezes every
// editor in the window. This blocks the shapes known to do that. It is a lint, not a guarantee: a
// pattern it passes can still be slow, and real isolation — tokenizing in a worker — is later work.
// Keep this module platform-neutral (no Node or DOM dependencies): the main process runs it.

/**
 * The characters a pattern's atoms are tried against to learn what each can match: printable ASCII,
 * the whitespace a line can hold, and a few characters outside ASCII. Two atoms overlap when some
 * sample matches both; this under-approximates overlap only for characters none of these stand for.
 */
const SAMPLES: readonly string[] = [
  ...Array.from({ length: 0x7f - 0x20 }, (_unused: unknown, index: number): string =>
    String.fromCharCode(0x20 + index),
  ),
  '\t',
  '\n',
  '\r',
  ' ',
  'é',
  'λ',
  '中',
  ' ',
];

/**
 * The most times a quantified group may be repeated by a bounded count (`{2,30}`) when it holds a
 * quantifier of its own: each extra count multiplies the ways a failing line can be split.
 */
const MAX_BOUNDED_NESTING: number = 10;

/**
 * The most that bounded counts nested inside each other may multiply to: `((a{1,10}){1,10}){1,10}`
 * is a thousand.
 */
const MAX_COUNT_PRODUCT: number = 100;

/**
 * A character, class, escape or `.`: one character of input, with the samples it matches.
 */
interface AtomNode {
  readonly kind: 'atom';
  readonly chars: ReadonlySet<string>;
}

/**
 * An assertion that matches no input: `^`, `$`, `\b` or `\B`.
 */
interface AssertNode {
  readonly kind: 'assert';
}

/**
 * A back-reference: `\1`, `\k<name>`.
 */
interface BackReferenceNode {
  readonly kind: 'backref';
}

/**
 * A group, capturing or not, or a lookaround, which matches no input of its own.
 */
interface GroupNode {
  readonly kind: 'group';
  readonly lookaround: boolean;
  readonly lookbehind: boolean;
  readonly alternatives: readonly (readonly RegexNode[])[];
}

/**
 * Something repeated between `min` and `max` times; `max` is infinite for `*`, `+` and `{n,}`.
 */
interface RepeatNode {
  readonly kind: 'repeat';
  readonly node: RegexNode;
  readonly min: number;
  readonly max: number;
}

/**
 * One part of a parsed pattern.
 */
type RegexNode = AtomNode | AssertNode | BackReferenceNode | GroupNode | RepeatNode;

/**
 * Reads a pattern into its parts.
 */
class RegexParser {
  /**
   * Holds the position reached.
   */
  private index: number = 0;

  /**
   * Gets whether the pattern holds a group this parser does not know (a `(?` it cannot read), which
   * nothing it says about the pattern can then be trusted for.
   */
  public unknownSyntax: boolean = false;

  /**
   * Holds the flags atoms are tried with: the pattern's own, widened by any a modifier group turns on
   * (`(?i:…)`), so what an atom can match is never under-counted.
   */
  private readonly atomFlags: string;

  /**
   * Initializes a new instance of the {@link RegexParser} class.
   * @param pattern The pattern, already known to compile.
   * @param flags The flags it compiles with.
   */
  public constructor(
    private readonly pattern: string,
    flags: string,
  ) {
    const modifiers: string = [...pattern.matchAll(/\(\?([ims]*)(?:-([ims]+))?:/g)]
      .map((match: RegExpMatchArray): string => `${match[1] ?? ''}${match[2] ?? ''}`)
      .join('');
    const widened: Set<string> = new Set<string>(flags.replace(/[gy]/g, ''));
    for (const flag of ['i', 's']) {
      if (modifiers.includes(flag)) {
        widened.add(flag);
      }
    }
    this.atomFlags = [...widened].join('');
  }

  /**
   * Reads the whole pattern.
   * @returns Returns its alternatives.
   */
  public parse(): readonly (readonly RegexNode[])[] {
    return this.alternatives();
  }

  /**
   * Reads alternatives up to a closing parenthesis or the end.
   * @returns Returns the alternatives.
   */
  private alternatives(): readonly (readonly RegexNode[])[] {
    const alternatives: RegexNode[][] = [this.sequence()];
    while (this.pattern[this.index] === '|') {
      this.index++;
      alternatives.push(this.sequence());
    }
    return alternatives;
  }

  /**
   * Reads one alternative.
   * @returns Returns its parts.
   */
  private sequence(): RegexNode[] {
    const items: RegexNode[] = [];
    while (this.index < this.pattern.length) {
      const character: string = this.pattern[this.index];
      if (character === '|' || character === ')') {
        break;
      }
      items.push(this.quantified(this.atom()));
    }
    return items;
  }

  /**
   * Reads one part, without its quantifier.
   * @returns Returns the part.
   */
  private atom(): RegexNode {
    const start: number = this.index;
    const character: string = this.pattern[this.index];
    if (character === '(') {
      this.index++;
      // `?:`, a modifier group (`?i:`, `?-i:`, `?ims-s:`), a lookaround, or a named group.
      const prefix: RegExpExecArray | null =
        /^\?(?:[ims]*(?:-[ims]+)?:|=|!|<=|<!|<[A-Za-z_$][\w$]*>)/.exec(
          this.pattern.slice(this.index),
        );
      if (prefix === null && this.pattern[this.index] === '?') {
        this.unknownSyntax = true;
      }
      this.index += prefix === null ? 0 : prefix[0].length;
      const alternatives: readonly (readonly RegexNode[])[] = this.alternatives();
      this.index++;
      return {
        kind: 'group',
        lookaround: prefix !== null && /^\?(=|!|<=|<!)$/.test(prefix[0]),
        lookbehind: prefix !== null && /^\?(<=|<!)$/.test(prefix[0]),
        alternatives,
      };
    }
    if (character === '^' || character === '$') {
      this.index++;
      return { kind: 'assert' };
    }
    if (character === '[') {
      this.index = classEnd(this.pattern, this.index) + 1;
      return this.charAtom(start);
    }
    if (character === '\\') {
      const next: string = this.pattern[this.index + 1] ?? '';
      if (next === 'b' || next === 'B') {
        this.index += 2;
        return { kind: 'assert' };
      }
      if (/[1-9]/.test(next)) {
        this.index += 2;
        while (/\d/.test(this.pattern[this.index] ?? '')) {
          this.index++;
        }
        return { kind: 'backref' };
      }
      if (next === 'k' && this.pattern[this.index + 2] === '<') {
        this.index = this.pattern.indexOf('>', this.index) + 1;
        return { kind: 'backref' };
      }
      const escape: RegExpExecArray | null =
        /^\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|c[A-Za-z]|[pP]\{[^}]*\}|[\s\S])/.exec(
          this.pattern.slice(this.index),
        );
      this.index += escape === null ? 2 : escape[0].length;
      return this.charAtom(start);
    }
    this.index += character.length;
    return this.charAtom(start);
  }

  /**
   * Builds an atom from the text read since `start`, learning which samples it matches.
   * @param start Where the atom began.
   * @returns Returns the atom.
   */
  private charAtom(start: number): AtomNode {
    const source: string = this.pattern.slice(start, this.index);
    let tester: RegExp | null;
    try {
      tester = new RegExp(`^(?:${source})$`, this.atomFlags);
    } catch {
      tester = null;
    }
    const matched: string[] = SAMPLES.filter(
      (sample: string): boolean => tester === null || tester.test(sample),
    );
    // An atom that cannot be tried alone, or matches none of the samples (`ж`), is taken to match
    // everything: what it overlaps is then over-counted, which only ever refuses more.
    return { kind: 'atom', chars: new Set<string>(matched.length === 0 ? SAMPLES : matched) };
  }

  /**
   * Reads the quantifier after a part, if there is one.
   * @param node The part.
   * @returns Returns the part, repeated when a quantifier follows.
   */
  private quantified(node: RegexNode): RegexNode {
    const rest: string = this.pattern.slice(this.index);
    const quantifier: RegExpExecArray | null = /^(?:([*+?])|\{(\d+)(?:(,)(\d*))?\})\??/.exec(rest);
    if (quantifier === null) {
      return node;
    }
    this.index += quantifier[0].length;
    const symbol: string | undefined = quantifier[1];
    if (symbol !== undefined) {
      return {
        kind: 'repeat',
        node,
        min: symbol === '+' ? 1 : 0,
        max: symbol === '?' ? 1 : Number.POSITIVE_INFINITY,
      };
    }
    const min: number = Number(quantifier[2]);
    const max: number =
      quantifier[3] === undefined
        ? min
        : quantifier[4] === ''
          ? Number.POSITIVE_INFINITY
          : Number(quantifier[4]);
    return { kind: 'repeat', node, min, max };
  }
}

/**
 * Finds the end of a character class that opens at `start`, skipping escapes. In JavaScript a `]`
 * first in a class closes it (`[]` is an empty class), unlike in POSIX.
 * @param pattern The pattern.
 * @param start The index of the `[`.
 * @returns Returns the index of the closing `]`, or the pattern's length when it never closes.
 */
function classEnd(pattern: string, start: number): number {
  let index: number = start + 1;
  while (index < pattern.length && pattern[index] !== ']') {
    index += pattern[index] === '\\' ? 2 : 1;
  }
  return index;
}

/**
 * Gets the samples a part can consume.
 * @param node The part.
 * @returns Returns the samples.
 */
function charsOf(node: RegexNode): ReadonlySet<string> {
  switch (node.kind) {
    case 'atom':
      return node.chars;
    case 'assert':
      return new Set<string>();
    case 'backref':
      return new Set<string>(SAMPLES);
    case 'repeat':
      return charsOf(node.node);
    case 'group':
      return node.lookaround
        ? new Set<string>()
        : new Set<string>(
            node.alternatives.flatMap((alternative: readonly RegexNode[]): string[] =>
              alternative.flatMap((item: RegexNode): string[] => [...charsOf(item)]),
            ),
          );
  }
}

/**
 * Determines whether a part can match without consuming input. Assertions and lookarounds count,
 * since whether they hold depends on where they are tried.
 * @param node The part.
 * @returns Returns true when it can match empty.
 */
function nullable(node: RegexNode): boolean {
  switch (node.kind) {
    case 'atom':
      return false;
    case 'assert':
    case 'backref':
      return true;
    case 'repeat':
      return node.min === 0 || nullable(node.node);
    case 'group':
      return (
        node.lookaround ||
        node.alternatives.some((alternative: readonly RegexNode[]): boolean =>
          alternative.every(nullable),
        )
      );
  }
}

/**
 * Gets the samples an alternative can begin with.
 * @param alternative The alternative.
 * @returns Returns the samples.
 */
function firstCharsOf(alternative: readonly RegexNode[]): ReadonlySet<string> {
  const first: Set<string> = new Set<string>();
  for (const item of alternative) {
    firstOf(item).forEach((sample: string): void => void first.add(sample));
    if (!nullable(item)) {
      break;
    }
  }
  return first;
}

/**
 * Gets the samples a part can begin with.
 * @param node The part.
 * @returns Returns the samples.
 */
function firstOf(node: RegexNode): ReadonlySet<string> {
  if (node.kind === 'repeat') {
    return firstOf(node.node);
  }
  if (node.kind === 'group' && !node.lookaround) {
    return new Set<string>(
      node.alternatives.flatMap((alternative: readonly RegexNode[]): string[] => [
        ...firstCharsOf(alternative),
      ]),
    );
  }
  return charsOf(node);
}

/**
 * Determines whether two sample sets share a sample.
 * @param left The one.
 * @param right The other.
 * @returns Returns true when they overlap.
 */
function overlaps(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return [...left].some((sample: string): boolean => right.has(sample));
}

/**
 * Determines whether a part holds a quantifier, unbounded or not, outside any lookaround.
 * @param node The part.
 * @param unboundedOnly Whether only `*`, `+` and `{n,}` count.
 * @returns Returns true when it does.
 */
function repeatsInside(node: RegexNode, unboundedOnly: boolean): boolean {
  if (node.kind === 'repeat') {
    return (
      !unboundedOnly ||
      node.max === Number.POSITIVE_INFINITY ||
      repeatsInside(node.node, unboundedOnly)
    );
  }
  return (
    node.kind === 'group' &&
    !node.lookaround &&
    node.alternatives.some((alternative: readonly RegexNode[]): boolean =>
      alternative.some((item: RegexNode): boolean => repeatsInside(item, unboundedOnly)),
    )
  );
}

/**
 * Determines whether a part can match texts of different lengths because of a quantifier inside it
 * (`a?`, `a{1,3}`, `a*`), outside any lookaround: repeating such a part can split one text in many
 * ways.
 * @param node The part.
 * @returns Returns true when it can.
 */
function variesInLength(node: RegexNode): boolean {
  if (node.kind === 'repeat') {
    return node.min !== node.max || variesInLength(node.node);
  }
  return (
    node.kind === 'group' &&
    !node.lookaround &&
    node.alternatives.some((alternative: readonly RegexNode[]): boolean =>
      alternative.some(variesInLength),
    )
  );
}

/**
 * Gets the fewest characters a part can match.
 * @param node The part.
 * @returns Returns the length.
 */
function minimumOf(node: RegexNode): number {
  switch (node.kind) {
    case 'atom':
      return 1;
    case 'assert':
    case 'backref':
      return 0;
    case 'repeat':
      return node.min * minimumOf(node.node);
    case 'group':
      return node.lookaround ? 0 : minimumOfAlternatives(node.alternatives);
  }
}

/**
 * Gets the fewest characters any of some alternatives can match.
 * @param alternatives The alternatives.
 * @returns Returns the length.
 */
function minimumOfAlternatives(alternatives: readonly (readonly RegexNode[])[]): number {
  return Math.min(
    ...alternatives.map((alternative: readonly RegexNode[]): number =>
      alternative.reduce((total: number, item: RegexNode): number => total + minimumOf(item), 0),
    ),
  );
}

/**
 * Lays an alternative's parts out flat, looking through groups that only gather one alternative
 * (`(?:\w*)`, and Monarch's wrapping of an `@attribute`), so parts next to each other are seen to be.
 * @param items The parts.
 * @returns Returns the parts, flattened.
 */
function flatten(items: readonly RegexNode[]): readonly RegexNode[] {
  return items.flatMap((item: RegexNode): readonly RegexNode[] =>
    item.kind === 'group' && !item.lookaround && item.alternatives.length === 1
      ? flatten(item.alternatives[0])
      : [item],
  );
}

/**
 * Determines whether every alternative of a repeated body holds a delimiter: a part that matches
 * exactly once, cannot match empty, and consumes nothing the body's repeated parts can — so it marks
 * where each repetition ends, as the `.` does in `(\w+\.)*`.
 * @param alternatives The body's alternatives.
 * @returns Returns true when every alternative is delimited.
 */
function delimited(alternatives: readonly (readonly RegexNode[])[]): boolean {
  return alternatives.every((alternative: readonly RegexNode[]): boolean => {
    const repeated: Set<string> = new Set<string>();
    for (const item of alternative) {
      if (repeatsInside(item, false)) {
        charsOf(item).forEach((sample: string): void => void repeated.add(sample));
      }
    }
    return alternative.some(
      (item: RegexNode): boolean =>
        !repeatsInside(item, false) &&
        !nullable(item) &&
        (item.kind === 'atom' || item.kind === 'group') &&
        !overlaps(charsOf(item), repeated),
    );
  });
}

/**
 * Walks a pattern for the risky shapes.
 */
class RiskWalker {
  /**
   * Holds the first risk found, or undefined.
   */
  public risk: string | undefined;

  /**
   * Walks one alternative.
   * @param items Its parts.
   * @param tail Whether nothing that can fail follows it: once it has matched, so has the pattern.
   */
  public sequence(items: readonly RegexNode[], tail: boolean, product: number = 1): void {
    items.forEach((item: RegexNode, index: number): void =>
      this.node(item, tail && index === items.length - 1, product),
    );
    this.adjacentRepeats(flatten(items), tail);
  }

  /**
   * Walks one part.
   * @param node The part.
   * @param tail Whether nothing that can fail follows it.
   */
  private node(node: RegexNode, tail: boolean, product: number): void {
    if (this.risk !== undefined) {
      return;
    }
    if (node.kind === 'backref') {
      this.risk = 'uses a back-reference';
      return;
    }
    if (node.kind === 'group') {
      // A lookahead is atomic: what follows it cannot make it backtrack, so its own end is a tail. A
      // lookbehind is matched backwards, so its end is no such thing.
      node.alternatives.forEach((alternative: readonly RegexNode[]): void =>
        this.sequence(alternative, node.lookbehind ? false : node.lookaround || tail, product),
      );
      return;
    }
    if (node.kind !== 'repeat') {
      return;
    }
    const body: RegexNode = node.node;
    const alternatives: readonly (readonly RegexNode[])[] =
      body.kind === 'group' && !body.lookaround ? body.alternatives : [[body]];
    // Greedy and first-match: a repetition that ends the pattern and needs at most one round has
    // matched the moment its first attempt does, so nothing can make it backtrack.
    const settled: boolean = tail && node.min <= 1;
    if (node.max !== Number.POSITIVE_INFINITY) {
      if (node.max > MAX_BOUNDED_NESTING && repeatsInside(body, false)) {
        this.risk = `repeats a quantified group more than ${MAX_BOUNDED_NESTING} times`;
        return;
      }
      const counted: number = repeatsInside(body, false) ? product * node.max : product;
      if (counted > MAX_COUNT_PRODUCT) {
        this.risk = `nests counted repetitions that multiply past ${MAX_COUNT_PRODUCT}`;
        return;
      }
      if (!settled && node.max > 1 && variesInLength(body) && !delimited(alternatives)) {
        this.risk =
          'repeats a part whose length can vary, with nothing fixed between the repetitions';
        return;
      }
      this.node(body, settled, counted);
      return;
    }
    if (!settled) {
      if (variesInLength(body) && !delimited(alternatives)) {
        this.risk =
          'repeats a part whose length can vary, with nothing fixed between the repetitions';
        return;
      }
      for (let left: number = 0; left < alternatives.length; left++) {
        for (let right: number = left + 1; right < alternatives.length; right++) {
          if (overlaps(firstCharsOf(alternatives[left]), firstCharsOf(alternatives[right]))) {
            this.risk = 'repeats alternatives that can match the same text';
            return;
          }
        }
      }
    }
    this.node(body, settled, product);
  }

  /**
   * Refuses unbounded repetitions in a row that can take the same characters, such as `\w*\w*`, unless
   * they end the pattern: a failing line is split between them every way there is.
   * @param items An alternative's parts.
   * @param tail Whether nothing that can fail follows the alternative.
   */
  private adjacentRepeats(items: readonly RegexNode[], tail: boolean): void {
    let run: number = 0;
    items.forEach((item: RegexNode, index: number): void => {
      const unbounded: boolean = item.kind === 'repeat' && item.max === Number.POSITIVE_INFINITY;
      const previous: RegexNode | undefined = items[index - 1];
      run = !unbounded
        ? 0
        : run > 0 && previous !== undefined && overlaps(charsOf(previous), firstOf(item))
          ? run + 1
          : 1;
      const last: boolean = index === items.length - 1;
      if (run >= 2 && !(tail && last) && this.risk === undefined) {
        const next: RegexNode | undefined = items[index + 1];
        const continues: boolean =
          next?.kind === 'repeat' &&
          next.max === Number.POSITIVE_INFINITY &&
          overlaps(charsOf(item), firstOf(next));
        // Judged where the run ends, so a run that ends the pattern passes.
        if (!continues) {
          this.risk = 'has unbounded repetitions in a row over the same characters';
        }
      }
    });
  }
}

/**
 * Finds a shape in a pattern known to backtrack catastrophically, and says what it is.
 * @param pattern The pattern, already known to compile with the flags.
 * @param flags The flags it compiles with.
 * @param anchoredAtEnd Whether Monarch adds a `$` after it (a case's `~` guard), so its end is not a
 * tail.
 * @returns Returns the risk, or undefined when none of the blocked shapes is found.
 */
export function regexRisk(
  pattern: string,
  flags: string,
  anchoredAtEnd: boolean,
): string | undefined {
  const parser: RegexParser = new RegexParser(pattern, flags);
  const alternatives: readonly (readonly RegexNode[])[] = parser.parse();
  if (parser.unknownSyntax) {
    return 'uses a group syntax Studio does not recognise';
  }
  const walker: RiskWalker = new RiskWalker();
  for (const alternative of alternatives) {
    walker.sequence(alternative, !anchoredAtEnd);
  }
  return walker.risk;
}

/**
 * Gets the fewest characters a pattern can match, or zero when it uses a group syntax this parser
 * does not know.
 * @param pattern The pattern, already known to compile with the flags.
 * @param flags The flags it compiles with.
 * @returns Returns the length.
 */
export function minimumLength(pattern: string, flags: string): number {
  const parser: RegexParser = new RegexParser(pattern, flags);
  const alternatives: readonly (readonly RegexNode[])[] = parser.parse();
  return parser.unknownSyntax ? 0 : minimumOfAlternatives(alternatives);
}

/**
 * Determines whether a pattern can match without consuming input — empty alternatives, `*` and `?`
 * bodies, and lookarounds and assertions, whose holding depends on where they are tried.
 * @param pattern The pattern, already known to compile with the flags.
 * @param flags The flags it compiles with.
 * @returns Returns true when it can match empty.
 */
export function canMatchEmpty(pattern: string, flags: string): boolean {
  const parser: RegexParser = new RegexParser(pattern, flags);
  const alternatives: readonly (readonly RegexNode[])[] = parser.parse();
  return (
    parser.unknownSyntax ||
    alternatives.some((alternative: readonly RegexNode[]): boolean => alternative.every(nullable))
  );
}
