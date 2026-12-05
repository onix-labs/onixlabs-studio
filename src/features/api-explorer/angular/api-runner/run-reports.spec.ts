import type { ApiAssertionResult } from '@shared/api/api-scripts';
import { totalsOf } from './collection-run';
import {
  assertionLabel,
  endText,
  escapeMarkup,
  reportFileName,
  runSummary,
  stepTitle,
  toHtml,
  toJUnit,
  writeRunReport,
} from './run-reports';
import type { ApiRunReport, ApiRunStep } from './run-types';
import { aStep } from './run.testing';

/**
 * A failing assertion whose found value would break markup unescaped.
 */
const FAILED: ApiAssertionResult = {
  id: 'a1',
  subject: 'res.body.name',
  operator: 'eq',
  expected: 'Ann',
  passed: false,
  actual: '<b>"Bob" & co</b>',
};

/**
 * Builds a report of some steps.
 * @param steps The steps.
 * @param values The fields that differ.
 * @returns Returns the report.
 */
function reportOf(steps: readonly ApiRunStep[], values: Partial<ApiRunReport> = {}): ApiRunReport {
  return {
    name: 'Shop',
    environment: 'Local',
    startedAt: Date.UTC(2026, 11, 5, 10, 0, 0),
    durationMs: 1234,
    iterations: 1,
    steps,
    skipped: [],
    end: 'finished',
    totals: totalsOf(steps),
    ...values,
  };
}

/**
 * Two steps: one that passed a check, one with a failed check, and one that got no response.
 */
const STEPS: readonly ApiRunStep[] = [
  aStep({ name: 'Log In', assertions: [{ ...FAILED, passed: true, id: 'ok' }] }),
  aStep({
    name: 'Orders <list>',
    folder: 'Shop',
    assertions: [FAILED],
    tests: [{ name: 'has items', passed: false, message: 'expected 0 to be above 0' }],
    passed: false,
  }),
  aStep({ name: 'Down', status: null, statusText: '', error: 'ECONNREFUSED', passed: false }),
];

describe('run-reports', () => {
  it('toJUnit_writesASuiteASend_andACaseACheck', () => {
    const xml: string = toJUnit(reportOf(STEPS));

    expect(xml).toMatch(
      /^<\?xml version="1.0" encoding="UTF-8"\?>\n<testsuites name="Shop" tests="4" failures="2" errors="1" time="1.234" timestamp="2026-12-05T10:00:00.000Z">/,
    );
    expect(xml.match(/<testsuite /g)).toHaveLength(3);
    expect(xml.match(/<testcase /g)).toHaveLength(4);
  });

  it('toJUnit_escapesWhatItQuotes', () => {
    const xml: string = toJUnit(reportOf(STEPS));

    expect(xml).toContain('name="Shop / Orders &lt;list&gt;"');
    expect(xml).toContain('message="found &lt;b&gt;&quot;Bob&quot; &amp; co&lt;/b&gt;"');
    expect(xml).not.toContain('<b>');
  });

  it('toJUnit_reportsNoResponseAsAnError', () => {
    expect(toJUnit(reportOf(STEPS))).toContain(
      '<error message="ECONNREFUSED" type="RequestError">ECONNREFUSED</error>',
    );
  });

  it('toJUnit_givesASendWithNoChecksOnePassingCase', () => {
    const xml: string = toJUnit(reportOf([aStep()]));

    expect(xml).toContain('<testcase name="Response" classname="Orders" time="0.012"/>');
  });

  it('writeRunReport_json_isTheReportItself', () => {
    const report: ApiRunReport = reportOf(STEPS);

    expect(JSON.parse(writeRunReport(report, 'json'))).toEqual(report);
  });

  it('writeRunReport_html_isAPageWithEveryValueEscaped', () => {
    const html: string = writeRunReport(reportOf(STEPS), 'html');

    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('Orders &lt;list&gt;');
    expect(html).toContain('found &lt;b&gt;');
    expect(html).not.toContain('<script');
    expect(html).toContain('1/3 requests passed');
  });

  it('toHtml_withNoEnvironment_saysSo', () => {
    expect(toHtml(reportOf([], { environment: null }))).toContain('No environment');
  });

  it('writeRunReport_junit_isToJUnit', () => {
    const report: ApiRunReport = reportOf(STEPS);

    expect(writeRunReport(report, 'junit')).toBe(toJUnit(report));
  });

  it('escapeMarkup_dropsALoneSurrogate_butKeepsAPair', () => {
    const lone: string = String.fromCharCode(0xd83d);

    expect(escapeMarkup(`a${lone}b\u{1F600}`)).toBe('ab\u{1F600}');
  });

  it('escapeMarkup_dropsWhatXmlCantHold', () => {
    expect(escapeMarkup(`a${String.fromCharCode(1)}b\tc'`)).toBe('ab\tc&#39;');
  });

  it('stepTitle_namesTheIteration_onlyWhenThereWereMore', () => {
    const step: ApiRunStep = aStep({ folder: 'Shop', iteration: 2 });

    expect(stepTitle(step, 1)).toBe('Shop / Orders');
    expect(stepTitle(step, 3)).toBe('Shop / Orders (iteration 2)');
  });

  it('assertionLabel_leavesOutTheValueOfAUnaryCheck', () => {
    expect(assertionLabel({ ...FAILED, operator: 'isJson', expected: '' })).toBe(
      'res.body.name isJson',
    );
  });

  it('runSummary_saysTheCountsAndWhatFailed', () => {
    const summary: string = runSummary(reportOf(STEPS, { skipped: ['Feed'] }));

    expect(summary.split('\n')).toEqual([
      'Failed: Shop against Local',
      '1/3 requests passed, 1/3 checks passed, 1 iteration, 1234 ms',
      'Not supported by the runner (event streams, WebSockets and gRPC calls): Feed',
      '- Shop / Orders <list> (200): res.body.name eq Ann: found <b>"Bob" & co</b>; has items: expected 0 to be above 0',
      '- Down (no response): ECONNREFUSED',
    ]);
  });

  it.each([
    ['finished', [aStep()], 'Passed'],
    ['finished', [], 'Nothing ran: no request matched'],
    ['finished', [aStep({ passed: false })], 'Failed'],
    ['stopped', [], 'Stopped at the first failure'],
    ['cancelled', [], 'Cancelled'],
  ] as const)('endText_%s', (end, steps, expected: string) => {
    expect(endText(reportOf(steps, { end }))).toBe(expected);
  });

  it('reportFileName_makesTheNameSafe_andAddsTheFormatsEnding', () => {
    expect(reportFileName('Shop: v2/beta', 'junit')).toBe('Shop- v2-beta.junit.xml');
    expect(reportFileName('  ', 'html')).toBe('collection.run.html');
  });
});
