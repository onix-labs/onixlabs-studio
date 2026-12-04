import {
  authFields,
  type ApiAuthField,
  MAX_AUTH_FIELD_LENGTH,
  type ResolvedSigning,
} from '@shared/api/api-auth-types';
import type { HttpAuth } from '@shared/api/api-client-types';
import { sanitizeAuth } from '@shared/api/api-document-migration';

/**
 * The longest owner name accepted: a document's path, `#`, and an identifier.
 */
const MAX_OWNER_LENGTH: number = 4096;

/**
 * Reads the signing a renderer sent with a request, which is untrusted like everything it sends: only
 * a scheme the main process applies, with every field the right type and of a sensible length.
 * @param value The signing as sent.
 * @returns Returns the signing, or undefined when there is none or it isn't one.
 */
export function sanitizeSigning(value: unknown): ResolvedSigning | undefined {
  const auth: HttpAuth | undefined = sanitizeAuth(value);
  if (auth === undefined || !withinLimits(auth)) {
    return undefined;
  }
  switch (auth.kind) {
    case 'digest':
    case 'aws-sigv4':
    case 'oauth1':
      return auth;
    case 'oauth2': {
      const sent: Readonly<Record<string, unknown>> = value as Readonly<Record<string, unknown>>;
      const owner: unknown = sent['owner'];
      if (typeof owner !== 'string' || owner === '' || owner.length > MAX_OWNER_LENGTH) {
        return undefined;
      }
      // Only a plain `true` lets a flow start: anything else uses a kept token or none.
      return { ...auth, owner, acquire: sent['acquire'] === true };
    }
    default:
      return undefined;
  }
}

/**
 * Determines whether every text field of an auth is of a sensible length.
 * @param auth The auth.
 * @returns Returns true when it is.
 */
function withinLimits(auth: HttpAuth): boolean {
  const fields: Readonly<Record<string, unknown>> = auth as unknown as Readonly<
    Record<string, unknown>
  >;
  return authFields(auth.kind).every((field: ApiAuthField): boolean => {
    const text: unknown = fields[field.key];
    return typeof text === 'string' && text.length <= MAX_AUTH_FIELD_LENGTH;
  });
}
