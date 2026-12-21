import { getPublicSuffix } from 'tldts';
import { ApiCookieJar, type PublicSuffixCheck } from '@shared/api/api-cookies';
import type { ApiPassphrases } from './api-client-passphrases';

/**
 * The longest jar name accepted: a document's id and a collection's, and the colon between.
 */
const MAX_JAR_NAME: number = 200;

/**
 * Determines whether a domain is a public suffix by the Public Suffix List, its private part included
 * (`github.io`), as browsers read it: no cookie may name one as its Domain.
 * @param domain The domain, lower-cased.
 * @returns Returns true when it is one.
 */
export const isPublicSuffix: PublicSuffixCheck = (domain: string): boolean =>
  !domain.includes('.') || getPublicSuffix(domain, { allowPrivateDomains: true }) === domain;

/**
 * Determines whether a value names a cookie jar: letters, digits and `-`, `_`, `.`, `:` only, as a
 * document's and a collection's ids are written, and of a sensible length.
 * @param value The value.
 * @returns Returns true when it is one.
 */
export function isJarName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_JAR_NAME &&
    /^[\w.:-]+$/.test(value)
  );
}

/**
 * Represents the cookie jars of the API Explorer, one per collection, in the main process (#1672). A
 * cookie never goes to the renderer on a send and is never written into a `*.api.json` file: a session
 * cookie lasts until Studio quits, and one with an expiry is kept across launches in the system's
 * secure storage, as a browser keeps its cookies — or, without secure storage, until Studio quits.
 */
export class ApiCookieJars {
  /**
   * Holds the jars read this session, by name.
   */
  private readonly jars: Map<string, ApiCookieJar> = new Map<string, ApiCookieJar>();

  /**
   * Initializes a new instance of the {@link ApiCookieJars} class.
   * @param store Keeps each jar's lasting cookies, as JSON under the jar's name.
   * @param now Gets the time, in epoch milliseconds.
   */
  public constructor(
    private readonly store: ApiPassphrases,
    public readonly now: () => number = Date.now,
  ) {}

  /**
   * Gets a jar, reading its lasting cookies the first time it is asked for.
   * @param name The jar's name.
   * @returns Returns a promise resolving the jar.
   */
  public async jar(name: string): Promise<ApiCookieJar> {
    const open: ApiCookieJar | undefined = this.jars.get(name);
    if (open !== undefined) {
      return open;
    }
    let kept: readonly unknown[] = [];
    try {
      const parsed: unknown = JSON.parse((await this.store.get(name)) ?? '[]');
      kept = Array.isArray(parsed) ? parsed : [];
    } catch {
      // Unreadable: an empty jar, as a browser whose cookie store is lost starts with one.
    }
    // Read again: another send may have opened the jar while this one waited.
    const jar: ApiCookieJar = this.jars.get(name) ?? new ApiCookieJar(kept, isPublicSuffix);
    this.jars.set(name, jar);
    return jar;
  }

  /**
   * Keeps a jar's lasting cookies across launches.
   * @param name The jar's name.
   * @returns Returns a promise resolving once kept.
   */
  public async save(name: string): Promise<void> {
    const jar: ApiCookieJar | undefined = this.jars.get(name);
    if (jar === undefined) {
      return;
    }
    const lasting: readonly unknown[] = jar.lasting(this.now());
    if (lasting.length === 0) {
      await this.store.forget(name);
    } else {
      await this.store.set(name, JSON.stringify(lasting));
    }
  }

  /**
   * Forgets every cookie of a jar, those kept across launches too.
   * @param name The jar's name.
   * @returns Returns a promise resolving once forgotten.
   */
  public async clear(name: string): Promise<void> {
    (await this.jar(name)).clear();
    await this.store.forget(name);
  }
}
