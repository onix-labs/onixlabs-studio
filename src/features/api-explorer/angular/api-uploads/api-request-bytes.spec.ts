import { describe, expect, it } from 'vitest';
import type { ResolvedUpload } from '@shared/api/api-client-bytes';
import type { HttpBody, HttpResponse } from '@shared/api/api-client-types';
import { isUploadBody, liveFileParts, uploadOf, withoutSessionParts } from './api-request-bytes';

/**
 * Substitutes `{{name}}` with `Ann`, as a send would.
 * @param text The text.
 * @returns Returns it substituted.
 */
function sub(text: string): string {
  return text.split('{{name}}').join('Ann');
}

describe('uploadOf', () => {
  it('uploadOf_aFileBody_namesTheFile_andItsType', () => {
    const headers: Record<string, string> = {};
    const body: HttpBody = { kind: 'binary', text: '', fields: [], file: '/home/me/cat.png' };

    const upload: ResolvedUpload | undefined = uploadOf(body, { headers, boundary: 'id' }, sub);

    expect(upload).toEqual({ kind: 'file', path: '/home/me/cat.png' });
    expect(headers).toEqual({ 'Content-Type': 'image/png' });
  });

  it('uploadOf_keepsAContentTypeTheUserSet', () => {
    const headers: Record<string, string> = { 'content-type': 'application/x-custom' };

    uploadOf(
      { kind: 'binary', text: '', fields: [], file: '/a.png' },
      { headers, boundary: 'b' },
      sub,
    );

    expect(headers).toEqual({ 'content-type': 'application/x-custom' });
  });

  it('uploadOf_aFileBodyWithNoFile_isNothing', () => {
    expect(
      uploadOf({ kind: 'binary', text: '', fields: [] }, { headers: {}, boundary: 'b' }, sub),
    ).toBeUndefined();
  });

  it('uploadOf_aFormWithFiles_sendsItsFieldsThenItsLiveFiles', () => {
    const headers: Record<string, string> = {};
    const body: HttpBody = {
      kind: 'form',
      text: '',
      fields: [
        { id: '1', name: 'title', value: 'Hi {{name}}', enabled: true },
        { id: '2', name: 'off', value: 'x', enabled: false },
        { id: '3', name: ' ', value: 'blank', enabled: true },
      ],
      files: [
        { id: 'f1', name: 'photo', path: '/a/photo.jpg', enabled: true },
        { id: 'f2', name: 'skipped', path: '/a/b.jpg', enabled: false },
        { id: 'f3', name: 'none', path: '', enabled: true },
      ],
    };

    const upload: ResolvedUpload | undefined = uploadOf(body, { headers, boundary: 'ab-cd' }, sub);

    expect(upload).toEqual({
      kind: 'multipart',
      boundary: '----StudioFormBoundaryabcd',
      parts: [
        { name: 'title', value: 'Hi Ann' },
        { name: 'photo', path: '/a/photo.jpg' },
      ],
    });
    expect(headers['Content-Type']).toBe(
      'multipart/form-data; boundary=----StudioFormBoundaryabcd',
    );
  });

  it('uploadOf_aFormOfTextAlone_isLeftToTheText', () => {
    const body: HttpBody = {
      kind: 'form',
      text: '',
      fields: [{ id: '1', name: 'a', value: 'b', enabled: true }],
    };

    expect(isUploadBody(body)).toBe(false);
    expect(uploadOf(body, { headers: {}, boundary: 'b' }, sub)).toBeUndefined();
    expect(
      uploadOf({ kind: 'json', text: '{}', fields: [] }, { headers: {}, boundary: 'b' }, sub),
    ).toBeUndefined();
  });

  it('liveFileParts_ofABodyWithNone_isEmpty', () => {
    expect(liveFileParts({ kind: 'form', text: '', fields: [] })).toEqual([]);
  });
});

describe('withoutSessionParts', () => {
  it('withoutSessionParts_dropsTheBytesLinesCookiesAndTimeline', () => {
    const response: HttpResponse = {
      kind: 'response',
      id: 'r',
      status: 200,
      statusText: 'OK',
      headers: {},
      body: '',
      bodyBase64: 'AA==',
      headerLines: [['a', 'b']],
      cookies: [],
      timeline: [],
      sizeBytes: 1,
      finalUrl: 'https://a.test/',
      redirected: false,
      timings: { firstByteMs: 0, totalMs: 0 },
    };

    expect(withoutSessionParts(response)).toEqual({
      kind: 'response',
      id: 'r',
      status: 200,
      statusText: 'OK',
      headers: {},
      body: '',
      sizeBytes: 1,
      finalUrl: 'https://a.test/',
      redirected: false,
      timings: { firstByteMs: 0, totalMs: 0 },
    });
  });
});
