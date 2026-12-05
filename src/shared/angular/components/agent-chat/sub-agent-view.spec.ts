import type { AgentItem } from '@shared/angular/services/agent/agent';
import { subAgentItems, subAgentOf, subAgentWorking } from './sub-agent-view';

/**
 * A parent conversation with two sub-agents, the first of which starts one of its own, interleaved as
 * parallel sub-agents arrive on the parent's stream.
 */
const ITEMS: readonly AgentItem[] = [
  { id: 'u1', kind: 'user', text: 'Build two issues' },
  {
    id: 'a',
    kind: 'tool',
    text: '',
    toolId: 'task-a',
    toolName: 'Agent',
    toolDetail: 'Issue 1',
    toolState: 'running',
    agentType: 'general-purpose',
  },
  {
    id: 'b',
    kind: 'tool',
    text: '',
    toolId: 'task-b',
    toolName: 'Agent',
    toolDetail: 'Issue 2',
    toolState: 'ok',
    agentType: 'general-purpose',
  },
  { id: 'a1', kind: 'assistant', text: 'Reading the issue.', parentToolId: 'task-a' },
  { id: 'b1', kind: 'assistant', text: 'Other work.', parentToolId: 'task-b' },
  {
    id: 'a2',
    kind: 'tool',
    text: '',
    toolId: 'task-a-x',
    toolName: 'Agent',
    toolState: 'ok',
    agentType: 'Explore',
    parentToolId: 'task-a',
  },
  { id: 'a2x', kind: 'assistant', text: 'Explored.', parentToolId: 'task-a-x' },
  {
    id: 'a3',
    kind: 'tool',
    text: '',
    toolId: 'board',
    toolName: 'mcp__studio__board_claim',
    toolState: 'ok',
    parentToolId: 'task-a',
  },
  { id: 'p1', kind: 'assistant', text: 'Both started.' },
];

describe('subAgentItems', () => {
  it('keepsOnlyTheSubAgentsOwnItems_inOrder', () => {
    const ids: readonly string[] = subAgentItems(ITEMS, 'task-a').map(
      (item: AgentItem): string => item.id,
    );
    expect(ids).toEqual(['a1', 'a2', 'a2x', 'a3']);
  });

  it('liftsDirectChildrenToTheTop_andKeepsNestedSubAgentsNested', () => {
    const view: readonly AgentItem[] = subAgentItems(ITEMS, 'task-a');
    const byId: Map<string, AgentItem> = new Map<string, AgentItem>(
      view.map((item: AgentItem): [string, AgentItem] => [item.id, item]),
    );
    expect('parentToolId' in byId.get('a1')!).toBe(false);
    expect('parentToolId' in byId.get('a3')!).toBe(false);
    // The sub-agent's own sub-agent still renders as a lane in the sub-agent's view.
    expect(byId.get('a2x')!.parentToolId).toBe('task-a-x');
  });

  it('leavesTheParentsItemsUntouched', () => {
    subAgentItems(ITEMS, 'task-a');
    expect(ITEMS[3].parentToolId).toBe('task-a');
  });

  it('isEmpty_forAnUnknownLane', () => {
    expect(subAgentItems(ITEMS, 'nope')).toEqual([]);
  });
});

describe('subAgentOf', () => {
  it('findsTheTaskToolItem', () => {
    expect(subAgentOf(ITEMS, 'task-b')?.id).toBe('b');
    expect(subAgentOf(ITEMS, 'nope')).toBeUndefined();
  });
});

describe('subAgentWorking', () => {
  it('isTrue_whileRunningOrInTheBackground', () => {
    expect(subAgentWorking(ITEMS[1])).toBe(true);
    expect(subAgentWorking({ ...ITEMS[1], toolState: 'backgrounded' })).toBe(true);
    expect(subAgentWorking(ITEMS[2])).toBe(false);
    expect(subAgentWorking(undefined)).toBe(false);
  });
});
