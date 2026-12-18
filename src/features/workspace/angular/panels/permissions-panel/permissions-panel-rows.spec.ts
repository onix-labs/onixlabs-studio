import { describe, expect, it } from 'vitest';
import type { AiPermissionGrant, AiWorkspaceExclusions } from '@shared/api/ai-types';
import { hostEntry, writePathEntry } from '@shared/api/ai-types';
import {
  CommandExplanation,
  exclusionRows,
  explainCommand,
  hostRows,
  HostSources,
  ListRow,
  pathRows,
  workspaceGrants,
} from './permissions-panel-rows';

const ROOT: string = '/work/studio';

/**
 * Builds a workspace's excluded-command lists.
 * @param lists The lists to set.
 * @returns Returns the lists.
 */
function exclusions(lists: Partial<AiWorkspaceExclusions>): AiWorkspaceExclusions {
  return { workspaceRoot: ROOT, private: [], shared: [], sharedReviewed: false, ...lists };
}

/**
 * Builds the sources of the host list.
 * @param sources The sources to set.
 * @returns Returns the sources.
 */
function hosts(sources: Partial<HostSources>): HostSources {
  return {
    development: [],
    allowed: [],
    denied: [],
    settings: {},
    applying: [],
    refused: [],
    grants: [],
    ...sources,
  };
}

/**
 * Builds a remembered grant for this workspace.
 * @param tool The tool.
 * @param command The command or host, or null.
 * @returns Returns the grant.
 */
function grant(tool: string, command: string | null): AiPermissionGrant {
  return {
    key: command === null ? tool : `${tool}\u0000${command}`,
    tool,
    command,
    workspaceRoot: ROOT,
    grantedAt: null,
  };
}

/**
 * Picks what a test compares of each row.
 * @param rows The rows.
 * @returns Returns each row's value, status, source and actions.
 */
function summary(rows: readonly ListRow[]): readonly string[] {
  return rows.map(
    (row: ListRow): string => `${row.value} ${row.status} ${row.source} [${row.actions.join(',')}]`,
  );
}

describe('exclusionRows', () => {
  it('rows_listTheGlobal_thenThisUsers_thenTheRepositorysWaitingUntilAllowed', () => {
    expect(
      summary(
        exclusionRows(['make build'], exclusions({ private: ['npx ng:*'], shared: ['dotnet:*'] })),
      ),
    ).toEqual([
      'make build allowed settings []',
      'npx ng:* allowed private [remove]',
      'dotnet:* waiting workspace [allow-shared,remove]',
    ]);
  });

  it('rows_aReviewedSharedList_applies', () => {
    expect(
      summary(exclusionRows([], exclusions({ shared: ['dotnet:*'], sharedReviewed: true }))),
    ).toEqual(['dotnet:* allowed workspace [remove]']);
  });
});

describe('explainCommand', () => {
  it('explain_saysWhyNpxNgTestRunsUnsandboxed_excludedHere', () => {
    // #1167's Done-when: the panel shows why `npx ng test` runs unsandboxed.
    const why: CommandExplanation = explainCommand(
      'npx ng test',
      exclusionRows(['make build'], exclusions({ private: ['npx ng:*'] })),
    );

    expect([why.unsandboxed, why.row?.value, why.row?.source]).toEqual([
      true,
      'npx ng:*',
      'private',
    ]);
  });

  it('explain_aMatchOnlyInAListNotAllowedYet_runsInside_andSaysWhich', () => {
    const why: CommandExplanation = explainCommand(
      'dotnet build',
      exclusionRows([], exclusions({ shared: ['dotnet:*'] })),
    );

    expect([why.unsandboxed, why.row?.value]).toEqual([false, 'dotnet:*']);
  });

  it('explain_noMatch_runsInside', () => {
    expect(explainCommand('ls', exclusionRows(['make build'], undefined))).toEqual({
      unsandboxed: false,
    });
  });
});

