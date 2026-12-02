import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConfirmDestructiveRequest } from '@shared/api/file-channels';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Settings } from '@shared/angular/services/settings/settings';
import { ApiCertificates } from './api-certificates';

describe('ApiCertificates', () => {
  let certificates: ApiCertificates;
  let questions: ConfirmDestructiveRequest[];
  let answer: boolean;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    questions = [];
    answer = true;
    const fileSystem: Partial<FileSystem> = {
      confirmDestructive: (request: ConfirmDestructiveRequest): Promise<boolean> => {
        questions.push(request);
        return Promise.resolve(answer);
      },
    };
    TestBed.configureTestingModule({ providers: [{ provide: FileSystem, useValue: fileSystem }] });
    certificates = TestBed.inject(ApiCertificates);
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  it('approve_addsEachFileOnce', () => {
    certificates.approve(['/a.pem', '/b.key']);
    certificates.approve(['/b.key', '/c.pem']);

    expect(certificates.approved()).toEqual(['/a.pem', '/b.key', '/c.pem']);
  });

  it('allow_asksOnlyAboutFilesNotYetAllowed_namingTheCollection', async () => {
    certificates.approve(['/a.pem']);

    expect(await certificates.allow('Payments', ['/a.pem', '/b.key'])).toBe(true);

    expect(questions).toHaveLength(1);
    expect(questions[0].message).toContain('Payments');
    expect(questions[0].detail).toContain('/b.key');
    expect(questions[0].detail).not.toContain('/a.pem');
    expect(certificates.approved()).toEqual(['/a.pem', '/b.key']);
  });

  it('allow_whenEveryFileIsAllowed_asksNothing', async () => {
    certificates.approve(['/a.pem']);

    expect(await certificates.allow('Payments', ['/a.pem'])).toBe(true);
    expect(questions).toHaveLength(0);
  });

  it('allow_whenRefused_remembersNothing', async () => {
    answer = false;

    expect(await certificates.allow('Payments', ['/b.key'])).toBe(false);
    expect(certificates.approved()).toEqual([]);
  });

  it('approved_ignoresWhatIsNotAnAbsolutePath', () => {
    TestBed.inject(Settings).set('apiExplorer.approvedCertificateFiles', [
      'relative.pem',
      '/ok.pem',
    ]);

    expect(certificates.approved()).toEqual(['/ok.pem']);
  });

  it('outsideElectron_keepsNoPassphrase_andSaysSo', async () => {
    expect(await certificates.setPassphrase('/a.key', 'secret')).toBeNull();
    expect(await certificates.status(['/a.key'])).toEqual({ persistent: false, kept: [] });
  });
});
