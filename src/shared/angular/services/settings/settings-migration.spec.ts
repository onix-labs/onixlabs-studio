import { restoreOverrides } from './settings-migration';
import { SettingsOverrides } from './settings';

/**
 * The marker every restored map carries once its stored context windows have been dealt with.
 */
const MARKED: Record<string, unknown> = { 'ai.connectionsFormat': 2 };

describe('restoreOverrides', () => {
  it('nullOrNonObject_yieldsAnEmptyMap', () => {
    expect(restoreOverrides(null)).toEqual({});
    expect(restoreOverrides(42)).toEqual({});
    expect(restoreOverrides('legacy')).toEqual({});
  });

  it('flatDottedKeys_passThroughAsACopy', () => {
    const flat: Record<string, unknown> = {
      'application.showWindowLock': false,
      'appearance.ribbonAlignment': 'left',
      ...MARKED,
    };

    const result: SettingsOverrides = restoreOverrides(flat);

    expect(result).toEqual(flat);
    expect(result).not.toBe(flat);
  });

  it('legacyNestedSections_areFlattenedToDottedKeys', () => {
    const legacy: Record<string, unknown> = {
      application: { showWindowLock: false },
      appearance: { ribbonAlignment: 'left' },
    };

    expect(restoreOverrides(legacy)).toEqual({
      'application.showWindowLock': false,
      'appearance.ribbonAlignment': 'left',
      ...MARKED,
    });
  });

  it('legacyFlatTextEditor_mapsUnderTheGlobalPrefix', () => {
    const legacy: Record<string, unknown> = { textEditor: { fontSize: 14 } };

    expect(restoreOverrides(legacy)).toEqual({ 'textEditor.global.fontSize': 14, ...MARKED });
  });

  it('legacyProfileAwareTextEditor_keepsGlobalAndDropsTheRetiredProfiles', () => {
    const legacy: Record<string, unknown> = {
      textEditor: { global: { fontSize: 16 }, profiles: [{ id: 'x' }] },
    };

    expect(restoreOverrides(legacy)).toEqual({ 'textEditor.global.fontSize': 16, ...MARKED });
  });

  it('flatProfiles_areDroppedFromAnAlreadyFlatStore', () => {
    const flat: Record<string, unknown> = {
      'textEditor.global.fontSize': 16,
      'textEditor.profiles': [{ id: 'x' }],
    };

    expect(restoreOverrides(flat)).toEqual({ 'textEditor.global.fontSize': 16, ...MARKED });
  });

  it('oldProviderChoice_carriesForwardOntoTheActiveConnection', () => {
    const result: SettingsOverrides = restoreOverrides({ 'ai.provider': 'ollama' });

    expect(result['ai.activeConnectionId']).toBe('ollama');
  });

  it('oldProviderChoice_whenEmptyString_leavesTheActiveConnectionDefault', () => {
    const result: SettingsOverrides = restoreOverrides({ 'ai.provider': '' });

    expect('ai.activeConnectionId' in result).toBe(false);
  });

  it('oldPerProviderModels_whenEntriesAreNonString_areDropped', () => {
    const result: SettingsOverrides = restoreOverrides({
      'ai.models': { claude: 'claude-sonnet-4-6', bad: 42 },
    });

    expect(result['ai.connectionModels']).toEqual({ claude: 'claude-sonnet-4-6' });
  });

  it('oldPerProviderModels_carryForwardOntoTheConnectionModels', () => {
    const models: Record<string, string> = { claude: 'claude-sonnet-4-6', ollama: 'qwen3:8b' };

    const result: SettingsOverrides = restoreOverrides({ 'ai.models': models });

    expect(result['ai.connectionModels']).toEqual(models);
    expect(result['ai.connectionModels']).not.toBe(models);
  });

  it('existingConnectionSelections_areNotOverwritten', () => {
    const result: SettingsOverrides = restoreOverrides({
      'ai.provider': 'ollama',
      'ai.activeConnectionId': 'claude',
      'ai.models': { ollama: 'qwen3:8b' },
      'ai.connectionModels': { claude: 'claude-opus-4-8' },
    });

    expect(result['ai.activeConnectionId']).toBe('claude');
    expect(result['ai.connectionModels']).toEqual({ claude: 'claude-opus-4-8' });
  });

  it('oldProviderAndModelKeys_areDroppedOnceTheyHaveBeenRead', () => {
    // A migration that copies forward but leaves the source behind never finishes. Before this, an
    // upgraded profile kept a dead `ai.provider` next to the `ai.activeConnectionId` that replaced it
    // — settings the user could not see, could not edit, and that decided nothing (#697).
    const result: SettingsOverrides = restoreOverrides({
      'ai.provider': 'ollama',
      'ai.models': { ollama: 'qwen3:8b' },
    });

    expect(result['ai.activeConnectionId']).toBe('ollama');
    expect(result['ai.connectionModels']).toEqual({ ollama: 'qwen3:8b' });
    expect('ai.provider' in result).toBe(false);
    expect('ai.models' in result).toBe(false);
  });

  it('oldProviderAndModelKeys_areDroppedEvenWhenTheReplacementsAlreadyExist', () => {
    const result: SettingsOverrides = restoreOverrides({
      'ai.provider': 'ollama',
      'ai.activeConnectionId': 'claude',
      'ai.models': { ollama: 'qwen3:8b' },
      'ai.connectionModels': { claude: 'claude-opus-4-8' },
    });

    expect('ai.provider' in result).toBe(false);
    expect('ai.models' in result).toBe(false);
  });

  it('undoHistory_isDropped', () => {
    // It bounded only the window-layout stack, which nothing offers to undo.
    expect(restoreOverrides({ 'application.undoStackSize': 50 })).toEqual({ ...MARKED });
  });

  it('printMargin_movesToEveryCapabilityThatPrints', () => {
    expect(restoreOverrides({ 'application.printMargin': 'wide' })).toEqual({
      'textEditor.printMargin': 'wide',
      'markdownEditor.printMargin': 'wide',
      ...MARKED,
    });
  });

  it('printMargin_neverOverwritesACapabilitysOwnMargin', () => {
    expect(
      restoreOverrides({
        'application.printMargin': 'wide',
        'markdownEditor.printMargin': 'narrow',
      }),
    ).toEqual({
      'textEditor.printMargin': 'wide',
      'markdownEditor.printMargin': 'narrow',
      ...MARKED,
    });
  });

  it('lineHeightOverrides_areDropped_andALanguageLeftWithNoneGoes', () => {
    expect(
      restoreOverrides({
        'textEditor.languageOverrides': {
          csharp: { braceStyle: 'allman', lineHeight: 1.6 },
          rust: { lineHeight: 1.4 },
        },
      }),
    ).toEqual({
      'textEditor.languageOverrides': { csharp: { braceStyle: 'allman' } },
      ...MARKED,
    });
  });

  it('logLevel_movesToSystemMonitor', () => {
    expect(restoreOverrides({ 'application.logLevel': 'debug' })).toEqual({
      'systemMonitor.logLevel': 'debug',
      ...MARKED,
    });
  });

  it('noAiChoices_addNoConnectionKeys', () => {
    const result: SettingsOverrides = restoreOverrides({ 'application.showWindowLock': false });

    expect('ai.activeConnectionId' in result).toBe(false);
    expect('ai.connectionModels' in result).toBe(false);
  });

  it('storedContextWindows_areDroppedOnceWithEachModelCheck', () => {
    const result: SettingsOverrides = restoreOverrides({
      'ai.connections': [
        {
          id: 'claude',
          modelCheck: { at: 1, plugin: 'onixlabs.claude-harness@0.8.0', discovered: true },
          models: [
            { id: 'opus', label: 'Opus 5.5', contextWindow: 200_000, pinned: true },
            { id: 'my-model', label: 'my-model', manual: true },
          ],
        },
      ],
    });

    expect(result['ai.connections']).toEqual([
      {
        id: 'claude',
        models: [
          { id: 'opus', label: 'Opus 5.5', pinned: true },
          { id: 'my-model', label: 'my-model', manual: true },
        ],
      },
    ]);
    expect(result['ai.connectionsFormat']).toBe(2);
  });

  it('storedContextWindows_onceMarked_areKept', () => {
    const connections: unknown[] = [
      { id: 'codex', models: [{ id: 'gpt-5.5', label: 'GPT-5.5', contextWindow: 272_000 }] },
    ];

    const result: SettingsOverrides = restoreOverrides({
      'ai.connections': connections,
      ...MARKED,
    });

    expect(result['ai.connections']).toEqual(connections);
  });

  it('retiredRightRibbonAlignment_fallsBackToTheDefault', () => {
    expect(restoreOverrides({ 'appearance.ribbonAlignment': 'right' })).not.toHaveProperty(
      'appearance.ribbonAlignment',
    );
    expect(restoreOverrides({ 'appearance.ribbonAlignment': 'center' })).toMatchObject({
      'appearance.ribbonAlignment': 'center',
    });
  });

  it('retiredNotificationPosition_isDropped', () => {
    expect(restoreOverrides({ 'notifications.position': 'ribbon' })).not.toHaveProperty(
      'notifications.position',
    );
  });

  it('retiredAgentFinishedFailures_sendsAgentSuccessesToTheHistory', () => {
    const result: SettingsOverrides = restoreOverrides({
      'notifications.agentFinished': 'failures',
    });

    expect(result).not.toHaveProperty('notifications.agentFinished');
    expect(result['notifications.types']).toEqual({ 'agent.finished': 'history' });
  });

  it('retiredRunFinishedNever_sendsRunsAndBuildsToTheHistory', () => {
    const result: SettingsOverrides = restoreOverrides({ 'notifications.runFinished': 'never' });

    expect(result).not.toHaveProperty('notifications.runFinished');
    expect(result['notifications.types']).toEqual({
      'run.finished': 'history',
      'run.failed': 'history',
      'build.finished': 'history',
      'build.failed': 'history',
    });
  });

  it('retiredFinishAlways_isDroppedWithoutStoringTypes', () => {
    const result: SettingsOverrides = restoreOverrides({
      'notifications.agentFinished': 'always',
      'notifications.runFinished': 'always',
    });

    expect(result).not.toHaveProperty('notifications.agentFinished');
    expect(result).not.toHaveProperty('notifications.runFinished');
    expect(result).not.toHaveProperty('notifications.types');
  });

  it('retiredFinishChoice_keepsATypeChoiceTheUserAlreadyMade', () => {
    const result: SettingsOverrides = restoreOverrides({
      'notifications.agentFinished': 'never',
      'notifications.types': { 'agent.failed': 'off', 'tests.finished': 'popup' },
    });

    expect(result['notifications.types']).toEqual({
      'agent.finished': 'history',
      'agent.failed': 'off',
      'tests.finished': 'popup',
    });
  });

  it('allowEdits_becomesCustom_andThePerToolPoliciesBecomeLevels', () => {
    // #1168: Allow Edits is Custom with File Edits Allowed, and the policies go once they are read.
    const result: SettingsOverrides = restoreOverrides({
      'ai.permissionPosture': 'auto-edits',
      'ai.toolPolicies': { Bash: 'allow', WebSearch: 'deny' },
      ...MARKED,
    });

    expect(result).toEqual({
      'ai.permissionPosture': 'custom',
      'ai.permissionLevels': { shell: 'allow', webSearch: 'deny' },
      ...MARKED,
    });
  });

  it('promptAllWithAnExplicitAllow_movesToCustom_soNothingStartsAsking', () => {
    const result: SettingsOverrides = restoreOverrides({
      'ai.toolPolicies': { Bash: 'allow' },
      ...MARKED,
    });

    expect(result['ai.permissionPosture']).toBe('custom');
    expect(result['ai.permissionLevels']).toEqual({ fileEdits: 'ask', shell: 'allow' });
    expect('ai.toolPolicies' in result).toBe(false);
  });

  it('allowAllWithNoPolicies_isLeftAsItIs', () => {
    const stored: Record<string, unknown> = { 'ai.permissionPosture': 'auto-all', ...MARKED };

    expect(restoreOverrides(stored)).toEqual(stored);
  });

  it('agentPermissions_whenMigratedTwice_areTheSame', () => {
    const once: SettingsOverrides = restoreOverrides({
      'ai.permissionPosture': 'auto-edits',
      'ai.toolPolicies': { Write: 'deny' },
      ...MARKED,
    });

    expect(restoreOverrides(once)).toEqual(once);
  });
});
