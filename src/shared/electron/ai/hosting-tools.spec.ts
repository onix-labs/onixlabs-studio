import type { ToolSet } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import type {
  HostedIssue,
  HostedRepositoryRef,
  HostingCapability,
  HostingResponse,
} from '@shared/api/hosting-protocol';
import type { AgentHosting, AgentRunContext } from './agent-provider';
import {
  createHostingTools,
  hostingPromptAppendix,
  offeredHostingTools,
  runHostingTool,
} from './hosting-tools';

const REPOSITORY: HostedRepositoryRef = { host: 'github.com', owner: 'onix-labs', name: 'studio' };

/**
 * Builds a run's hosting over a request that answers the same way every time.
 * @param capabilities What the repository allows.
 * @param answer The answer every request gets.
 * @returns Returns the hosting and the request spy.
 */
function hostingOf(
  capabilities: readonly HostingCapability[],
  answer: HostingResponse = { id: 1, ok: true, result: [] },
): { hosting: AgentHosting; request: ReturnType<typeof vi.fn> } {
  const request: ReturnType<typeof vi.fn> = vi.fn(() => Promise.resolve(answer));
  return {
    hosting: {
      pluginId: 'onixlabs.github',
      provider: 'GitHub',
      repository: REPOSITORY,
      capabilities,
      commandLineTools: ['gh'],
      request: request as unknown as AgentHosting['request'],
    },
    request,
  };
}

/**
 * Builds the slice of a run context the hosting tools read.
 * @param hosting The run's hosting, or null for none.
 * @param mode The run's mode.
 * @returns Returns the context.
 */
function contextOf(
  hosting: AgentHosting | null,
  mode: AgentRunContext['mode'] = 'agent',
): AgentRunContext {
  return { hosting, mode } as unknown as AgentRunContext;
}

const EVERYTHING: readonly HostingCapability[] = [
  'pullRequests',
  'createPullRequest',
  'issues',
  'createIssue',
  'commentOnIssue',
  'setIssueState',
  'editIssue',
  'subIssues',
  'editSubIssues',
  'editPullRequest',
  'issueTypes',
  'ciRuns',
  'ciRerun',
  'ciCancel',
];

/**
 * The slice of a tool's input schema these specs call.
 */
interface Schema {
  safeParse: (value: unknown) => { success: boolean; data?: unknown };
}

describe('offeredHostingTools', () => {
  it('offersOnlyWhatTheRepositoryAllows', () => {
    const offered: readonly string[] = offeredHostingTools(
      contextOf(hostingOf(['pullRequests', 'ciRuns']).hosting),
    ).map((spec) => spec.op);

    expect(offered).toEqual(['listPullRequests', 'listCiRuns']);
  });

  it('withholdsEveryWrite_inChatMode', () => {
    const offered: readonly string[] = offeredHostingTools(
      contextOf(hostingOf(EVERYTHING).hosting, 'chat'),
    ).map((spec) => spec.op);

    expect(offered).toEqual([
      'listPullRequests',
      'listIssues',
      'listIssueComments',
      'listSubIssues',
      'listCiRuns',
      'listLabels',
      'listIssueTypes',
    ]);
  });

  it('offersTheEdits_onlyWhereTheRepositoryAllowsThem', () => {
    // #1156: a repository that lets the user read issues but not triage them gets no edit tools.
    const reader: readonly string[] = offeredHostingTools(
      contextOf(hostingOf(['issues', 'subIssues', 'pullRequests']).hosting),
    ).map((spec) => spec.op);
    const maintainer: readonly string[] = offeredHostingTools(
      contextOf(hostingOf(EVERYTHING).hosting),
    ).map((spec) => spec.op);

    expect(reader).toContain('listLabels');
    expect(reader).not.toContain('updateIssue');
    expect(reader).not.toContain('addSubIssue');
    expect(reader).not.toContain('updatePullRequest');
    expect(maintainer).toEqual(
      expect.arrayContaining(['updateIssue', 'addSubIssue', 'removeSubIssue', 'updatePullRequest']),
    );
  });

  it('offersNothing_withoutAHostedRepository', () => {
    expect(offeredHostingTools(contextOf(null))).toEqual([]);
  });
});

