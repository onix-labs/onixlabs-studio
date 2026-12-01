import licenceFile from '../../../../../LICENSE' with { loader: 'text' };

/**
 * Holds the text of Studio's `LICENSE`, read when the renderer is built, so the About dialog shows
 * whatever the file says rather than a licence written into the code a second time (#1614).
 */
export const STUDIO_LICENCE_TEXT: string = licenceFile;
