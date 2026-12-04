import { Signal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import { SAMPLE_BOARD } from '@shared/angular/services/agent-board/sample-board';
import { MissionControlBoardTab } from './mission-control-board-tab';

describe('MissionControlBoardTab (#1684)', () => {
  it('keepsTheBoardCurrent_whileItIsShown', () => {
    const calls: string[] = [];
    const host: unknown = {
      board: signal<Board | null>(SAMPLE_BOARD),
      attachBoard: (shown: Signal<boolean>): (() => void) => {
        calls.push(`attach ${shown()}`);
        return (): void => void calls.push('detach');
      },
    };
    const fixture: ComponentFixture<MissionControlBoardTab> =
      TestBed.createComponent(MissionControlBoardTab);
    fixture.componentRef.setInput('host', host);
    fixture.componentRef.setInput('active', true);
    fixture.detectChanges();

    // Shown while Mission Control is in front (#1679).
    expect(calls).toEqual(['attach true']);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('app-agent-board-list'),
    ).not.toBeNull();

    fixture.destroy();
    expect(calls).toEqual(['attach true', 'detach']);
  });
});
