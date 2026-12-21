import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { Checkbox } from '@shared/angular/components/forms/checkbox/checkbox';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import {
  TextField,
  TextFieldCompleter,
  TextFieldCompletion,
  TextFieldCompletions,
} from '@shared/angular/components/forms/text-field/text-field';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Icon } from '@shared/angular/icons/icon';
import {
  API_ASSERTION_OPERATORS,
  ApiAssertion,
  ApiAssertionOperator,
  ApiAssertionResult,
  isAssertionOperator,
  UNARY_ASSERTION_OPERATORS,
} from '@shared/api/api-scripts';

/**
 * What each operator is called in its picker.
 */
export const OPERATOR_LABELS: Readonly<Record<ApiAssertionOperator, string>> = {
  eq: $localize`:Assertion operator, the subject equals the value:equals`,
  neq: $localize`:Assertion operator, the subject does not equal the value:doesn't equal`,
  gt: $localize`:Assertion operator, the subject is greater than the value:is greater than`,
  gte: $localize`:Assertion operator, the subject is greater than or equal to the value:is at least`,
  lt: $localize`:Assertion operator, the subject is less than the value:is less than`,
  lte: $localize`:Assertion operator, the subject is less than or equal to the value:is at most`,
  contains: $localize`:Assertion operator, the subject contains the value:contains`,
  notContains: $localize`:Assertion operator, the subject does not contain the value:doesn't contain`,
  matches: $localize`:Assertion operator, the subject matches a regular expression:matches`,
  isDefined: $localize`:Assertion operator, the subject has a value:is defined`,
  isUndefined: $localize`:Assertion operator, the subject has no value:is undefined`,
  isJson: $localize`:Assertion operator, the subject is JSON:is JSON`,
  isEmpty: $localize`:Assertion operator, the subject is empty:is empty`,
  length: $localize`:Assertion operator, the subject has a given length:has length`,
};

/**
 * The subjects offered as the user types one, each with what it tests.
 */
const SUBJECTS: readonly TextFieldCompletion[] = [
  {
    label: 'res.status',
    insert: 'res.status',
    detail: $localize`:What the res.status assertion subject tests:The status code`,
  },
  {
    label: 'res.responseTime',
    insert: 'res.responseTime',
    detail: $localize`:What the res.responseTime assertion subject tests:Milliseconds the response took`,
  },
  {
    label: 'res.body',
    insert: 'res.body',
    detail: $localize`:What the res.body assertion subject tests:The whole body`,
  },
  {
    label: 'res.body.',
    insert: 'res.body.',
    detail: $localize`:What a res.body.path assertion subject tests:A value in a JSON body, such as res.body.items[0].id`,
  },
  {
    label: 'res.headers.',
    insert: 'res.headers.',
    detail: $localize`:What a res.headers.name assertion subject tests:A header, such as res.headers.content-type`,
  },
];

/**
 * Offers the subjects that start with what has been typed.
 * @param value The subject so far.
 * @returns Returns the suggestions, or null when none fits.
 */
export function subjectCompleter(value: string): TextFieldCompletions | null {
  const typed: string = value.trim();
  const items: readonly TextFieldCompletion[] = SUBJECTS.filter(
    (subject: TextFieldCompletion): boolean =>
      subject.insert.startsWith(typed) && subject.insert !== typed,
  );
  return items.length === 0 ? null : { from: 0, items };
}

/**
 * Represents a request's assertions: a table of what part of the response is checked, how, and
 * against what, with each row's result from the latest send beside it.
 *
 * It writes nothing itself: it reports the whole list after each change, and the request panel
 * stores it in the request.
 */
