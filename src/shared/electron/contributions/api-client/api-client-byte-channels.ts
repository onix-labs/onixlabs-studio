import { randomUUID } from 'node:crypto';
import { stat, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  IpcMainInvokeEvent,
  OpenDialogReturnValue,
  SaveDialogReturnValue,
  WebContents,
} from 'electron';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import {
  type ApiHeaderLine,
  type ApiUploadFile,
  fileNameOf,
  isBinaryBody,
  MAX_UPLOAD_BYTES,
  type ResolvedUpload,
  sanitizeUpload,
} from '@shared/api/api-client-bytes';
import type { HttpResponse, ResolvedHttpRequest } from '@shared/api/api-client-types';
import { type ApiCookie, type ApiCookieJar, parseSetCookie } from '@shared/api/api-cookies';
import { showOpenDialog, showSaveDialog } from '../../dialog-parent';
import type { ContributionContext } from '../main-contribution';
import { ApiCookieJars, isJarName } from './api-client-cookie-jars';
import type { TransportCookies } from './api-client-hops';
import type { TransportRequest, TransportResponse } from './api-client-transport';
import {
  type ApiUploadGrants,
  readUploadFile,
  uploadBody,
  type UploadReader,
} from './api-client-uploads';

/**
 * The methods that never carry a body, so an upload is never read for one.
 */
const BODYLESS_METHODS: ReadonlySet<string> = new Set<string>(['GET', 'HEAD']);

/**
 * The longest response body accepted to save or open, in characters: a response read at the engine's
 * largest, as base64.
 */
const MAX_SAVED_CHARACTERS: number = 2 * MAX_UPLOAD_BYTES;

/**
 * The longest file name suggested for a saved response.
 */
const MAX_SUGGESTED_NAME: number = 255;

/**
 * Asks the user for a file to send.
 * @param sender The window that asked, which the dialog is shown over.
 * @returns Returns a promise resolving the chosen file's path, or null when they cancelled.
 */
export type UploadPicker = (sender: WebContents) => Promise<string | null>;

/**
 * Asks the user where to save a response.
 * @param sender The window that asked.
 * @param suggested The file name suggested.
 * @returns Returns a promise resolving the chosen path, or null when they cancelled.
 */
export type SaveTargetPicker = (sender: WebContents, suggested: string) => Promise<string | null>;

/**
 * Defines what the byte channels reach outside themselves, each with a default for the application.
 */
export interface ApiByteServices {
  /**
   * Asks for a file to send; the system's open dialog by default.
   */
  readonly pickUpload?: UploadPicker;

  /**
   * Asks where to save a response; the system's save dialog by default.
   */
  readonly pickSaveTarget?: SaveTargetPicker;

  /**
   * Opens a file in the application the system opens its kind with; Electron's shell by default.
   * Resolves an error message, or an empty string when it opened.
   */
  readonly openPath?: (path: string) => Promise<string>;

  /**
   * Reads a file to send; from disk by default.
   */
  readonly readUpload?: UploadReader;

  /**
   * Gets the folder a PDF is written to before it is opened; the system's temporary folder by default.
   */
  readonly tempFolder?: () => string;
}

/**
 * Asks for a file to send in the system's open dialog, over the window that asked.
 * @param sender The window that asked.
 * @returns Returns a promise resolving the chosen file's path, or null.
 */
async function dialogUploadPicker(sender: WebContents): Promise<string | null> {
  const result: OpenDialogReturnValue = await showOpenDialog(sender, undefined, {
    properties: ['openFile'],
  });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
}

/**
 * Asks where to save a response in the system's save dialog, over the window that asked.
 * @param sender The window that asked.
 * @param suggested The file name suggested.
 * @returns Returns a promise resolving the chosen path, or null.
 */
async function dialogSaveTarget(sender: WebContents, suggested: string): Promise<string | null> {
  const result: SaveDialogReturnValue = await showSaveDialog(sender, undefined, {
    defaultPath: suggested,
  });
  return result.canceled || result.filePath === undefined || result.filePath === ''
    ? null
    : result.filePath;
}

