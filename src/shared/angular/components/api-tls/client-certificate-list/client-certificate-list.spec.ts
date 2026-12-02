import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClientCertificate } from '@shared/api/api-client-types';
import { ApiCertificates } from '@shared/angular/services/api-certificates/api-certificates';
import { ClientCertificateList } from './client-certificate-list';

/**
 * Exposes the list's protected edits to the test.
 */
interface ListEdits {
  remove(certificate: ApiClientCertificate): void;
  setFormat(certificate: ApiClientCertificate, format: string): void;
  setHost(certificate: ApiClientCertificate, host: string): void;
}

describe('ClientCertificateList', () => {
  const entry: ApiClientCertificate = {
    id: 'c',
    host: 'api.test',
    format: 'pem',
    certPath: '/c.pem',
    keyPath: '/c.key',
  };
  let fixture: ComponentFixture<ClientCertificateList>;
  let emitted: (readonly ApiClientCertificate[])[];
  let forgotten: string[];

  beforeEach(() => {
    globalThis.localStorage?.clear();
    TestBed.configureTestingModule({});
    forgotten = [];
    vi.spyOn(TestBed.inject(ApiCertificates), 'forgetIfUnused').mockImplementation(
      (path: string): Promise<void> => {
        forgotten.push(path);
        return Promise.resolve();
      },
    );
    fixture = TestBed.createComponent(ClientCertificateList);
    fixture.componentRef.setInput('certificates', [entry]);
    emitted = [];
    fixture.componentInstance.certificatesChange.subscribe(
      (certificates: readonly ApiClientCertificate[]): void => {
        emitted.push(certificates);
      },
    );
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  /**
   * Gets the list's edits.
   * @returns Returns them.
   */
  function edits(): ListEdits {
    return fixture.componentInstance as unknown as ListEdits;
  }

  it('remove_dropsTheEntry_andForgetsItsPassphraseIfNothingElseNamesTheKey', () => {
    edits().remove(entry);

    expect(emitted).toEqual([[]]);
    expect(forgotten).toEqual(['/c.key']);
  });

  it('changingTheFileThatNeedsAPassphrase_forgetsTheOldOnesIfUnused', () => {
    edits().setFormat(entry, 'pfx');

    expect(forgotten).toEqual(['/c.key']);
  });

  it('changingTheHost_forgetsNothing', () => {
    edits().setHost(entry, 'other.test');

    expect(emitted[0][0].host).toBe('other.test');
    expect(forgotten).toEqual([]);
  });
});
