import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import {
  Server,
  ServerCredentials,
  type sendUnaryData,
  type ServerDuplexStream,
  type ServerUnaryCall,
  type ServerWritableStream,
} from '@grpc/grpc-js';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { parse, type Root, type Type } from 'protobufjs';
import * as descriptor from 'protobufjs/ext/descriptor';
import { expect, test } from './fixtures';
import { answerOpenDialogWith, modalWindow } from './helpers';

/**
 * The test service: a greeting, and a countdown streamed one number at a time.
 */
const GREETER_PROTO: string = `
syntax = "proto3";
package demo;
service Greeter {
  rpc SayHello (HelloRequest) returns (HelloReply);
  rpc Countdown (CountRequest) returns (stream HelloReply);
}
message HelloRequest { string name = 1; }
message HelloReply { string message = 1; }
message CountRequest { int32 from = 1; }
`;

/**
 * The reflection service's messages, as far as the test server answers them.
 */
const REFLECTION_PROTO: string = `
syntax = "proto3";
package grpc.reflection.v1;
message ServerReflectionRequest {
  string host = 1;
  oneof message_request { string file_by_filename = 3; string file_containing_symbol = 4; string list_services = 7; }
}
message ServerReflectionResponse {
  oneof message_response {
    FileDescriptorResponse file_descriptor_response = 4;
    ListServiceResponse list_services_response = 6;
  }
}
message FileDescriptorResponse { repeated bytes file_descriptor_proto = 1; }
message ListServiceResponse { repeated ServiceResponse service = 1; }
message ServiceResponse { string name = 1; }
`;

/**
 * The WSDL the SOAP endpoint describes itself with: one document/literal operation over SOAP 1.1.
 * @param address Where the endpoint is.
 * @returns Returns the WSDL.
 */
