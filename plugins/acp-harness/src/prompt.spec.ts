import { describe, expect, it } from 'vitest';
import { INSTRUCTIONS_HEADING, promptBlocks, promptText, quoteFenceFor } from './prompt';
import type { TurnRequest } from './protocol';

/**
 * Builds a turn with context and images.
 * @param overrides The fields to change.
 * @returns Returns the turn.
 */
function turn(overrides: Partial<TurnRequest> = {}): TurnRequest {
  return {
    requestId: 'r',
    prompt: 'Fix it',
    workspaceRoot: '/ws',
    model: 'default',
    agentSessionId: null,
    effort: null,
    mode: 'agent',
    surface: 'workspace',
    allowedWritePaths: [],
    deniedWritePaths: [],
    allowedNetworkLocations: [],
    deniedNetworkLocations: [],
    tokenCap: 0,
    resumeSessionId: null,
    forkSession: false,
    resumeSessionAt: null,
    permissionPosture: 'prompt',
    toolPolicies: {},
    images: [],
    contextPaths: [],
    remoteControl: 'off',
    agentShell: null,
    owningTabId: null,
    providerSettings: {},
    ...overrides,
  };
}

describe('promptText', () => {
  it('listsAttachedPaths_fencesSelections_andEndsWithThePrompt', () => {
    const text: string = promptText(
      turn({
        contextPaths: [
          { path: '/ws/a.ts', kind: 'file' },
          { path: '/ws/b.ts', kind: 'selection', content: 'say """hi"""' },
          { path: '/ws/c.ts', kind: 'selection', content: 'ours', origin: 'repository' },
        ],
      }),
    );

    expect(text).toContain(' - /ws/a.ts (file)');
    expect(text).toContain(
      'The user attached this editor selection (/ws/b.ts):\n""""\nsay """hi"""\n""""',
    );
    expect(text).toContain('Repository content attached for the merge');
    expect(text.endsWith('Fix it')).toBe(true);
  });
});

describe('promptBlocks', () => {
  it('leadsWithStudiosInstructions_whenThereAreAny', () => {
    expect(promptBlocks(turn(), 'Be kind.', false)).toEqual([
      { type: 'text', text: `${INSTRUCTIONS_HEADING}\n\nBe kind.` },
      { type: 'text', text: 'Fix it' },
    ]);
    expect(promptBlocks(turn(), null, false)).toHaveLength(1);
    expect(promptBlocks(turn(), '', false)).toHaveLength(1);
  });

  it('sendsImagesToAnAgentThatTakesThem_andSaysSoToOneThatDoesNot', () => {
    const images: TurnRequest = turn({ images: [{ mediaType: 'image/png', data: 'AAAA' }] });
    expect(promptBlocks(images, null, true)[1]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: 'AAAA',
    });
    expect(promptBlocks(images, null, false)[1]).toMatchObject({ type: 'text' });
  });
});

describe('quoteFenceFor', () => {
  it('isLongerThanAnyRunOfQuotes', () => {
    expect(quoteFenceFor('plain')).toBe('"""');
    expect(quoteFenceFor('a """" b')).toBe('"""""');
  });
});
