import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { AiClient } from '@shared/api/ai-channels';
import type {
  AiWorkspacePermissionConsent,
  AiWorkspacePermissions,
  WorkspacePermissionSettings,
} from '@shared/api/ai-types';
import { Ai } from '@shared/angular/services/ai/ai';
import { RepositoryTrust } from '@shared/angular/services/repository-trust/repository-trust';
import { StudioConfig } from '@shared/angular/services/studio/studio-config';
import { WorkspacePermissions } from './workspace-permissions';

const ROOT: string = '/work/studio';

describe('WorkspacePermissions', () => {
  let described: AiWorkspacePermissions;
  let calls: string[];
  let loaded: WritableSignal<string | null>;

  /**
   * Builds the service over a fake main process and a fake `.studio` store, recording the order things
   * happen in.
   * @returns Returns the service.
   */
  function service(): WorkspacePermissions {
    described = { workspaceRoot: ROOT, trusted: true, settings: {}, accepted: [], applying: [] };
    calls = [];
    loaded = signal<string | null>(ROOT);
    const client: Partial<AiClient> = {
      getWorkspacePermissions: (): Promise<AiWorkspacePermissions> => Promise.resolve(described),
      setWorkspacePermissionConsent: (
        request: AiWorkspacePermissionConsent,
      ): Promise<AiWorkspacePermissions> => {
        calls.push(`consent +${request.accept.join(',')} -${request.forget.join(',')}`);
        described = { ...described, accepted: request.accept, applying: request.accept };
        return Promise.resolve(described);
      },
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: Ai, useValue: { client } },
        { provide: RepositoryTrust, useValue: { changed: signal(null) } },
        {
          provide: StudioConfig,
          useValue: {
            loadedRoot: loaded,
            workspacePermissions: signal<WorkspacePermissionSettings | undefined>(undefined),
            saveWorkspacePermissions: (settings: WorkspacePermissionSettings): Promise<void> => {
              calls.push(`write ${JSON.stringify(settings)}`);
              described = { ...described, settings };
              return Promise.resolve();
            },
          },
        },
      ],
    });
    return TestBed.inject(WorkspacePermissions);
  }

  it('layer_beforeTheWorkspaceIsRead_isUndefined', () => {
    const permissions: WorkspacePermissions = service();

    expect(permissions.layer(ROOT)).toBeUndefined();
    expect(permissions.layer(null)).toBeUndefined();
  });

  it('refresh_keepsWhatTheMainProcessApplies', async () => {
    const permissions: WorkspacePermissions = service();
    described = { ...described, settings: { levels: { shell: 'allow' } }, applying: ['x'] };

    await permissions.refresh(ROOT);

    expect(permissions.layer(ROOT)).toEqual({
      settings: { levels: { shell: 'allow' } },
      applying: ['x'],
    });
  });

  it('change_writesTheFileFirst_thenAcceptsWhatTheUserSet', async () => {
    // Accepting before the write would be refused: the main process accepts only what the file holds.
    const permissions: WorkspacePermissions = service();

    const made: boolean = await permissions.change(ROOT, {
      settings: { levels: { shell: 'allow' } },
      accept: ['level:shell:allow'],
      forget: ['level:shell:ask'],
    });

    expect(made).toBe(true);
    expect(calls).toEqual([
      'write {"levels":{"shell":"allow"}}',
      'consent +level:shell:allow -level:shell:ask',
    ]);
    expect(permissions.of(ROOT)?.applying).toEqual(['level:shell:allow']);
  });

  it('change_forAWorkspaceWhoseFileIsNotLoaded_isRefused', async () => {
    const permissions: WorkspacePermissions = service();
    loaded.set('/work/other');

    const made: boolean = await permissions.change(ROOT, {
      settings: { levels: { shell: 'allow' } },
      accept: ['level:shell:allow'],
      forget: [],
    });

    expect([made, calls]).toEqual([false, []]);
  });
});
