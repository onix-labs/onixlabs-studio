import { numberFromEnvironment } from './number-from-environment';

/**
 * Reads how many times over a fuzz or property run tries its cases: `STUDIO_FUZZ_RUNS`, for a soak
 * run by hand or on a schedule, or once.
 * @returns Returns the multiplier, at least one.
 */
export function fuzzRunsMultiplier(): number {
  return Math.max(1, numberFromEnvironment('STUDIO_FUZZ_RUNS') ?? 1);
}
