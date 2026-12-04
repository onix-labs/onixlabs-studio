import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { MenuItem } from '@shared/angular/components/menu/menu';
import {
  PropertyGridEdit,
  PropertyGridRow,
} from '@shared/angular/components/property-grid/property-grid';
import { Icon } from '@shared/angular/icons/icon';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { ApiEnvironment, HttpField } from '@shared/api/api-client-types';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import { ApiEnvironmentEditor } from '../../api-environment-editor/api-environment-editor';
import { ApiPrompts } from '../../api-prompts/api-prompts';
import { ApiWorkspace } from '../../api-workspace/api-workspace';
import { ApiEnvironmentPanel } from './api-environment-panel';

describe('ApiEnvironmentPanel (#882)', () => {
  let fixture: ComponentFixture<ApiEnvironmentPanel>;
  let workspace: ApiWorkspace;
  let confirmation: boolean;

  /**
   * Reads the panel's protected members, which are what the template binds to.
   */
  interface PanelInternals {
    readonly environmentOptions: () => readonly DropdownOption[];
    readonly menuItems: () => readonly MenuItem[];
    choose(id: string): void;
    toggleActive(): void;
    updateVariable(edit: PropertyGridEdit): void;
    addVariable(row: PropertyGridRow): void;
    onMenu(id: string): Promise<void>;
  }

  /**
   * Gets the panel's internals for assertion.
   * @returns Returns the panel, typed to its protected surface.
   */
  function panel(): PanelInternals {
    return fixture.componentInstance as unknown as PanelInternals;
  }

  /**
   * Gets the active environment, which every strip command acts on.
   * @returns Returns the active environment.
   */
  function active(): ApiEnvironment {
    return workspace.activeEnvironment()!;
  }

  beforeEach(async () => {
    globalThis.localStorage?.clear();
    confirmation = true;
    await TestBed.configureTestingModule({
      imports: [ApiEnvironmentPanel],
      providers: [
        ApiWorkspace,
        ApiPrompts,
        ApiEnvironmentEditor,
        { provide: DockReveal, useValue: { open: (): void => undefined } },
        {
          provide: FileSystem,
          useValue: { confirmDestructive: (): Promise<boolean> => Promise.resolve(confirmation) },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ApiEnvironmentPanel);
    workspace = TestBed.inject(ApiWorkspace);
    workspace.activateEnvironment(workspace.addEnvironment('Staging').id);
    fixture.componentRef.setInput('panel', {
      id: 'environment',
      title: 'Environment',
      icon: Icon.API_ENVIRONMENT,
      role: 'tool',
      component: ApiEnvironmentPanel,
    } satisfies DockPanel);
    fixture.detectChanges();
  });

  it('drawsItsStrip_withTheSwitcherNewAndMore', () => {
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const labels: (string | null)[] = Array.from(
      host.querySelectorAll('app-panel-toolbar button[aria-label]'),
      (button: Element): string | null => button.getAttribute('aria-label'),
    );

    expect(host.querySelector('app-panel-toolbar app-dropdown')).not.toBeNull();
    expect(labels).toContain('New Environment');
    expect(labels).toContain('More Actions');
  });

  /**
   * Gets the environment the panel is editing.
   * @returns Returns it, or null.
   */
  function editing(): ApiEnvironment | null {
    return TestBed.inject(ApiEnvironmentEditor).editing();
  }

  it('picker_offersEveryEnvironment_markingTheActiveOne', () => {
    workspace.addEnvironment('Production');

    const labels: string[] = panel()
      .environmentOptions()
      .map((option: DropdownOption): string => option.label);

    expect(labels).toEqual(
      workspace
        .environments()
        .map((environment: ApiEnvironment): string =>
          environment.id === active().id ? `${environment.name} (active)` : environment.name,
        ),
    );
  });

  it('editsTheActiveEnvironment_untilAnotherIsChosen', () => {
    expect(editing()?.id).toBe(active().id);
  });

  it('choose_editsAnInactiveEnvironment_withoutActivatingIt (#1664)', () => {
    const staging: ApiEnvironment = active();
    const production: ApiEnvironment = workspace.addEnvironment('Production');

    panel().choose(production.id);

    expect({ editing: editing()?.id, active: workspace.activeEnvironmentId() }).toEqual({
      editing: production.id,
      active: staging.id,
    });
  });

  it('variablesTyped_intoAnInactiveEnvironment_goToIt_andNotToTheActiveOne (#1664)', () => {
    const staging: ApiEnvironment = active();
    const production: ApiEnvironment = workspace.addEnvironment('Production', [
      { id: 'host', name: 'host', value: 'old', enabled: true },
    ]);
    panel().choose(production.id);

    panel().updateVariable({ id: 'host', value: 'prod.test' });
    panel().addVariable({ id: 'token', name: 'token', value: 'abc', enabled: true });

    const find: (id: string) => ApiEnvironment = (id: string): ApiEnvironment =>
      workspace
        .environments()
        .find((environment: ApiEnvironment): boolean => environment.id === id)!;
    expect(
      find(production.id).variables.map(
        (variable: HttpField): string => `${variable.name}=${variable.value}`,
      ),
    ).toEqual(['host=prod.test', 'token=abc']);
    expect(find(staging.id).variables).toEqual(staging.variables);
    expect(workspace.activeEnvironmentId()).toBe(staging.id);
  });

  it('toggleActive_activatesTheEditedEnvironment_thenSendsWithoutOne', () => {
    const production: ApiEnvironment = workspace.addEnvironment('Production');
    panel().choose(production.id);

    panel().toggleActive();
    expect(workspace.activeEnvironmentId()).toBe(production.id);

    panel().toggleActive();
    expect(workspace.activeEnvironmentId()).toBeNull();
    expect(editing()?.id).toBe(production.id);
  });

  it('activeButton_isPressed_onlyWhileTheEditedEnvironmentIsActive', () => {
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    const pressed: () => string | null | undefined = (): string | null | undefined =>
      host.querySelector('[data-testid="environment-active"] button')?.getAttribute('aria-pressed');
    expect(pressed()).toBe('true');

    panel().choose(workspace.addEnvironment('Production').id);
    fixture.detectChanges();

    expect(pressed()).toBe('false');
  });

  it('menu_isDisabled_whileNoEnvironmentIsEdited_butForTheGlobalVariables', () => {
    workspace.activateEnvironment(null);

    const enabled: MenuItem[] = panel()
      .menuItems()
      .filter((item: MenuItem): boolean => item.separator !== true && item.disabled !== true);
    expect(enabled.map((item: MenuItem): string => item.id)).toEqual(['environment.globals']);
  });

  it('duplicate_copiesTheEditedEnvironment_andEditsTheCopy_withoutActivatingIt', async () => {
    const original: ApiEnvironment = active();
    const before: number = workspace.environments().length;

    await panel().onMenu('environment.duplicate');

    expect(editing()?.id).not.toBe(original.id);
    expect(active().id).toBe(original.id);
    expect(workspace.environments()).toHaveLength(before + 1);
    expect(
      workspace.environments().some((e: ApiEnvironment): boolean => e.id === original.id),
    ).toBe(true);
  });

  it('delete_removesTheEditedEnvironment_onlyOnceConfirmed', async () => {
    const target: ApiEnvironment = active();

    confirmation = false;
    await panel().onMenu('environment.delete');
    expect(workspace.environments().some((e: ApiEnvironment): boolean => e.id === target.id)).toBe(
      true,
    );

    confirmation = true;
    await panel().onMenu('environment.delete');
    expect(workspace.environments().some((e: ApiEnvironment): boolean => e.id === target.id)).toBe(
      false,
    );
  });
});
