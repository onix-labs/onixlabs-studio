import { describe, expect, it } from 'vitest';
import type { ApiExample } from '@shared/api/api-client-bytes';
import type { HttpResponse } from '@shared/api/api-client-types';
import {
  base64OfText,
  bytesOf,
  exampleOf,
  filterBody,
  filterKind,
  FilterResult,
  headerRows,
  HEX_VIEW_BYTES,
  hexDump,
  hexDumpOf,
  imageDataUrl,
  MAX_EXAMPLE_CHARACTERS,
  prettyBody,
  responseLanguage,
  responseOfExample,
  responsePreview,
  sandboxedDocument,
  suggestedName,
} from './response-body';
import { queryXPath, XPathFilterError } from './xpath-filter';

/**
 * Builds a response.
 * @param body The body.
 * @param type The content type.
 * @param extra The rest.
 * @returns Returns the response.
 */
function response(
  body: string,
  type: string = 'application/json',
  extra: Partial<HttpResponse> = {},
): HttpResponse {
  return {
    kind: 'response',
    id: 'r',
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': type },
    body,
    sizeBytes: body.length,
    finalUrl: 'https://a.test/',
    redirected: false,
    timings: { firstByteMs: 1, totalMs: 2 },
    ...extra,
  };
}

describe('prettyBody and responseLanguage', () => {
  it('prettyBody_indentsJson', () => {
    expect(prettyBody(response('{"a":1}'))).toBe('{\n  "a": 1\n}');
  });

  it('prettyBody_ofBrokenJson_showsItAsItCame', () => {
    expect(prettyBody(response('{"a":'))).toBe('{"a":');
  });

  it('prettyBody_keepsTheDigitsOfALargeInteger', () => {
    expect(prettyBody(response('{"id":12345678901234567890}'))).toBe(
      '{\n  "id": 12345678901234567890\n}',
    );
  });

  it('prettyBody_laysOutASoapAnswer_oneElementToALine (#1673)', () => {
    const answer: HttpResponse = response('<a><b>1</b></a>', 'text/xml; charset=utf-8');

    expect(prettyBody(answer, true)).toBe('<a>\n  <b>1</b>\n</a>');
    expect(prettyBody({ ...answer, body: '<a>' }, true)).toBe('<a>');
    expect(prettyBody(answer)).toBe('<a><b>1</b></a>');
  });

  it('prettyBody_leavesOtherTypesAlone', () => {
    expect(prettyBody(response('{"a":1}', 'text/plain'))).toBe('{"a":1}');
    expect(prettyBody({ ...response('{}'), headers: {} })).toBe('{}');
  });

  it('responseLanguage_followsTheContentType', () => {
    expect(responseLanguage(response('{}'))).toBe('json');
  });
});

describe('previews', () => {
  it('responsePreview_picksByTypeAndBytes', () => {
    expect(responsePreview(response('', 'image/png', { bodyBase64: 'AA==' }))).toBe('image');
    expect(responsePreview(response('', 'application/pdf', { bodyBase64: 'AA==' }))).toBe('pdf');
    expect(responsePreview(response('<p>', 'text/html'))).toBe('html');
    expect(responsePreview(response('', 'application/zip', { bodyBase64: 'AA==' }))).toBe('binary');
    expect(responsePreview(response('{}'))).toBe('text');
  });

  it('imageDataUrl_isADataAddressOfAnImageTypeOnly', () => {
    expect(imageDataUrl(response('', 'image/png; q=1', { bodyBase64: 'iVBO' }))).toBe(
      'data:image/png;base64,iVBO',
    );
    expect(imageDataUrl(response('<svg/>', 'image/svg+xml'))).toBe(
      `data:image/svg+xml;base64,${btoa('<svg/>')}`,
    );
    expect(imageDataUrl(response('<p>', 'text/html'))).toBeNull();
    expect(imageDataUrl(response('', 'image/png"><script>', { bodyBase64: 'AA' }))).toBeNull();
  });

  it('sandboxedDocument_putsItsPolicyFirst_afterAnyDoctype', () => {
    expect(sandboxedDocument('<p>hi</p>')).toMatch(
      /^<meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*"><p>hi<\/p>$/,
    );
    expect(sandboxedDocument('<!DOCTYPE html><p>hi</p>')).toMatch(
      /^<!DOCTYPE html><meta http-equiv="Content-Security-Policy"/,
    );
  });

  it('hexDump_writesOffsetsHexAndPrintableText', () => {
    const dump: string = hexDump(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x41]));

    expect(dump).toBe(`00000000  89 50 4e 47 00 41${' '.repeat(30)}  |.PNG.A|`);
  });

  it('hexDumpOf_decodesOnlyWhatItShows', () => {
    const large: string = 'A'.repeat(4 * 1024 * 1024);

    const dump: string = hexDumpOf(large);

    expect(dump.split('\n')).toHaveLength(HEX_VIEW_BYTES / 16);
  });

  it('hexDump_showsOnlyTheStart', () => {
    const lines: number = hexDump(new Uint8Array(HEX_VIEW_BYTES + 100)).split('\n').length;

    expect(lines).toBe(HEX_VIEW_BYTES / 16);
  });

  it('bytesOf_andBase64OfText_roundTrip', () => {
    expect([...bytesOf('AAEC')]).toEqual([0, 1, 2]);
    expect(new TextDecoder().decode(bytesOf(base64OfText('héllo')))).toBe('héllo');
  });
});

