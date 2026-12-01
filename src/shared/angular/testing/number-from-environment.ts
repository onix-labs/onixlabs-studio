/**
 * The part of Node's `process` an environment read needs: specs run under Node, but this folder is
 * typed for the browser, where there is no `process`.
 */
interface ProcessEnvironment {
  readonly process?: { readonly env: Readonly<Record<string, string | undefined>> };
}

/**
 * Reads a whole number from the environment, or undefined when it is unset or not a number.
 * @param name The variable's name.
 * @returns Returns the number, or undefined.
 */
export function numberFromEnvironment(name: string): number | undefined {
  const environment: ProcessEnvironment = globalThis;
  const raw: string | undefined = environment.process?.env[name];
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const value: number = Number(raw);
  return Number.isInteger(value) ? value : undefined;
}
