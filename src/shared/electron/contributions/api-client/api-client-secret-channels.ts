import type { IpcMainInvokeEvent } from 'electron';
import {
  ApiClientChannel,
  ApiDocumentClaim,
  ApiPassphraseKeeping,
  ApiPassphraseStatus,
} from '@shared/api/api-client-channels';
import { isApiDocumentName } from '@shared/api/api-client-types';
import {
  documentPrefixOf,
  documentSecretPrefix,
  isApiSecretKey,
  isDocumentId,
  MAX_SECRET_KEYS,
  MAX_SECRET_VALUE_LENGTH,
  MAX_SECRETS_PER_DOCUMENT,
} from '@shared/api/api-secrets';
import { isAbsoluteFilePath } from '@shared/api/api-tls';
import { isSessionDocument } from '../../session-documents';
import type { ContributionContext } from '../main-contribution';
import type { ApiDocumentPaths } from './api-client-document-paths';
import type { ApiPassphrases } from './api-client-passphrases';

/**
 * The longest document path accepted.
 */
const MAX_PATH_LENGTH: number = 1024;

/**
 * Keeps the secret keys among the values the renderer named, up to {@link MAX_SECRET_KEYS}.
 * @param value What the renderer sent.
 * @returns Returns the keys.
 */
function secretKeys(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter(isApiSecretKey).slice(0, MAX_SECRET_KEYS) : [];
}

/**
 * Keeps the pairs of secret keys among the values the renderer named, up to {@link MAX_SECRET_KEYS}.
 * @param value What the renderer sent.
 * @returns Returns the `[from, to]` pairs.
 */
function secretKeyPairs(value: unknown): readonly (readonly [string, string])[] {
  return Array.isArray(value)
    ? value
        .filter(
          (pair: unknown): pair is [string, string] =>
            Array.isArray(pair) &&
            pair.length === 2 &&
            isApiSecretKey(pair[0]) &&
            isApiSecretKey(pair[1]),
        )
        .slice(0, MAX_SECRET_KEYS)
    : [];
}

/**
 * Determines whether a value names an API document main itself read or wrote this session: the
 * renderer naming a path is not enough to have it recorded as where an id lives.
 * @param value The value.
 * @returns Returns true when it does.
 */
function isOpenDocument(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_PATH_LENGTH &&
    isAbsoluteFilePath(value) &&
    isApiDocumentName(value) &&
    isSessionDocument(value)
  );
}

/**
 * The API secrets' channels (#1665): what is kept, keeping and reading values, copying them for a
 * duplicate, forgetting a document's, and where each document's id lives. Every key is checked to be
 * one, and what is logged is how many, never a key or a value.
 *
 * Read Secrets answers for any well-formed key the renderer names. The renderer is the one process that
 * resolves and sends requests, so it needs the values at send time; what keeps one document's file
 * from reaching another's secrets is {@link ApiDocumentPaths}, which the renderer consults before it
 * uses an id it opened. Substituting secrets in main instead, so they never reach the renderer, is the
 * follow-up that would close this further.
 */
export class ApiSecretChannels {
  /**
   * Initializes a new instance of the {@link ApiSecretChannels} class.
   * @param secrets Keeps the values.
   * @param paths Remembers where each document's id lives.
   */
  public constructor(
    private readonly secrets: ApiPassphrases,
    private readonly paths: ApiDocumentPaths,
  ) {}

