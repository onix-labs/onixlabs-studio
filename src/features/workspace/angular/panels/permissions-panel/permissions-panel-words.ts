// The words the workspace's Security & Permissions panel (#1167) uses for postures, levels and where a
// value comes from, kept together so the panel and its specs agree on them.

import type { AgentPosture, PermissionLevel } from '@shared/api/ai-types';
import type { RowSource, RowStatus } from './permissions-panel-rows';

/**
 * The postures by the names the Mission Control ribbon gives them.
 */
export const POSTURE_NAMES: Readonly<Record<AgentPosture, string>> = {
  prompt: 'Prompt All',
  custom: 'Custom',
  'auto-all': 'Allow All',
};

/**
 * The levels by the names Settings gives them.
 */
export const LEVEL_NAMES: Readonly<Record<PermissionLevel, string>> = {
  allow: 'Allowed',
  ask: 'Ask',
  deny: 'Denied',
};

/**
 * Where a list's value comes from, in the user's words.
 */
export const SOURCE_NAMES: Readonly<Record<RowSource, string>> = {
  settings: 'Settings, every workspace',
  development: 'Development hosts',
  workspace: 'This workspace (shared)',
  private: 'This workspace, just you',
  remembered: 'Remembered from a prompt',
};

/**
 * What a list's value comes to here, in the user's words.
 */
export const STATUS_NAMES: Readonly<Record<RowStatus, string>> = {
  allowed: 'Allowed',
  denied: 'Denied',
  waiting: 'Not used here yet',
  refused: 'Set it in Settings',
  ignored: 'Ignored: set extra write paths in Settings',
};

/**
 * What an excluded command comes to here, in the user's words.
 */
export const EXCLUSION_STATUS_NAMES: Readonly<Record<RowStatus, string>> = {
  allowed: 'Runs unsandboxed',
  denied: 'Runs unsandboxed',
  waiting: 'Not used here yet',
  refused: 'Not used yet: allow it in Settings',
  ignored: 'Not used here yet',
};
