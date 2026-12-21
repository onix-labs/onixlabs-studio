/**
 * Reads a whole number from the environment, or undefined when it is unset or not a number. Spec-only:
 * this folder is compiled with the specs (tsconfig.spec.json, with Node's types), never the app.
 * @param name The variable's name.
 * @returns Returns the number, or undefined.
 */
export function numberFromEnvironment(name: string): number | undefined {
  const raw: string | undefined = process.env[name];
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const value: number = Number(raw);
  return Number.isInteger(value) ? value : undefined;
}