function wsdl(address: string): string {
  return `<?xml version="1.0"?>
<wsdl:definitions name="Weather" targetNamespace="urn:weather"
    xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:tns="urn:weather">
  <wsdl:types>
    <xs:schema targetNamespace="urn:weather" elementFormDefault="qualified">
      <xs:element name="GetForecast">
        <xs:complexType><xs:sequence><xs:element name="city" type="xs:string"/></xs:sequence></xs:complexType>
      </xs:element>
    </xs:schema>
  </wsdl:types>
  <wsdl:message name="GetForecastIn"><wsdl:part name="parameters" element="tns:GetForecast"/></wsdl:message>
  <wsdl:portType name="WeatherPort"><wsdl:operation name="GetForecast"><wsdl:input message="tns:GetForecastIn"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="WeatherSoap" type="tns:WeatherPort">
    <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetForecast">
      <soap:operation soapAction="urn:weather/GetForecast"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input>
    </wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="WeatherService">
    <wsdl:port name="WeatherSoapPort" binding="tns:WeatherSoap"><soap:address location="${address}"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;
}

/**
 * Reads a field the test server was sent as text.
 * @param value The field's value.
 * @returns Returns it as text, or an empty string when it isn't text or a number.
 */
function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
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
 * The API Explorer's gRPC and SOAP requests (#1673), against a gRPC server and a SOAP endpoint of the
 * test's own.
 */
test.describe('the API Explorer gRPC and SOAP requests', () => {
  let grpcServer: Server;
  let grpcAddress: string;
  let soapServer: http.Server;
  let soapBase: string;
  const soapCalls: { readonly action: string; readonly body: string }[] = [];

  test.beforeAll(async () => {
    const root: Root = parse(GREETER_PROTO, { keepCase: true }).root;
    const encode: (type: Type) => (value: object) => Buffer =
      (type: Type) =>
      (value: object): Buffer =>
        Buffer.from(type.encode(type.fromObject(value as Record<string, unknown>)).finish());
    const decode: (type: Type) => (bytes: Buffer) => Record<string, unknown> =
      (type: Type) =>
      (bytes: Buffer): Record<string, unknown> =>
        type.toObject(type.decode(bytes), { oneofs: true });
    const reply: Type = root.lookupType('demo.HelloReply');
    grpcServer = new Server();
    grpcServer.register(
      '/demo.Greeter/SayHello',
      (
        call: ServerUnaryCall<Record<string, unknown>, object>,
        done: sendUnaryData<object>,
      ): void => {
        done(null, { message: `Hello ${text(call.request['name'])}` });
      },
      encode(reply),
      decode(root.lookupType('demo.HelloRequest')),
      'unary',
    );
    grpcServer.register(
      '/demo.Greeter/Countdown',
      (call: ServerWritableStream<Record<string, unknown>, object>): void => {
        for (let at: number = Number(text(call.request['from'])); at > 0; at -= 1) {
          call.write({ message: `T-${at}` });
        }
        call.end();
      },
      encode(reply),
      decode(root.lookupType('demo.CountRequest')),
      'serverStream',
    );
    const reflection: Root = parse(REFLECTION_PROTO, { keepCase: true }).root;
    const files: readonly Uint8Array[] = (
      root as unknown as { toDescriptor(syntax: string): { readonly file: readonly object[] } }
    )
      .toDescriptor('proto3')
      .file.map((file: object): Uint8Array => descriptor.FileDescriptorProto.encode(file).finish());
    grpcServer.register(
      '/grpc.reflection.v1.ServerReflection/ServerReflectionInfo',
      (call: ServerDuplexStream<Record<string, unknown>, object>): void => {
        call.on('data', (question: Record<string, unknown>): void => {
          call.write(
            question['list_services'] === undefined
              ? { file_descriptor_response: { file_descriptor_proto: files } }
              : { list_services_response: { service: [{ name: 'demo.Greeter' }] } },
          );
        });
        call.on('end', (): void => {
          call.end();
        });
      },
      encode(reflection.lookupType('grpc.reflection.v1.ServerReflectionResponse')),
      decode(reflection.lookupType('grpc.reflection.v1.ServerReflectionRequest')),
      'bidi',
    );
    const port: number = await new Promise<number>(
      (resolve: (port: number) => void, reject: (error: Error) => void): void => {
        grpcServer.bindAsync(
          '127.0.0.1:0',
          ServerCredentials.createInsecure(),
          (error: Error | null, bound: number): void => {
            if (error === null) {
              resolve(bound);
            } else {
              reject(error);
            }
          },
        );
      },
    );
    grpcAddress = `grpc://127.0.0.1:${port}`;

    soapServer = http.createServer(
      (request: http.IncomingMessage, answer: http.ServerResponse): void => {
        if (request.method === 'GET' && request.url === '/weather?wsdl') {
          answer.setHeader('content-type', 'text/xml');
          answer.end(wsdl(`http://${soapBase}/weather`));
          return;
        }
        let body: string = '';
        request.on('data', (chunk: Buffer): void => {
          body += chunk.toString();
        });
        request.on('end', (): void => {
          soapCalls.push({ action: String(request.headers['soapaction']), body });
          answer.setHeader('content-type', 'text/xml; charset=utf-8');
          answer.end(
            '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetForecastResponse xmlns="urn:weather"><forecast>Sunny in Leeds</forecast></GetForecastResponse></soap:Body></soap:Envelope>',
          );
        });
      },
    );
    await new Promise<void>((resolve: () => void): void => {
      soapServer.listen(0, '127.0.0.1', resolve);
    });
    soapBase = `127.0.0.1:${(soapServer.address() as AddressInfo).port}`;
  });

  test.afterAll(async () => {
    soapServer.closeAllConnections();
    soapServer.close();
    await new Promise<void>((resolve: () => void): void => {
      grpcServer.tryShutdown((): void => {
        resolve();
      });
    });
  });

  /**
   * Writes the test's collection file.
   * @param scratch The test's folder.
   * @returns Returns the file.
   */
  function writeDocument(scratch: string): string {
    const file: string = path.join(scratch, 'rpc.api.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        kind: 'onixlabs.studio.api',
        version: 2,
        folders: [{ id: 'c1', parentId: null, name: 'RPC' }],
        requests: [
          savedRequest('g1', 'Hello', grpcAddress, {
            kind: 'grpc',
            grpc: {
              source: 'reflection',
              protoFiles: [],
              service: 'demo.Greeter',
              method: 'SayHello',
              message: '{ "name": "Ann" }',
            },
          }),
          savedRequest('g2', 'Countdown', grpcAddress, {
            kind: 'grpc',
            grpc: {
              source: 'proto',
              protoFiles: [],
              service: 'demo.Greeter',
              method: 'Countdown',
              message: '{ "from": 3 }',
            },
          }),
          savedRequest('s1', 'Forecast', '', {
            kind: 'soap',
            soap: { version: '1.1', action: '' },
            body: { kind: 'xml', text: '', fields: [] },
          }),
        ],
        environments: [],
        activeEnvironmentId: null,
      }),
    );
    return file;
  }

  test('aGrpcRequest_loadsItsServicesByReflection_andMakesAUnaryCall', async ({
    app,
    page,
    scratch,
  }) => {
    await openDocument(app, page, writeDocument(scratch));
    const panel: Locator = await openRequest(page, 'Hello');

    await panel.getByRole('tab', { name: 'Service' }).click();
    await panel.locator('[data-testid="grpc-load"]').click();
    await expect(panel.locator('[data-testid="grpc-method"]')).toContainText('unary');

    await panel.getByRole('button', { name: 'Call', exact: true }).click();
    const log: Locator = panel.locator('[data-testid="grpc-log"]');
    await expect(log).toContainText('Hello Ann');
    await expect(panel.locator('[data-testid="grpc-status"]')).toContainText('OK');
  });

  test('aGrpcRequest_readsAProtoFileChosenInTheDialog_andStreamsTheServersAnswers', async ({
    app,
    page,
    scratch,
  }) => {
    const proto: string = path.join(scratch, 'greeter.proto');
    fs.writeFileSync(proto, GREETER_PROTO);
    await openDocument(app, page, writeDocument(scratch));
    const panel: Locator = await openRequest(page, 'Countdown');

    await panel.getByRole('tab', { name: 'Service' }).click();
    await answerOpenDialogWith(app, proto);
    await panel.getByRole('button', { name: 'Add Files…' }).click();
    await expect(panel.locator('[data-testid="grpc-files"]')).toContainText('greeter.proto');

    await panel.getByRole('button', { name: 'Call', exact: true }).click();
    const log: Locator = panel.locator('[data-testid="grpc-log"]');
    await expect(log).toContainText('T-3');
    await expect(log).toContainText('T-2');
    await expect(log).toContainText('T-1');
    await expect(panel.locator('[data-testid="grpc-status"]')).toContainText('OK');
  });

  test('aSoapRequest_importsAWsdl_usesAnOperation_andSendsItsEnvelope', async ({
    app,
    page,
    scratch,
  }) => {
    await openDocument(app, page, writeDocument(scratch));
    const panel: Locator = await openRequest(page, 'Forecast');

    await panel.getByRole('tab', { name: 'WSDL' }).click();
    await panel
      .locator('[data-testid="wsdl-address"] input')
      .fill(`http://${soapBase}/weather?wsdl`);
    await panel.locator('[data-testid="wsdl-load"]').click();
    const operations: Locator = panel.locator('[data-testid="wsdl-operations"]');
    await expect(operations).toContainText('GetForecast');
    await operations.getByRole('button', { name: 'Use' }).first().click();

    await panel.getByRole('tab', { name: 'Envelope' }).click();
    await expect(panel.locator('[data-testid="soap-action"] input')).toHaveValue(
      'urn:weather/GetForecast',
    );
    await expect(panel.locator('[data-testid="soap-envelope"]')).toContainText('ns1:city');

    await panel.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(panel.locator('.request__status')).toContainText('200');
    // Raw, so the answer is as few lines as it came, whatever height the response pane opens at.
    await panel.locator('[data-testid="response-pretty"]').click();
    await expect(panel.locator('.request__payload')).toContainText('Sunny in Leeds');
    expect(soapCalls.at(-1)?.action).toBe('"urn:weather/GetForecast"');
    expect(soapCalls.at(-1)?.body).toContain('<ns1:GetForecast>');
  });
});
