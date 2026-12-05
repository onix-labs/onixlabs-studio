import type { AgentItem } from '@shared/angular/services/agent/agent';

// One sub-agent's conversation on its own (#1678 spike), cut from the parent's.
//
// 🔑 Nothing new is fetched. The Claude harness already forwards every sub-agent message with the SDK's
// `parent_tool_use_id`, and the Agent service already files each one under the Task tool item that
// started it (`parentToolId`). A sub-agent's own view is therefore a filter over the parent's items: the
// lane's descendants, with its direct children lifted to the top so the ordinary transcript builder
// draws them as a conversation rather than as a nested lane.

/**
 * Cuts one sub-agent's conversation out of its parent's transcript.
 *
 * Its direct children become top-level items; anything they started (a sub-agent of the sub-agent)
 * keeps its own `parentToolId`, so it still nests under its own lane. One pass is enough because a
 * Task tool item always arrives before anything it starts.
 * @param items The parent conversation's items, in order.
 * @param lane The `toolId` of the Task tool item that started the sub-agent.
 * @returns Returns the sub-agent's items, in order, re-rooted at the sub-agent.
 */
export function subAgentItems(items: readonly AgentItem[], lane: string): readonly AgentItem[] {
  // The sub-agent and every sub-agent it starts, by the tool use that started each.
  const within: Set<string> = new Set<string>([lane]);
  const out: AgentItem[] = [];
  for (const item of items) {
    if (item.parentToolId === undefined || !within.has(item.parentToolId)) {
      continue;
    }
    if (item.kind === 'tool' && item.toolId !== undefined) {
      within.add(item.toolId);
    }
    out.push(item.parentToolId === lane ? lifted(item) : item);
  }
  return out;
}

/**
 * Finds the Task tool item that started a sub-agent.
 * @param items The parent conversation's items.
 * @param lane The `toolId` of the Task tool item.
 * @returns Returns the item, or undefined when the conversation holds no such tool use.
 */
export function subAgentOf(items: readonly AgentItem[], lane: string): AgentItem | undefined {
  return items.find((item: AgentItem): boolean => item.kind === 'tool' && item.toolId === lane);
}

/**
 * Gets whether a sub-agent is still working: its Task tool use is running, or went to the background
 * and has not settled.
 * @param task The Task tool item that started the sub-agent, or undefined when it is not known.
 * @returns Returns true while the sub-agent works.
 */
export function subAgentWorking(task: AgentItem | undefined): boolean {
  return task?.toolState === 'running' || task?.toolState === 'backgrounded';
}

/**
 * Lifts a sub-agent's direct child to the top level of the sub-agent's own view.
 * @param item The child item.
 * @returns Returns a copy of the item without its `parentToolId`.
 */
function lifted(item: AgentItem): AgentItem {
  const copy: { -readonly [K in keyof AgentItem]: AgentItem[K] } = { ...item };
  // Deleted rather than set to undefined, so the copy is shaped exactly like a top-level item.
  delete copy.parentToolId;
  return copy;
}
