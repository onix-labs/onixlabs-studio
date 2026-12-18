import { describe, expect, it } from 'vitest';
import {
  AGENT_PERMISSIONS,
  AgentPermission,
  AgentPermissionId,
  AgentPosture,
  mergePermissionLevels,
  PermissionLevel,
  PermissionLevels,
  RunPermissions,
  runPermissions,
} from './agent-permissions';
import {
  hostEntry,
  isAbsoluteAnywhere,
  isSettingsOnly,
  isWider,
  levelEntry,
  narrowRunPermissions,
  parseWorkspacePermissions,
  resolveWorkspaceLevels,
  WorkspaceLevel,
  WorkspacePermissionLayer,
  WorkspacePermissionSettings,
  wideningEntries,
  workspaceLevels,
} from './workspace-permissions';

/**
 * Every permission at its default: File Edits Allowed, the rest Ask.
 */
const DEFAULTS: PermissionLevels = mergePermissionLevels({});

/**
 * Every posture.
 */
const POSTURES: readonly AgentPosture[] = ['prompt', 'custom', 'auto-all'];

/**
 * Every level, most permissive first.
 */
const LEVELS: readonly PermissionLevel[] = ['allow', 'ask', 'deny'];

/**
 * Builds a workspace layer.
 * @param settings The workspace's settings.
 * @param applying The widening values accepted here.
 * @returns Returns the layer.
 */
function layer(
  settings: WorkspacePermissionSettings,
  applying: readonly string[] = [],
): WorkspacePermissionLayer {
  return { settings, applying };
}

/**
 * Finds one permission's resolution.
 * @param resolved Every permission's resolution.
 * @param id The permission.
 * @returns Returns its resolution.
 */
function find(resolved: readonly WorkspaceLevel[], id: AgentPermissionId): WorkspaceLevel {
  return resolved.find((level: WorkspaceLevel): boolean => level.id === id)!;
}

describe('parseWorkspacePermissions', () => {
  it('parse_keepsOnlyKnownPermissionsAtKnownLevels', () => {
    const parsed: WorkspacePermissionSettings | undefined = parseWorkspacePermissions({
      levels: { shell: 'allow', fileEdits: 'deny', everything: 'allow', webFetch: 'yes' },
    });

    expect(parsed?.levels).toEqual({ shell: 'allow', fileEdits: 'deny' });
  });

  it('parse_dropsHostsTheSandboxWouldRefuse_andAlwaysDeniedOnes', () => {
    const parsed: WorkspacePermissionSettings | undefined = parseWorkspacePermissions({
      allowedHosts: ['github.com', '*', '*.com', '169.254.169.254', 'HTTPS://API.Example.com/x'],
      deniedHosts: ['evil.example.com', 42],
    });

    expect(parsed?.allowedHosts).toEqual(['github.com', 'api.example.com']);
    expect(parsed?.deniedHosts).toEqual(['evil.example.com']);
  });

  it('parse_keepsOnlyAbsoluteAllowedWritePaths_andAnyDeniedOne', () => {
    const parsed: WorkspacePermissionSettings | undefined = parseWorkspacePermissions({
      allowedWritePaths: ['/opt/shared', 'relative/dir', 'C:\\tools', '', 'bad\nline'],
      deniedWritePaths: ['.env', 'src/generated', '/etc', 'bad\u0000'],
    });

    expect(parsed?.allowedWritePaths).toEqual(['/opt/shared', 'C:\\tools']);
    expect(parsed?.deniedWritePaths).toEqual(['.env', 'src/generated', '/etc']);
  });

  it('parse_boundsEachList', () => {
    const hosts: string[] = Array.from(
      { length: 500 },
      (_: unknown, index: number): string => `h${index}.example.com`,
    );

    expect(parseWorkspacePermissions({ allowedHosts: hosts })?.allowedHosts).toHaveLength(200);
  });

  it.each([null, 'shell', [], 7, {}, { levels: { shell: 'always' } }])(
    'parse_whenNothingUsable_%j_isUndefined',
    (raw: unknown) => {
      expect(parseWorkspacePermissions(raw)).toBeUndefined();
    },
  );
});