/**
 * Opens a file with the system's application for its kind.
 * @param path The file.
 * @returns Returns a promise resolving an error message, or an empty string.
 */
async function shellOpenPath(path: string): Promise<string> {
  const { shell } = await import('electron');
  return shell.openPath(path);
}

/**
 * Cleans a suggested file name: its last segment only, no characters a file name can't hold, and of a
 * sensible length; `response` when nothing is left.
 * @param value The name the renderer suggested.
 * @returns Returns the name.
 */
export function suggestedFileName(value: unknown): string {
  const name: string = typeof value === 'string' ? fileNameOf(value) : '';
  // eslint-disable-next-line no-control-regex -- Control characters are what is being taken out.
  const cleaned: string = name.replace(/[\u0000-\u001f<>:"|?*]/g, '').trim();
  return cleaned === '' || cleaned === '.' || cleaned === '..'
    ? 'response'
    : cleaned.slice(0, MAX_SUGGESTED_NAME);
}

/**
 * Represents the API Explorer's byte path in the main process (#1672): the files a request sends,
 * which only the user chooses; the cookie jars; and a response's bytes saved to a file or opened as a
 * PDF. Its channels are wired by {@link activate}; a send calls {@link prepare} before it goes and
 * {@link describe} once it is answered.
 */
export class ApiByteChannels {
  /**
   * Holds what the channels reach outside themselves.
   */
  private readonly services: Required<ApiByteServices>;

  /**
   * Initializes a new instance of the {@link ApiByteChannels} class.
   * @param grants The files the user chose to send.
   * @param jars The cookie jars.
   * @param services What the channels reach outside themselves.
   */
  public constructor(
    private readonly grants: ApiUploadGrants,
    private readonly jars: ApiCookieJars,
    services: ApiByteServices = {},
  ) {
    this.services = {
      pickUpload: services.pickUpload ?? dialogUploadPicker,
      pickSaveTarget: services.pickSaveTarget ?? dialogSaveTarget,
      openPath: services.openPath ?? shellOpenPath,
      readUpload: services.readUpload ?? readUploadFile,
      tempFolder: services.tempFolder ?? tmpdir,
    };
  }

  /**
   * Wires the byte path's channels.
   * @param context The surface the contribution reaches the application through.
   */
  public activate(context: ContributionContext): void {
    // The renderer sends nothing: the file is the one the user picks in main's own dialog.
    context.handle(
      ApiClientChannel.PickUploadFile,
      async (event: IpcMainInvokeEvent): Promise<ApiUploadFile | null> => {
        const path: string | null = await this.services.pickUpload(event.sender);
        if (path === null) {
          return null;
        }
        await this.grants.grant(path);
        context.log.info('Chose a file to send', { path });
        return { path, name: fileNameOf(path), size: (await stat(path)).size };
      },
    );

    context.handle(
      ApiClientChannel.SaveResponse,
      async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<boolean> => {
        const [body, base64, name]: unknown[] = args;
        if (typeof body !== 'string' || body.length > MAX_SAVED_CHARACTERS) {
          throw new Error('Not a response body');
        }
        const target: string | null = await this.services.pickSaveTarget(
          event.sender,
          suggestedFileName(name),
        );
        if (target === null) {
          return false;
        }
        await writeFile(target, base64 === true ? Buffer.from(body, 'base64') : body);
        context.log.info('Saved a response', { path: target });
        return true;
      },
    );

    context.handle(
      ApiClientChannel.OpenPdf,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<void> => {
        const body: unknown = args[0];
        if (typeof body !== 'string' || body.length > MAX_SAVED_CHARACTERS) {
          throw new Error('Not a PDF');
        }
        const bytes: Buffer = Buffer.from(body, 'base64');
        // Only a PDF is opened: whatever opens it is the system's PDF viewer, never an application a
        // server picked by sending something else.
        if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
          throw new Error('Not a PDF');
        }
        const folder: string = join(this.services.tempFolder(), 'onixlabs-studio-responses');
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const file: string = join(folder, `${randomUUID()}.pdf`);
        await writeFile(file, bytes, { mode: 0o600 });
        const failed: string = await this.services.openPath(file);
        if (failed !== '') {
          throw new Error(failed);
        }
        context.log.info('Opened a PDF response', { path: file });
      },
    );

    context.handle(
      ApiClientChannel.Cookies,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<readonly ApiCookie[]> => {
        const name: unknown = args[0];
        if (!isJarName(name)) {
          throw new Error('Not a cookie jar');
        }
        return (await this.jars.jar(name)).list(this.jars.now());
      },
    );

    context.handle(
      ApiClientChannel.ClearCookies,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<void> => {
        const name: unknown = args[0];
        if (!isJarName(name)) {
          throw new Error('Not a cookie jar');
        }
        await this.jars.clear(name);
        // The jar, never a cookie.
        context.log.info('Cleared a cookie jar', { jar: name });
      },
    );
  }

  /**
   * Readies what the transport is given for a send's bytes and cookies: the body built from the files
   * the user chose, and the cookie jar of the request's collection.
   * @param request The resolved request, as the renderer sent it.
   * @param going What the transport is given, without them.
   * @returns Returns a promise resolving what the transport is given.
   * @throws {UploadNotChosenError} When the upload names a file the user didn't choose.
   */
  public async prepare(
    request: ResolvedHttpRequest,
    going: TransportRequest,
  ): Promise<TransportRequest> {
    const upload: ResolvedUpload | undefined = sanitizeUpload(request.upload);
    const body: Uint8Array | null =
      upload === undefined || BODYLESS_METHODS.has(going.method.toUpperCase())
        ? null
        : await uploadBody(upload, this.grants, this.services.readUpload);
    const cookies: TransportCookies | undefined = isJarName(request.cookieJar)
      ? this.cookiesOf(await this.jars.jar(request.cookieJar))
      : undefined;
    return {
      ...going,
      ...(body === null ? {} : { body }),
      ...(cookies === undefined ? {} : { cookies }),
    };
  }

  /**
   * Keeps a send's cookie jar across launches once the send is done.
   * @param request The resolved request.
   * @returns Returns a promise resolving once kept.
   */
  public async settle(request: ResolvedHttpRequest): Promise<void> {
    if (isJarName(request.cookieJar)) {
      await this.jars.save(request.cookieJar);
    }
  }

  /**
   * Describes what a response holds besides its status: its body, as text or as bytes, its headers a
   * line each, the cookies it set, and the timeline of the send.
   * @param response What the transport read.
   * @returns Returns those parts of the outcome.
   */
  public describe(
    response: TransportResponse,
  ): Pick<HttpResponse, 'body' | 'bodyBase64' | 'headerLines' | 'cookies' | 'timeline'> {
    const binary: boolean = isBinaryBody(response.headers['content-type'], response.body);
    const lines: readonly ApiHeaderLine[] = response.headerLines ?? [];
    const now: number = this.jars.now();
    const url: URL = new URL(response.finalUrl);
    const cookies: readonly ApiCookie[] = lines
      .filter(([name]: ApiHeaderLine): boolean => name === 'set-cookie')
      .map(([, value]: ApiHeaderLine): ApiCookie | undefined => parseSetCookie(value, url, now))
      .filter((cookie: ApiCookie | undefined): cookie is ApiCookie => cookie !== undefined);
    return {
      body: binary ? '' : new TextDecoder().decode(response.body),
      ...(binary ? { bodyBase64: Buffer.from(response.body).toString('base64') } : {}),
      ...(response.headerLines === undefined ? {} : { headerLines: response.headerLines }),
      ...(cookies.length === 0 ? {} : { cookies }),
      ...(response.timeline === undefined ? {} : { timeline: response.timeline }),
    };
  }

  /**
   * Hands a jar to the transport, which asks it synchronously as each hop goes.
   * @param jar The jar.
   * @returns Returns what the transport asks.
   */
  private cookiesOf(jar: ApiCookieJar): TransportCookies {
    return {
      header: (url: URL): string | undefined => jar.header(url, this.jars.now()),
      store: (url: URL, setCookies: readonly string[]): void => {
        jar.store(url, setCookies, this.jars.now());
      },
    };
  }
}
