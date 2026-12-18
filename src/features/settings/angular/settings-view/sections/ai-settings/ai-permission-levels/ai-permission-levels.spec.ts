import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Settings } from '@shared/angular/services/settings/settings';
import { AGENT_PERMISSIONS } from '@shared/api/ai-types';
import { AiPermissionLevels } from './ai-permission-levels';

describe('AiPermissionLevels', () => {
  /**
   * The rendered table.
   */
  let fixture: ComponentFixture<AiPermissionLevels>;

  /**
   * The settings the table reads and writes.
   */
  let settings: Settings;

  /**
   * Finds a permission's row by its name.
   * @param label The permission's name.
   * @returns Returns the row.
   */
  function row(label: string): HTMLTableRowElement {
    const found: HTMLTableRowElement | undefined = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLTableRowElement>('tr.table-row'),
    ).find(
      (candidate: HTMLTableRowElement): boolean =>
        candidate.querySelector('.permission-levels__label')?.textContent?.trim() === label,
    );
    if (found === undefined) {
      throw new Error(`No row for "${label}"`);
    }
    return found;
  }

  /**
   * Picks a level in a permission's row.
   * @param label The permission's name.
   * @param level The level's label.
   */
  function pick(label: string, level: string): void {
    const option: HTMLButtonElement | undefined = Array.from(
      row(label).querySelectorAll<HTMLButtonElement>('button[role="radio"]'),
    ).find((button: HTMLButtonElement): boolean => button.textContent?.trim() === level);
    option?.click();
    fixture.detectChanges();
  }

  /**
   * Reads what a permission comes to under the posture in force.
   * @param label The permission's name.
   * @returns Returns the last cell's text.
   */
  function outcome(label: string): string {
    return row(label).querySelector('.permission-levels__outcome')?.textContent?.trim() ?? '';
  }

  beforeEach((): void => {
    localStorage.clear();
    TestBed.configureTestingModule({ imports: [AiPermissionLevels] });
    settings = TestBed.inject(Settings);
    fixture = TestBed.createComponent(AiPermissionLevels);
    fixture.detectChanges();
  });

  it('render_listsEveryPermission', () => {
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('tr.table-row').length).toBe(
      AGENT_PERMISSIONS.length,
    );
  });

  it('pick_whenALevelIsPicked_storesIt', () => {
    pick('Shell Commands', 'Denied');

    expect(settings.aiPermissionLevels().shell).toBe('deny');
  });

  it('pick_whenTheDefaultIsPickedBack_storesNothing', () => {
    pick('Shell Commands', 'Allowed');
    pick('Shell Commands', 'Ask');

    expect(settings.get('ai.permissionLevels')).toEqual({});
  });

  it('outcome_saysWhatTheLevelComesToUnderThePosture', () => {
    settings.setAiPermissionPosture('custom');
    pick('Shell Commands', 'Allowed');

    expect(outcome('Shell Commands')).toBe('Without asking');

    settings.setAiPermissionPosture('prompt');
    fixture.detectChanges();

    expect(outcome('Shell Commands')).toBe('Asks first');
  });

  it('outcome_neverClaimsMoreThanTheGateDoes', () => {
    // Run Outside Allowed counts only while File Edits is Allowed under Custom (the gate's rule).
    settings.setAiPermissionPosture('custom');
    pick('File Edits', 'Ask');
    pick('Run Outside the Sandbox', 'Allowed');

    expect(outcome('Run Outside the Sandbox')).toBe('Asks first');
  });

  it('outcome_withAutoAllowSandboxedShell_saysTheShellRunsWithoutAsking', () => {
    settings.set('ai.autoAllowSandboxedShell', true);
    fixture.detectChanges();

    expect(outcome('Shell Commands')).toBe('Without asking');
  });

  it('deniedTools_areListedUnderTheTable_andRemoveTakesOneBack', () => {
    settings.setAiDeniedTools(['mcp__one__tool', 'mcp__two__tool']);
    fixture.detectChanges();
    const items: HTMLElement[] = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
        '.permission-levels__denied-item',
      ),
    );

    items[0].querySelector('button')?.click();
    fixture.detectChanges();

    expect(items.length).toBe(2);
    expect(settings.aiDeniedTools()).toEqual(['mcp__two__tool']);
  });

  it('deniedTools_whenStoredAsSomethingElse_listNothing', () => {
    settings.set('ai.deniedTools', { tool: true } as unknown as readonly string[]);
    fixture.detectChanges();

    expect(settings.aiDeniedTools()).toEqual([]);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.permission-levels__denied'),
    ).toBeNull();
  });

  it('outcome_forAPartOfTheSandbox_isOpenOrClosed', () => {
    expect(outcome('Docker Socket')).toBe('Closed');

    pick('Docker Socket', 'Allowed');

    expect(outcome('Docker Socket')).toBe('Open');
  });
});
