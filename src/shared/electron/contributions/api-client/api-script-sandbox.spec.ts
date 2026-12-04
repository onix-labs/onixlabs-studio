import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApiAssertion, ApiScriptOutcome, ApiScriptRun } from '@shared/api/api-scripts';
import { cryptoHelper, runScriptInSandbox } from './api-script-sandbox';

/**
 * Builds a run with the fields a test cares about.
 * @param values What differs from an empty post-response run.
 * @returns Returns the run.
 */
function run(values: Partial<ApiScriptRun> = {}): ApiScriptRun {
  return {
    phase: 'post',
    script: '',
    request: {
      method: 'GET',
      url: 'https://api.test/items',
      headers: { Accept: 'application/json' },
      query: {},
      body: null,
    },
    response: {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      body: '{"token":"abc","items":[1,2,3]}',
      responseTime: 42,
    },
    variables: { base_url: 'https://api.test' },
    assertions: [],
    ...values,
  };
}

/**
 * Runs a script after a response.
 * @param script The script.
 * @returns Returns a promise resolving what it came to.
 */
function post(script: string): Promise<ApiScriptOutcome> {
  return runScriptInSandbox(run({ script }));
}

describe('runScriptInSandbox', () => {
  describe('the script API', () => {
    it('test_withPassingAndFailingExpectations_recordsEachTest', async () => {
      const outcome: ApiScriptOutcome = await post(`
        test('status is 200', () => expect(res.status).to.equal(200));
        test('status is 404', () => expect(res.status).to.equal(404));
      `);

      expect(outcome.tests).toEqual([
        { name: 'status is 200', passed: true },
        { name: 'status is 404', passed: false, message: 'expected 200 to equal 404' },
      ]);
    });

    it('expect_chaiSubset_passesEachFormItKnows', async () => {
      const outcome: ApiScriptOutcome = await post(`
        const body = res.json();
        test('all', () => {
          expect(body).to.have.property('token', 'abc');
          expect(body.items).to.have.length(3);
          expect(body.items).to.include(2);
          expect(body.items).to.eql([1, 2, 3]);
          expect(body).to.deep.equal({ token: 'abc', items: [1, 2, 3] });
          expect(res.responseTime).to.be.below(1000);
          expect(res.status).to.be.at.least(200);
          expect(res.status).to.be.within(200, 299);
          expect(res.header('Content-Type')).to.match(/json/);
          expect(body.token).to.be.a('string');
          expect(body.items).to.be.an('array');
          expect(body.missing).to.be.undefined;
          expect(body.token).to.exist;
          expect(true).to.be.true;
          expect([]).to.be.empty;
          expect(res.status).to.not.equal(500);
          expect(res.status).to.be.oneOf([200, 201]);
        });
      `);

      expect(outcome.tests).toEqual([{ name: 'all', passed: true }]);
      expect(outcome.error).toBeUndefined();
    });

    it('variablesSet_returnsRuntimeVariables_forChaining', async () => {
      const outcome: ApiScriptOutcome = await post(`
        variables.set('token', res.json().token);
        variables.set('url', variables.replaceIn('{{base_url}}/next/{{missing}}'));
      `);

      expect(outcome.runtime).toEqual({ token: 'abc', url: 'https://api.test/next/{{missing}}' });
    });

    it('variablesGet_readsTheRunsVariables_andWhatTheScriptSet', async () => {
      const outcome: ApiScriptOutcome = await post(`
        variables.set('a', '1');
        console.log(variables.get('base_url'), variables.get('a'), variables.get('nope'));
      `);

      expect(outcome.console).toEqual([{ level: 'log', text: 'https://api.test 1 undefined' }]);
    });

    it('console_capturesEachLevel', async () => {
      const outcome: ApiScriptOutcome = await post(`
        console.log('a', 1, { b: 2 }); console.info('i'); console.warn('w'); console.error('e');
      `);

      expect(outcome.console).toEqual([
        { level: 'log', text: 'a 1 {"b":2}' },
        { level: 'info', text: 'i' },
        { level: 'warn', text: 'w' },
        { level: 'error', text: 'e' },
      ]);
    });

    it('console_overTheCap_keepsTheFirstLinesAndSaysItCut', async () => {
      const outcome: ApiScriptOutcome = await post(
        `for (let i = 0; i < 1000; i++) console.log('x'.repeat(5000));`,
      );

      expect(outcome.console.length).toBe(200);
      expect(outcome.console[0].text.length).toBeLessThanOrEqual(2001);
      expect(outcome.consoleCut).toBe(true);
    });

    it('preRequest_setters_returnTheEditsInOrder', async () => {
      const outcome: ApiScriptOutcome = await runScriptInSandbox(
        run({
          phase: 'pre',
          response: undefined,
          script: `
            req.setHeader('X-Signature', crypto.hmac('sha256', 'key', req.method + req.url));
            req.removeHeader('accept');
            req.setQuery('page', 2);
            req.setUrl(req.url + '/v2');
            req.setMethod('post');
            req.setBody({ hello: 'world' });
            console.log(req.header('x-signature') !== undefined, Object.keys(req.headers).join());
          `,
        }),
      );

      expect(outcome.edits).toEqual([
        {
          kind: 'header',
          name: 'X-Signature',
          value: createHmac('sha256', 'key').update('GEThttps://api.test/items').digest('hex'),
        },
        { kind: 'header', name: 'accept', value: null },
        { kind: 'query', name: 'page', value: '2' },
        { kind: 'url', value: 'https://api.test/items/v2' },
        { kind: 'method', value: 'POST' },
        { kind: 'body', value: '{"hello":"world"}' },
      ]);
      expect(outcome.console[0].text).toBe('true X-Signature');
    });

    it('postResponse_hasNoSetters_soItCantChangeWhatWasSent', async () => {
      const outcome: ApiScriptOutcome = await post(`req.setHeader('a', 'b');`);

      expect(outcome.edits).toEqual([]);
      expect(outcome.error).toContain('TypeError');
    });

    it('cryptoHelpers_hashEncodeAndMakeIdentifiers', async () => {
      const outcome: ApiScriptOutcome = await post(`
        console.log(crypto.sha256('abc'));
        console.log(crypto.sha256('abc', 'base64'));
        console.log(crypto.base64Encode('hé'), crypto.base64Decode('aMOp'));
        console.log(/^[0-9a-f-]{36}$/.test(crypto.randomUUID()));
      `);

      expect(outcome.console.map((line: { readonly text: string }): string => line.text)).toEqual([
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
        'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=',
        'aMOp hé',
        'true',
      ]);
    });

    it('cryptoHelper_withAnUnknownHash_throws', () => {
      expect(() => cryptoHelper(['hmac', 'whirlpool', 'k', 't'])).toThrow(/crypto\.hmac/);
    });

    it('anUncaughtError_reportsItWithItsLine_andKeepsWhatRanBefore', async () => {
      const outcome: ApiScriptOutcome = await post(
        `test('first', () => {});\nvariables.set('kept', 'yes');\nthrow new Error('boom');`,
      );

      expect(outcome.error).toBe('Error: boom (line 3)');
      expect(outcome.tests).toEqual([{ name: 'first', passed: true }]);
      expect(outcome.runtime).toEqual({ kept: 'yes' });
    });

    it('anAsyncTest_isRecordedOnceItSettles', async () => {
      const outcome: ApiScriptOutcome = await post(
        `test('later', async () => { await null; expect(1).to.equal(2); });`,
      );

      expect(outcome.tests).toEqual([
        { name: 'later', passed: false, message: 'expected 1 to equal 2' },
      ]);
    });
  });

  describe('the sandbox refuses', () => {
    it('require_isNotDefined', async () => {
      const outcome: ApiScriptOutcome = await post(`require('fs')`);

      expect(outcome.error).toContain('ReferenceError');
      expect(outcome.error).toContain('require');
    });

    it('process_isNotDefined', async () => {
      const outcome: ApiScriptOutcome = await post(`process.env.HOME`);

      expect(outcome.error).toContain("ReferenceError: 'process' is not defined");
    });

    it('fs_andNodeGlobals_areNotDefined', async () => {
      const outcome: ApiScriptOutcome = await post(`
        console.log([typeof fs, typeof require, typeof process, typeof module, typeof Buffer,
          typeof fetch, typeof XMLHttpRequest, typeof setTimeout, typeof setInterval,
          typeof __log, typeof __crypto, typeof __input, typeof globalThis.std,
          typeof globalThis.os].join());
      `);

      expect(outcome.console[0].text).toBe(new Array(14).fill('undefined').join());
    });

    it('anImport_cannotLoadAModule', async () => {
      const outcome: ApiScriptOutcome = await post(`import fs from 'fs';`);

      expect(outcome.error).toBe("ReferenceError: could not load module 'fs'");
    });

    it('aDynamicImport_cannotLoadAModule', async () => {
      const outcome: ApiScriptOutcome = await post(
        `import('fs').then(() => console.log('loaded'), (error) => console.log(error.message));`,
      );

      expect(outcome.console).toEqual([{ level: 'log', text: "could not load module 'fs'" }]);
    });

    it('aScriptThatNeverEnds_isStoppedAtTheTimeLimit', async () => {
      const started: number = Date.now();

      const outcome: ApiScriptOutcome = await runScriptInSandbox(
        run({ script: 'while (true) {}' }),
        {
          timeMs: 200,
          memoryBytes: 32 * 1024 * 1024,
        },
      );

      expect(outcome.error).toBe('The script ran for longer than 0.2 s and was stopped.');
      expect(Date.now() - started).toBeLessThan(2000);
    });

    it('aScriptThatTakesTooMuchMemory_isStoppedAtTheMemoryLimit', async () => {
      const outcome: ApiScriptOutcome = await post(`'x'.repeat(64 * 1024 * 1024).length`);

      expect(outcome.error).toBe('The script used more than 32 MB and was stopped.');
    });

    it('aScriptThatRecursesForEver_isStoppedWithAStackOverflow', async () => {
      const outcome: ApiScriptOutcome = await post(`function f() { return f(); } f();`);

      expect(outcome.error).toContain('stack overflow');
    });

    it('aCatastrophicRegexInAScript_isStoppedAtTheTimeLimit', async () => {
      const outcome: ApiScriptOutcome = await runScriptInSandbox(
        run({ script: `/^(a+)+$/.test('a'.repeat(40) + '!')` }),
        { timeMs: 200, memoryBytes: 32 * 1024 * 1024 },
      );

      expect(outcome.error).toBe('The script ran for longer than 0.2 s and was stopped.');
    });

    it('aHugeArgumentToACryptoHelper_isRefused_atOnce', async () => {
      const started: number = Date.now();

      const outcome: ApiScriptOutcome = await post(
        `const s = 'x'.repeat(8e6); for (let i = 0; i < 1000; i++) crypto.hmac('sha256', s, s);`,
      );

      expect(outcome.error).toContain('1 MiB');
      expect(Date.now() - started).toBeLessThan(3000);
    });

    it('aLoopOfCryptoCalls_isStoppedAtTheTimeLimit_evenWhenItCatchesTheRefusal', async () => {
      const started: number = Date.now();

      const outcome: ApiScriptOutcome = await runScriptInSandbox(
        run({
          script: `const s = 'x'.repeat(1024 * 1024);
            while (true) { try { crypto.base64Encode(s); crypto.sha256(s); } catch (e) {} }`,
        }),
        { timeMs: 300, memoryBytes: 32 * 1024 * 1024 },
      );

      expect(outcome.error).toBe('The script ran for longer than 0.3 s and was stopped.');
      expect(Date.now() - started).toBeLessThan(3000);
    });

    it('aLoopOfHugeConsoleLines_stopsCopyingOnceTheConsoleIsFull', async () => {
      const started: number = Date.now();

      const outcome: ApiScriptOutcome = await runScriptInSandbox(
        run({ script: `const s = 'x'.repeat(14e6); while (true) console.log(s);` }),
        { timeMs: 300, memoryBytes: 32 * 1024 * 1024 },
      );

      expect(outcome.error).toBe('The script ran for longer than 0.3 s and was stopped.');
      expect(outcome.console.length).toBeLessThanOrEqual(200);
      expect(Date.now() - started).toBeLessThan(3000);
    });

    it('aLineThatGetsPastThePreludesCut_isNeverCopiedOut', async () => {
      const outcome: ApiScriptOutcome = await post(
        `String.prototype.slice = function () { return this; }; console.log('x'.repeat(8e6));`,
      );

      expect(outcome.console).toEqual([
        { level: 'log', text: '(a line of 8000001 characters, too long to show)' },
      ]);
      expect(outcome.consoleCut).toBe(true);
    });

    it('aHeaderWithALineBreakOrABadName_isDropped', async () => {
      const outcome: ApiScriptOutcome = await runScriptInSandbox(
        run({
          phase: 'pre',
          response: undefined,
          script: `req.setHeader('X-Ok', 'fine'); req.setHeader('X-Bad', 'a\\r\\nInjected: 1');
            req.setHeader('Bad Name', 'x');`,
        }),
      );

      expect(outcome.edits).toEqual([{ kind: 'header', name: 'X-Ok', value: 'fine' }]);
    });

    it('eachRun_getsAFreshContext', async () => {
      await post(`globalThis.leak = 'left behind';`);

      const outcome: ApiScriptOutcome = await post(`console.log(typeof globalThis.leak)`);

      expect(outcome.console[0].text).toBe('undefined');
    });
  });

  describe('assertions', () => {
    /**
     * Builds an assertion.
     */
    function assertion(values: Partial<ApiAssertion>): ApiAssertion {
      return {
        id: 'a',
        subject: 'res.status',
        operator: 'eq',
        value: '200',
        enabled: true,
        ...values,
      };
    }

    it('assertions_areCheckedWithoutAScript', async () => {
      const outcome: ApiScriptOutcome = await runScriptInSandbox(
        run({ assertions: [assertion({}), assertion({ id: 'b', value: '201' })] }),
      );

      expect(
        outcome.assertions.map((result: { readonly passed: boolean }) => result.passed),
      ).toEqual([true, false]);
    });

    it('matches_runsThePatternInTheSandbox', async () => {
      const outcome: ApiScriptOutcome = await runScriptInSandbox(
        run({
          assertions: [
            assertion({ subject: 'res.body.token', operator: 'matches', value: '/^ABC$/i' }),
            assertion({ id: 'b', subject: 'res.body.token', operator: 'matches', value: '(' }),
          ],
        }),
      );

      expect(outcome.assertions[0].passed).toBe(true);
      expect(outcome.assertions[1].message).toBe('The pattern is not a valid regular expression.');
    });

    it('matches_withACatastrophicPattern_doesNotHang', async () => {
      const started: number = Date.now();

      const outcome: ApiScriptOutcome = await runScriptInSandbox(
        run({
          response: { ...run().response!, body: JSON.stringify({ name: `${'a'.repeat(40)}!` }) },
          assertions: [
            assertion({ subject: 'res.body.name', operator: 'matches', value: '^(a+)+$' }),
            assertion({
              id: 'b',
              subject: 'res.body.name',
              operator: 'matches',
              value: '^(a|a)*$',
            }),
          ],
        }),
      );

      expect(outcome.assertions.map((result) => result.message)).toEqual([
        'The pattern took too long and was stopped.',
        'The pattern took too long and was stopped.',
      ]);
      expect(Date.now() - started).toBeLessThan(3000);
    });
  });
});
