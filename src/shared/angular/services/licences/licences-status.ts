/**
 * Says where the third-party licence list stands: not asked for yet, being read, read, or not in this
 * build (a development server serves none).
 */
export type LicencesStatus = 'idle' | 'loading' | 'ready' | 'unavailable';