describe('hostRows', () => {
  it('rows_githubComAllowedByTheDevelopmentHosts_canBeDeniedHere', () => {
    // #1167's Done-when: github.com is allowed (global default), and that can be changed in place.
    expect(summary(hostRows(hosts({ development: ['github.com'] })))).toEqual([
      'github.com allowed development [deny-here]',
    ]);
  });

  it('rows_aGlobalHostDeniedHere_showsDenied_andCanBeAllowedAgain', () => {
    expect(
      summary(
        hostRows(hosts({ development: ['github.com'], settings: { deniedHosts: ['github.com'] } })),
      ),
    ).toEqual(['github.com denied development [allow-again]']);
  });

  it('rows_aHostTheFileAllows_waitsUntilUsedHere', () => {
    const rows: readonly ListRow[] = hostRows(
      hosts({
        settings: { allowedHosts: ['a.example.com', 'b.example.com'] },
        applying: [hostEntry('b.example.com')],
      }),
    );

    expect(summary(rows)).toEqual([
      'a.example.com waiting workspace [use-here,remove]',
      'b.example.com allowed workspace [remove]',
    ]);
  });

  it('rows_listTheWorkspacesDenials_theHostsRememberedHere_andSettingsDenials', () => {
    const rows: readonly ListRow[] = hostRows(
      hosts({
        denied: ['169.254.169.254'],
        settings: { deniedHosts: ['evil.example.com'] },
        grants: [grant('Network', 'api.example.com'), grant('Bash', 'ls')],
      }),
    );

    expect(summary(rows)).toEqual([
      'evil.example.com denied workspace [remove]',
      'api.example.com allowed remembered [revoke]',
      '169.254.169.254 denied settings []',
    ]);
    expect(rows[1].grant?.command).toBe('api.example.com');
  });
});

describe('pathRows', () => {
  it('rows_listSettings_thenTheWorkspace_withWideningWaiting', () => {
    expect(
      summary(
        pathRows({
          allowed: ['/opt/global'],
          denied: ['.git'],
          settings: { allowedWritePaths: ['/work/studio/shared'], deniedWritePaths: ['.env'] },
          applying: [],
          refused: [],
        }),
      ),
    ).toEqual([
      '/opt/global allowed settings []',
      '/work/studio/shared waiting workspace [use-here,remove]',
      '.git denied settings []',
      '.env denied workspace [remove]',
    ]);
  });

  it('rows_anAcceptedPath_applies', () => {
    expect(
      summary(
        pathRows({
          allowed: [],
          denied: [],
          settings: { allowedWritePaths: ['/work/studio/shared'] },
          applying: [writePathEntry('/work/studio/shared')],
          refused: [],
        }),
      ),
    ).toEqual(['/work/studio/shared allowed workspace [remove]']);
  });
});

describe('refused values (review of #1803)', () => {
  it('rows_aValueNoWorkspaceMayAllow_isRefused_andCanOnlyBeRemoved', () => {
    expect(
      summary(
        pathRows({
          allowed: [],
          denied: [],
          settings: { allowedWritePaths: ['/Users/me'] },
          applying: [writePathEntry('/Users/me')],
          refused: [writePathEntry('/Users/me')],
        }),
      ),
    ).toEqual(['/Users/me refused workspace [remove]']);
    expect(
      summary(
        hostRows(
          hosts({ settings: { allowedHosts: ['*.co.uk'] }, refused: [hostEntry('*.co.uk')] }),
        ),
      ),
    ).toEqual(['*.co.uk refused workspace [remove]']);
  });
});

describe('workspaceGrants', () => {
  it('grants_areThisWorkspacesOnly_andNotHosts', () => {
    const elsewhere: AiPermissionGrant = { ...grant('Bash', 'ls'), workspaceRoot: '/work/other' };

    expect(
      workspaceGrants(
        [grant('Bash', 'npm test'), grant('Network', 'a.example.com'), elsewhere],
        ROOT,
      ).map((kept: AiPermissionGrant): string => kept.key),
    ).toEqual(['Bash\u0000npm test']);
  });
});