  /**
   * Wires the channels.
   * @param context The surface the contribution reaches the application through.
   */
  public activate(context: ContributionContext): void {
    context.handle(
      ApiClientChannel.SecretStatus,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiPassphraseStatus> => ({
        persistent: await this.secrets.persistent(),
        kept: await this.secrets.kept(secretKeys(args[0])),
      }),
    );
    context.handle(
      ApiClientChannel.SetSecret,
      (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiPassphraseKeeping> =>
        this.set(args[0], args[1], context),
    );
    context.handle(
      ApiClientChannel.ReadSecrets,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<Record<string, string>> => {
        const values: Record<string, string> = {};
        for (const key of secretKeys(args[0])) {
          const value: string | undefined = await this.secrets.get(key);
          if (value !== undefined) {
            values[key] = value;
          }
        }
        context.log.info('Read API secrets', { count: Object.keys(values).length });
        return values;
      },
    );
    context.handle(
      ApiClientChannel.CopySecrets,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<void> => {
        let copied: number = 0;
        for (const [from, to] of secretKeyPairs(args[0])) {
          const value: string | undefined = await this.secrets.get(from);
          if (value !== undefined && (await this.hasRoomFor(to))) {
            await this.secrets.set(to, value);
            copied += 1;
          }
        }
        context.log.info('Copied API secrets', { count: copied });
      },
    );
    this.activateDocuments(context);
  }

  /**
   * Wires the channels about documents: forgetting one's secrets, and where its id lives.
   * @param context The surface the contribution reaches the application through.
   */
  private activateDocuments(context: ContributionContext): void {
    context.handle(
      ApiClientChannel.ForgetDocumentSecrets,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<number> => {
        if (!isDocumentId(args[0])) {
          throw new Error('Not a document');
        }
        const forgotten: number = await this.secrets.forgetWith(documentSecretPrefix(args[0]));
        context.log.info("Forgot a document's API secrets", { count: forgotten });
        return forgotten;
      },
    );
    context.handle(
      ApiClientChannel.ClaimDocument,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiDocumentClaim> => {
        const [id, path, mode]: unknown[] = args;
        if (!isDocumentId(id) || !isOpenDocument(path) || (mode !== 'open' && mode !== 'save')) {
          throw new Error('Not a document opened this session');
        }
        const claim: ApiDocumentClaim = await this.paths.claim(id, path, mode);
        context.log.info('Claimed an API document id', { path, mode, status: claim.status });
        return claim;
      },
    );
    context.handle(
      ApiClientChannel.ShareDocument,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<void> => {
        const [id, path]: unknown[] = args;
        if (!isDocumentId(id) || !isOpenDocument(path)) {
          throw new Error('Not a document opened this session');
        }
        await this.paths.share(id, path);
        context.log.info('Let an API document share secrets', { path });
      },
    );
  }

  /**
   * Keeps a value, or forgets it when it is empty.
   * @param key The key, as the renderer sent it.
   * @param value The value, as the renderer sent it.
   * @param context The contribution context, for logging.
   * @returns Returns a promise resolving where it is kept.
   * @throws {@link Error} When the key or value isn't one, or the document holds as many as it may.
   */
  private async set(
    key: unknown,
    value: unknown,
    context: ContributionContext,
  ): Promise<ApiPassphraseKeeping> {
    if (
      !isApiSecretKey(key) ||
      typeof value !== 'string' ||
      value.length > MAX_SECRET_VALUE_LENGTH
    ) {
      throw new Error('Not a secret');
    }
    if (value === '') {
      await this.secrets.forget(key);
      context.log.info('Forgot an API secret');
      return (await this.secrets.persistent()) ? 'stored' : 'session';
    }
    if (!(await this.hasRoomFor(key))) {
      throw new Error('This document keeps as many secrets as it may');
    }
    const keeping: ApiPassphraseKeeping = await this.secrets.set(key, value);
    context.log.info('Kept an API secret', { keeping });
    return keeping;
  }

  /**
   * Determines whether a key may be kept: one already kept, a global's, or one more of a document
   * that keeps fewer than {@link MAX_SECRETS_PER_DOCUMENT}.
   * @param key The key.
   * @returns Returns a promise resolving true when it may.
   */
  private async hasRoomFor(key: string): Promise<boolean> {
    const prefix: string | undefined = documentPrefixOf(key);
    if (prefix === undefined || (await this.secrets.kept([key])).length > 0) {
      return true;
    }
    return (await this.secrets.countWith(prefix)) < MAX_SECRETS_PER_DOCUMENT;
  }
}
