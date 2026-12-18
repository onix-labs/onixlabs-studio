import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Ai } from '@shared/angular/services/ai/ai';
import { Agent } from '@shared/angular/services/agent/agent';
import { AgentExclusions } from '@shared/angular/services/agent-exclusions/agent-exclusions';
import { AgentHost, AgentHosts } from '@shared/angular/services/agent-hosts/agent-hosts';
import { AgentRequests } from '@shared/angular/services/agent-requests/agent-requests';
import { Settings } from '@shared/angular/services/settings/settings';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import {
  WorkspacePermissionChange,
  WorkspacePermissions,
} from '@shared/angular/services/workspace-permissions/workspace-permissions';
import type {
  AiPermissionGrant,
  AiWorkspaceExclusions,
  AiWorkspacePermissions,
  WorkspacePermissionSettings,
} from '@shared/api/ai-types';
import { PermissionsPanel } from './permissions-panel';

const ROOT: string = '/work/studio';

describe('PermissionsPanel (#1167)', () => {
  let fixture: ComponentFixture<PermissionsPanel>;
  let settings: Settings;
  let applied: WritableSignal<ReadonlyMap<string, AiWorkspacePermissions>>;
  let exclusions: WritableSignal<ReadonlyMap<string, AiWorkspaceExclusions>>;
  let changes: { root: string; change: WorkspacePermissionChange }[];
  let decisions: { root: string; accept: readonly string[] }[];
  let grants: AiPermissionGrant[];
  let revoked: string[];

  /**
   * Sets what the workspace's file holds and which widening values apply here.
   * @param settingsInFile The file's permissions.
   * @param applying The values accepted here.
   * @param trusted Whether the folder is trusted.
   * @param refused The values no workspace may allow.
   */
  function workspaceFile(
    settingsInFile: WorkspacePermissionSettings,
    applying: readonly string[] = [],
    trusted: boolean = true,
    refused: readonly string[] = [],
  ): void {
    applied.set(
      new Map<string, AiWorkspacePermissions>([
        [
          ROOT,
          {
            workspaceRoot: ROOT,
            trusted,
            settings: settingsInFile,
            accepted: applying,
            applying: trusted ? applying : [],
            refused,
          },
        ],
      ]),
    );
    fixture.detectChanges();
  }

  /**
   * Gets the panel's element.
   * @returns Returns it.
   */
  function element(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  /**
   * Finds a table row by the text of its first cell.
   * @param text The text.
   * @returns Returns the row.
   */
  function row(text: string): HTMLTableRowElement {
    const found: HTMLTableRowElement | undefined = Array.from(
      element().querySelectorAll<HTMLTableRowElement>('tr.table-row'),
    ).find(
      (candidate: HTMLTableRowElement): boolean =>
        candidate.querySelector('td')?.textContent?.trim() === text,
    );
    if (found === undefined) {
      throw new Error(`No row for "${text}"`);
    }
    return found;
  }

  /**
   * Reads a row's cells.
   * @param text The text of the row's first cell.
   * @returns Returns each cell's text.
   */
  function cells(text: string): readonly string[] {
    return Array.from(row(text).querySelectorAll('td')).map(
      (cell: HTMLTableCellElement): string => cell.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    );
  }

  /**
   * Clicks a button in a row by its text.
   * @param text The text of the row's first cell.
   * @param label The button's text.
   */
  function click(text: string, label: string): void {
    Array.from(row(text).querySelectorAll<HTMLButtonElement>('button'))
      .find((button: HTMLButtonElement): boolean => button.textContent?.trim() === label)
      ?.click();
    fixture.detectChanges();
  }

  /**
   * Types into a text field by its accessible name.
   * @param name The field's aria-label.
   * @param value What to type.
   */
  function type(name: string, value: string): void {
    const input: HTMLInputElement | null = element().querySelector<HTMLInputElement>(
      `input[aria-label="${name}"]`,
    );
    if (input === null) {
      throw new Error(`No field "${name}"`);
    }
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  /**
   * Finds the write paths' add field and its buttons.
   * @returns Returns the row holding them.
   */
  function pathEntry(): HTMLElement {
    const field: Element | null = element().querySelector(
      'input[aria-label="Write path for this workspace"]',
    );
    const entry: HTMLElement | null | undefined =
      field?.closest<HTMLElement>('.permissions__entry');
    if (entry === null || entry === undefined) {
      throw new Error('No write path field');
    }
    return entry;
  }

  /**
   * Lets the panel's promises settle.
   * @returns Returns a promise that settles once they have.
   */
  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach((): void => {
    localStorage.clear();
    applied = signal<ReadonlyMap<string, AiWorkspacePermissions>>(new Map());
    exclusions = signal<ReadonlyMap<string, AiWorkspaceExclusions>>(new Map());
    changes = [];
    decisions = [];
    grants = [];
    revoked = [];
    const agent: Partial<Agent> = {
      runWorkspaceRoot: (): string => ROOT,
      isRunning: signal<boolean>(true),
      unsandboxedRuns: signal<number>(2),
    };
    TestBed.configureTestingModule({
      imports: [PermissionsPanel],
      providers: [
        { provide: Workspace, useValue: { root: signal({ path: ROOT }) } },
        {
          provide: WorkspacePermissions,
          useValue: {
            all: applied,
            of: (root: string): AiWorkspacePermissions | undefined => applied().get(root),
            refresh: (): Promise<void> => Promise.resolve(),
            change: (
              root: string,
              edit: (current: WorkspacePermissionSettings) => WorkspacePermissionChange,
            ): Promise<boolean> => {
              changes.push({ root, change: edit(applied().get(root)?.settings ?? {}) });
              return Promise.resolve(true);
            },
            decide: (root: string, accept: readonly string[]): Promise<boolean> => {
              decisions.push({ root, accept });
              return Promise.resolve(true);
            },
          },
        },
        {
          provide: AgentExclusions,
          useValue: {
            all: exclusions,
            of: (root: string): AiWorkspaceExclusions | undefined => exclusions().get(root),
            refresh: (): Promise<void> => Promise.resolve(),
          },
        },
        {
          provide: AgentHosts,
          useValue: { hosts: signal<readonly AgentHost[]>([{ agent } as AgentHost]) },
        },
        { provide: AgentRequests, useValue: { entries: signal([]) } },
        {
          provide: Ai,
          useValue: {
            client: {
              listPermissionGrants: (): Promise<readonly AiPermissionGrant[]> =>
                Promise.resolve(grants),
              revokePermissionGrant: (request: { key: string }): Promise<boolean> => {
                revoked.push(request.key);
                return Promise.resolve(true);
              },
            },
          },
        },
      ],
    });
    settings = TestBed.inject(Settings);
    settings.setAiPermissionPosture('custom');
    fixture = TestBed.createComponent(PermissionsPanel);
    fixture.componentRef.setInput('panel', { id: 'permissions' });
    fixture.detectChanges();
  });

  it('live_saysThePosture_andTheAgentsWorkingHere', () => {
    expect(
      element().querySelector('.permissions__live')?.textContent?.replace(/\s+/g, ' '),
    ).toContain(
      'Posture: Custom1 agent here · 1 working · 0 waiting for you · 2 runs outside the sandbox',
    );
  });

  it('levels_showBashAlwaysAllowedHere_fromThisWorkspace', () => {
    // #1167's Done-when: Bash is always-allowed for this workspace, and the panel says so.
    workspaceFile({ levels: { shell: 'allow' } }, ['level:shell:allow']);

    expect(cells('Shell Commands').slice(2)).toEqual(['Ask', 'Without asking · this workspace']);
  });

  it('levels_aCommittedLevelThatWidens_isIgnoredUntilUsedHere', () => {
    workspaceFile({ levels: { shell: 'allow' } });

    expect(cells('Shell Commands')[3]).toBe('Asks first · SettingsUse Here');
    expect(element().querySelector('.permissions__notice')?.textContent).toContain('1 thing');

    click('Shell Commands', 'Use Here');

    expect(decisions).toEqual([{ root: ROOT, accept: ['level:shell:allow'] }]);
  });

  it('levels_runOutsideTheSandbox_offersNoAllowed_onlySettingsCanTurnItOn', () => {
    // Fourth review of #1803: what then runs is decided by files the repository controls.
    const options: readonly string[] = Array.from(
      row('Run Outside the Sandbox').querySelectorAll<HTMLButtonElement>('button[role="radio"]'),
    ).map((button: HTMLButtonElement): string => button.textContent?.trim() ?? '');

    expect(options).toEqual(['Default', 'Ask', 'Denied']);
  });

  it('levels_aCommittedAllowedForDockerSocket_isIgnored_andCanBeRemoved', () => {
    workspaceFile({ levels: { dockerSocket: 'allow' } }, ['level:dockerSocket:allow']);

    expect(cells('Docker Socket')[3]).toBe('Ignored: set it in SettingsRemove');

    click('Docker Socket', 'Remove');

    expect(changes[0].change).toEqual({
      settings: { levels: {} },
      accept: [],
      forget: ['level:dockerSocket:allow'],
    });
  });

  it('exclusions_theRepositorysListIsNotOneClickAway_itNeedsSettings', () => {
    exclusions.set(
      new Map<string, AiWorkspaceExclusions>([
        [
          ROOT,
          { workspaceRoot: ROOT, private: [], shared: ['npm run e2e:*'], sharedReviewed: false },
        ],
      ]),
    );
    fixture.detectChanges();

    expect(cells('npm run e2e:*')).toEqual([
      'npm run e2e:*',
      'Not used yet: allow it in Settings',
      'This workspace (shared)',
      'Remove',
    ]);
  });

  it('levels_aCommittedLevelThatNarrows_appliesAtOnce', () => {
    workspaceFile({ levels: { fileEdits: 'deny' } });

    expect(cells('File Edits')[3]).toBe('Refused · this workspace');
  });

  it('levels_pickingALevel_writesTheFile_andAcceptsIt', () => {
    click('Shell Commands', 'Allowed');

    expect(changes).toEqual([
      {
        root: ROOT,
        change: {
          settings: { levels: { shell: 'allow' } },
          accept: ['level:shell:allow'],
          forget: [],
        },
      },
    ]);
  });

  it('levels_pickingDefault_removesTheLevel_andStopsAcceptingIt', () => {
    workspaceFile({ levels: { shell: 'allow' } }, ['level:shell:allow']);

    click('Shell Commands', 'Default');

    expect(changes[0].change).toEqual({
      settings: { levels: {} },
      accept: [],
      forget: ['level:shell:allow'],
    });
  });

  it('untrusted_saysNothingWidens', () => {
    workspaceFile({ levels: { shell: 'allow' } }, ['level:shell:allow'], false);

    expect(element().querySelector('.permissions__notice')?.textContent).toContain('isn’t trusted');
    expect(cells('Shell Commands')[3]).toContain('Asks first');
  });

  it('exclusions_sayWhyNpxNgTestRunsUnsandboxed', () => {
    // #1167's Done-when: why `npx ng test` runs unsandboxed (excluded here).
    exclusions.set(
      new Map<string, AiWorkspaceExclusions>([
        [ROOT, { workspaceRoot: ROOT, private: ['npx ng:*'], shared: [], sharedReviewed: false }],
      ]),
    );

    type('Command to check', 'npx ng test');

    expect(
      element().querySelector('.permissions__why')?.textContent?.replace(/\s+/g, ' '),
    ).toContain('Runs outside the sandbox here: excluded by npx ng:* (This workspace, just you).');
    expect(cells('npx ng:*')).toEqual([
      'npx ng:*',
      'Runs unsandboxed',
      'This workspace, just you',
      'Remove',
    ]);
  });

  it('network_showsGithubComAllowedByDefault_andDenyHereWritesTheFile', () => {
    // #1167's Done-when: github.com is allowed (global default), changeable in place.
    settings.set('ai.developmentHosts', ['github.com']);
    fixture.detectChanges();

    expect(cells('github.com').slice(1, 3)).toEqual(['Allowed', 'Development hosts']);

    click('github.com', 'Deny Here');

    expect(changes[0].change).toEqual({
      settings: { allowedHosts: [], deniedHosts: ['github.com'] },
      accept: [],
      forget: ['host:github.com'],
    });
  });

  it('network_addingAHost_allowsItHere_andAcceptsIt', async () => {
    type('Host for this workspace', 'https://api.example.com/v1');

    Array.from(element().querySelectorAll<HTMLButtonElement>('button'))
      .find((button: HTMLButtonElement): boolean => button.textContent?.trim() === 'Allow Here')
      ?.click();
    await settle();

    expect(changes[0].change).toEqual({
      settings: { allowedHosts: ['api.example.com'], deniedHosts: [] },
      accept: ['host:api.example.com'],
      forget: [],
    });
  });

  it('writePaths_offersOnlyDeny_aWorkspaceAllowsNoWritePaths', () => {
    // Third review of #1803: extra write paths are set in Settings only.
    const labels: readonly string[] = Array.from(
      pathEntry().querySelectorAll<HTMLButtonElement>('button'),
    ).map((button: HTMLButtonElement): string => button.textContent?.trim() ?? '');

    expect(labels).toEqual(['Deny Here']);
  });

  it('writePaths_anAllowedPathTheFileHolds_isShownIgnored_andCanBeRemoved', () => {
    workspaceFile({ allowedWritePaths: ['/work/studio/cache'] });

    expect(cells('/work/studio/cache').slice(1)).toEqual([
      'Ignored: set extra write paths in Settings',
      'This workspace (shared)',
      'Remove',
    ]);

    click('/work/studio/cache', 'Remove');

    expect(changes[0].change).toEqual({
      settings: { allowedWritePaths: [], deniedWritePaths: undefined },
      accept: [],
      forget: [],
    });
  });

  it('network_aWideHostInTheFile_isShownAsTooWide_withNoUseHere', () => {
    // Review of #1803: a host pattern covering strangers' hosts is never one click away.
    workspaceFile({ allowedHosts: ['*.ngrok-free.app'] }, [], true, ['host:*.ngrok-free.app']);

    expect(cells('*.ngrok-free.app').slice(1)).toEqual([
      'Set it in Settings',
      'This workspace (shared)',
      'Remove',
    ]);
  });

  it('network_allowingAWideHostHere_isRefusedWithAReason', async () => {
    workspaceFile({});
    type('Host for this workspace', '*.amazonaws.com');

    Array.from(element().querySelectorAll<HTMLButtonElement>('button'))
      .find((button: HTMLButtonElement): boolean => button.textContent?.trim() === 'Allow Here')
      ?.click();
    await settle();

    expect(changes).toEqual([]);
    expect(element().querySelector('.permissions__error')?.textContent).toContain('Settings');
  });

  it('writePaths_aDeniedPathIsNormalisedBeforeItIsWritten', async () => {
    workspaceFile({});
    type('Write path for this workspace', 'src/cache/../generated/');
    pathEntry().querySelector<HTMLButtonElement>('button')?.click();
    await settle();

    expect(changes[0].change.settings.deniedWritePaths).toEqual(['src/generated']);
  });

  it('edits_areMadeToWhatTheFileHoldsNow', () => {
    workspaceFile({ deniedHosts: ['evil.example.com'] });

    click('Shell Commands', 'Denied');

    expect(changes[0].change.settings).toEqual({
      deniedHosts: ['evil.example.com'],
      levels: { shell: 'deny' },
    });
  });

  it('remembered_listsThisWorkspacesGrants_andRevokes', async () => {
    grants = [
      {
        key: 'Bash\u0000npm test',
        tool: 'Bash',
        command: 'npm test',
        workspaceRoot: ROOT,
        grantedAt: null,
      },
      {
        key: 'Bash\u0000ls',
        tool: 'Bash',
        command: 'ls',
        workspaceRoot: '/elsewhere',
        grantedAt: null,
      },
    ];
    const reloaded: ComponentFixture<PermissionsPanel> = TestBed.createComponent(PermissionsPanel);
    reloaded.componentRef.setInput('panel', { id: 'permissions' });
    fixture = reloaded;
    await settle();

    click('Bash: npm test', 'Revoke');
    await settle();

    expect(revoked).toEqual(['Bash\u0000npm test']);
    expect(() => row('Bash: ls')).toThrow();
  });

  it('noFolder_saysToOpenOne', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [PermissionsPanel],
      providers: [{ provide: Workspace, useValue: { root: signal(null) } }],
    });
    const empty: ComponentFixture<PermissionsPanel> = TestBed.createComponent(PermissionsPanel);
    empty.componentRef.setInput('panel', { id: 'permissions' });
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);

    empty.detectChanges();

    expect((empty.nativeElement as HTMLElement).textContent).toContain('Open a folder');
  });
});