describe('wideningEntries', () => {
  it('entries_nameEveryLevelThatIsNotDenied_andEveryAllowedHostAndPath', () => {
    expect(
      wideningEntries({
        levels: { shell: 'allow', webFetch: 'ask', fileEdits: 'deny' },
        allowedHosts: ['example.com'],
        deniedHosts: ['evil.example.com'],
        allowedWritePaths: ['/opt/shared'],
        deniedWritePaths: ['.env'],
      }),
    ).toEqual([
      levelEntry('shell', 'allow'),
      levelEntry('webFetch', 'ask'),
      hostEntry('example.com'),
    ]);
  });
});

describe('resolveWorkspaceLevels', () => {
  it('resolve_withNoWorkspaceLevel_inheritsTheGlobalOne', () => {
    const resolved: WorkspaceLevel = find(resolveWorkspaceLevels(DEFAULTS, undefined), 'shell');

    expect(resolved).toEqual({
      id: 'shell',
      global: 'ask',
      workspace: undefined,
      effective: 'ask',
      source: 'global',
      waiting: false,
      ignored: false,
    });
  });

  it.each([
    ['ask', 'deny'],
    ['allow', 'ask'],
    ['allow', 'deny'],
    ['ask', 'ask'],
  ] as const)(
    'resolve_whenTheWorkspaceIsAsStrictOrStricter_%s_to_%s_itWinsWithoutBeingAccepted',
    (global: PermissionLevel, workspace: PermissionLevel) => {
      const resolved: WorkspaceLevel = find(
        resolveWorkspaceLevels(
          mergePermissionLevels({ shell: global }),
          layer({ levels: { shell: workspace } }),
        ),
        'shell',
      );

      expect([resolved.effective, resolved.source, resolved.waiting]).toEqual([
        workspace,
        'workspace',
        false,
      ]);
    },
  );

  it.each([
    ['ask', 'allow'],
    ['deny', 'allow'],
    ['deny', 'ask'],
  ] as const)(
    'resolve_whenACommittedFileTriesToWiden_%s_to_%s_itIsIgnoredUntilAccepted',
    (global: PermissionLevel, workspace: PermissionLevel) => {
      const resolved: WorkspaceLevel = find(
        resolveWorkspaceLevels(
          mergePermissionLevels({ shell: global }),
          layer({ levels: { shell: workspace } }),
        ),
        'shell',
      );

      expect([resolved.effective, resolved.source, resolved.waiting]).toEqual([
        global,
        'global',
        true,
      ]);
    },
  );

  it('resolve_onceTheWideningLevelIsAccepted_theWorkspaceWins', () => {
    const resolved: WorkspaceLevel = find(
      resolveWorkspaceLevels(
        DEFAULTS,
        layer({ levels: { shell: 'allow' } }, [levelEntry('shell', 'allow')]),
      ),
      'shell',
    );

    expect([resolved.effective, resolved.source, resolved.waiting]).toEqual([
      'allow',
      'workspace',
      false,
    ]);
  });

  it('resolve_anAcceptanceOfOneLevel_doesNotCoverAnother', () => {
    // Accepting Ask for the shell must not let the file later say Allowed and have it apply.
    const resolved: WorkspaceLevel = find(
      resolveWorkspaceLevels(
        mergePermissionLevels({ shell: 'deny' }),
        layer({ levels: { shell: 'allow' } }, [levelEntry('shell', 'ask')]),
      ),
      'shell',
    );

    expect(resolved.effective).toBe('deny');
  });

  it('resolve_anAcceptanceForOnePermission_doesNotCoverAnother', () => {
    const levels: PermissionLevels = workspaceLevels(
      DEFAULTS,
      layer({ levels: { shell: 'allow', unsandboxed: 'allow' } }, [levelEntry('shell', 'allow')]),
    );

    expect([levels.shell, levels.unsandboxed]).toEqual(['allow', 'ask']);
  });

  it('resolve_aJunkLevelInTheFile_isIgnored', () => {
    const levels: PermissionLevels = workspaceLevels(
      DEFAULTS,
      layer({ levels: { shell: 'always' } as never }, ['level:shell:always']),
    );

    expect(levels.shell).toBe('ask');
  });
});

