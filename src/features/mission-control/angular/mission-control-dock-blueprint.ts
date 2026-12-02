import { DockBlueprint } from '@shared/angular/services/dock-layout/dock-blueprint';
import {
  DockNode,
  mkLanes,
  mkSplit,
  mkStack,
} from '@shared/angular/services/dock-layout/dock-node';
import { SIMPLE_DOCK } from '@shared/angular/services/dock-layout/dock-simple';

/**
 * The identifier of the panel listing the agents.
 */
export const MISSION_CONTROL_AGENTS_PANEL_ID: string = 'agents';

/**
 * The identifier of the lane shown when there is no agent to show.
 */
export const MISSION_CONTROL_EMPTY_PANEL_ID: string = 'no-agents';

/**
 * The prefix of an agent's panel identifier, before its host's id.
 */
const AGENT_PANEL_PREFIX: string = 'agent:';

/**
 * Builds the identifier of the panel holding an agent's conversation.
 * @param hostId The agent's host id.
 * @returns Returns the panel identifier.
 */
export function missionControlAgentPanelId(hostId: string): string {
  return `${AGENT_PANEL_PREFIX}${hostId}`;
}

/**
 * The prefix of the identifier of an agent's board panel, before its host's id.
 */
const BOARD_PANEL_PREFIX: string = 'board:';

/**
 * Builds the identifier of the panel holding the board of an agent's repository (#1684).
 * @param hostId The agent's host id.
 * @returns Returns the panel identifier.
 */
export function missionControlBoardPanelId(hostId: string): string {
  return `${BOARD_PANEL_PREFIX}${hostId}`;
}

/**
 * The blueprint specialising a dock as Mission Control's (#1572, #1689): the list of agents on the left,
 * and a row of lanes beside it, one locked group per agent shown, that scrolls once they reach their
 * minimum width. The list can be collapsed, but not closed. There is no main group, so none keeps a share
 * of the room: the lanes take what the list leaves.
 */
export const MISSION_CONTROL_DOCK_BLUEPRINT: DockBlueprint = {
  key: 'mission-control',
  createLayout(): DockNode {
    return mkSplit('row', [mkStack('tool', [MISSION_CONTROL_AGENTS_PANEL_ID]), mkLanes('row')]);
  },
  panels: [],
  templatePanels: [MISSION_CONTROL_AGENTS_PANEL_ID],
  startsOpen: [MISSION_CONTROL_AGENTS_PANEL_ID],
  appearance: SIMPLE_DOCK.appearance,
  buttons: SIMPLE_DOCK.buttons,
};
