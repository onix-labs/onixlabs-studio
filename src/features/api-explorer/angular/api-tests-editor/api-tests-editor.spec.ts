import { beforeEach, describe, expect, it } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TextFieldCompletions } from '@shared/angular/components/forms/text-field/text-field';
import { ApiAssertion, ApiAssertionResult } from '@shared/api/api-scripts';
import { ApiTestsEditor, subjectCompleter } from './api-tests-editor';

/**
 * An assertion that the status is 200.
 */
const STATUS: ApiAssertion = {
  id: 'a',
  subject: 'res.status',
  operator: 'eq',
  value: '200',
  enabled: true,
};

describe('ApiTestsEditor', () => {
  let fixture: ComponentFixture<ApiTestsEditor>;
  let emitted: (readonly ApiAssertion[])[];

  /**
   * Renders the editor.
   * @param assertions The assertions.
   * @param results The latest results.
   */
  function render(
    assertions: readonly ApiAssertion[],
    results: readonly ApiAssertionResult[] = [],
  ): HTMLElement {
    fixture.componentRef.setInput('assertions', assertions);
    fixture.componentRef.setInput('results', results);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [ApiTestsEditor] }).compileComponents();
    fixture = TestBed.createComponent(ApiTestsEditor);
    emitted = [];
    fixture.componentInstance.assertionsChange.subscribe(
      (assertions: readonly ApiAssertion[]): void => {
        emitted.push(assertions);
      },
    );
  });

  it('render_withNoAssertions_saysWhatTheyAreFor', () => {
    const element: HTMLElement = render([]);

    expect(element.textContent).toContain('Assertions check the response');
  });

  it('add_appendsAStatusCheck', () => {
    const element: HTMLElement = render([STATUS]);

    element.querySelector<HTMLButtonElement>('[data-testid="add-assertion"] button')!.click();

    expect(emitted[0].length).toBe(2);
    expect(emitted[0][1]).toMatchObject({ subject: 'res.status', operator: 'eq', value: '200' });
  });

  it('editingTheValue_reportsTheWholeList', () => {
    const element: HTMLElement = render([STATUS]);
    const input: HTMLInputElement = element.querySelector<HTMLInputElement>(
      '[data-testid="assertion-value"] input',
    )!;

    input.value = '201';
    input.dispatchEvent(new Event('input'));

    expect(emitted.at(-1)).toEqual([{ ...STATUS, value: '201' }]);
  });

  it('aUnaryOperator_hasNoValueField', () => {
    const element: HTMLElement = render([{ ...STATUS, operator: 'isDefined' }]);

    expect(element.querySelector('[data-testid="assertion-value"]')).toBeNull();
  });

  it('aResult_isShownBesideItsRow_withWhatWasFound', () => {
    const element: HTMLElement = render(
      [STATUS],
      [
        {
          id: 'a',
          subject: 'res.status',
          operator: 'eq',
          expected: '200',
          passed: false,
          actual: '404',
        },
      ],
    );
    const result: HTMLElement = element.querySelector('[data-testid="assertion-result"]')!;

    expect(result.getAttribute('data-passed')).toBe('false');
    expect(result.title).toContain('404');
  });

  it('remove_dropsTheRow', () => {
    const element: HTMLElement = render([STATUS, { ...STATUS, id: 'b' }]);

    element
      .querySelector<HTMLButtonElement>('[data-testid="assertion"] app-button button')!
      .click();

    expect(emitted[0].map((assertion: ApiAssertion): string => assertion.id)).toEqual(['b']);
  });
});

describe('subjectCompleter', () => {
  it('offersTheSubjectsThatStartWithWhatWasTyped', () => {
    const offered: TextFieldCompletions | null = subjectCompleter('res.h');

    expect(offered?.items.map((item: { readonly insert: string }): string => item.insert)).toEqual([
      'res.headers.',
    ]);
  });

  it('offersNothingOnceASubjectIsComplete', () => {
    expect(subjectCompleter('res.status')).toBeNull();
  });
});
