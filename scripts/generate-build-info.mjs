#!/usr/bin/env node
// Records when the renderer was built and from which commit, for the About dialog (#1614).
//
// Writes dist/onixlabs-studio/browser/build-info.json after `ng build`, beside licences.json, so the
// packaged app carries it. It never fails the build: a checkout without git (a source archive, or the
// e2e container, which mounts a worktree whose repository is outside it) records no commit, and the
// dialog says so. A development server serves no such file, and the dialog reads that as a development
// build.
//
// The commit is STUDIO_BUILD_COMMIT, then GITHUB_SHA (set on every Actions runner), then what git says
// HEAD is. The date is SOURCE_DATE_EPOCH's when it is set, for a reproducible build, and now otherwise.
//
//   node scripts/generate-build-info.mjs
//   node scripts/generate-build-info.mjs --out <build-info.json>

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { argv, env, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';

// Anchored to this file, so the output does not depend on where the script was run from.
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

const outIndex = argv.indexOf('--out');
const OUT = resolve(
  REPO,
  outIndex === -1 ? 'dist/onixlabs-studio/browser/build-info.json' : argv[outIndex + 1],
);

/**
 * Reads a full commit hash, or null when it is not one.
 * @param {string | undefined} value The candidate.
 * @returns {string | null} The hash, lower-cased, or null.
 */
function commitHash(value) {
  const trimmed = value?.trim().toLowerCase() ?? '';
  return /^[0-9a-f]{40}$/.test(trimmed) ? trimmed : null;
}

/**
 * Asks git for the commit checked out, or null when there is no git or no repository.
 * @returns {string | null} The hash, or null.
 */
function gitHead() {
  try {
    return commitHash(
      execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: REPO,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
  } catch {
    return null;
  }
}

/**
 * Gets the build's date: SOURCE_DATE_EPOCH's when it is a number of seconds, and now otherwise.
 * @returns {string} The date, as an ISO 8601 timestamp.
 */
function buildDate() {
  const epoch = Number(env['SOURCE_DATE_EPOCH']);
  return Number.isFinite(epoch) && epoch > 0
    ? new Date(epoch * 1000).toISOString()
    : new Date().toISOString();
}

const info = {
  commit: commitHash(env['STUDIO_BUILD_COMMIT']) ?? commitHash(env['GITHUB_SHA']) ?? gitHead(),
  date: buildDate(),
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(info, null, 2)}\n`);
stdout.write(`Build info: ${info.commit ?? 'no commit'}, ${info.date}.\n`);