describe('permissions only Settings may widen (fourth review of #1803)', () => {
  const settingsOnly: readonly AgentPermissionId[] = [
    'unsandboxed',
    'localNetwork',
    'dockerSocket',
    'certificateChecks',
  ];

  it('settingsOnly_areThoseWhoseAllowedReachesOutsideTheSandbox', () => {
    expect(
      AGENT_PERMISSIONS.filter((permission: AgentPermission): boolean =>
        isSettingsOnly(permission.id),
      ).map((permission: AgentPermission): AgentPermissionId => permission.id),
    ).toEqual(settingsOnly);
  });

  it.each(settingsOnly)(
    'attack_aCommittedAllowedFor_%s_neverApplies_acceptedOrNot',
    (id: AgentPermissionId) => {
      const resolved: WorkspaceLevel = find(
        resolveWorkspaceLevels(
          DEFAULTS,
          layer({ levels: { [id]: 'allow' } }, [levelEntry(id, 'allow')]),
        ),
        id,
      );

      expect([resolved.effective, resolved.ignored, resolved.waiting]).toEqual([
        'ask',
        true,
        false,
      ]);
      expect(wideningEntries({ levels: { [id]: 'allow' } })).toEqual([]);
    },
  );

  it('settingsOnly_aCommittedAskOverADeniedDefault_isIgnoredToo', () => {
    const resolved: WorkspaceLevel = find(
      resolveWorkspaceLevels(
        mergePermissionLevels({ unsandboxed: 'deny' }),
        layer({ levels: { unsandboxed: 'ask' } }, [levelEntry('unsandboxed', 'ask')]),
      ),
      'unsandboxed',
    );

    expect([resolved.effective, resolved.ignored]).toEqual(['deny', true]);
  });

  it.each(settingsOnly)('settingsOnly_%s_canStillBeNarrowedByTheFile', (id: AgentPermissionId) => {
    const resolved: WorkspaceLevel = find(
      resolveWorkspaceLevels(
        mergePermissionLevels({ [id]: 'allow' }),
        layer({ levels: { [id]: 'deny' } }),
      ),
      id,
    );

    expect([resolved.effective, resolved.source, resolved.ignored]).toEqual([
      'deny',
      'workspace',
      false,
    ]);
  });

  it('settingsOnly_anAllowedInTheFile_neverReachesARunsPolicies', () => {
    const levels: PermissionLevels = workspaceLevels(
      DEFAULTS,
      layer({ levels: { unsandboxed: 'allow', dockerSocket: 'allow' } }, [
        levelEntry('unsandboxed', 'allow'),
        levelEntry('dockerSocket', 'allow'),
      ]),
    );

    const run: RunPermissions = runPermissions('custom', levels);

    expect(run.toolPolicies['Run outside the sandbox']).toBeUndefined();
    expect(run.toolPolicies['Docker socket']).toBeUndefined();
  });
});

