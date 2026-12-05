import type { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { AiEditDecision } from '@shared/api/ai-types';
import type { AgentItem } from '@shared/angular/services/agent/agent';
import {
  AgentEditDecisionCard,
  detailSegments,
} from './agent-edit-decision-card/agent-edit-decision-card';
import { AgentErrorCard } from './agent-error-card/agent-error-card';
import {
  AgentPermissionCard,
  PermissionAnswer,
} from './agent-permission-card/agent-permission-card';
import { AgentQuestionCard } from './agent-question-card/agent-question-card';
import { proposedDiff } from './agent-edit-diff/proposed-diff';

/**
 * Renders a card for an item.
 * @param type The card component.
 * @param item The item.
 * @returns Returns the fixture.
 */
function render<T>(type: Type<T>, item: AgentItem): ComponentFixture<T> {
  const fixture: ComponentFixture<T> = TestBed.createComponent(type);
  fixture.componentRef.setInput('item', item);
  fixture.detectChanges();
  return fixture;
}

/**
 * Reads a card's text, whitespace collapsed.
 * @param fixture The fixture.
 * @returns Returns the text.
 */
function text(fixture: ComponentFixture<unknown>): string {
  return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('AgentQuestionCard', () => {
  const question: AgentItem = {
    id: 'item-2',
    kind: 'input-request',
    text: '',
    inputQuestion: 'Which approach?',
    inputChoices: [{ label: 'A' }, { label: 'B', description: 'the bold one' }],
    inputState: 'pending',
  };

  it('answersWithTheSelectedChoice_onlyOnceConfirmed', () => {
    const fixture: ComponentFixture<AgentQuestionCard> = render(AgentQuestionCard, question);
    const answers: (string | null)[] = [];
    fixture.componentInstance.answer.subscribe((answer: string | null): number =>
      answers.push(answer),
    );

    fixture.componentInstance.confirm();
    fixture.componentInstance.select('B');
    fixture.componentInstance.confirm();

    expect(answers).toEqual(['B']);
  });

  it('skipping_answersNull', () => {
    const fixture: ComponentFixture<AgentQuestionCard> = render(AgentQuestionCard, question);
    const answers: (string | null)[] = [];
    fixture.componentInstance.answer.subscribe((answer: string | null): number =>
      answers.push(answer),
    );

    const buttons: NodeListOf<HTMLButtonElement> = (
      fixture.nativeElement as HTMLElement
    ).querySelectorAll('app-button button');
    buttons[buttons.length - 1].click();

    expect(answers).toEqual([null]);
  });

  it('showsTheAnswer_onceAnswered', () => {
    const fixture: ComponentFixture<AgentQuestionCard> = render(AgentQuestionCard, {
      ...question,
      inputState: 'answered',
      inputAnswer: 'B',
    });

    expect(text(fixture)).toBe('Which approach?B');
  });

  describe('pick several', () => {
    const several: AgentItem = {
      ...question,
      inputChoices: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
      inputSelection: 'multiple',
    };

    it('drawsCheckboxes_notRadios', () => {
      const fixture: ComponentFixture<AgentQuestionCard> = render(AgentQuestionCard, several);
      const element: HTMLElement = fixture.nativeElement as HTMLElement;

      expect(element.querySelectorAll('app-checkbox')).toHaveLength(3);
      expect(element.querySelector('app-radio')).toBeNull();
      expect(element.querySelector('[role="group"]')).not.toBeNull();
    });

    it('answersWithEveryTickedChoice_inTheOrderTheyAreListed', () => {
      const fixture: ComponentFixture<AgentQuestionCard> = render(AgentQuestionCard, several);
      const answers: (string | null)[] = [];
      fixture.componentInstance.answer.subscribe((answer: string | null): number =>
        answers.push(answer),
      );

      fixture.componentInstance.select('C');
      fixture.componentInstance.select('A');
      fixture.componentInstance.confirm();

      expect(answers).toEqual(['A, C']);
    });

    it('untickingTheOnlyChoice_leavesNothingToConfirm', () => {
      const fixture: ComponentFixture<AgentQuestionCard> = render(AgentQuestionCard, several);
      const answers: (string | null)[] = [];
      fixture.componentInstance.answer.subscribe((answer: string | null): number =>
        answers.push(answer),
      );

      fixture.componentInstance.select('B');
      fixture.componentInstance.select('B');
      fixture.componentInstance.confirm();

      expect(answers).toEqual([]);
    });
  });
});

describe('AgentPermissionCard', () => {
  const permission: AgentItem = {
    id: 'item-9',
    kind: 'permission',
    text: '',
    permissionName: 'Bash',
    permissionState: 'pending',
    permissionHasWorkspace: true,
  };

  it('showsTheChangeAnEditWouldMake_whileItWaits', () => {
    // #891: the diff is in the conversation, beside the question it answers.
    const fixture: ComponentFixture<AgentPermissionCard> = render(AgentPermissionCard, {
      ...permission,
      permissionName: 'Edit',
      permissionDetail: 'src/greet.ts',
      permissionDiff: proposedDiff('src/greet.ts', 'hello\n', 'hello, world\n'),
    });
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('app-agent-edit-diff')).not.toBeNull();
    expect(text(fixture)).toContain('+1');
    expect(text(fixture)).toContain('hello, world');
    // The diff names the file, so the detail line saying the same is left out.
    expect(host.querySelector('.agent__permission-detail')).toBeNull();
  });

  it('foldsTheChangeAway_onceAnswered_andOpensItAgainOnRequest', () => {
    const fixture: ComponentFixture<AgentPermissionCard> = render(AgentPermissionCard, {
      ...permission,
      permissionName: 'Edit',
      permissionState: 'allowed',
      permissionDiff: proposedDiff('src/greet.ts', 'hello\n', 'hello, world\n'),
    });
    const host: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('app-agent-edit-diff')).toBeNull();
    expect(text(fixture)).toContain('Show change to greet.ts');

    host.querySelector<HTMLButtonElement>('.agent__permission-toggle')!.click();
    fixture.detectChanges();

    expect(host.querySelector('app-agent-edit-diff')).not.toBeNull();
    expect(text(fixture)).toContain('Hide change to greet.ts');
  });

  describe('the network card (#1161)', () => {
    const network: AgentItem = {
      ...permission,
      permissionName: 'Network',
      permissionDetail: 'example.org',
      permissionRemembers: 'host',
    };

    it('namesTheHost_andOffersTheConversationAlwaysAndDeny', () => {
      const fixture: ComponentFixture<AgentPermissionCard> = render(AgentPermissionCard, network);
      const labels: readonly string[] = [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll('app-button'),
      ].map((button: Element): string => (button.textContent ?? '').trim());

      expect(text(fixture)).toContain('Allow the agent to reach example.org?');
      expect(labels).toEqual(['Allow for this conversation', 'Allow always', 'Deny']);
    });

    it('answersEachChoice_withWhereAllowAlwaysApplies', () => {
      const fixture: ComponentFixture<AgentPermissionCard> = render(AgentPermissionCard, network);
      const answers: PermissionAnswer[] = [];
      fixture.componentInstance.respond.subscribe((answer: PermissionAnswer): number =>
        answers.push(answer),
      );

      fixture.componentInstance.answer(true);
      fixture.componentInstance.allowAlways();
      fixture.componentInstance.setAlwaysScope('always');
      fixture.componentInstance.allowAlways();
      fixture.componentInstance.answer(false);

      expect(answers).toEqual([
        { granted: true },
        { granted: true, remember: 'workspace' },
        { granted: true, remember: 'always' },
        { granted: false },
      ]);
    });

    it('allowsAlwaysEverywhere_whenTheRunHasNoWorkspace', () => {
      const fixture: ComponentFixture<AgentPermissionCard> = render(AgentPermissionCard, {
        ...network,
        permissionHasWorkspace: false,
      });
      const answers: PermissionAnswer[] = [];
      fixture.componentInstance.respond.subscribe((answer: PermissionAnswer): number =>
        answers.push(answer),
      );

      fixture.componentInstance.allowAlways();

      expect((fixture.nativeElement as HTMLElement).querySelector('app-dropdown')).toBeNull();
      expect(answers).toEqual([{ granted: true, remember: 'always' }]);
    });

    it('saysHowItWasSettled', () => {
      const settled: (patch: Partial<AgentItem>) => string = (patch: Partial<AgentItem>): string =>
        text(render(AgentPermissionCard, { ...network, ...patch }));

      expect(settled({ permissionState: 'allowed' })).toContain('Allowed for this conversation');
      expect(settled({ permissionState: 'allowed', permissionRemember: 'workspace' })).toContain(
        'Always allowed in this workspace',
      );
      expect(settled({ permissionState: 'denied' })).toContain('Denied');
    });
  });

  it('carriesTheRememberScope_onBothAnswers', () => {
    const fixture: ComponentFixture<AgentPermissionCard> = render(AgentPermissionCard, permission);
    const answers: PermissionAnswer[] = [];
    fixture.componentInstance.respond.subscribe((answer: PermissionAnswer): number =>
      answers.push(answer),
    );

    fixture.componentInstance.answer(true);
    fixture.componentInstance.setRemember('session');
    fixture.componentInstance.answer(true);
    fixture.componentInstance.answer(false);

    expect(answers).toEqual([
      { granted: true },
      { granted: true, remember: 'session' },
      { granted: false, remember: 'session' },
    ]);
  });

  it('offersTheWorkspaceScope_onlyForAWorkspaceRun', () => {
    const options: (item: AgentItem) => string = (item: AgentItem): string =>
      (render(AgentPermissionCard, item).nativeElement as HTMLElement).querySelector('app-dropdown')
        ?.textContent ?? '';

    expect(options(permission)).toContain('Allow Bash in this workspace');
    expect(options({ ...permission, permissionHasWorkspace: false })).not.toContain(
      'in this workspace',
    );
  });

  it('remembersACommandToolsExactCommand_neverTheTool', () => {
    // #979: "Always" on one harmless command must not allow every later command.
    const options: (item: AgentItem) => string = (item: AgentItem): string =>
      (render(AgentPermissionCard, item).nativeElement as HTMLElement).querySelector('app-dropdown')
        ?.textContent ?? '';

    const command: string = options({ ...permission, permissionRemembers: 'command' });
    expect(command).toContain('Allow this command in this workspace');
    expect(command).toContain('Always allow this command');
    expect(command).not.toContain('Always allow Bash');

    const session: string = options({ ...permission, permissionRemembers: 'session' });
    expect(session).toContain('Allow every Bash command for this session');
    expect(session).not.toContain('workspace');
    expect(session).not.toContain('Always');
  });

  it('offersARunOutsideTheSandbox_onlyOnceOrForTheSession_forTheExactCommand', () => {
    const element: HTMLElement = render(AgentPermissionCard, {
      ...permission,
      permissionName: 'Run outside the sandbox',
      permissionDetail: 'rm -rf build',
      permissionRemembers: 'session-command',
    }).nativeElement as HTMLElement;

    const options: string = element.querySelector('app-dropdown')?.textContent ?? '';
    expect(options).toContain('Allow this command for this session');
    expect(options).not.toContain('every');
    expect(options).not.toContain('workspace');
    expect(options).not.toContain('Always');
  });

  it('saysPlainlyThatACommandWillRunWithoutTheSandbox', () => {
    const element: HTMLElement = render(AgentPermissionCard, {
      ...permission,
      permissionName: 'Run outside the sandbox',
      permissionDetail: 'rm -rf build',
      permissionRemembers: 'session-command',
    }).nativeElement as HTMLElement;

    expect(element.textContent).toContain('rm -rf build');
    expect(element.querySelector('.agent__permission-warning')?.textContent).toContain(
      'without the sandbox',
    );
  });

  it('putsNoWarningOnAnOrdinaryPrompt', () => {
    const element: HTMLElement = render(AgentPermissionCard, permission)
      .nativeElement as HTMLElement;

    expect(element.querySelector('.agent__permission-warning')).toBeNull();
  });

  it('saysARunOutsideTheSandboxWasAllowedForThatCommand', () => {
    expect(
      text(
        render(AgentPermissionCard, {
          ...permission,
          permissionState: 'allowed',
          permissionRemember: 'session',
          permissionRemembers: 'session-command',
        }),
      ),
    ).toContain('This command allowed for this session');
  });

  it('saysHowItWasSettled', () => {
    const settled: (patch: Partial<AgentItem>) => string = (patch: Partial<AgentItem>): string =>
      text(render(AgentPermissionCard, { ...permission, ...patch })).replace('Allow Bash? ', '');

    expect(settled({ permissionState: 'allowed', permissionRemember: 'workspace' })).toBe(
      'Allowed for this workspace',
    );
    expect(
      settled({
        permissionState: 'allowed',
        permissionRemember: 'always',
        permissionRemembers: 'command',
      }),
    ).toBe('This command always allowed');
    expect(settled({ permissionState: 'denied' })).toBe('Denied');
    expect(settled({ permissionState: 'dismissed' })).toBe('Answered on another device');
    expect(settled({ permissionState: 'expired' })).toBe('Not answered before the run ended');
  });
});

