import { describe, expect, it } from 'vitest';
import { blockText, checklist, UpdateTranslator } from './updates';

/**
 * Builds a translator that records what it emits.
 * @returns Returns the translator and its events.
 */
function translator(): { translator: UpdateTranslator; events: Record<string, unknown>[] } {
  const events: Record<string, unknown>[] = [];
  return {
    translator: new UpdateTranslator((event: Record<string, unknown>): void => {
      events.push(event);
    }),
    events,
  };
}

describe('UpdateTranslator', () => {
  it('streamsMessageAndThoughtChunks_andSkipsEmptyOnes', () => {
    const { translator: subject, events } = translator();
    subject.translate('r', {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Hi' },
    });
    subject.translate('r', {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'Hm' },
    });
    subject.translate('r', {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '' },
    });
    subject.translate('r', {
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'Me' },
    });

    expect(events).toEqual([
      { requestId: 'r', kind: 'text', delta: 'Hi' },
      { requestId: 'r', kind: 'thinking', delta: 'Hm' },
    ]);
  });

  it('startsAToolRowOnce_andClosesItWithItsOutput', () => {
    const { translator: subject, events } = translator();
    subject.translate('r', {
      sessionUpdate: 'tool_call',
      toolCallId: 'a',
      title: 'ls',
      kind: 'execute',
      rawInput: { command: 'ls' },
    });
    subject.translate('r', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'a',
      status: 'in_progress',
    });
    subject.translate('r', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'a',
      status: 'failed',
      content: [{ type: 'diff', path: '/x', newText: '' }],
      rawOutput: 'exit 1',
    });
    subject.translate('r', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'a',
      status: 'completed',
    });

    expect(events).toEqual([
      {
        requestId: 'r',
        kind: 'tool-start',
        toolId: 'a',
        name: 'Bash',
        detail: 'ls',
        input: '{\n  "command": "ls"\n}',
      },
      {
        requestId: 'r',
        kind: 'tool-end',
        toolId: 'a',
        ok: false,
        detail: 'Changed /x',
        output: 'exit 1',
      },
    ]);
  });

  it('namesAToolOfNoKnownKindByItsTitle_andStartsOneFirstSeenInAnUpdate', () => {
    const { translator: subject, events } = translator();
    subject.translate('r', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'b',
      title: 'Think hard',
      kind: 'think',
    });
    subject.translate('r', { sessionUpdate: 'tool_call', toolCallId: '' });

    expect(events).toEqual([
      { requestId: 'r', kind: 'tool-start', toolId: 'b', name: 'Think hard', detail: 'Think hard' },
    ]);
  });

  it('closesRowsLeftOpen_whenTheTurnEnds', () => {
    const { translator: subject, events } = translator();
    subject.translate('r', {
      sessionUpdate: 'tool_call',
      toolCallId: 'c',
      title: '',
      kind: 'other',
    });
    subject.closeOpenCalls('r');
    subject.closeOpenCalls('r');

    expect(events).toEqual([
      { requestId: 'r', kind: 'tool-start', toolId: 'c', name: 'Tool', detail: '' },
      { requestId: 'r', kind: 'tool-end', toolId: 'c', ok: false, detail: 'Stopped' },
    ]);
  });

  it('clampsAnEnormousRawOutput', () => {
    const { translator: subject, events } = translator();
    subject.translate('r', {
      sessionUpdate: 'tool_call',
      toolCallId: 'd',
      kind: 'read',
      status: 'completed',
      rawOutput: 'x'.repeat(30_000),
    });

    expect(String(events[1]['output'])).toMatch(/cut at 20000 characters\)$/);
  });

  it('showsAPlan_andAMarkdownPlanUpdate_asPlanRows', () => {
    const { translator: subject, events } = translator();
    subject.translate('r', {
      sessionUpdate: 'plan',
      entries: [{ content: 'A', status: 'in_progress' }],
    });
    subject.translate('r', {
      sessionUpdate: 'plan_update',
      plan: { type: 'markdown', planId: 'p', content: '# Plan' },
    });
    subject.translate('r', {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'p', entries: [{ content: 'B', status: 'completed' }] },
    });

    expect(
      events.map((event: Record<string, unknown>): unknown => [
        event['kind'],
        event['toolId'],
        event['detail'],
      ]),
    ).toEqual([
      ['tool-start', 'plan-1', '0 of 1 steps done'],
      ['tool-end', 'plan-1', '0 of 1 steps done'],
      ['tool-start', 'plan-2', 'Plan'],
      ['tool-end', 'plan-2', 'Plan'],
      ['tool-start', 'plan-3', '1 of 1 steps done'],
      ['tool-end', 'plan-3', '1 of 1 steps done'],
    ]);
    expect(events[0]['input']).toBe('[~] A');
  });

  it('keepsUsageAndCommandsForTheEndOfTheTurn', () => {
    const { translator: subject, events } = translator();
    subject.translate('r', {
      sessionUpdate: 'usage_update',
      used: 10,
      size: 100,
      cost: { amount: 2, currency: 'EUR' },
    });
    subject.translate('r', {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'web', description: 'Search', input: { hint: 'query' } }],
    });
    subject.translate('r', { sessionUpdate: 'current_mode_update', currentModeId: 'x' });

    expect(events).toEqual([]);
    expect(subject.usage).toEqual({ used: 10, size: 100, costUsd: null });
    expect(subject.commands).toEqual([
      { name: 'web', description: 'Search', argumentHint: 'query' },
    ]);
  });
});

describe('blockText', () => {
  it('readsEachKindOfContentBlock', () => {
    expect(blockText({ type: 'resource_link', name: 'a.ts', uri: 'file:///a.ts' })).toBe(
      '[a.ts](file:///a.ts)',
    );
    expect(blockText({ type: 'resource', resource: { uri: 'file:///b', text: 'body' } })).toBe(
      'body',
    );
    expect(blockText({ type: 'image', data: '', mimeType: 'image/png' })).toBe('[image]');
    expect(blockText({ type: 'audio', data: '', mimeType: 'audio/wav' })).toBe('[audio]');
    expect(blockText({ type: 'other' })).toBe('');
  });
});

describe('checklist', () => {
  it('marksEachStepByItsStatus', () => {
    expect(
      checklist([
        { content: 'a', status: 'completed' },
        { content: 'b', status: 'in_progress' },
        { content: 'c', status: 'pending' },
      ]),
    ).toBe('[x] a\n[~] b\n[ ] c');
  });
});
