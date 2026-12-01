import { fuzzRunsMultiplier } from './fuzz-runs-multiplier';

/**
 * Gives a fuzz or property test its timeout: the spec's own allowance for a CI-sized run, scaled by
 * `STUDIO_FUZZ_RUNS` so a soak has room to finish, without letting a hung run sit for long in CI.
 * @param milliseconds The allowance for one CI-sized run.
 * @returns Returns the timeout, in milliseconds.
 */
export function fuzzTimeoutOf(milliseconds: number): number {
  return milliseconds * fuzzRunsMultiplier();
}
