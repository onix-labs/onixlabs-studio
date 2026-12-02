import { join } from 'node:path';
import { app } from 'electron';
import { AgentBoardStore } from './agent-board-store';

/**
 * Holds the one store of agent work boards the app keeps, made the first time it is asked for.
 */
let store: AgentBoardStore | null = null;

/**
 * Gets the app's store of agent work boards (#1683), which the agents' board tools write to and the
 * agent board contribution serves to the windows. It is kept in Studio's own data folder.
 * @returns Returns the store.
 */
export function agentBoards(): AgentBoardStore {
  store ??= new AgentBoardStore(join(app.getPath('userData'), 'agent-boards.json'));
  return store;
}
