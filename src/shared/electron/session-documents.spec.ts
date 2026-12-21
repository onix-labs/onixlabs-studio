import { afterEach, describe, expect, it } from 'vitest';
import {
  forgetSessionDocuments,
  isSessionDocument,
  recordSessionDocument,
} from './session-documents';

describe('session-documents', () => {
  afterEach(() => {
    forgetSessionDocuments();
  });

  it('isSessionDocument_isTrueOnlyForAFileRecorded_howeverItsPathIsWritten', () => {
    recordSessionDocument('/work/shop/../shop/orders.api.json');

    expect(isSessionDocument('/work/shop/orders.api.json')).toBe(true);
    expect(isSessionDocument('/work/other.api.json')).toBe(false);
  });

  it('forgetSessionDocuments_forgetsThemAll', () => {
    recordSessionDocument('/work/orders.api.json');

    forgetSessionDocuments();

    expect(isSessionDocument('/work/orders.api.json')).toBe(false);
  });
});
