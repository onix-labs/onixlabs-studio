import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  Signal,
} from '@angular/core';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Icon } from '@shared/angular/icons/icon';
import {
  ApiAssertionResult,
  ApiScriptPhase,
  ApiTestReport,
  ApiTestResult,
  UNARY_ASSERTION_OPERATORS,
} from '@shared/api/api-scripts';
import { OPERATOR_LABELS } from '../api-tests-editor/api-tests-editor';

/**
 * Defines one line of the results: an assertion or a test, and how it came out.
 */
interface ResultLine {
  /**
   * Gets what was checked, in words.
   */
  readonly label: string;

  /**
   * Gets whether it passed.
   */
  readonly passed: boolean;

  /**
   * Gets why it failed, or what was found, or an empty string.
   */
  readonly detail: string;
}

/**
 * Represents the results of a request's latest send: each assertion and each test, passed or failed;
 * why a script stopped; whether the scripts were held back; and what the scripts wrote to their
 * consoles. Shown in the response pane in place of the body.
 */
@Component({
  selector: 'app-api-test-results',
  imports: [AppIcon],
  templateUrl: './api-test-results.html',
  styleUrl: './api-test-results.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiTestResults {
  /**
   * Gets the results.
   */
  public readonly report: InputSignal<ApiTestReport> = input.required<ApiTestReport>();

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the texts of the results, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<'notAllowed' | 'unread' | 'none' | 'console' | 'pre' | 'post' | 'found', string>
  > = {
    notAllowed: $localize`:Shown when a request's scripts did not run because the user did not allow them:The scripts didn't run: they weren't allowed. They'll be asked about again at the next send.`,
    unread: $localize`:Shown when a request's scripts did not run because they are too long to show in a question and have not been read:The scripts didn't run: they're too long to show in a question. Read them in this request's Scripts tab, then send again.`,
    none: $localize`:Shown when a send ran scripts that made no assertions or tests:Nothing was checked.`,
    console: $localize`:Heading of what a request's scripts wrote to their console:Console`,
    pre: $localize`:Before why a request's pre-request script stopped:The pre-request script stopped:`,
    post: $localize`:Before why a request's post-response script stopped:The post-response script stopped:`,
    found: $localize`:Before the value an assertion found:found`,
  };

  /**
   * Gets each assertion and test as a line.
   */
  protected readonly lines: Signal<readonly ResultLine[]> = computed((): readonly ResultLine[] => [
    ...this.report().assertions.map((result: ApiAssertionResult): ResultLine => ({
      label: [
        result.subject,
        OPERATOR_LABELS[result.operator],
        UNARY_ASSERTION_OPERATORS.has(result.operator) ? '' : result.expected,
      ]
        .filter((part: string): boolean => part !== '')
        .join(' '),
      passed: result.passed,
      detail:
        result.message ??
        (result.passed || result.actual === undefined ? '' : `${this.text.found} ${result.actual}`),
    })),
    ...this.report().tests.map((result: ApiTestResult): ResultLine => ({
      label: result.name,
      passed: result.passed,
      detail: result.message ?? '',
    })),
  ]);

  /**
   * Gets why each script that stopped did, with what to call it.
   */
  protected readonly errors: Signal<
    readonly { readonly label: string; readonly reason: string }[]
  > = computed((): readonly { readonly label: string; readonly reason: string }[] => {
    const errors: Readonly<Partial<Record<ApiScriptPhase, string>>> = this.report().errors ?? {};
    return (['pre', 'post'] as const)
      .filter((phase: ApiScriptPhase): boolean => errors[phase] !== undefined)
      .map((phase: ApiScriptPhase): { readonly label: string; readonly reason: string } => ({
        label: phase === 'pre' ? this.text.pre : this.text.post,
        reason: errors[phase] ?? '',
      }));
  });
}
