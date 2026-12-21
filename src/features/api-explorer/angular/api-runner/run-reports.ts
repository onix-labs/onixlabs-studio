// A collection run's report as a file (#1670): JUnit XML for a CI server to read, JSON for a script
// to, and HTML for a person to. Written by the API Explorer's Save Report and by the command-line
// runner alike. Machine formats first, so their words are English, as a test runner's are.

import { UNARY_ASSERTION_OPERATORS, type ApiAssertionResult } from '@shared/api/api-scripts';
import type { ApiTestResult } from '@shared/api/api-scripts';
import type { ApiRunReport, ApiRunStep } from './run-types';

/**
 * Specifies the formats a run's report is written in.
 */
export type ApiRunReportFormat = 'junit' | 'json' | 'html';

/**
 * Every {@link ApiRunReportFormat}.
 */
export const RUN_REPORT_FORMATS: readonly ApiRunReportFormat[] = ['junit', 'json', 'html'];

/**
 * The file-name ending each format is saved under.
 */
export const RUN_REPORT_EXTENSIONS: Readonly<Record<ApiRunReportFormat, string>> = {
  junit: '.junit.xml',
  json: '.run.json',
  html: '.run.html',
};

/**
 * Determines whether XML 1.0 can hold a character: not a control below space other than tab, line
 * feed and carriage return, not half of a surrogate pair standing alone, nor one of the two
 * non-characters at the top of the basic plane.
 * @param char The character: one code point.
 * @returns Returns true when it can.
 */
function isXmlChar(char: string): boolean {
  const code: number = char.codePointAt(0) ?? 0;
  const allowed: boolean = code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
  return allowed && !(code >= 0xd800 && code <= 0xdfff) && code !== 0xfffe && code !== 0xffff;
}

/**
 * Names the file a run's report is saved as: the collection's name, made safe for a file name, and
 * the format's ending.
 * @param name The collection's or folder's name.
 * @param format The format.
 * @returns Returns the file name.
 */
export function reportFileName(name: string, format: ApiRunReportFormat): string {
  const printable: string = [...name]
    .map((char: string): string => (char.charCodeAt(0) < 0x20 ? '-' : char))
    .join('');
  const base: string = printable.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'collection';
  return `${base}${RUN_REPORT_EXTENSIONS[format]}`;
}

/**
 * Writes a run's report in a format.
 * @param report The report.
 * @param format The format.
 * @returns Returns the file's text.
 */
export function writeRunReport(report: ApiRunReport, format: ApiRunReportFormat): string {
  switch (format) {
    case 'junit':
      return toJUnit(report);
    case 'json':
      return `${JSON.stringify(report, null, 2)}\n`;
    case 'html':
      return toHtml(report);
  }
}

/**
 * Escapes text for XML or HTML, in an element or in a quoted attribute; a character XML can't hold
 * is dropped.
 * @param text The text.
 * @returns Returns the escaped text.
 */
