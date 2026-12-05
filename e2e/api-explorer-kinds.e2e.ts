import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerOpenDialogWith, modalWindow } from './helpers';

/**
 * The introspection answer of the test server's schema: a query root that greets someone.
 */
const SCHEMA: unknown = {
  data: {
    __schema: {
      queryType: { name: 'Query' },
      mutationType: null,
      subscriptionType: null,
      types: [
        {
          kind: 'OBJECT',
          name: 'Query',
          fields: [
            {
              name: 'greeting',
              args: [{ name: 'name', type: { kind: 'SCALAR', name: 'String' } }],
              type: { kind: 'OBJECT', name: 'Greeting' },
            },
          ],
        },
        {
          kind: 'OBJECT',
          name: 'Greeting',
          fields: [
            {
              name: 'text',
              args: [],
              type: { kind: 'NON_NULL', ofType: { kind: 'SCALAR', name: 'String' } },
            },
          ],
        },
      ],
    },
  },
};

/**
 * Builds a frame as a server sends it: unmasked, and short.
 * @param opcode The opcode.
 * @param payload The payload.
 * @returns Returns the frame.
 */
function serverFrame(opcode: number, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0x80 | opcode, payload.byteLength]), payload]);
}

/**
 * Reads the short, masked frames a client sends, as many as a chunk holds.
 * @param chunk The bytes.
 * @returns Returns each frame's opcode and unmasked payload.
 */
function clientFrames(chunk: Buffer): { readonly opcode: number; readonly payload: Buffer }[] {
  const frames: { readonly opcode: number; readonly payload: Buffer }[] = [];
  let offset: number = 0;
  while (offset + 6 <= chunk.byteLength) {
    const opcode: number = chunk[offset] & 0x0f;
    const length: number = chunk[offset + 1] & 0x7f;
    const mask: Buffer = chunk.subarray(offset + 2, offset + 6);
    const payload: Buffer = Buffer.from(chunk.subarray(offset + 6, offset + 6 + length));
    for (let index: number = 0; index < payload.byteLength; index += 1) {
      payload[index] ^= mask[index % 4];
    }
    frames.push({ opcode, payload });
    offset += 6 + length;
  }
  return frames;
}

/**
 * Builds a request as a collection file holds it.
 * @param id The request's id.
 * @param name Its name.
 * @param url Where it goes.
 * @param extra Its kind and the rest.
 * @returns Returns the request.
 */
function savedRequest(
  id: string,
  name: string,
  url: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    parentId: 'c1',
    name,
    method: 'GET',
    url,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
    ...extra,
  };
}

/**
 * Opens an API document from the welcome screen, through the open dialog's stub.
 * @param app The launched application.
 * @param page The main window.
 * @param file The document.
 */
async function openDocument(app: ElectronApplication, page: Page, file: string): Promise<void> {
  await answerOpenDialogWith(app, file);
  const welcome: Page = await modalWindow(app);
  await welcome.getByText('Open Directory or File').click();
  await expect(page.locator('app-api-explorer-view')).toBeVisible();
}

/**
 * Opens a saved request from the tree and finds its panel.
 * @param page The main window.
 * @param name The request's name.
 * @returns Returns the request's panel.
 */
async function openRequest(page: Page, name: string): Promise<Locator> {
  await page.locator('app-api-explorer-panel [role="treeitem"]', { hasText: name }).first().click();
  const panels: Locator = page.locator('app-api-request-panel');
  let found: number = -1;
  await expect
    .poll(async (): Promise<number> => {
      const count: number = await panels.count();
      for (let index: number = 0; index < count; index += 1) {
        const value: string = await panels
          .nth(index)
          .locator('.request__name input')
          .inputValue()
          .catch((): string => '');
        if (value === name) {
          found = index;
          return index;
        }
      }
      return -1;
    })
    .toBeGreaterThanOrEqual(0);
  return panels.nth(found);
}

/**
 * The API Explorer's GraphQL, event-stream and WebSocket requests (#1673), against a server of the
 * test's own that answers GraphQL, streams events and echoes a WebSocket.
 */
