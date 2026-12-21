// The shapes of a collection run (#1670): what is run, how, and what it came to. Shared by the API
// Explorer's runner and the command-line one, which report the same thing the same way. Kept free of
// Angular and of Node, so both can use it.

import type { ApiRequest, HttpOutcome } from '@shared/api/api-client-types';
import type { ApiAssertionResult, ApiTestReport, ApiTestResult } from '@shared/api/api-scripts';

/**
 * The most iterations a run may make.
 */
export const MAX_RUN_ITERATIONS: number = 1000;

/**
 * The longest a run may wait between requests, in milliseconds.
 */
export const MAX_RUN_DELAY_MS: number = 60_000;

/**
 * Defines one row of a data file: the variables an iteration sees, by name.
 */
export type ApiRunRow = Readonly<Record<string, string>>;

/**
 * Defines one request a run sends, and where it sits.
 */
export interface ApiRunEntry {
  /**
   * Gets the request.
   */
  readonly request: ApiRequest;

  /**
   * Gets the names of the folders it is in below the folder that was run, outermost first.
   */
  readonly folders: readonly string[];
}

/**
 * Defines what a run sends, in order, and what it leaves out.
 */
export interface ApiRunPlan {
  /**
   * Gets the name of the collection or folder that was run.
   */
  readonly name: string;

  /**
   * Gets the requests to send, in the tree's order.
   */
  readonly entries: readonly ApiRunEntry[];

  /**
   * Gets the requests left out because the runner doesn't send them (event streams and WebSockets,
   * which stay open, and gRPC calls), by name.
   */
  readonly skipped: readonly string[];
}

/**
 * Defines how a run goes.
 */
export interface ApiRunOptions {
  /**
   * Gets how many times the requests are sent; ignored when there is data, which sends them once a
   * row.
   */
  readonly iterations: number;

  /**
   * Gets how long to wait between requests, in milliseconds.
   */
  readonly delayMs: number;

  /**
   * Gets a value indicating whether the run stops at the first request that fails.
   */
  readonly bail: boolean;

  /**
   * Gets the tags a request needs one of to be sent; empty for every request.
   */
  readonly tags: readonly string[];

  /**
   * Gets the rows of a data file, one iteration each, or undefined for none.
   */
  readonly data?: readonly ApiRunRow[];
}

/**
 * Defines what sending one request came to, as the one sending it reports it.
 */
export interface ApiRunSent {
  /**
   * Gets the outcome of the send.
   */
  readonly outcome: HttpOutcome;

  /**
   * Gets how its tests and scripts came out, or undefined when it had none.
   */
  readonly report?: ApiTestReport;

  /**
   * Gets the address it went to, as it may be shown: a secret's value masked.
   */
  readonly url: string;

  /**
   * Gets the method it went with.
   */
  readonly method: string;
}

/**
 * Defines what happened to one request in one iteration of a run.
 */
export interface ApiRunStep {
  /**
   * Gets which iteration it was, from one.
   */
  readonly iteration: number;

  /**
   * Gets the identifier of the request.
   */
  readonly requestId: string;

  /**
   * Gets the request's name.
   */
  readonly name: string;

  /**
   * Gets the folders it is in below the one that was run, joined with ` / `.
   */
  readonly folder: string;

  /**
   * Gets the method it went with.
   */
  readonly method: string;

  /**
   * Gets the address it went to, as it may be shown.
   */
  readonly url: string;

  /**
   * Gets the status of the response, or null when there was none.
   */
  readonly status: number | null;

  /**
   * Gets the status text of the response, or an empty string.
   */
  readonly statusText: string;

  /**
   * Gets how long it took, in milliseconds.
   */
  readonly durationMs: number;

  /**
   * Gets why it got no response, or why its checks couldn't be made, or undefined.
   */
  readonly error?: string;

  /**
   * Gets how each of its assertions came out.
   */
  readonly assertions: readonly ApiAssertionResult[];

  /**
   * Gets how each of its script's tests came out.
   */
  readonly tests: readonly ApiTestResult[];

  /**
   * Gets a value indicating whether it passed: a response came, every check passed, and no script
   * stopped.
   */
  readonly passed: boolean;
}

/**
 * Specifies how a run ended: it sent everything, it stopped at a failure, or it was cancelled.
 */
export type ApiRunEnd = 'finished' | 'stopped' | 'cancelled';

/**
 * Defines the counts a run's summary shows.
 */
export interface ApiRunTotals {
  /**
   * Gets how many sends there were.
   */
  readonly requests: number;

  /**
   * Gets how many of them failed.
   */
  readonly failedRequests: number;

  /**
   * Gets how many checks (assertions and tests) were made.
   */
  readonly checks: number;

  /**
   * Gets how many of them failed.
   */
  readonly failedChecks: number;
}

/**
 * Defines what a run came to: every send, in order, and how it ended.
 */
export interface ApiRunReport {
  /**
   * Gets the name of the collection or folder that was run.
   */
  readonly name: string;

  /**
   * Gets the name of the environment it ran against, or null for none.
   */
  readonly environment: string | null;

  /**
   * Gets when it started, in epoch milliseconds.
   */
  readonly startedAt: number;

  /**
   * Gets how long it took, in milliseconds.
   */
  readonly durationMs: number;

  /**
   * Gets how many iterations it was to make.
   */
  readonly iterations: number;

  /**
   * Gets every send, in the order they were made.
   */
  readonly steps: readonly ApiRunStep[];

  /**
   * Gets the requests that weren't sent because they can't be, by name.
   */
  readonly skipped: readonly string[];

  /**
   * Gets how it ended, or undefined while it is still going.
   */
  readonly end?: ApiRunEnd;

  /**
   * Gets the counts.
   */
  readonly totals: ApiRunTotals;
}
