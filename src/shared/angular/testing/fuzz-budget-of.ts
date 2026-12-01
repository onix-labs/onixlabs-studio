import type { FuzzBudget } from './fuzz-budget';

/**
 * The part of Node's `process` a budget reads: specs run under Node, but this folder is typed for
 * the browser, where there is no `process`.
 */
interface ProcessEnvironment {
  readonly process?: { readonly env: Readonly<Record<string, string | undefined>> };
}

/**
 * Reads a whole number from the environment, or undefined when it is unset or not a number.
 * @param name The variable's name.
 * @returns Returns the number, or undefined.
 */
function numberFromEnvironment(name: string): number | undefined {
  const environment: ProcessEnvironment = globalThis;
  const raw: string | undefined = environment.process?.env[name];
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const value: number = Number(raw);
  return Number.isInteger(value) ? value : undefined;
}

/**
 * Gives a fuzz or property run its budget: the spec's own fixed seed and modest case count, so CI is
 * fast and every failure reproduces, unless the environment asks for more. `STUDIO_FUZZ_SEED` replays
 * or varies the seed; `STUDIO_FUZZ_RUNS` multiplies the case count, for a soak run by hand or on a
 * schedule (`STUDIO_FUZZ_RUNS=50` tries fifty times as many cases).
 * @param seed The spec's own seed.
 * @param numRuns The spec's own case count, sized for CI.
 * @returns Returns the budget.
 */
export function fuzzBudgetOf(seed: number, numRuns: number): FuzzBudget {
  return {
    seed: numberFromEnvironment('STUDIO_FUZZ_SEED') ?? seed,
    numRuns: numRuns * Math.max(1, numberFromEnvironment('STUDIO_FUZZ_RUNS') ?? 1),
  };
}
