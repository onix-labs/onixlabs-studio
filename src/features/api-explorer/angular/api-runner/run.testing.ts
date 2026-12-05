// What the collection runner's specs (#1670) build their requests, sends and steps from.

import type { ApiRequest, HttpOutcome } from '@shared/api/api-client-types';
import type { ApiRunSent, ApiRunStep } from './run-types';

/**
 * Builds a saved request.
 * @param values The fields that differ from a plain GET.
 * @returns Returns the request.
 */
export function aRequest(values: Partial<ApiRequest> & Pick<ApiRequest, 'id'>): ApiRequest {
  return {
    parentId: 'shop',
    name: values.id,
    method: 'GET',
    url: `https://api.example.com/${values.id}`,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
    ...values,
  };
}

/**
 * Builds a response outcome.
 * @param status The status.
 * @param totalMs How long it took.
 * @returns Returns the outcome.
 */
export function aResponse(status: number = 200, totalMs: number = 12): HttpOutcome {
  return {
    kind: 'response',
    id: 'r',
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: {},
    body: '{}',
    sizeBytes: 2,
    finalUrl: 'https://api.example.com',
    redirected: false,
    timings: { firstByteMs: 1, totalMs },
  };
}

/**
 * Builds what a send came to.
 * @param outcome The outcome.
 * @param report How its checks came out.
 * @returns Returns the send.
 */
export function aSend(
  outcome: HttpOutcome = aResponse(),
  report?: ApiRunSent['report'],
): ApiRunSent {
  return {
    outcome,
    ...(report === undefined ? {} : { report }),
    url: 'https://api.example.com/r',
    method: 'GET',
  };
}

/**
 * Builds a step of a run.
 * @param values The fields that differ from a passing GET.
 * @returns Returns the step.
 */
export function aStep(values: Partial<ApiRunStep> = {}): ApiRunStep {
  return {
    iteration: 1,
    requestId: 'r',
    name: 'Orders',
    folder: '',
    method: 'GET',
    url: 'https://api.example.com/orders',
    status: 200,
    statusText: 'OK',
    durationMs: 12,
    assertions: [],
    tests: [],
    passed: true,
    ...values,
  };
}
