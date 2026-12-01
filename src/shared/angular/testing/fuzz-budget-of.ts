import type { FuzzBudget } from './fuzz-budget';
import { fuzzRunsMultiplier } from './fuzz-runs-multiplier';
import { numberFromEnvironment } from './number-from-environment';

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
    numRuns: numRuns * fuzzRunsMultiplier(),
  };
}
