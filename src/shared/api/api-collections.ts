/**
 * The shared contract of an API document saved as an OpenCollection folder (#1675): a folder whose
 * `opencollection.yml` names the collection, with a file per request beside it. The files are
 * written and read by the main process; the renderer names the folder by its `opencollection.yml`,
 * which is what a tab, a recent item and a document's secrets are keyed by, as a `*.api.json` file
 * is for a document saved in one file.
 */

import type { ApiDocument } from './api-client-types';

/**
 * The file at the top of a collection folder, which names the collection and holds its
 * environments. Opening it opens the whole folder.
 */
export const OPENCOLLECTION_ROOT_FILE: string = 'opencollection.yml';

/**
 * Determines whether a path or file name is a collection folder's `opencollection.yml`. Name-based,
 * as {@link import('./api-client-types').isApiDocumentName} is: only a file that claims to be one is
 * read and checked for Studio's moniker.
 * @param path The path or file name.
 * @returns Returns true when its last part is `opencollection.yml`.
 */
export function isCollectionRootName(path: string): boolean {
  const name: string = /[^\\/]*$/.exec(path)?.[0] ?? path;
  return name.toLowerCase() === OPENCOLLECTION_ROOT_FILE;
}

/**
 * How reading a collection folder ended.
 */
export type ApiCollectionReadOutcome =
  | {
      /**
       * Gets that the folder was read.
       */
      readonly kind: 'read';

      /**
       * Gets the document.
       */
      readonly document: ApiDocument;

      /**
       * Gets the paths, within the folder, of the YAML files left out: too big, not YAML this reads,
       * or past the most a folder is read for. They are never written over or removed.
       */
      readonly skipped: readonly string[];
    }
  | {
      /**
       * Gets that it wasn't: the folder isn't one of Studio's, a newer build wrote it, or it couldn't
       * be read.
       */
      readonly kind: 'not-studio' | 'newer' | 'failed';

      /**
       * Gets what went wrong, for the log; never shown as it is.
       */
      readonly detail?: string;
    };

/**
 * How saving a collection folder ended.
 */
export type ApiCollectionSaveOutcome =
  | {
      /**
       * Gets that it was saved.
       */
      readonly kind: 'saved';

      /**
       * Gets the absolute path of the folder's `opencollection.yml`.
       */
      readonly path: string;

      /**
       * Gets the paths, within the folder, of the files written: only those whose text changed.
       */
      readonly written: readonly string[];

      /**
       * Gets the paths, within the folder, of the files removed: the files of requests and folders
       * that are gone, which this session read or wrote.
       */
      readonly removed: readonly string[];
    }
  | {
      /**
       * Gets that the save dialog was cancelled.
       */
      readonly kind: 'cancelled';
    }
  | {
      /**
       * Gets that it wasn't saved: the folder chosen holds other files, or a write failed.
       */
      readonly kind: 'occupied' | 'failed';

      /**
       * Gets what went wrong, for the log.
       */
      readonly detail?: string;

      /**
       * Gets the path, within the folder, of the file in the way when one of the user's own stands
       * where a file of the collection's would go, so the user can be told which.
       */
      readonly file?: string;
    };
