import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebContents } from 'electron';
import { describe, expect, it } from 'vitest';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import type { ContributionContext, InvokeHandler } from '../main-contribution';
import { ApiFileDialogs, MAX_WSDL_BYTES, readWsdlFile } from './api-client-file-dialogs';

/**
 * Wires a dialogs instance to a context that keeps its handlers.
 * @param dialogs The dialogs.
 * @returns Returns the handlers, by channel.
 */
function wire(dialogs: ApiFileDialogs): Map<string, InvokeHandler> {
  const handlers: Map<string, InvokeHandler> = new Map<string, InvokeHandler>();
  dialogs.activate({
    handle: (channel: string, handler: InvokeHandler): void => {
      handlers.set(channel, handler);
    },
    on: (): void => undefined,
    log: { info: (): void => undefined, warn: (): void => undefined },
  } as unknown as ContributionContext);
  return handlers;
}

/**
 * Invokes a handler as a window would.
 * @param handlers The handlers.
 * @param channel The channel.
 * @returns Returns what it resolved.
 */
function invoke<T>(handlers: Map<string, InvokeHandler>, channel: string): Promise<T> {
  return Promise.resolve(
    handlers.get(channel)?.({ sender: {} as WebContents } as Parameters<InvokeHandler>[0]),
  ) as Promise<T>;
}

describe('ApiFileDialogs', () => {
  it('pickProtoFiles_returnsOnlyAbsoluteProtoPaths', async () => {
    const handlers: Map<string, InvokeHandler> = wire(
      new ApiFileDialogs((_sender: WebContents, kind: 'proto' | 'wsdl') =>
        Promise.resolve(kind === 'proto' ? ['/a/b.proto', '/a/notes.txt', 'rel.proto'] : []),
      ),
    );
    expect(await invoke<readonly string[]>(handlers, ApiClientChannel.PickProtoFiles)).toEqual([
      '/a/b.proto',
    ]);
  });

  it('openWsdlFile_readsTheChosenFile_orNothingWhenCancelled', async () => {
    const folder: string = mkdtempSync(join(tmpdir(), 'wsdl-'));
    const path: string = join(folder, 'svc.wsdl');
    writeFileSync(path, '<definitions/>');
    const chosen: string[] = [path];
    const handlers: Map<string, InvokeHandler> = wire(
      new ApiFileDialogs(() => Promise.resolve(chosen.splice(0))),
    );
    expect(await invoke(handlers, ApiClientChannel.OpenWsdlFile)).toEqual({
      name: 'svc.wsdl',
      text: '<definitions/>',
    });
    expect(await invoke(handlers, ApiClientChannel.OpenWsdlFile)).toBeNull();
  });

  it('readWsdlFile_refusesAFolderOrAFileTooBig', async () => {
    const folder: string = mkdtempSync(join(tmpdir(), 'wsdl-'));
    const big: string = join(folder, 'big.wsdl');
    writeFileSync(big, Buffer.alloc(MAX_WSDL_BYTES + 1));
    await expect(readWsdlFile(folder)).rejects.toThrow(/not a file/);
    await expect(readWsdlFile(big)).rejects.toThrow(/too big/);
  });
});
