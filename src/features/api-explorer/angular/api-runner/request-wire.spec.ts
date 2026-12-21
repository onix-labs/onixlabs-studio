import type {
  ApiFolder,
  ApiRequest,
  HttpAuth,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import { foldAuth, wireBody, wireRequest, withQuery, type WireSettings } from './request-wire';
import { aRequest } from './run.testing';

/**
 * The engine's settings for these sends.
 */
const SETTINGS: WireSettings = {
  timeoutSeconds: 30,
  followRedirects: true,
  maxRedirects: 10,
  maxBodyBytes: 1024,
  acceptSelfSigned: 'never',
  allowHttp2: true,
  tls: { clientCertificates: [], caPaths: [] },
  proxy: { mode: 'none', address: '', bypass: '' },
};

/**
 * A collection that sends a header with every request.
 */
const SHOP: ApiFolder = {
  id: 'shop',
  parentId: null,
  name: 'Shop',
  headers: [{ id: 'h', name: 'X-Shop', value: '{{shop}}', enabled: true }],
};

/**
 * Turns a request into what goes, substituting `{{shop}}` and `{{user}}`.
 * @param request The request.
 * @param auth The auth it goes with.
 * @param settings The engine's settings.
 * @returns Returns the resolved request.
 */
function wire(
  request: ApiRequest,
  auth: HttpAuth = { kind: 'none' },
  settings: WireSettings = SETTINGS,
): ResolvedHttpRequest {
  return wireRequest(request, {
    path: [SHOP],
    sub: (text: string): string => text.replace('{{shop}}', 'north').replace('{{user}}', 'ann'),
    auth,
    owner: 'doc#shop',
    boundary: 'abc-def',
    settings,
  });
}

describe('request-wire', () => {
  it('wireRequest_carriesInheritedHeaders_theQuery_andTheSettings', () => {
    const sent: ResolvedHttpRequest = wire(
      aRequest({
        id: 'r',
        url: ' https://api.example.com/orders?page=1 ',
        params: [
          { id: 'p', name: 'user', value: '{{user}}', enabled: true },
          { id: 'q', name: 'off', value: 'x', enabled: false },
        ],
        timeoutSeconds: 5,
      }),
    );

    expect(sent).toMatchObject({
      method: 'GET',
      url: 'https://api.example.com/orders?page=1&user=ann',
      headers: { 'X-Shop': 'north' },
      body: null,
      timeoutMs: 5000,
      followRedirects: true,
      maxRedirects: 10,
      allowHttp2: true,
    });
  });

  it('wireRequest_withSettingsThatVerifyNothing_overridesTheRequest', () => {
    const sent: ResolvedHttpRequest = wire(aRequest({ id: 'r', verifyTls: true }), undefined, {
      ...SETTINGS,
      verifyTls: false,
    });

    expect(sent.verifyTls).toBe(false);
  });

  it('wireRequest_graphql_goesAsAJsonPost', () => {
    const sent: ResolvedHttpRequest = wire(
      aRequest({
        id: 'g',
        kind: 'graphql',
        graphql: { query: '{ me { name } }', variables: '', operationName: '' },
      }),
    );

    expect(sent.method).toBe('POST');
    expect(sent.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(sent.body ?? '')).toEqual({ query: '{ me { name } }' });
  });

  it('wireRequest_soap_goesAsAPostOfItsEnvelope_withItsAction', () => {
    const sent: ResolvedHttpRequest = wire(
      aRequest({
        id: 's',
        kind: 'soap',
        soap: { version: '1.1', action: 'urn:{{shop}}/Get' },
        body: { kind: 'xml', text: '<e>{{user}}</e>', fields: [] },
      }),
    );

    expect(sent.method).toBe('POST');
    expect(sent.body).toBe('<e>ann</e>');
    expect(sent.headers).toMatchObject({
      'Content-Type': 'text/xml; charset=utf-8',
      SOAPAction: '"urn:north/Get"',
    });
  });

  it('wireRequest_withASignedAuth_carriesItsSigning', () => {
    const sent: ResolvedHttpRequest = wire(aRequest({ id: 'r' }), {
      kind: 'digest',
      username: '{{user}}',
      password: 'p',
    });

    expect(sent.signing).toMatchObject({ kind: 'digest', username: 'ann' });
  });

  it('foldAuth_basic_encodesTheUtf8OfTheNameAndPassword', () => {
    const headers: Record<string, string> = {};

    foldAuth({ kind: 'basic', username: 'zoë', password: 'pw' }, { headers, query: [] }, (t) => t);

    expect(headers['Authorization']).toBe(`Basic ${btoa('zoÃ«:pw')}`);
  });

  it('foldAuth_apiKey_goesInTheQueryOrAHeader_andNowhereWithoutAName', () => {
    const headers: Record<string, string> = {};
    const query: [string, string][] = [];
    const sub: (text: string) => string = (text: string): string => text;

    foldAuth({ kind: 'api-key', key: 'k', value: 'v', in: 'query' }, { headers, query }, sub);
    foldAuth({ kind: 'api-key', key: 'X-Key', value: 'v', in: 'header' }, { headers, query }, sub);
    foldAuth({ kind: 'api-key', key: '', value: 'v', in: 'header' }, { headers, query }, sub);
    foldAuth({ kind: 'bearer', token: 't' }, { headers, query }, sub);

    expect(query).toEqual([['k', 'v']]);
    expect(headers).toEqual({ 'X-Key': 'v', Authorization: 'Bearer t' });
  });

  it.each([
    ['json', '{"a":1}', 'application/json', '{"a":1}'],
    ['xml', '<a/>', 'application/xml', '<a/>'],
    ['text', 'hi', 'text/plain', 'hi'],
  ] as const)('wireBody_%s_setsItsContentType', (kind, text, type: string, body: string) => {
    const headers: Record<string, string> = {};

    expect(wireBody({ kind, text, fields: [] }, { headers, boundary: 'b' }, (t) => t)).toBe(body);
    expect(headers['Content-Type']).toBe(type);
  });

  it('wireBody_keepsAContentTypeSetByHand', () => {
    const headers: Record<string, string> = { 'content-type': 'application/vnd.api+json' };

    wireBody({ kind: 'json', text: '{}', fields: [] }, { headers, boundary: 'b' }, (t) => t);

    expect(headers).toEqual({ 'content-type': 'application/vnd.api+json' });
  });

  it('wireBody_urlencoded_encodesTheLiveFields', () => {
    const headers: Record<string, string> = {};
    const body: string | null = wireBody(
      {
        kind: 'urlencoded',
        text: '',
        fields: [
          { id: '1', name: 'a b', value: 'c&d', enabled: true },
          { id: '2', name: 'off', value: 'x', enabled: false },
        ],
      },
      { headers, boundary: 'b' },
      (t) => t,
    );

    expect(body).toBe('a%20b=c%26d');
  });

  it('wireBody_form_writesAMultipartBody', () => {
    const headers: Record<string, string> = {};
    const body: string | null = wireBody(
      { kind: 'form', text: '', fields: [{ id: '1', name: 'a', value: '1', enabled: true }] },
      { headers, boundary: 'ab-cd' },
      (t) => t,
    );

    expect(headers['Content-Type']).toBe(
      'multipart/form-data; boundary=----StudioFormBoundaryabcd',
    );
    expect(body).toBe(
      '------StudioFormBoundaryabcd\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n------StudioFormBoundaryabcd--\r\n',
    );
  });

  it('wireBody_ofAKindFromANewerStudio_sendsNothing', () => {
    expect(
      wireBody(
        { kind: 'bytes' as 'none', text: 'x', fields: [] },
        { headers: {}, boundary: 'b' },
        (t) => t,
      ),
    ).toBeNull();
  });

  it('withQuery_withNoPairs_leavesTheAddressAlone', () => {
    expect(withQuery('https://a', [])).toBe('https://a');
  });
});