@Component({
  selector: 'app-api-tests-editor',
  imports: [AppIcon, Button, Checkbox, Dropdown, TextField],
  templateUrl: './api-tests-editor.html',
  styleUrl: './api-tests-editor.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiTestsEditor {
  /**
   * Gets the assertions.
   */
  public readonly assertions: InputSignal<readonly ApiAssertion[]> =
    input.required<readonly ApiAssertion[]>();

  /**
   * Gets the results of the latest send, or an empty list before one.
   */
  public readonly results: InputSignal<readonly ApiAssertionResult[]> = input<
    readonly ApiAssertionResult[]
  >([]);

  /**
   * Gets what offers variable names in a value, or null for none.
   */
  public readonly completer: InputSignal<TextFieldCompleter | null> =
    input<TextFieldCompleter | null>(null);

  /**
   * Reports the assertions after a change.
   */
  public readonly assertionsChange: OutputEmitterRef<readonly ApiAssertion[]> =
    output<readonly ApiAssertion[]>();

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets what offers the subjects.
   */
  protected readonly subjects: TextFieldCompleter = subjectCompleter;

  /**
   * Gets the operators offered.
   */
  protected readonly operators: readonly DropdownOption[] = API_ASSERTION_OPERATORS.map(
    (operator: ApiAssertionOperator): DropdownOption => ({
      value: operator,
      label: OPERATOR_LABELS[operator],
    }),
  );

  /**
   * Gets the texts of the table, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      'subject' | 'operator' | 'value' | 'add' | 'remove' | 'none' | 'passed' | 'failed' | 'was',
      string
    >
  > = {
    subject: $localize`:Column heading of what an assertion checks, such as res.status:Subject`,
    operator: $localize`:Column heading of how an assertion compares:Check`,
    value: $localize`:Column heading of what an assertion compares with:Value`,
    add: $localize`:Button that adds an assertion to a request:Add Assertion`,
    remove: $localize`:Button that removes an assertion:Remove`,
    none: $localize`:Shown when a request has no assertions:Assertions check the response after each send: its status, a header, the time it took, or a value in its body.`,
    passed: $localize`:Result of an assertion that passed:Passed`,
    failed: $localize`:Result of an assertion that failed:Failed`,
    was: $localize`:Before the value an assertion found, in its result's tooltip:Found:`,
  };

  /**
   * Gets the latest results by assertion.
   */
  protected readonly resultsById: Signal<ReadonlyMap<string, ApiAssertionResult>> = computed(
    (): ReadonlyMap<string, ApiAssertionResult> =>
      new Map<string, ApiAssertionResult>(
        this.results().map((result: ApiAssertionResult): [string, ApiAssertionResult] => [
          result.id,
          result,
        ]),
      ),
  );

  /**
   * Determines whether an operator takes a value.
   * @param operator The operator.
   * @returns Returns true when it does.
   */
  protected takesValue(operator: ApiAssertionOperator): boolean {
    return !UNARY_ASSERTION_OPERATORS.has(operator);
  }

  /**
   * Says what a result's tooltip says: whether it passed, what was found, and why it failed.
   * @param result The result.
   * @returns Returns the text.
   */
  protected resultTitle(result: ApiAssertionResult): string {
    return [
      result.passed ? this.text.passed : this.text.failed,
      result.actual === undefined ? '' : `${this.text.was} ${result.actual}`,
      result.message ?? '',
    ]
      .filter((part: string): boolean => part !== '')
      .join('\n');
  }

  /**
   * Adds an assertion that the status is 200, the check most often wanted first.
   */
  protected add(): void {
    this.assertionsChange.emit([
      ...this.assertions(),
      {
        id: crypto.randomUUID(),
        subject: 'res.status',
        operator: 'eq',
        value: '200',
        enabled: true,
      },
    ]);
  }

  /**
   * Changes one assertion.
   * @param id The assertion.
   * @param changes What changes.
   */
  protected edit(id: string, changes: Partial<Omit<ApiAssertion, 'id'>>): void {
    this.assertionsChange.emit(
      this.assertions().map((assertion: ApiAssertion): ApiAssertion =>
        assertion.id === id ? { ...assertion, ...changes } : assertion,
      ),
    );
  }

  /**
   * Changes one assertion's operator.
   * @param id The assertion.
   * @param operator The operator picked.
   */
  protected setOperator(id: string, operator: string): void {
    if (isAssertionOperator(operator)) {
      this.edit(id, { operator });
    }
  }

  /**
   * Removes one assertion.
   * @param id The assertion.
   */
  protected remove(id: string): void {
    this.assertionsChange.emit(
      this.assertions().filter((assertion: ApiAssertion): boolean => assertion.id !== id),
    );
  }
}
