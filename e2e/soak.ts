/**
 * The soak's switches (#1609 item 11), read from the environment. The soak runs on a schedule, not with
 * every pull request: `STUDIO_SOAK=1` turns it on, `STUDIO_SOAK_MINUTES` sets how long the fuzzer runs
 * (10 by default) and `STUDIO_SOAK_SEED` which sequence it plays (1609 by default). `npm run e2e:docker`
 * passes all three into the container.
 */

/**
 * Determines whether the soak runs.
 */
export const SOAK: boolean = process.env['STUDIO_SOAK'] === '1';

/**
 * Reads a whole number from the environment.
 * @param name The variable.
 * @param fallback The number when it is unset or not a whole number.
 * @returns Returns the number.
 */
function wholeNumber(name: string, fallback: number): number {
  const value: number = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * Gets how long the fuzzer runs, in minutes.
 */
export const SOAK_MINUTES: number = wholeNumber('STUDIO_SOAK_MINUTES', 10);

/**
 * Gets the seed of the fuzzer's sequence.
 */
export const SOAK_SEED: number = wholeNumber('STUDIO_SOAK_SEED', 1609);
