import { Signal, signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Agent } from '@shared/angular/services/agent/agent';
import {
  AGENT_HOST,
  AgentHost,
  HostRunLauncher,
} from '@shared/angular/services/agent-hosts/agent-hosts';
import { RunConfiguration } from '@shared/api/studio';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import {
  MissionControl,
  MissionControlState,
} from '@features/mission-control/angular/mission-control/mission-control';
import { MissionControlAgentHeader } from './mission-control-agent-header';

/**
 * Builds a host Run launcher whose signals and callbacks the tests drive.
 * @param overrides The launcher parts to override.
 * @returns Returns the launcher.
 */
function runLauncher(overrides: Partial<HostRunLauncher> = {}): HostRunLauncher {
  return {
    defaultConfiguration: signal<RunConfiguration | null>(null),
    starting: signal<boolean>(false),
    running: signal<boolean>(false),
    run: (): void => undefined,
    stop: (): void => undefined,
    ...overrides,
  };
}

/**
 * What a test reads from the rendered header.
 */
interface Rendered {
  readonly fixture: ComponentFixture<MissionControlAgentHeader>;
  readonly state: MissionControlState;
  readonly running: WritableSignal<boolean>;
  readonly items: WritableSignal<readonly unknown[]>;
  readonly activated: string[];
  text(selector: string): string;
  button(label: string): HTMLButtonElement | null;
}

/**
 * Renders a header for a host.
 * @param options The host's tab id (null for none), branch, and Run capability.
 * @returns Returns the rendered header and its knobs.
 */
function render(
  options: { tabId?: string | null; branch?: Signal<string | null>; run?: HostRunLauncher } = {},
): Rendered {
  const running: WritableSignal<boolean> = signal<boolean>(false);
  const items: WritableSignal<readonly unknown[]> = signal<readonly unknown[]>([]);
  const agent: unknown = { isRunning: running, items };
  const host: unknown = {
    id: 'host-1',
    tabId: options.tabId ?? null,
    label: signal<string>('Alpha'),
    branch: options.branch,
    run: options.run,
    surface: 'agent',
    agent,
    conversation: {},
  };
  const state: MissionControlState = new MissionControlState();
  const activated: string[] = [];
  const tabs: Partial<Tabs> = {
    get: () => undefined,
    activate: (id: string): void => void activated.push(id),
  };
  TestBed.configureTestingModule({
    imports: [MissionControlAgentHeader],
    providers: [
      { provide: AGENT_HOST, useValue: host as AgentHost },
      { provide: Agent, useValue: agent },
      { provide: MissionControl, useValue: { inWindow: (): MissionControlState => state } },
      { provide: Tabs, useValue: tabs },
    ],
  });
  const fixture: ComponentFixture<MissionControlAgentHeader> =
    TestBed.createComponent(MissionControlAgentHeader);
  fixture.detectChanges();
  const element: HTMLElement = fixture.nativeElement as HTMLElement;
  return {
    fixture,
    state,
    running,
    items,
    activated,
    text: (selector: string): string => element.querySelector(selector)?.textContent?.trim() ?? '',
    button: (label: string): HTMLButtonElement | null =>
      element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`),
  };
}

describe('MissionControlAgentHeader', () => {
  it('status_readsReadyIdleOrWorking_live', () => {
    const header: Rendered = render();
    expect(header.text('.header__status')).toBe('Ready');

    header.items.set([{}]);
    header.fixture.detectChanges();
    expect(header.text('.header__status')).toBe('Idle');

    header.running.set(true);
    header.fixture.detectChanges();
    expect(header.text('.header__status')).toBe('Working');
  });

  it('name_whenTheHostHasNoTab_isPlainText', () => {
    const header: Rendered = render({ tabId: null });

    expect(header.text('span.header__name')).toBe('Alpha');
    expect(header.text('button.header__name')).toBe('');
  });

  it('name_whenTheHostHasATab_goesToIt', () => {
    const header: Rendered = render({ tabId: 'tab-9' });

    (header.fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('button.header__name')
      ?.click();

    expect(header.activated).toEqual(['tab-9']);
  });

  it('branch_followsTheHostsBranch_orSaysThereIsNoRepository', () => {
    const branch: WritableSignal<string | null> = signal<string | null>('main');
    const header: Rendered = render({ branch: branch.asReadonly() });
    expect(header.text('.header__branch')).toBe('main');

    branch.set(null);
    header.fixture.detectChanges();

    expect(header.text('.header__branch')).toBe('No repository');
  });

  it('run_isOfferedOnlyWithADefaultConfiguration_andBecomesStopWhileRunning', () => {
    const configuration: RunConfiguration = {
      id: 'web',
      name: 'Web',
      providerKind: 'node',
      mode: 'run',
      default: true,
    };
    const defaultConfiguration: WritableSignal<RunConfiguration | null> =
      signal<RunConfiguration | null>(null);
    const running: WritableSignal<boolean> = signal<boolean>(false);
    const header: Rendered = render({
      tabId: 'tab-9',
      run: runLauncher({
        defaultConfiguration: defaultConfiguration.asReadonly(),
        running: running.asReadonly(),
      }),
    });
    expect(header.button('Run')).toBeNull();

    defaultConfiguration.set(configuration);
    header.fixture.detectChanges();
    expect(header.button('Run')).not.toBeNull();

    running.set(true);
    header.fixture.detectChanges();
    expect(header.button('Run')).toBeNull();
    expect(header.button('Stop')).not.toBeNull();
  });

  it('runAndStop_driveTheHostsLauncher', () => {
    const calls: string[] = [];
    const running: WritableSignal<boolean> = signal<boolean>(false);
    const header: Rendered = render({
      tabId: 'tab-9',
      run: runLauncher({
        defaultConfiguration: signal<RunConfiguration | null>({
          id: 'web',
          name: 'Web',
          providerKind: 'node',
          mode: 'run',
          default: true,
        }),
        running: running.asReadonly(),
        run: (): void => void calls.push('run'),
        stop: (): void => void calls.push('stop'),
      }),
    });

    header.button('Run')?.click();
    running.set(true);
    header.fixture.detectChanges();
    header.button('Stop')?.click();

    expect(calls).toEqual(['run', 'stop']);
  });

  it('hide_hidesTheAgent', () => {
    const header: Rendered = render();

    header.button('Hide agent column')?.click();

    expect(header.state.isHostHidden('host-1')).toBe(true);
  });

  it('focus_opensTheAgentInTheFocusPopUp', () => {
    const header: Rendered = render();

    header.button('Focus')?.click();

    expect(header.state.focused()).toBe('host-1');
  });

  it('pressingAnAction_startsNoDragOfTheTitleBar', () => {
    const header: Rendered = render();
    let reached: boolean = false;
    (header.fixture.nativeElement as HTMLElement).addEventListener('mousedown', (): void => {
      reached = true;
    });

    header
      .button('Focus')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));

    expect(reached).toBe(false);
  });
});
