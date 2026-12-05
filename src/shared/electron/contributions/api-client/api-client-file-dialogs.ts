import { constants, type Stats } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';
import type { IpcMainInvokeEvent, OpenDialogReturnValue, WebContents } from 'electron';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import { isProtoPath } from '@shared/api/api-grpc-types';
import { showOpenDialog } from '../../dialog-parent';
import type { ContributionContext } from '../main-contribution';

/**
 * The largest WSDL file read, in bytes: real ones are rarely over a megabyte, and the renderer reads
 * no more than this either.
 */
export const MAX_WSDL_BYTES: number = 8 * 1024 * 1024;

/**
 * Asks the user for files in a dialog over a window.
 * @param sender The window that asked.
 * @param kind What is asked for: `.proto` files, or one WSDL file.
 * @returns Returns a promise resolving the chosen files' absolute paths; empty when cancelled.
 */
export type FilePicker = (
  sender: WebContents,
  kind: 'proto' | 'wsdl',
) => Promise<readonly string[]>;

/**
 * Asks for `.proto` files or a WSDL file in the system's open dialog.
 * @param sender The window that asked.
 * @param kind What is asked for.
 * @returns Returns a promise resolving the chosen paths.
 */
async function dialogPicker(
  sender: WebContents,
  kind: 'proto' | 'wsdl',
): Promise<readonly string[]> {
  const result: OpenDialogReturnValue = await showOpenDialog(
    sender,
    undefined,
    kind === 'proto'
      ? {
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: 'Protocol Buffers', extensions: ['proto'] }],
        }
      : {
          properties: ['openFile'],
          filters: [
            { name: 'WSDL', extensions: ['wsdl', 'xml'] },
            { name: 'All Files', extensions: ['*'] },
          ],
        },
  );
  return result.canceled ? [] : result.filePaths;
}

/**
 * Reads a WSDL file the user chose: a regular file no bigger than {@link MAX_WSDL_BYTES}, checked and
 * read through one handle, without waiting on a FIFO.
 * @param path The absolute path.
 * @returns Returns a promise resolving the text.
 */
export async function readWsdlFile(path: string): Promise<string> {
  const handle: FileHandle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info: Stats = await handle.stat();
    if (!info.isFile()) {
      throw new Error(`${basename(path)} is not a file`);
    }
    if (info.size > MAX_WSDL_BYTES) {
      throw new Error(`${basename(path)} is too big to read as a WSDL`);
    }
    return (await handle.readFile()).toString('utf8');
  } finally {
    await handle.close();
  }
}

/**
 * The open dialogs of the gRPC and SOAP request kinds (#1673): `.proto` files for a gRPC request, and
 * a WSDL file for a SOAP one. The file is chosen in main's own dialog, so the renderer can't name a
 * path for main to read: a `.proto` file's path goes back for the request to keep, and a WSDL file's
 * text goes back for the renderer to read.
 */
export class ApiFileDialogs {
  /**
   * Initializes a new instance of the {@link ApiFileDialogs} class.
   * @param pick Asks the user for files; the system's open dialog by default.
   * @param readWsdl Reads a WSDL file; from disk by default.
   */
  public constructor(
    private readonly pick: FilePicker = dialogPicker,
    private readonly readWsdl: (path: string) => Promise<string> = readWsdlFile,
  ) {}

  /**
   * Wires the dialogs' channels.
   * @param context The surface the contribution reaches the application through.
   */
  public activate(context: ContributionContext): void {
    context.handle(
      ApiClientChannel.PickProtoFiles,
      async (event: IpcMainInvokeEvent): Promise<readonly string[]> => {
        const paths: readonly string[] = (await this.pick(event.sender, 'proto')).filter(
          isProtoPath,
        );
        context.log.info('Chose .proto files', { count: paths.length });
        return paths;
      },
    );
    context.handle(
      ApiClientChannel.OpenWsdlFile,
      async (
        event: IpcMainInvokeEvent,
      ): Promise<{ readonly name: string; readonly text: string } | null> => {
        const [path] = await this.pick(event.sender, 'wsdl');
        if (path === undefined) {
          return null;
        }
        const text: string = await this.readWsdl(path);
        context.log.info('Read a WSDL file', { path, bytes: text.length });
        return { name: basename(path), text };
      },
    );
  }
}
