import { inject, Service } from '@angular/core';
import type { JsonModule } from '@shared/app/locale/json-module';
import { Log } from '@shared/angular/services/log/log';

/**
 * The helper, copied beside the renderer as it is, that imports a JSON file as a JSON module.
 */
const IMPORTER: string = 'import-json.js';

/**
 * Describes the importer helper's module: a function that imports a JSON file by its URL.
 */
interface JsonImporterModule {
  /**
   * Imports a JSON file as a JSON module.
   * @param url The file's URL.
   * @returns Returns a promise of the file's module.
   */
  readonly default: (url: string) => Promise<JsonModule>;
}

/**
 * Reads the JSON files the build writes beside the renderer after Angular has bundled it: the
 * third-party licence list (`licences.json`) and the build's date and commit (`build-info.json`).
 *
 * They cannot be bundled, since they are made from what the bundle took (#1612), so they are imported
 * at run time, as JSON modules, from the folder the renderer was loaded from, through a helper the
 * build copies there untouched. Nothing in the renderer fetches local files: the packaged app is
 * loaded from `file:`, which `fetch` does not read, and the policy allows connections only to the app
 * itself. A development server serves neither file, and a read there answers nothing rather than
 * failing.
 */
@Service()
export class BuildAssets {
  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Reads one of the build's JSON files.
   * @param name The file's name, beside the renderer's `index.html`.
   * @returns Returns a promise of the file's parsed content, as yet unchecked, or undefined when the
   * build has no such file.
   */
  public async read(name: string): Promise<unknown> {
    try {
      // The import itself is the helper's: esbuild would drop the `type: 'json'` attribute from one
      // made here (see `public/import-json.js`).
      const importer: JsonImporterModule = (await import(
        new URL(IMPORTER, document.baseURI).href
      )) as JsonImporterModule;
      const module: JsonModule = await importer.default(new URL(name, document.baseURI).href);
      return module.default;
    } catch (error: unknown) {
      this.log.info('BuildAssets', `${name} is not in this build`, error);
      return undefined;
    }
  }
}
