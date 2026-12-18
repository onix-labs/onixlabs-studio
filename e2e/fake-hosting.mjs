#!/usr/bin/env node
// A test-only hosting plugin, for the end-to-end suites (#1679).
//
// No real host can be reached from CI — each needs a network and a sign-in — so this stands in for one
// wherever a suite needs a repository with issues: the agent work board reads its cards from here, and
// an agent's board tools find the run's repository through it. Like the fake harness it imports
// nothing: it reads JSON lines on stdin and answers with JSON lines on stdout, which is the whole
// hosting protocol.
//
// It serves one made-up host, `forge.e2e.invalid`, where every repository has the same two issues:
// #12, open, and #7, closed long ago. Open lists hold #12 alone; lists of every state hold both. It has
// no pull requests, needs no sign-in, and refuses every write.

import { createInterface } from 'node:readline';

/**
 * The hosting protocol version this plugin speaks. Declared, not imported: the contract is the wire.
 */
const PROTOCOL_VERSION = '1.8';

/**
 * The capabilities this plugin offers.
 */
const CAPABILITIES = ['pullRequests', 'issues'];

/**
 * Builds one of the repository's issues.
 * @param {object} repository The repository asked about.
 * @param {number} number The issue's number.
 * @param {string} title Its title.
 * @param {'open' | 'closed'} state Its state.
 * @param {string} updatedAt When it last changed.
 * @returns {object} The issue, as the protocol carries it.
 */
function issue(repository, number, title, state, updatedAt) {
  return {
    number,
    title,
    author: 'e2e',
    url: `https://${repository.host}/${repository.owner}/${repository.name}/issues/${number}`,
    labels: [],
    assignees: [],
    state,
    body: '',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt,
    ...(state === 'closed' ? { closedAt: updatedAt } : {}),
    commentCount: 0,
  };
}

/**
 * Answers one operation.
 * @param {string} op The operation.
 * @param {object} params Its parameters.
 * @returns {{ ok: boolean, result?: unknown, error?: string, code?: string }} The outcome.
 */
function answer(op, params) {
  switch (op) {
    case 'initialize':
      return { ok: true, result: { protocol: PROTOCOL_VERSION, capabilities: CAPABILITIES } };
    case 'authStatus':
      return {
        ok: true,
        result: {
          authenticated: true,
          mode: null,
          identity: { login: 'e2e', name: 'E2E' },
          detail: 'Signed in for the end-to-end tests.',
        },
      };
    case 'describeRepository':
      return { ok: true, result: { capabilities: CAPABILITIES } };
    case 'listIssues': {
      const repository = params.repository;
      const open = issue(repository, 12, 'Make the widget', 'open', new Date().toISOString());
      const closed = issue(repository, 7, 'An old chore', 'closed', '2026-01-01T00:00:00Z');
      return { ok: true, result: params.state === 'all' ? [open, closed] : [open] };
    }
    case 'listAccounts':
    case 'listRepositories':
    case 'listStarredRepositories':
    case 'listPullRequests':
    case 'listIssueComments':
    case 'listSubIssues':
    case 'listCiRuns':
    case 'listLabels':
    case 'listIssueTypes':
    case 'listAgentTools':
      return { ok: true, result: [] };
    default:
      return { ok: false, error: `The fake host does not answer ${op}.`, code: 'unsupported' };
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    // Not JSON, so not a request. Studio never sends one; ignore it rather than dying.
    return;
  }
  if (typeof message?.id !== 'number' || typeof message.op !== 'string') {
    return;
  }
  process.stdout.write(
    `${JSON.stringify({ id: message.id, ...answer(message.op, message.params ?? {}) })}\n`,
  );
});
// Studio closing stdin is how it says the session is over.
lines.on('close', () => process.exit(0));