export function escapeMarkup(text: string): string {
  return [...text]
    .filter(isXmlChar)
    .join('')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Names a step as a report lists it: its folders and name, and its iteration when there were more
 * than one.
 * @param step The step.
 * @param iterations How many iterations the run made.
 * @returns Returns the name.
 */
export function stepTitle(step: ApiRunStep, iterations: number): string {
  const name: string = step.folder === '' ? step.name : `${step.folder} / ${step.name}`;
  return iterations > 1 ? `${name} (iteration ${step.iteration})` : name;
}

/**
 * Says what an assertion checked, in a line.
 * @param result The assertion's result.
 * @returns Returns the line.
 */
export function assertionLabel(result: ApiAssertionResult): string {
  return [
    result.subject,
    result.operator,
    UNARY_ASSERTION_OPERATORS.has(result.operator) ? '' : result.expected,
  ]
    .filter((part: string): boolean => part !== '')
    .join(' ');
}

/**
 * Says why an assertion failed.
 * @param result The assertion's result.
 * @returns Returns why, or an empty string when it passed.
 */
function assertionFailure(result: ApiAssertionResult): string {
  if (result.passed) {
    return '';
  }
  return result.message ?? (result.actual === undefined ? 'failed' : `found ${result.actual}`);
}

/**
 * Writes seconds as JUnit does: three places.
 * @param ms Milliseconds.
 * @returns Returns the seconds.
 */
function seconds(ms: number): string {
  return (ms / 1000).toFixed(3);
}

/**
 * Lists a step's checks as JUnit test cases: each assertion and test, or one case standing for the
 * response when it had none, so a request that got no answer still fails the build.
 * @param step The step.
 * @param suite The suite's name, which each case's class name is.
 * @returns Returns the cases' XML.
 */
function junitCases(step: ApiRunStep, suite: string): string {
  const classname: string = escapeMarkup(suite);
  const time: string = seconds(step.durationMs);
  const caseOf: (name: string, failure: string) => string = (
    name: string,
    failure: string,
  ): string =>
    failure === ''
      ? `    <testcase name="${escapeMarkup(name)}" classname="${classname}" time="${time}"/>\n`
      : `    <testcase name="${escapeMarkup(name)}" classname="${classname}" time="${time}">\n` +
        `      <failure message="${escapeMarkup(failure)}" type="AssertionError">${escapeMarkup(failure)}</failure>\n` +
        `    </testcase>\n`;
  const cases: string[] = [
    ...step.assertions.map((result: ApiAssertionResult): string =>
      caseOf(assertionLabel(result), assertionFailure(result)),
    ),
    ...step.tests.map((result: ApiTestResult): string =>
      caseOf(result.name, result.passed ? '' : (result.message ?? 'failed')),
    ),
  ];
  if (step.error !== undefined) {
    // No response, or a script that stopped: an error, not a failed check.
    cases.push(
      `    <testcase name="Request" classname="${classname}" time="${time}">\n` +
        `      <error message="${escapeMarkup(step.error)}" type="RequestError">${escapeMarkup(step.error)}</error>\n` +
        `    </testcase>\n`,
    );
  } else if (cases.length === 0) {
    cases.push(caseOf('Response', ''));
  }
  return cases.join('');
}

/**
 * Writes a run's report as JUnit XML: the run a test suite collection, each send a suite, and each
 * check a case.
 * @param report The report.
 * @returns Returns the XML.
 */
export function toJUnit(report: ApiRunReport): string {
  const suites: string[] = report.steps.map((step: ApiRunStep): string => {
    const name: string = stepTitle(step, report.iterations);
    const checks: readonly { readonly passed: boolean }[] = [...step.assertions, ...step.tests];
    const tests: number = Math.max(1, checks.length + (step.error === undefined ? 0 : 1));
    const failures: number = checks.filter(
      (check: { readonly passed: boolean }): boolean => !check.passed,
    ).length;
    return (
      `  <testsuite name="${escapeMarkup(name)}" tests="${tests}" failures="${failures}" ` +
      `errors="${step.error === undefined ? 0 : 1}" time="${seconds(step.durationMs)}">\n` +
      junitCases(step, name) +
      `  </testsuite>\n`
    );
  });
  const tests: number = report.steps.reduce(
    (sum: number, step: ApiRunStep): number =>
      sum +
      Math.max(1, step.assertions.length + step.tests.length + (step.error === undefined ? 0 : 1)),
    0,
  );
  const errors: number = report.steps.filter(
    (step: ApiRunStep): boolean => step.error !== undefined,
  ).length;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<testsuites name="${escapeMarkup(report.name)}" tests="${tests}" ` +
    `failures="${report.totals.failedChecks}" errors="${errors}" time="${seconds(report.durationMs)}" ` +
    `timestamp="${new Date(report.startedAt).toISOString()}">\n` +
    suites.join('') +
    '</testsuites>\n'
  );
}

/**
 * Says how a run ended, in words.
 * @param report The report.
 * @returns Returns the words.
 */
export function endText(report: ApiRunReport): string {
  switch (report.end) {
    case 'cancelled':
      return 'Cancelled';
    case 'stopped':
      return 'Stopped at the first failure';
    default:
      if (report.totals.requests === 0) {
        return 'Nothing ran: no request matched';
      }
      return report.totals.failedRequests === 0 ? 'Passed' : 'Failed';
  }
}

/**
 * Sums a run up in a few lines of plain text: how it ended, the counts, and what failed and why.
 * What the agent is told and what the command line prints.
 * @param report The report.
 * @returns Returns the text.
 */
export function runSummary(report: ApiRunReport): string {
  const { totals } = report;
  const failed: readonly string[] = report.steps
    .filter((step: ApiRunStep): boolean => !step.passed)
    .map((step: ApiRunStep): string => {
      const reasons: readonly string[] = [
        ...(step.error === undefined ? [] : [step.error]),
        ...step.assertions
          .filter((result: ApiAssertionResult): boolean => !result.passed)
          .map(
            (result: ApiAssertionResult): string =>
              `${assertionLabel(result)}: ${assertionFailure(result)}`,
          ),
        ...step.tests
          .filter((result: ApiTestResult): boolean => !result.passed)
          .map((result: ApiTestResult): string => `${result.name}: ${result.message ?? 'failed'}`),
      ];
      return `- ${stepTitle(step, report.iterations)} (${step.status ?? 'no response'}): ${reasons.join('; ')}`;
    });
  return [
    `${endText(report)}: ${report.name}${report.environment === null ? '' : ` against ${report.environment}`}`,
    `${totals.requests - totals.failedRequests}/${totals.requests} requests passed, ` +
      `${totals.checks - totals.failedChecks}/${totals.checks} checks passed, ` +
      `${report.iterations} iteration${report.iterations === 1 ? '' : 's'}, ${Math.round(report.durationMs)} ms`,
    ...(report.skipped.length === 0
      ? []
      : [
          `Not supported by the runner (event streams, WebSockets and gRPC calls): ${report.skipped.join(', ')}`,
        ]),
    ...failed,
  ].join('\n');
}

/**
 * Writes one step as a row of the HTML report, with what failed beneath it.
 * @param step The step.
 * @param iterations How many iterations the run made.
 * @returns Returns the HTML.
 */
function htmlRow(step: ApiRunStep, iterations: number): string {
  const checks: readonly string[] = [
    ...step.assertions.map(
      (result: ApiAssertionResult): string =>
        `<li class="${result.passed ? 'pass' : 'fail'}">${escapeMarkup(assertionLabel(result))}` +
        `${result.passed ? '' : ` — ${escapeMarkup(assertionFailure(result))}`}</li>`,
    ),
    ...step.tests.map(
      (result: ApiTestResult): string =>
        `<li class="${result.passed ? 'pass' : 'fail'}">${escapeMarkup(result.name)}` +
        `${result.passed ? '' : ` — ${escapeMarkup(result.message ?? 'failed')}`}</li>`,
    ),
    ...(step.error === undefined ? [] : [`<li class="fail">${escapeMarkup(step.error)}</li>`]),
  ];
  return (
    `<tr class="${step.passed ? 'pass' : 'fail'}">` +
    `<td>${step.passed ? 'Passed' : 'Failed'}</td>` +
    `<td>${escapeMarkup(step.method)}</td>` +
    `<td>${escapeMarkup(stepTitle(step, iterations))}<div class="url">${escapeMarkup(step.url)}</div>` +
    `${checks.length === 0 ? '' : `<ul>${checks.join('')}</ul>`}</td>` +
    `<td>${step.status === null ? '—' : `${step.status} ${escapeMarkup(step.statusText)}`}</td>` +
    `<td>${step.durationMs} ms</td>` +
    '</tr>'
  );
}

/**
 * Writes a run's report as a page that stands alone: no script, no outside style, every value
 * escaped.
 * @param report The report.
 * @returns Returns the HTML.
 */
export function toHtml(report: ApiRunReport): string {
  const title: string = escapeMarkup(`${report.name}: ${endText(report)}`);
  const { totals } = report;
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    `<title>${title}</title>`,
    '<style>',
    'body{font:14px/1.45 system-ui,sans-serif;margin:2rem;color:#1d1d1f}',
    'table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.4rem .6rem;border-bottom:1px solid #ddd;vertical-align:top}',
    'tr.fail td:first-child,li.fail{color:#b3261e}tr.pass td:first-child,li.pass{color:#1e7b34}',
    '.url{color:#666;font-size:12px;word-break:break-all}ul{margin:.3rem 0 0;padding-left:1.1rem}',
    '</style></head><body>',
    `<h1>${title}</h1>`,
    `<p>${escapeMarkup(report.environment === null ? 'No environment' : `Environment: ${report.environment}`)} · ` +
      `${new Date(report.startedAt).toISOString()} · ${Math.round(report.durationMs)} ms</p>`,
    `<p>${totals.requests - totals.failedRequests}/${totals.requests} requests passed, ` +
      `${totals.checks - totals.failedChecks}/${totals.checks} checks passed.</p>`,
    '<table><thead><tr><th>Result</th><th>Method</th><th>Request</th><th>Status</th><th>Time</th></tr></thead><tbody>',
    ...report.steps.map((step: ApiRunStep): string => htmlRow(step, report.iterations)),
    '</tbody></table>',
    '</body></html>',
    '',
  ].join('\n');
}