describe('filterBody', () => {
  it('filterKind_offersJsonPathForJson_andXPathForXml', () => {
    expect(filterKind(response('{}'))).toBe('json');
    expect(filterKind(response('<a/>', 'application/xml'))).toBe('xml');
    expect(filterKind(response('x', 'text/plain'))).toBeNull();
    expect(filterKind(response('', 'application/json', { bodyBase64: 'AA==' }))).toBeNull();
  });

  it('filterBody_ofJson_listsTheMatches', () => {
    const result: FilterResult = filterBody(
      response('{"items":[{"n":1},{"n":2}]}'),
      '$.items[*].n',
    );

    expect(result).toEqual({ ok: true, text: '[\n  1,\n  2\n]', language: 'json' });
  });

  it('filterBody_saysWhyItCannotFilter', () => {
    expect(filterBody(response('{"a":'), '$.a')).toMatchObject({ ok: false });
    const unread: FilterResult = filterBody(response('{}'), '$.');
    expect(unread.ok ? '' : unread.message).toContain('Expected a name');
    expect(filterBody(response('<a>', 'application/xml'), '//a')).toMatchObject({ ok: false });
  });

  it('filterBody_ofXml_listsTheNodes', () => {
    const xml: string = '<shop><item><name>Tea</name></item><item><name>Cake</name></item></shop>';

    expect(filterBody(response(xml, 'application/xml'), '//item/name/text()')).toEqual({
      ok: true,
      text: 'Tea\nCake',
      language: 'xml',
    });
  });

  it('filterBody_ofAnXmlBodyTooLargeForXPath_saysSo', () => {
    const large: string = `<a>${'x'.repeat(5 * 1024 * 1024)}</a>`;

    expect(filterBody(response(large, 'application/xml'), '//a')).toMatchObject({ ok: false });
  });

  it('filterBody_ofAnotherType_isTheBody', () => {
    expect(filterBody(response('plain', 'text/plain'), 'x')).toMatchObject({
      ok: true,
      text: 'plain',
    });
  });
});

describe('queryXPath', () => {
  const xml: string =
    '<feed xmlns:a="urn:a"><a:entry id="1"><title>One</title></a:entry><a:entry id="2"><title>Two</title></a:entry></feed>';

  it('queryXPath_writesElementsAsXml', () => {
    expect(queryXPath(xml, '//title')).toBe('<title>One</title>\n<title>Two</title>');
  });

  it('queryXPath_resolvesTheDocumentsPrefixes', () => {
    expect(queryXPath(xml, '//a:entry/@id')).toBe('1\n2');
  });

  it('queryXPath_returnsAValueAsItIs', () => {
    expect(queryXPath(xml, 'count(//title)')).toBe('2');
    expect(queryXPath(xml, 'string(//title)')).toBe('One');
    expect(queryXPath(xml, 'count(//title) = 2')).toBe('true');
  });

  it('queryXPath_ofABadExpressionOrBody_throwsItsError', () => {
    expect(() => queryXPath(xml, '//[')).toThrow(XPathFilterError);
    expect(() => queryXPath('<unclosed', '//a')).toThrow("isn't XML");
  });
});

describe('saving', () => {
  it('suggestedName_isTheRequestsName_withItsTypesExtension', () => {
    expect(suggestedName(response('{}'), 'Get user')).toBe('Get user.json');
    expect(suggestedName(response('', 'image/png'), '')).toBe('response.png');
    expect(suggestedName(response('', 'application/vnd.api+json'), 'a')).toBe('a.json');
    expect(suggestedName(response('', 'application/atom+xml'), 'a')).toBe('a.xml');
    expect(suggestedName(response('', 'application/x-thing'), 'a')).toBe('a.bin');
  });

  it('exampleOf_keepsTheResponse_withoutItsCookies_andRoundTrips', () => {
    const image: HttpResponse = response('', 'image/png', {
      status: 201,
      statusText: 'Created',
      bodyBase64: 'AAEC',
      headers: { 'content-type': 'image/png', 'set-cookie': 'sid=1' },
    });

    const example: ApiExample = exampleOf(image, 'e1', 5);
    const shown: HttpResponse = responseOfExample(example);

    expect(example).toEqual({
      id: 'e1',
      name: '201 Created',
      savedAt: 5,
      status: 201,
      statusText: 'Created',
      headers: { 'content-type': 'image/png' },
      body: '',
      bodyBase64: 'AAEC',
    });
    expect(shown).toMatchObject({ status: 201, bodyBase64: 'AAEC', sizeBytes: 3 });
    expect(responseOfExample(exampleOf(response('{"a":1}'), 'e2', 0)).sizeBytes).toBe(7);
  });

  it('exampleOf_aLargeBody_cutsTheTextAndLeavesBytesOut', () => {
    const text: string = 'x'.repeat(MAX_EXAMPLE_CHARACTERS + 10);

    expect(exampleOf(response(text, 'text/plain'), 'e', 0).body).toHaveLength(
      MAX_EXAMPLE_CHARACTERS,
    );
    expect(
      exampleOf(response('', 'image/png', { bodyBase64: text }), 'e', 0).bodyBase64,
    ).toBeUndefined();
  });

  it('headerRows_preferTheLines', () => {
    expect(headerRows(response('{}'))).toEqual([['content-type', 'application/json']]);
    expect(
      headerRows(
        response('{}', 'application/json', {
          headerLines: [
            ['set-cookie', 'a=1'],
            ['set-cookie', 'b=2'],
          ],
        }),
      ),
    ).toEqual([
      ['set-cookie', 'a=1'],
      ['set-cookie', 'b=2'],
    ]);
  });
});
