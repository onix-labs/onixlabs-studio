/**
 * How hard a seeded fuzz or property run works: the seed that makes it reproducible and how many
 * cases it tries. Read through `fuzzBudget`, so a long soak is an environment variable away.
 */
export interface FuzzBudget {
  /**
   * Gets the seed every case derives from.
   */
  readonly seed: number;

  /**
   * Gets how many cases the run tries.
   */
  readonly numRuns: number;
}
