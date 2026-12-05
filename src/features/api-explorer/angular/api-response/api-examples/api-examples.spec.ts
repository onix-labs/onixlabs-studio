import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiExample } from '@shared/api/api-client-bytes';
import type { HttpResponse } from '@shared/api/api-client-types';
import { ApiExamples } from './api-examples';

/**
 * The tab's members the specs reach, which its template binds.
 */
interface ExamplesMembers {
  chosenId: { set(id: string | null): void };
  chosen(): ApiExample | undefined;
  shown(): HttpResponse | undefined;
  rename(id: string, name: string): void;
  remove(id: string): void;
}

/**
 * Builds an example.
 * @param id Its identifier.
 * @returns Returns the example.
 */
function example(id: string): ApiExample {
  return {
    id,
    name: `Example ${id}`,
    savedAt: 0,
    status: 200,
    statusText: 'OK',
    headers: {},
    body: id,
  };
}

describe('ApiExamples', () => {
  let fixture: ComponentFixture<ApiExamples>;
  let tab: ExamplesMembers;
  let emitted: (readonly ApiExample[])[];

  beforeEach(() => {
    emitted = [];
    TestBed.overrideComponent(ApiExamples, { set: { template: '', imports: [] } });
    fixture = TestBed.createComponent(ApiExamples);
    fixture.componentRef.setInput('examples', [example('a'), example('b')]);
    fixture.componentInstance.examplesChange.subscribe((examples: readonly ApiExample[]): void => {
      emitted.push(examples);
    });
    tab = fixture.componentInstance as unknown as ExamplesMembers;
  });

  it('chosen_isTheFirstUntilAnotherIsChosen', () => {
    const first: ApiExample | undefined = tab.chosen();

    tab.chosenId.set('b');

    expect(first?.id).toBe('a');
    expect(tab.chosen()?.id).toBe('b');
    expect(tab.shown()?.body).toBe('b');
  });

  it('renameAndRemove_raiseTheExamplesAsTheyAreLeft', () => {
    tab.rename('a', 'Happy path');
    tab.remove('b');

    expect(emitted[0].map((kept: ApiExample): string => kept.name)).toEqual([
      'Happy path',
      'Example b',
    ]);
    expect(emitted[1].map((kept: ApiExample): string => kept.id)).toEqual(['a']);
  });

  it('shown_ofNoExamples_isNothing', () => {
    fixture.componentRef.setInput('examples', []);

    expect(tab.shown()).toBeUndefined();
  });
});