test.describe('the API Explorer request kinds', () => {
  let server: http.Server;
  let base: string;
  const sockets: Duplex[] = [];

  test.beforeAll(async () => {
    server = http.createServer(
      (request: http.IncomingMessage, reply: http.ServerResponse): void => {
        if (request.url === '/graphql' && request.method === 'POST') {
          let body: string = '';
          request.on('data', (chunk: Buffer): void => {
            body += chunk.toString();
          });
          request.on('end', (): void => {
            const operation: { query: string; variables?: { name?: string } } = JSON.parse(
              body,
            ) as {
              query: string;
              variables?: { name?: string };
            };
            reply.setHeader('content-type', 'application/json');
            reply.end(
              JSON.stringify(
                operation.query.includes('__schema')
                  ? SCHEMA
                  : { data: { greeting: { text: `Hello, ${operation.variables?.name ?? '?'}` } } },
              ),
            );
          });
        } else if (request.url === '/events') {
          reply.writeHead(200, { 'content-type': 'text/event-stream' });
          reply.write('event: tick\nid: 1\ndata: first\n\n');
          reply.write('event: tick\nid: 2\ndata: second\n\n');
          // Then stays open, as an event stream does, until the client stops it.
        } else {
          reply.writeHead(404);
          reply.end();
        }
      },
    );
    server.on('upgrade', (request: http.IncomingMessage, socket: Duplex): void => {
      sockets.push(socket);
      const accept: string = createHash('sha1')
        .update(
          `${String(request.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
        )
        .digest('base64');
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      socket.on('data', (chunk: Buffer): void => {
        for (const frame of clientFrames(chunk)) {
          if (frame.opcode === 0x8) {
            socket.end(serverFrame(0x8, frame.payload));
          } else {
            socket.write(
              serverFrame(frame.opcode, Buffer.from(`echo: ${frame.payload.toString()}`)),
            );
          }
        }
      });
      socket.on('error', (): void => undefined);
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test.afterAll(() => {
    for (const socket of sockets) {
      socket.destroy();
    }
    server.closeAllConnections();
    server.close();
  });

  /**
   * Writes the test's collection file.
   * @param scratch The test's folder.
   * @returns Returns the file.
   */
  function writeDocument(scratch: string): string {
    const file: string = path.join(scratch, 'kinds.api.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        kind: 'onixlabs.studio.api',
        version: 2,
        folders: [{ id: 'c1', parentId: null, name: 'Kinds' }],
        requests: [
          savedRequest('g1', 'Greet', `http://${base}/graphql`, {
            kind: 'graphql',
            graphql: {
              query: 'query Greet($name: String) { greeting(name: $name) { text } }',
              variables: '{ "name": "Ann" }',
              operationName: 'Greet',
            },
          }),
          savedRequest('s1', 'Ticks', `http://${base}/events`, { kind: 'sse' }),
          savedRequest('w1', 'Echo', `ws://${base}/chat`, {
            kind: 'websocket',
            messages: [{ id: 'm1', name: 'Hello', format: 'text', text: 'hello' }],
          }),
        ],
        environments: [],
        activeEnvironmentId: null,
      }),
    );
    return file;
  }

  test('aGraphqlRequest_fetchesItsSchemaOnAsking_andSendsItsOperationAsAPost', async ({
    app,
    page,
    scratch,
  }) => {
    await openDocument(app, page, writeDocument(scratch));
    const panel: Locator = await openRequest(page, 'Greet');

    await panel.getByRole('button', { name: 'Fetch Schema' }).click();
    await expect(panel.locator('[data-testid="graphql-schema-status"]')).toContainText(
      'Schema fetched',
    );
    await panel.getByRole('tab', { name: 'Schema' }).click();
    await expect(panel.locator('[data-testid="graphql-schema"]')).toContainText('greeting');
    await expect(panel.locator('[data-testid="graphql-schema"]')).toContainText('Greeting');

    await panel.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(panel.locator('.request__status')).toContainText('200');
    // Raw, so the answer is one line, whatever height the response pane opens at.
    await panel.locator('[data-testid="response-pretty"]').click();
    await expect(panel.locator('.request__payload')).toContainText('Hello, Ann');
  });

  test('anEventStream_showsEachEventAsItArrives_andStops', async ({ app, page, scratch }) => {
    await openDocument(app, page, writeDocument(scratch));
    const panel: Locator = await openRequest(page, 'Ticks');

    await panel.getByRole('button', { name: 'Start', exact: true }).click();
    const events: Locator = panel.locator('[data-testid="stream-events"]');
    await expect(events).toContainText('first');
    await expect(events).toContainText('second');
    await expect(panel.locator('[data-testid="stream-state"]')).toContainText('Streaming');
    await expect(panel.locator('[data-testid="stream-count"]')).toContainText('2 events');

    await panel.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(panel.locator('[data-testid="stream-state"]')).toContainText('Stopped');
    await expect(panel.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
  });

  test('aWebSocket_connects_sendsASavedMessage_hearsTheEcho_andDisconnects', async ({
    app,
    page,
    scratch,
  }) => {
    await openDocument(app, page, writeDocument(scratch));
    const panel: Locator = await openRequest(page, 'Echo');

    await panel.getByRole('button', { name: 'Connect', exact: true }).click();
    const log: Locator = panel.locator('[data-testid="socket-log"]');
    await expect(panel.locator('[data-testid="socket-state"]')).toContainText('Connected');

    await panel.getByRole('tab', { name: 'Messages' }).click();
    await panel
      .locator('[data-testid="socket-saved"] li', { hasText: 'Text' })
      .getByRole('button', { name: 'Send' })
      .click();
    await expect(log).toContainText('Sent');
    await expect(log).toContainText('echo: hello');

    await panel.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(log).toContainText('Closed with code 1000');
    await expect(panel.locator('[data-testid="socket-state"]')).toContainText('Disconnected');
  });
});
