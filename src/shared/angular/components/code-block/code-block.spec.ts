import { Component, signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Monaco } from '@shared/angular/services/monaco/monaco';
import { MonacoHighlighter } from '@shared/angular/services/monaco/monaco-highlighter';
import {
  TerminalLaunch,
  TerminalSessions,
} from '@shared/angular/services/terminal-sessions/terminal-sessions';
import { CodeBlock } from './code-block';

/**
 * A stub terminal-sessions host recording the launches the play action requests.
 */
class FakeTerminals {
  public readonly launched: { name: string; kind: string; command: string }[] = [];

  public isRooted(): boolean {
    return true;
  }

  public launch(options: { name: string; kind: string; command: string }): Promise<TerminalLaunch> {
    this.launched.push(options);
    return Promise.resolve({} as TerminalLaunch);
  }
}

@Component({
  imports: [CodeBlock],
  template: `<app-code-block [code]="code()" [lang]="lang()" />`,
})
class TestHost {
  public readonly code: WritableSignal<string> = signal<string>('npm test');
  public readonly lang: WritableSignal<string> = signal<string>('bash');
}

/**
 * Builds the fixture, optionally providing a terminal host.
 * @param terminals The terminal host to provide, or null to omit it.
 * @returns Returns the host fixture and element.
 */
function build(terminals: FakeTerminals | null): {
  fixture: ComponentFixture<TestHost>;
  host: HTMLElement;
} {
  TestBed.configureTestingModule({
    imports: [TestHost],
    providers: terminals === null ? [] : [{ provide: TerminalSessions, useValue: terminals }],
  });
  const fixture: ComponentFixture<TestHost> = TestBed.createComponent(TestHost);
  fixture.detectChanges();
  return { fixture, host: fixture.nativeElement as HTMLElement };
}

describe('CodeBlock', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows the code', () => {
    const { host } = build(null);
    expect(host.querySelector('code')?.textContent).toBe('npm test');
  });

  it('shows the language label in the footer', () => {
    const { host } = build(null);
    expect(host.querySelector('.code-block__lang')?.textContent).toBe('bash');
  });

  it('withoutItsFooter_showsTheCodeAlone_noLabelCopyOrRun (#1020)', () => {
    TestBed.configureTestingModule({ imports: [CodeBlock] });
    const fixture: ComponentFixture<CodeBlock> = TestBed.createComponent(CodeBlock);
    fixture.componentRef.setInput('code', 'npm test');
    fixture.componentRef.setInput('lang', 'bash');
    fixture.componentRef.setInput('footer', false);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('code')?.textContent).toBe('npm test');
    expect(host.querySelector('.code-block--bare')).not.toBeNull();
    expect(host.querySelector('.code-block__footer')).toBeNull();
    expect(host.querySelector('[aria-label="Copy code"]')).toBeNull();
  });

  it('offers a play button for a shell language', () => {
    const { host } = build(new FakeTerminals());
    expect(host.querySelector('[aria-label="Run in terminal"]')).not.toBeNull();
  });

  it('does not offer play for a non-shell language', () => {
    const terminals: FakeTerminals = new FakeTerminals();
    TestBed.configureTestingModule({
      imports: [TestHost],
      providers: [{ provide: TerminalSessions, useValue: terminals }],
    });
    const fixture: ComponentFixture<TestHost> = TestBed.createComponent(TestHost);
    fixture.componentInstance.lang.set('typescript');
    fixture.detectChanges();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Run in terminal"]'),
    ).toBeNull();
  });

  it('hides play when the terminal host is not rooted in a view', () => {
    const unrooted: FakeTerminals = new FakeTerminals();
    (unrooted as unknown as { isRooted: () => boolean }).isRooted = (): boolean => false;
    const { host } = build(unrooted);
    expect(host.querySelector('[aria-label="Run in terminal"]')).toBeNull();
  });

  it('launches the command in a run terminal when played', () => {
    const terminals: FakeTerminals = new FakeTerminals();
    const { host } = build(terminals);
    host.querySelector<HTMLElement>('[aria-label="Run in terminal"]')!.click();
    expect(terminals.launched).toEqual([
      { name: 'Run: npm test', kind: 'run', command: 'npm test' },
    ]);
  });

  it('colorizes immediately on first render but debounces while the code streams', () => {
    // A streaming fence changes on every flush of the stream buffer; re-tokenizing the whole growing
    // block each time is the cost this debounce removes. The first highlight must stay immediate so
    // a settled block never flashes its plain-text fallback.
    vi.useFakeTimers();
    try {
      const colorized: string[] = [];
      TestBed.configureTestingModule({
        imports: [TestHost],
        providers: [
          {
            provide: Monaco,
            useValue: { isLoaded: signal<boolean>(true), activeSyntaxColours: signal<string>('') },
          },
          {
            provide: MonacoHighlighter,
            useValue: {
              colorize: (code: string): Promise<string> => {
                colorized.push(code);
                return Promise.resolve(`<span>${code}</span>`);
              },
            },
          },
        ],
      });
      const fixture: ComponentFixture<TestHost> = TestBed.createComponent(TestHost);
      fixture.detectChanges();
      expect(colorized).toEqual(['npm test']);

      // Three rapid flushes: no colorize runs until the stream pauses, then exactly one runs with
      // the latest code.
      for (const grown of ['npm test -', 'npm test --c', 'npm test --coverage']) {
        fixture.componentInstance.code.set(grown);
        fixture.detectChanges();
        vi.advanceTimersByTime(50);
      }
      expect(colorized).toEqual(['npm test']);
      vi.advanceTimersByTime(500);
      expect(colorized).toEqual(['npm test', 'npm test --coverage']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('colorizesAgain_whenASyntaxColourThemeIsChosen (#1003)', () => {
    // Colorized HTML names its colours by their place in the theme, so a new theme needs it made again.
    const colorized: string[] = [];
    const activeSyntaxColours: WritableSignal<string> = signal<string>('dark-plus');
    TestBed.configureTestingModule({
      imports: [TestHost],
      providers: [
        { provide: Monaco, useValue: { isLoaded: signal<boolean>(true), activeSyntaxColours } },
        {
          provide: MonacoHighlighter,
          useValue: {
            colorize: (code: string): Promise<string> => {
              colorized.push(code);
              return Promise.resolve(`<span>${code}</span>`);
            },
          },
        },
      ],
    });
    vi.useFakeTimers();
    try {
      const fixture: ComponentFixture<TestHost> = TestBed.createComponent(TestHost);
      fixture.detectChanges();
      expect(colorized).toEqual(['npm test']);

      activeSyntaxColours.set('dracula');
      fixture.detectChanges();
      vi.advanceTimersByTime(500);

      expect(colorized).toEqual(['npm test', 'npm test']);
    } finally {
      vi.useRealTimers();
    }
  });
});