describe('createHostingTools', () => {
  it('namesEachToolAfterItsOperation_asThePolicyAndThePromptKnowIt', async () => {
    const tools: ToolSet = await createHostingTools(contextOf(hostingOf(EVERYTHING).hosting));

    expect(Object.keys(tools)).toEqual([
      'hosting_list_pull_requests',
      'hosting_list_issues',
      'hosting_list_issue_comments',
      'hosting_list_sub_issues',
      'hosting_list_ci_runs',
      'hosting_list_labels',
      'hosting_list_issue_types',
      'hosting_create_issue',
      'hosting_comment_on_issue',
      'hosting_set_issue_state',
      'hosting_update_issue',
      'hosting_add_sub_issue',
      'hosting_remove_sub_issue',
      'hosting_create_pull_request',
      'hosting_update_pull_request',
      'hosting_rerun_ci_run',
      'hosting_cancel_ci_run',
    ]);
  });

  it('updateIssue_takesOnlyWhatChanges_andRefusesAnEmptyLabelList', async () => {
    const tools: ToolSet = await createHostingTools(contextOf(hostingOf(EVERYTHING).hosting));
    const schema: { safeParse: (value: unknown) => { success: boolean } } = tools[
      'hosting_update_issue'
    ].inputSchema as unknown as { safeParse: (value: unknown) => { success: boolean } };

    expect(schema.safeParse({ issue: 3, addLabels: ['epic'] }).success).toBe(true);
    expect(schema.safeParse({ issue: 3, milestone: null }).success).toBe(true);
    expect(schema.safeParse({ issue: 3, addLabels: [] }).success).toBe(false);
    expect(schema.safeParse({ issue: 3, title: '' }).success).toBe(false);
    expect(schema.safeParse({ issue: 3, type: 'Epic' }).success).toBe(true);
    expect(schema.safeParse({ issue: 3, type: null }).success).toBe(true);
    expect(schema.safeParse({ issue: 3, type: '' }).success).toBe(false);
  });

  it('offersTheTypesListing_onlyWhereTheRepositoryHasIssueTypes', async () => {
    const withTypes: ToolSet = await createHostingTools(contextOf(hostingOf(EVERYTHING).hosting));
    const without: ToolSet = await createHostingTools(
      contextOf(hostingOf(EVERYTHING.filter((capability) => capability !== 'issueTypes')).hosting),
    );

    expect(Object.keys(withTypes)).toContain('hosting_list_issue_types');
    expect(Object.keys(without)).not.toContain('hosting_list_issue_types');
  });

  it('offersTheTypeParameter_onlyWhereTheRepositoryHasIssueTypes', async () => {
    // An agent is not invited to name a type that cannot be set.
    const withTypes: ToolSet = await createHostingTools(contextOf(hostingOf(EVERYTHING).hosting));
    const without: ToolSet = await createHostingTools(
      contextOf(hostingOf(EVERYTHING.filter((capability) => capability !== 'issueTypes')).hosting),
    );

    for (const name of ['hosting_create_issue', 'hosting_update_issue']) {
      expect(withTypes[name].description).toContain('hosting_list_issue_types');
      expect(without[name].description).not.toContain('type');
      expect(
        (without[name].inputSchema as unknown as Schema).safeParse({
          issue: 3,
          title: 'Windows',
          type: 'Epic',
        }).data,
      ).not.toHaveProperty('type');
      expect(
        (withTypes[name].inputSchema as unknown as Schema).safeParse({
          issue: 3,
          title: 'Windows',
          type: 'Epic',
        }).data,
      ).toHaveProperty('type', 'Epic');
    }
  });

  it('isEmpty_withoutAHostedRepository', async () => {
    expect(await createHostingTools(contextOf(null))).toEqual({});
  });
});

