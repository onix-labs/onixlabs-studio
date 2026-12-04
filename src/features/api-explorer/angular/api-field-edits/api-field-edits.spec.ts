import { describe, expect, it } from 'vitest';
import type { HttpField } from '@shared/api/api-client-types';
import { editField } from './api-field-edits';

describe('api-field-edits', () => {
  it('editField_marksARowSecret', () => {
    const rows: readonly HttpField[] = [{ id: 'a', name: 'token', value: 'x', enabled: true }];

    expect(editField(rows, { id: 'a', secret: true })).toEqual([
      { id: 'a', name: 'token', value: 'x', enabled: true, secret: true },
    ]);
  });

  it('editField_makingARowPlain_dropsTheFlag', () => {
    const rows: readonly HttpField[] = [
      { id: 'a', name: 'token', value: '', enabled: true, secret: true },
    ];

    expect(editField(rows, { id: 'a', secret: false })).toEqual([
      { id: 'a', name: 'token', value: '', enabled: true },
    ]);
  });

  it('editField_keepsASecretRowWhoseNameIsCleared_sinceItsValueIsInTheKeychain', () => {
    const rows: readonly HttpField[] = [
      { id: 'a', name: 'token', value: '', enabled: true, secret: true },
    ];

    expect(editField(rows, { id: 'a', name: '' })).toHaveLength(1);
  });

  it('editField_dropsAPlainRowBlankedOut', () => {
    const rows: readonly HttpField[] = [{ id: 'a', name: 'x', value: '', enabled: true }];

    expect(editField(rows, { id: 'a', name: '' })).toEqual([]);
  });
});