describe('narrowRunPermissions', () => {
  it('narrow_aDeniedLevel_deniesItsToolsAndStudiosOwn', () => {
    const narrowed: RunPermissions = narrowRunPermissions(runPermissions('auto-all', DEFAULTS), {
      shell: 'deny',
    });

    expect(narrowed.toolPolicies['Bash']).toBe('deny');
    expect(narrowed.toolPolicies['open_terminal']).toBe('deny');
    expect(narrowed.permissionPosture).toBe('auto-all');
  });

  it('narrow_anAskLevel_takesBackAnAllowedPolicy', () => {
    const narrowed: RunPermissions = narrowRunPermissions(
      runPermissions('custom', mergePermissionLevels({ shell: 'allow' })),
      { shell: 'ask' },
    );

    expect(narrowed.toolPolicies['Bash']).toBeUndefined();
  });

  it('narrow_fileEditsAsk_takesBackAutoEdits', () => {
    const narrowed: RunPermissions = narrowRunPermissions(runPermissions('custom', DEFAULTS), {
      fileEdits: 'ask',
    });

    expect(narrowed.permissionPosture).toBe('prompt');
  });

  it('narrow_neverWidens_whateverTheFileSays', () => {
    const run: RunPermissions = runPermissions('prompt', mergePermissionLevels({ shell: 'deny' }));

    const narrowed: RunPermissions = narrowRunPermissions(run, {
      shell: 'allow',
      unsandboxed: 'allow',
      fileEdits: 'allow',
    });

    expect(narrowed).toEqual(run);
  });

  it('narrow_ignoresJunk', () => {
    const run: RunPermissions = runPermissions('custom', DEFAULTS);

    expect(narrowRunPermissions(run, 'deny everything')).toEqual(run);
    expect(narrowRunPermissions(run, { shell: 'never' })).toEqual(run);
  });

  it('narrow_matchesTheMergedLevels_forEveryPermissionPostureAndNarrowingLevel', () => {
    // The main process narrows what the window sent by the file; the window merges the file's levels
    // before sending. For any level that only narrows, the two must carry exactly the same run, so a
    // window that has not read the file yet sends nothing the file forbids.
    for (const posture of POSTURES) {
      for (const permission of AGENT_PERMISSIONS) {
        for (const global of LEVELS) {
          for (const workspace of LEVELS.filter(
            (level: PermissionLevel): boolean => !isWider(level, global),
          )) {
            const globals: PermissionLevels = mergePermissionLevels({ [permission.id]: global });
            const stored: Record<string, PermissionLevel> = { [permission.id]: workspace };

            const narrowed: RunPermissions = narrowRunPermissions(
              runPermissions(posture, globals),
              stored,
            );
            const merged: RunPermissions = runPermissions(
              posture,
              workspaceLevels(globals, layer({ levels: stored })),
            );

            expect(narrowed, `${posture} ${permission.id} ${global}→${workspace}`).toEqual(merged);
          }
        }
      }
    }
  });

  it('narrow_matchesTheMergedLevels_whenSeveralPermissionsNarrowAtOnce', () => {
    const globals: PermissionLevels = mergePermissionLevels({
      shell: 'allow',
      unsandboxed: 'allow',
      localNetwork: 'allow',
      webSearch: 'allow',
    });
    const stored: Record<string, PermissionLevel> = {
      fileEdits: 'ask',
      shell: 'deny',
      localNetwork: 'ask',
      webSearch: 'ask',
    };

    for (const posture of POSTURES) {
      expect(narrowRunPermissions(runPermissions(posture, globals), stored)).toEqual(
        runPermissions(posture, workspaceLevels(globals, layer({ levels: stored }))),
      );
    }
  });

  it('narrow_coversEveryPermission', () => {
    // A permission added to the catalogue is narrowed as every other is: Denied reaches its tools.
    for (const permission of AGENT_PERMISSIONS) {
      const narrowed: RunPermissions = narrowRunPermissions(runPermissions('auto-all', DEFAULTS), {
        [permission.id]: 'deny',
      });

      expect(
        permission.tools.every((tool: string): boolean => narrowed.toolPolicies[tool] === 'deny'),
        permission.id,
      ).toBe(true);
    }
  });
});

describe('isAbsoluteAnywhere', () => {
  it.each([
    ['/opt', true],
    ['C:\\x', true],
    ['c:/x', true],
    ['\\\\server\\share', true],
    ['relative', false],
    ['./x', false],
    ['C:x', false],
  ] as const)('isAbsoluteAnywhere_%s_is_%s', (path: string, absolute: boolean) => {
    expect(isAbsoluteAnywhere(path)).toBe(absolute);
  });
});

describe('AGENT_PERMISSIONS', () => {
  it('everyPermission_hasALevelEntry', () => {
    // An acceptance is keyed by the permission's id, so two permissions can never share one.
    const entries: string[] = AGENT_PERMISSIONS.map((permission: AgentPermission): string =>
      levelEntry(permission.id, 'allow'),
    );

    expect(new Set(entries).size).toBe(AGENT_PERMISSIONS.length);
  });
});