describe('runHostingTool', () => {
  it('sendsTheRunsRepository_withTheToolsInput', async () => {
    const { hosting, request } = hostingOf(EVERYTHING, {
      id: 1,
      ok: true,
      result: { number: 3 } as unknown as HostedIssue,
    });

    const answer: string = await runHostingTool(hosting, 'createIssue', { title: 'Fix login' });

    // The repository is the run's, never the model's to choose.
    expect(request).toHaveBeenCalledWith('createIssue', {
      repository: REPOSITORY,
      title: 'Fix login',
    });
    expect(answer).toBe('{"number":3}');
  });

  it('wordsARefusal_forTheModel', async () => {
    const { hosting } = hostingOf(EVERYTHING, {
      id: 1,
      ok: false,
      error: 'The write was declined.',
      code: 'refused',
    });

    expect(await runHostingTool(hosting, 'createIssue', { title: 'x' })).toBe(
      'GitHub did not do it: The write was declined.',
    );
  });

  it('refusesAType_whereIssueTypesAreNotSupported_withoutSendingAnything', async () => {
    // #1634: an older plugin, or a repository without types, would otherwise drop the type unseen.
    const { hosting, request } = hostingOf(
      EVERYTHING.filter((capability) => capability !== 'issueTypes'),
    );

    const answer: string = await runHostingTool(hosting, 'createIssue', {
      title: 'Windows',
      type: 'Epic',
    });
    const cleared: string = await runHostingTool(hosting, 'updateIssue', { issue: 3, type: null });

    expect(answer).toBe(
      'GitHub did not do it: issue types are not supported for onix-labs/studio, by the repository or by the installed GitHub plugin. Leave the type out, and tell the user it needs setting by hand.',
    );
    expect(cleared).toBe(answer);
    expect(request).not.toHaveBeenCalled();
  });

  it('sendsAType_whereIssueTypesAreSupported', async () => {
    const { hosting, request } = hostingOf(EVERYTHING, { id: 1, ok: true, result: {} });

    await runHostingTool(hosting, 'updateIssue', { issue: 3, type: 'Epic' });

    expect(request).toHaveBeenCalledWith('updateIssue', {
      repository: REPOSITORY,
      issue: 3,
      type: 'Epic',
    });
  });

  it('shortensLongIssueBodies_inAListing', async () => {
    const issue: HostedIssue = {
      number: 1,
      title: 'Long',
      author: 'a',
      url: 'u',
      labels: [],
      assignees: [],
      state: 'open',
      body: 'x'.repeat(2_000),
      createdAt: '',
      updatedAt: '',
      commentCount: 0,
    };
    const { hosting } = hostingOf(EVERYTHING, { id: 1, ok: true, result: [issue] });

    const listed: readonly HostedIssue[] = JSON.parse(
      await runHostingTool(hosting, 'listIssues', {}),
    ) as readonly HostedIssue[];

    expect(listed[0].body.length).toBe(601);
    expect(listed[0].body.endsWith('…')).toBe(true);
  });
});

describe('hostingPromptAppendix', () => {
  it('namesTheRepositoryAndThePlugin_listsTheTools_andSteersAwayFromTheCli', () => {
    const appendix: string = hostingPromptAppendix(
      contextOf(hostingOf(['issues', 'createIssue']).hosting),
    );

    expect(appendix).toContain(
      "repository is onix-labs/studio on github.com, served by Studio's GitHub plugin",
    );
    expect(appendix).toContain('- hosting_list_issues');
    expect(appendix).toContain('- hosting_create_issue');
    expect(appendix).not.toContain('hosting_list_ci_runs');
    expect(appendix).toContain('rather than a command-line tool');
  });

  it('asksTheUserFirst_beforeChangingTheHostAnotherWay_butLetsReadsCarryOn', () => {
    // #1634: "use your other tools as usual" sent agents to `gh` to set issue types unasked.
    const appendix: string = hostingPromptAppendix(
      contextOf(hostingOf(['issues', 'createIssue']).hosting),
    );

    expect(appendix).toContain(
      'To read something they do not cover, use your other tools as usual. To change something on GitHub they do not cover (releases, wikis, repository settings and the like), ask the user before using a command-line tool or the web API.',
    );
  });

  it('saysTheHostsCliIsBlocked_whenTheUserBlocksIt', () => {
    const context: AgentRunContext = {
      ...contextOf(hostingOf(['issues']).hosting),
      blockedCommands: ['gh'],
    };

    expect(hostingPromptAppendix(context)).toContain('The user has blocked `gh` for agents');
    expect(hostingPromptAppendix(contextOf(hostingOf(['issues']).hosting))).not.toContain(
      'has blocked',
    );
  });

  it('saysEditsAreCovered_onlyWhenAnEditToolIsOffered', () => {
    // The agent's habit is to reach for the CLI to label or link issues (#1156).
    expect(hostingPromptAppendix(contextOf(hostingOf(EVERYTHING).hosting))).toContain(
      'Editing issues and pull requests is covered too: titles, bodies, labels, assignees, milestones, sub-issues, issue types and drafts',
    );
    expect(
      hostingPromptAppendix(
        contextOf(
          hostingOf(EVERYTHING.filter((capability) => capability !== 'issueTypes')).hosting,
        ),
      ),
    ).toContain('milestones, sub-issues and drafts');
    expect(hostingPromptAppendix(contextOf(hostingOf(['issues']).hosting))).not.toContain(
      'Editing issues',
    );
  });

  it('isEmpty_whenNoToolIsOffered', () => {
    expect(hostingPromptAppendix(contextOf(null))).toBe('');
  });
});