describe('AgentEditDecisionCard', () => {
  it('decidesOnTheChosenRow', () => {
    const fixture: ComponentFixture<AgentEditDecisionCard> = render(AgentEditDecisionCard, {
      id: 'item-1',
      kind: 'edit-decision',
      text: '',
      decisionName: 'the active document',
      decisionState: 'pending',
    });
    const decisions: AiEditDecision[] = [];
    fixture.componentInstance.decide.subscribe((choice: AiEditDecision): number =>
      decisions.push(choice),
    );

    (fixture.nativeElement as HTMLElement)
      .querySelectorAll<HTMLInputElement>('input[type="radio"]')[2]
      .click();

    expect(decisions).toEqual(['no']);
  });

  it('saysHowItWasSettled', () => {
    expect(
      text(
        render(AgentEditDecisionCard, {
          id: 'item-1',
          kind: 'edit-decision',
          text: '',
          decisionName: 'notes.md',
          decisionState: 'applied',
          decisionAuto: true,
        }),
      ),
    ).toBe('Apply this edit to notes.md? Applied · auto-accepting edits this session');
  });
  it('marksTheSummarysCounts_asSuccessAndDangerChips', () => {
    const fixture: ComponentFixture<AgentEditDecisionCard> = render(AgentEditDecisionCard, {
      id: 'item-1',
      kind: 'edit-decision',
      text: '',
      decisionName: 'notes.md',
      decisionState: 'pending',
      decisionDetail: '+3 lines, \u2212120 characters',
    });
    const chips: HTMLElement[] = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('app-chip'),
    ];

    expect(
      chips.map((chip: HTMLElement): string => `${chip.textContent?.trim()} ${chip.className}`),
    ).toEqual([
      expect.stringMatching(/^\+3 .*chip--success/),
      expect.stringMatching(/^\u2212120 .*chip--danger/),
    ]);
    expect(text(fixture)).toContain('+3 lines, \u2212120 characters');
  });
});

describe('detailSegments', () => {
  it('marksAdditionsAndRemovals_withEitherMinusSign', () => {
    expect(detailSegments('+3 lines, \u2212120 characters')).toEqual([
      { text: '+3', sign: 'added' },
      { text: ' lines, ', sign: null },
      { text: '\u2212120', sign: 'removed' },
      { text: ' characters', sign: null },
    ]);
    expect(detailSegments('-4')).toEqual([{ text: '-4', sign: 'removed' }]);
    expect(detailSegments('same line count')).toEqual([{ text: 'same line count', sign: null }]);
  });
});

describe('AgentErrorCard', () => {
  it('holdsRetryBack_whileATurnRuns', () => {
    const fixture: ComponentFixture<AgentErrorCard> = render(AgentErrorCard, {
      id: 'item-1',
      kind: 'error',
      text: 'boom',
      errorPrompt: 'do the thing',
    });
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();

    expect(
      (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('app-button button')
        ?.disabled,
    ).toBe(true);
  });
});
