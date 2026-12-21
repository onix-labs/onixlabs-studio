import { describe, expect, it } from 'vitest';
import {
  type ApiExample,
  contentTypeForFile,
  fileNameOf,
  isBinaryBody,
  isTextType,
  looksLikeText,
  multipartBoundary,
  multipartName,
  previewOf,
  type ResolvedUpload,
  sanitizeExamples,
  sanitizeFileParts,
  sanitizeUpload,
  uploadPaths,
  uploadScopeOf,
  isUploadScope,
} from './api-client-bytes';

/**
 * Encodes text as UTF-8.
 * @param text The text.
 * @returns Returns the bytes.
 */
function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('telling text from bytes', () => {
  it('isTextType_saysForTheTypesItKnows_andNothingForTheRest', () => {
    expect(isTextType('text/plain; charset=utf-8')).toBe(true);
    expect(isTextType('application/json')).toBe(true);
    expect(isTextType('application/problem+json')).toBe(true);
    expect(isTextType('application/atom+xml')).toBe(true);
    expect(isTextType('image/svg+xml')).toBe(true);
    expect(isTextType('image/png')).toBe(false);
    expect(isTextType('application/pdf')).toBe(false);
    expect(isTextType('application/octet-stream')).toBeUndefined();
    expect(isTextType(undefined)).toBeUndefined();
  });

  it('looksLikeText_takesUtf8WithoutNul', () => {
    expect(looksLikeText(utf8('héllo'))).toBe(true);
    expect(looksLikeText(new Uint8Array([0x68, 0x00, 0x69]))).toBe(false);
    expect(looksLikeText(new Uint8Array([0xff, 0xfe, 0x41]))).toBe(false);
  });

  it('looksLikeText_doesNotHoldACharacterCutAtTheSampleAgainstIt', () => {
    const text: Uint8Array = utf8(`${'a'.repeat(8191)}é and more`);

    expect(looksLikeText(text)).toBe(true);
  });

  it('isBinaryBody_goesByTheTypeWhenItSays_elseByLooking', () => {
    const png: Uint8Array = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00]);

    expect(isBinaryBody('image/png', png)).toBe(true);
    expect(isBinaryBody('text/plain', png)).toBe(false);
    expect(isBinaryBody(undefined, png)).toBe(true);
    expect(isBinaryBody('application/octet-stream', utf8('{"a":1}'))).toBe(false);
    expect(isBinaryBody('image/png', new Uint8Array())).toBe(false);
  });

  it('previewOf_picksTheView', () => {
    expect(previewOf('image/png', true)).toBe('image');
    expect(previewOf('image/svg+xml', false)).toBe('image');
    expect(previewOf('application/pdf', true)).toBe('pdf');
    expect(previewOf('text/html; charset=utf-8', false)).toBe('html');
    expect(previewOf('application/zip', true)).toBe('binary');
    expect(previewOf('application/json', false)).toBe('text');
  });
});

describe('files', () => {
  it('contentTypeForFile_goesByTheExtension', () => {
    expect(contentTypeForFile('/a/photo.PNG')).toBe('image/png');
    expect(contentTypeForFile('C:\\docs\\report.pdf')).toBe('application/pdf');
    expect(contentTypeForFile('/a/unknown.xyz')).toBe('application/octet-stream');
    expect(contentTypeForFile('/a/noextension')).toBe('application/octet-stream');
  });

  it('fileNameOf_takesTheLastSegmentOnEitherSeparator', () => {
    expect(fileNameOf('/a/b/c.txt')).toBe('c.txt');
    expect(fileNameOf('C:\\a\\b.txt')).toBe('b.txt');
    expect(fileNameOf('plain')).toBe('plain');
  });

  it('multipartName_percentEncodesWhatCouldEndTheHeader', () => {
    expect(multipartName('a"b\r\nc')).toBe('a%22b%0D%0Ac');
  });

  it('multipartBoundary_isTheSameForAnyForm', () => {
    expect(multipartBoundary('1234-abcd')).toBe('----StudioFormBoundary1234abcd');
  });
});

/**
 * The document the files are chosen for.
 */
const SCOPE: string = '/work/shop.api.json';

