import { inject, Service, Signal, signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import type { ApiPassphraseKeeping, ApiPassphraseStatus } from '@shared/api/api-client-channels';
import type { HttpAuth, HttpField } from '@shared/api/api-client-types';
import { authField, authSecretFields, fillAuthSecrets } from '@shared/api/api-secrets';
import { ApiHttp } from '../api-http/api-http';

/**
 * Specifies what this tab knows of a secret's value on this computer: kept, missing, or not yet
 * asked.
 */
export type ApiSecretState = 'kept' | 'missing' | 'unknown';

/**
 * The API Explorer's secrets as the renderer sees them (#1665): which are kept on this computer, and
 * the calls that keep, read and copy them. The values live in the main process, in the system's
 * secure storage, and come here only for a send or when the user asks to see one; this holds none of
 * them.
 *
 * It is also what moves a value between the document and the keychain when a variable or auth field
 * is marked secret or plain again: a secret's row keeps its flag and an empty value, and a row made
 * plain gets its value back.
 *
 * Provided by the API Explorer view, one per tab.
 */
@Service()
export class ApiSecrets {
  /**
   * Holds the bridge to the main process.
   */
  private readonly http: ApiHttp = inject(ApiHttp);

  /**
   * Holds the notifications a failure to keep a secret is reported through.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the keys known to have a value kept.
   */
  private readonly keptSignal: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  /**
   * Holds the keys asked about, kept or not.
   */
  private readonly checkedSignal: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  /**
   * Holds whether a value is kept across launches, or null until the main process has said.
   */
  private readonly persistentSignal: WritableSignal<boolean | null> = signal<boolean | null>(null);

  /**
   * Gets whether a value is kept across launches: false where the system has no secure storage, and a
   * secret is then kept until Studio quits; null until known.
   */
  public readonly persistent: Signal<boolean | null> = this.persistentSignal.asReadonly();

  /**
   * Gets what is known of a secret's value on this computer.
   * @param key The secret's key.
   * @returns Returns `kept`, `missing`, or `unknown` before it has been asked about.
   */
  public state(key: string): ApiSecretState {
    if (this.keptSignal().has(key)) {
      return 'kept';
    }
    return this.checkedSignal().has(key) ? 'missing' : 'unknown';
  }

  /**
   * Asks the main process which of some secrets have a value kept, so the editors can say which are
   * missing on this computer.
   * @param keys The secrets' keys.
   * @returns Returns a promise resolving once known.
   */
  public async refresh(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }
    try {
      const status: ApiPassphraseStatus = await this.http.secretStatus(keys);
      const kept: ReadonlySet<string> = new Set<string>(status.kept);
      this.persistentSignal.set(status.persistent);
      this.keptSignal.update(
        (current: ReadonlySet<string>): ReadonlySet<string> =>
          new Set<string>([
            ...[...current].filter((key: string): boolean => !keys.includes(key)),
            ...kept,
          ]),
      );
      this.checkedSignal.update(
        (current: ReadonlySet<string>): ReadonlySet<string> =>
          new Set<string>([...current, ...keys]),
      );
      this.log.info('api-explorer.secrets', 'Checked the secrets kept', {
        asked: keys.length,
        kept: kept.size,
      });
    } catch (error: unknown) {
      this.log.error('api-explorer.secrets', 'Could not check the secrets kept', error);
    }
  }

  /**
   * Keeps a secret's value on this computer, or forgets it when the value is empty.
   * @param key The secret's key.
   * @param value The value.
   * @returns Returns a promise resolving true once kept; false when it couldn't be, which is reported.
   */
  public async store(key: string, value: string): Promise<boolean> {
    try {
      const keeping: ApiPassphraseKeeping | null = await this.http.setSecret(key, value);
      if (keeping === null) {
        return false;
      }
      this.persistentSignal.set(keeping === 'stored');
      this.mark(key, value !== '');
      return true;
    } catch (error: unknown) {
      this.log.error('api-explorer.secrets', 'Could not keep a secret', error);
      this.notifications.notify({
        severity: 'error',
        title: $localize`:Notification when a secret value could not be kept in the system's keychain:A secret couldn't be kept on this computer`,
        detail: $localize`:Detail of the notification when a secret value could not be kept:Type it again in the variable or auth field marked secret.`,
      });
      return false;
    }
  }

  /**
   * Reads the values of some secrets, for a send or for the user to see.
   * @param keys The secrets' keys.
   * @returns Returns a promise resolving the values kept, by key; a secret with none is left out.
   */
  public async read(keys: readonly string[]): Promise<ReadonlyMap<string, string>> {
    try {
      const values: ReadonlyMap<string, string> = await this.http.readSecrets(keys);
      for (const key of keys) {
        this.mark(key, values.has(key));
      }
      return values;
    } catch (error: unknown) {
      this.log.error('api-explorer.secrets', 'Could not read secrets', error);
      return new Map<string, string>();
    }
  }

  /**
   * Copies secrets to new keys, the values staying in the main process: a duplicated environment or
   * request keeps its secrets.
   * @param pairs The `[from, to]` key pairs.
   * @returns Returns a promise resolving once copied.
   */
  public async copy(pairs: readonly (readonly [string, string])[]): Promise<void> {
    try {
      await this.http.copySecrets(pairs);
      await this.refresh(pairs.map(([, to]: readonly [string, string]): string => to));
    } catch (error: unknown) {
      this.log.error('api-explorer.secrets', 'Could not copy secrets', error);
    }
  }

  /**
   * Moves values between a list of rows and the keychain as their secret flags say: a secret row with
   * a value has it kept and emptied, and a row that was secret and is plain now gets its value back,
   * once it has been read.
   * @param change The rows before and after the edit, how a row's key is named, and how a value read
   * back is put into its row.
   * @returns Returns the rows to store.
   */
  public adoptRows(change: {
    readonly before: readonly HttpField[];
    readonly after: readonly HttpField[];
    readonly keyOf: (rowId: string) => string;
    readonly restore: (rowId: string, value: string) => void;
  }): readonly HttpField[] {
    const was: ReadonlyMap<string, HttpField> = new Map<string, HttpField>(
      change.before.map((row: HttpField): [string, HttpField] => [row.id, row]),
    );
    return change.after.map((row: HttpField): HttpField => {
      if (row.secret === true) {
        if (row.value === '') {
          return row;
        }
        void this.store(change.keyOf(row.id), row.value);
        return { ...row, value: '' };
      }
      if (was.get(row.id)?.secret === true) {
        void this.release(change.keyOf(row.id), (value: string): void =>
          change.restore(row.id, value),
        );
      }
      return row;
    });
  }

  /**
   * Moves an auth's fields between it and the keychain as its secrets say, as {@link adoptRows} does
   * for rows.
   * @param change The auth before and after the edit, how a field's key is named, and how a value read
   * back is put into its field.
   * @returns Returns the auth to store.
   */
  public adoptAuth(change: {
    readonly before: HttpAuth | undefined;
    readonly after: HttpAuth;
    readonly keyOf: (field: string) => string;
    readonly restore: (field: string, value: string) => void;
  }): HttpAuth {
    const secret: readonly string[] = authSecretFields(change.after);
    for (const field of secret) {
      const value: string = authField(change.after, field);
      if (value !== '') {
        void this.store(change.keyOf(field), value);
      }
    }
    if (change.before?.kind === change.after.kind) {
      for (const field of authSecretFields(change.before)) {
        if (!secret.includes(field)) {
          void this.release(change.keyOf(field), (value: string): void =>
            change.restore(field, value),
          );
        }
      }
    }
    return fillAuthSecrets(change.after, (): undefined => undefined);
  }

  /**
   * Takes a secret's value out of the keychain for a row or field made plain again.
   * @param key The secret's key.
   * @param restore Puts the value back where it belongs.
   * @returns Returns a promise resolving once done.
   */
  private async release(key: string, restore: (value: string) => void): Promise<void> {
    const value: string | undefined = (await this.read([key])).get(key);
    if (value !== undefined) {
      restore(value);
      await this.store(key, '');
    }
  }

  /**
   * Records whether a secret has a value kept.
   * @param key The secret's key.
   * @param kept Whether it does.
   */
  private mark(key: string, kept: boolean): void {
    this.keptSignal.update((current: ReadonlySet<string>): ReadonlySet<string> => {
      const next: Set<string> = new Set<string>(current);
      if (kept) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
    this.checkedSignal.update(
      (current: ReadonlySet<string>): ReadonlySet<string> => new Set<string>([...current, key]),
    );
  }
}
