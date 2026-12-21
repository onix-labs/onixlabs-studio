import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PropertyGrid, PropertyGridEdit, PropertyGridRow } from './property-grid';

/**
 * A host giving the grid a secret cell, as a feature that keeps secrets does.
 */
@Component({
  imports: [PropertyGrid],
  template: `
    <app-property-grid [rows]="rows" [secretCell]="cell" (rowChange)="edits.push($event)" />
    <ng-template #cell let-row
      ><span class="kept">kept {{ row.name }}</span></ng-template
    >
  `,
})
class SecretHost {
  /**
   * Gets the rows, one plain and one secret.
   */
  protected readonly rows: readonly PropertyGridRow[] = [
    { id: 'a', name: 'host', value: 'api.test' },
    { id: 'b', name: 'token', value: '', secret: true },
  ];

  /**
   * Holds the edits the grid reported.
   */
  public readonly edits: PropertyGridEdit[] = [];
}

describe('PropertyGrid secrets (#1665)', () => {
  let fixture: ComponentFixture<SecretHost>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [SecretHost] }).compileComponents();
    fixture = TestBed.createComponent(SecretHost);
    fixture.detectChanges();
  });

  it('render_drawsASecretRowsValueWithTheCallersCell_andAPlainRowsAsText', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('.kept')?.textContent).toBe('kept token');
    // The plain row's name and value, the secret row's name, and the blank row's two.
    expect(element.querySelectorAll('app-text-field input')).toHaveLength(5);
  });

  it('secretButton_marksAPlainRowSecret_andASecretRowPlain', () => {
    const buttons: HTMLElement[] = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
        '[data-testid="property-grid-secret"] button',
      ),
    ];

    buttons[0].click();
    buttons[1].click();

    expect(fixture.componentInstance.edits).toEqual([
      { id: 'a', secret: true },
      { id: 'b', secret: false },
    ]);
  });

  it('render_withoutASecretCell_hasNoSecretButtons', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [PropertyGrid] }).compileComponents();
    const plain: ComponentFixture<PropertyGrid> = TestBed.createComponent(PropertyGrid);
    plain.componentRef.setInput('rows', [{ id: 'a', name: 'x', value: 'y', secret: true }]);
    plain.detectChanges();

    const element: HTMLElement = plain.nativeElement as HTMLElement;
    expect(element.querySelector('[data-testid="property-grid-secret"]')).toBeNull();
    expect(element.querySelectorAll('app-text-field input')).toHaveLength(4);
  });
});