describe('sanitizeUpload', () => {
  it('uploadScopeOf_isTheDocumentsPath_orItsIdWhileUnsaved', () => {
    expect(uploadScopeOf('/w/a.api.json', 'id')).toBe('/w/a.api.json');
    expect(uploadScopeOf(null, 'id')).toBe('untitled:id');
    expect(isUploadScope('C:\\w\\a.API.JSON')).toBe(true);
    expect(isUploadScope('relative.api.json')).toBe(false);
    expect(isUploadScope(3)).toBe(false);
  });

  it('sanitizeUpload_keepsAFileBodyWithAnAbsolutePath', () => {
    expect(sanitizeUpload({ kind: 'file', scope: SCOPE, path: '/a/b.png' })).toEqual({
      kind: 'file',
      scope: SCOPE,
      path: '/a/b.png',
    });
    expect(sanitizeUpload({ kind: 'file', scope: SCOPE, path: 'relative.png' })).toBeUndefined();
    expect(sanitizeUpload({ kind: 'file', scope: SCOPE, path: 7 })).toBeUndefined();
  });

  it('sanitizeUpload_keepsAMultipartFormOfFieldsAndFiles', () => {
    const upload: ResolvedUpload | undefined = sanitizeUpload({
      kind: 'multipart',
      scope: 'untitled:abc',
      boundary: '----StudioFormBoundaryabc',
      parts: [
        { name: 'title', value: 'Hello' },
        { name: 'file', path: 'C:\\files\\a.txt' },
      ],
    });

    expect(upload).toEqual({
      kind: 'multipart',
      scope: 'untitled:abc',
      boundary: '----StudioFormBoundaryabc',
      parts: [
        { name: 'title', value: 'Hello' },
        { name: 'file', path: 'C:\\files\\a.txt' },
      ],
    });
  });

  it('sanitizeUpload_refusesWhatIsNotOne', () => {
    expect(sanitizeUpload(null)).toBeUndefined();
    expect(sanitizeUpload({ kind: 'file', path: '/a/b.png' })).toBeUndefined();
    expect(sanitizeUpload({ kind: 'file', scope: '/a/b.json', path: '/a/b.png' })).toBeUndefined();
    expect(sanitizeUpload({ kind: 'file', scope: 'untitled:', path: '/a/b.png' })).toBeUndefined();
    expect(sanitizeUpload({ kind: 'other' })).toBeUndefined();
    expect(
      sanitizeUpload({ kind: 'multipart', scope: SCOPE, boundary: 'bad boundary\r\n', parts: [] }),
    ).toBeUndefined();
    expect(
      sanitizeUpload({ kind: 'multipart', scope: SCOPE, boundary: 'b', parts: 'x' }),
    ).toBeUndefined();
    expect(
      sanitizeUpload({
        kind: 'multipart',
        scope: SCOPE,
        boundary: 'b',
        parts: [{ name: 'f', path: 'rel' }],
      }),
    ).toBeUndefined();
    expect(
      sanitizeUpload({ kind: 'multipart', scope: SCOPE, boundary: 'b', parts: [null] }),
    ).toBeUndefined();
    expect(
      sanitizeUpload({
        kind: 'multipart',
        boundary: 'b',
        parts: Array.from({ length: 201 }, () => ({ name: 'a', value: '' })),
      }),
    ).toBeUndefined();
  });

  it('uploadPaths_listsEachFileOnce', () => {
    expect(
      uploadPaths({
        kind: 'multipart',
        scope: SCOPE,
        boundary: 'b',
        parts: [
          { name: 'a', path: '/x' },
          { name: 'b', value: 'v' },
          { name: 'c', path: '/x' },
          { name: 'd', path: '/y' },
        ],
      }),
    ).toEqual(['/x', '/y']);
    expect(uploadPaths({ kind: 'file', scope: SCOPE, path: '/z' })).toEqual(['/z']);
  });
});

describe('reading a file', () => {
  it('sanitizeFileParts_keepsTheParts_andDropsTheRest', () => {
    expect(
      sanitizeFileParts([
        { id: '1', name: 'f', path: '/a', enabled: false },
        { id: '2', name: 'g', path: '/b' },
        { id: 3 },
        null,
      ]),
    ).toEqual([
      { id: '1', name: 'f', path: '/a', enabled: false },
      { id: '2', name: 'g', path: '/b', enabled: true },
    ]);
    expect(sanitizeFileParts('nope')).toBeUndefined();
    expect(sanitizeFileParts([])).toBeUndefined();
  });

  it('sanitizeExamples_keepsExamples_withoutTheirCookies', () => {
    const examples: readonly ApiExample[] | undefined = sanitizeExamples([
      {
        id: 'e1',
        name: 'OK',
        savedAt: 5,
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'image/png', 'Set-Cookie': 'sid=1', bad: 3 },
        body: '',
        bodyBase64: 'iVBORw==',
      },
      { id: 'e2', name: 'no status', body: '', headers: {} },
      'nonsense',
    ]);

    expect(examples).toEqual([
      {
        id: 'e1',
        name: 'OK',
        savedAt: 5,
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'image/png' },
        body: '',
        bodyBase64: 'iVBORw==',
      },
    ]);
    expect(sanitizeExamples({})).toBeUndefined();
  });
});
