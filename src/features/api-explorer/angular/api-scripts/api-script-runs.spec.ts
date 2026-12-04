import { describe, expect, it } from 'vitest';
import { ApiRequest } from '@shared/api/api-client-types';
import { ApiAssertion, ApiScriptOutcome, ApiTestReport } from '@shared/api/api-scripts';
import { ApiVariableSources } from '@shared/api/api-variables';
import {
  applyEdits,
  documentSources,
  keptReport,
  preRequestView,
  reportCounts,
  scriptFingerprint,
  scriptVariables,
  substitutedAssertions,
  testReport,
} from './api-script-runs';

/**
 * Builds a request with the fields a test cares about.
 */
function request(values: Partial<ApiRequest> = {}): ApiRequest {
  return {
    id: 'r',
    parentId: 'c',
    name: 'Login',
    method: 'GET',
    url: '{{base}}/login',
    params: [{ id: 'p', name: 'page', value: '1', enabled: true }],
    headers: [
      { id: 'h1', name: 'Accept', value: 'application/json', enabled: true },
      { id: 'h2', name: 'X-Off', value: 'no', enabled: false },
    ],
    body: { kind: 'json', text: '{"a":1}', fields: [] },
    auth: { kind: 'inherit' },
    description: '',
    ...values,
  };
}

/**
 * Builds an outcome with the fields a test cares about.
 */
function outcome(values: Partial<ApiScriptOutcome> = {}): ApiScriptOutcome {
  return {
    tests: [],
    assertions: [],
    console: [],
    consoleCut: false,
    runtime: {},
    edits: [],
    ...values,
  };
}

/**
 * Sources with a runtime, an environment that refers to a global, and a global.
 */
const SOURCES: ApiVariableSources = {
  layers: [
    { scope: 'runtime', label: '', variables: [{ name: 'token', value: 'run' }] },
    {
      scope: 'environment',
      label: 'Dev',
      variables: [
        { name: 'base', value: 'https://dev.test' },
        { name: 'key', value: '{{secret}}' },
      ],
    },
    { scope: 'global', label: '', variables: [{ name: 'secret', value: 'from-this-computer' }] },
  ],
};

describe('api script runs', () => {
  it('scriptVariables_resolveTheDocumentsScopes_andNeverAGlobal', () => {
    const values: Readonly<Record<string, string>> = scriptVariables(documentSources(SOURCES));

    expect(values).toEqual({ token: 'run', base: 'https://dev.test', key: '{{secret}}' });
  });

  it('substitutedAssertions_fillVariables_andDropDisabledRows', () => {
    const substituted: readonly ApiAssertion[] = substitutedAssertions(
      [
        { id: 'a', subject: 'res.body.url', operator: 'eq', value: '{{base}}/x', enabled: true },
        { id: 'b', subject: 'res.status', operator: 'eq', value: '{{secret}}', enabled: true },
        { id: 'c', subject: 'res.status', operator: 'eq', value: '1', enabled: false },
      ],
      documentSources(SOURCES),
    );

    expect(substituted.map((assertion: ApiAssertion): string => assertion.value)).toEqual([
      'https://dev.test/x',
      '{{secret}}',
    ]);
  });

  it('preRequestView_showsTheRequestAsWritten_withItsLiveRows', () => {
    expect(preRequestView(request())).toEqual({
      method: 'GET',
      url: '{{base}}/login',
      headers: { Accept: 'application/json' },
      query: { page: '1' },
      body: '{"a":1}',
    });
  });

  it('applyEdits_changesACopy_inOrder', () => {
    const original: ApiRequest = request();
    let id: number = 0;

    const changed: ApiRequest = applyEdits(
      original,
      [
        { kind: 'header', name: 'accept', value: 'text/plain' },
        { kind: 'header', name: 'X-Signature', value: 'sig' },
        { kind: 'header', name: 'x-signature', value: null },
        { kind: 'query', name: 'page', value: '2' },
        { kind: 'query', name: 'q', value: 'x' },
        { kind: 'url', value: 'https://other.test/' },
        { kind: 'method', value: 'post' },
        { kind: 'method', value: 'TELEPORT' },
        { kind: 'body', value: '{"b":2}' },
      ],
      (): string => `n${(id += 1)}`,
    );

    expect(changed.headers.map((field) => [field.name, field.value])).toEqual([
      ['X-Off', 'no'],
      ['accept', 'text/plain'],
    ]);
    expect(changed.params.map((field) => [field.name, field.value])).toEqual([
      ['page', '2'],
      ['q', 'x'],
    ]);
    expect(changed.url).toBe('https://other.test/');
    expect(changed.method).toBe('POST');
    expect(changed.body).toEqual({ kind: 'json', text: '{"b":2}', fields: [] });
    expect(original).toEqual(request());
  });

  it('applyEdits_setBodyOnAFormRequest_sendsItAsText', () => {
    const changed: ApiRequest = applyEdits(
      request({ body: { kind: 'form', text: '', fields: [] } }),
      [{ kind: 'body', value: 'raw' }],
      (): string => 'n',
    );

    expect(changed.body.kind).toBe('text');
  });

  it('testReport_putsThePhasesTogether', () => {
    const report: ApiTestReport | undefined = testReport({
      pre: outcome({ console: [{ level: 'log', text: 'pre' }], error: 'boom' }),
      post: outcome({
        tests: [{ name: 't', passed: true }],
        assertions: [
          {
            id: 'a',
            subject: 'res.status',
            operator: 'eq',
            expected: '200',
            passed: false,
            actual: '500',
          },
        ],
        console: [{ level: 'warn', text: 'post' }],
      }),
      notAllowed: false,
    });

    expect(report).toEqual({
      assertions: [
        {
          id: 'a',
          subject: 'res.status',
          operator: 'eq',
          expected: '200',
          passed: false,
          actual: '500',
        },
      ],
      tests: [{ name: 't', passed: true }],
      console: [
        { level: 'log', text: 'pre' },
        { level: 'warn', text: 'post' },
      ],
      errors: { pre: 'boom' },
    });
    expect(reportCounts(report!)).toEqual({ passed: 1, total: 2 });
  });

  it('testReport_withNothingRun_isUndefined', () => {
    expect(testReport({ pre: null, post: null, notAllowed: false })).toBeUndefined();
    expect(testReport({ pre: null, post: null, notAllowed: true })).toEqual({
      assertions: [],
      tests: [],
      notAllowed: true,
    });
  });

  it('keptReport_dropsTheConsoleAndWhatTheAssertionsRead', () => {
    const kept: ApiTestReport = keptReport({
      assertions: [
        {
          id: 'a',
          subject: 'res.body.token',
          operator: 'isDefined',
          expected: '',
          passed: true,
          actual: 'secret-token',
        },
      ],
      tests: [
        { name: 't', passed: true },
        { name: 'u', passed: false, message: 'expected "secret-token" to equal "x"' },
      ],
      console: [{ level: 'log', text: 'secret-token' }],
      errors: { post: 'Error: secret-token (line 2)' },
    });

    expect(JSON.stringify(kept)).not.toContain('secret-token');
    expect(kept.tests).toEqual([
      { name: 't', passed: true },
      { name: 'u', passed: false },
    ]);
    expect(kept.errors).toEqual({ post: '' });
  });

  it('scriptFingerprint_differsByPhaseAndText', async () => {
    const one: string = await scriptFingerprint('pre', 'a');

    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect(await scriptFingerprint('post', 'a')).not.toBe(one);
    expect(await scriptFingerprint('pre', 'b')).not.toBe(one);
    expect(await scriptFingerprint('pre', 'a')).toBe(one);
  });
});
