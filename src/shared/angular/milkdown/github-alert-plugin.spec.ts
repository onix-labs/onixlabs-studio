import type { Ctx } from '@milkdown/ctx';
import { TextSelection } from '@milkdown/kit/prose/state';
import { callCommand } from '@milkdown/kit/utils';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { Icon } from '@shared/angular/icons/icon';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';
import { wrapInNoteAlertCommand, wrapInTipAlertCommand } from './github-alert-plugin';

// Test the alert pattern regex
const ALERT_PATTERN: RegExp = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i;

describe('GitHub Alert Plugin', () => {
  describe('ALERT_PATTERN regex', () => {
    it('should match [!NOTE]', () => {
      expect(ALERT_PATTERN.test('[!NOTE]')).toBe(true);
    });

    it('should match [!TIP]', () => {
      expect(ALERT_PATTERN.test('[!TIP]')).toBe(true);
    });

    it('should match [!IMPORTANT]', () => {
      expect(ALERT_PATTERN.test('[!IMPORTANT]')).toBe(true);
    });

    it('should match [!WARNING]', () => {
      expect(ALERT_PATTERN.test('[!WARNING]')).toBe(true);
    });

    it('should match [!CAUTION]', () => {
      expect(ALERT_PATTERN.test('[!CAUTION]')).toBe(true);
    });

    it('should be case-insensitive', () => {
      expect(ALERT_PATTERN.test('[!note]')).toBe(true);
      expect(ALERT_PATTERN.test('[!Note]')).toBe(true);
      expect(ALERT_PATTERN.test('[!TiP]')).toBe(true);
    });

    it('should not match invalid alert types', () => {
      expect(ALERT_PATTERN.test('[!INFO]')).toBe(false);
      expect(ALERT_PATTERN.test('[!DANGER]')).toBe(false);
      expect(ALERT_PATTERN.test('[!ERROR]')).toBe(false);
    });

    it('should not match malformed markers', () => {
      expect(ALERT_PATTERN.test('!NOTE')).toBe(false);
      expect(ALERT_PATTERN.test('[NOTE]')).toBe(false);
      expect(ALERT_PATTERN.test('[! NOTE]')).toBe(false);
      expect(ALERT_PATTERN.test('[!NOTE')).toBe(false);
      expect(ALERT_PATTERN.test('NOTE]')).toBe(false);
    });

    it('should not match markers with additional text', () => {
      expect(ALERT_PATTERN.test('[!NOTE] extra text')).toBe(false);
      expect(ALERT_PATTERN.test('prefix [!NOTE]')).toBe(false);
    });

    it('should extract the alert type from the match', () => {
      const match: RegExpExecArray | null = ALERT_PATTERN.exec('[!WARNING]');
      expect(match).not.toBeNull();
      expect(match?.[1]).toBe('WARNING');
    });
  });

  describe('Icon mapping', () => {
    const ALERT_ICONS: Record<string, Icon> = {
      note: Icon.ALERT_NOTE,
      tip: Icon.ALERT_TIP,
      important: Icon.ALERT_IMPORTANT,
      warning: Icon.ALERT_WARNING,
      caution: Icon.ALERT_CAUTION,
    };

    it('should have an icon for each alert type', () => {
      expect(ALERT_ICONS['note']).toBe(Icon.ALERT_NOTE);
      expect(ALERT_ICONS['tip']).toBe(Icon.ALERT_TIP);
      expect(ALERT_ICONS['important']).toBe(Icon.ALERT_IMPORTANT);
      expect(ALERT_ICONS['warning']).toBe(Icon.ALERT_WARNING);
      expect(ALERT_ICONS['caution']).toBe(Icon.ALERT_CAUTION);
    });

    it('should have exactly 5 alert types defined', () => {
      expect(Object.keys(ALERT_ICONS)).toHaveLength(5);
    });
  });
});

describe('wrapping in an alert (#1660)', () => {
  beforeAll(stubCrepeEnvironment);

  afterAll(drainMilkdownTimers);

  it('wrapInNoteAlert_insideATipAlert_turnsTheTipIntoANote', async () => {
    const editor: BootedCrepe = await bootStudioCrepe('> [!TIP]\n> Useful.\n');
    editor.view.dispatch(
      editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 3)),
    );

    editor.crepe.editor.action((ctx: Ctx): void => {
      callCommand(wrapInNoteAlertCommand.key)(ctx);
    });

    expect(editor.crepe.getMarkdown()).toBe('> [!NOTE]\n> Useful.\n');
    await editor.dispose();
  });

  it('wrapInTipAlert_inAParagraph_wrapsItInATip', async () => {
    const editor: BootedCrepe = await bootStudioCrepe('Useful.\n');
    editor.view.dispatch(
      editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 2)),
    );

    editor.crepe.editor.action((ctx: Ctx): void => {
      callCommand(wrapInTipAlertCommand.key)(ctx);
    });

    expect(editor.crepe.getMarkdown()).toBe('> [!TIP]\n>\n> Useful.\n');
    await editor.dispose();
  });

  it('open_anAlertInAListInAnAlert_readsBothAsAlerts', async () => {
    const editor: BootedCrepe = await bootStudioCrepe(
      '> [!TIP]\n> - item\n>\n>   > [!NOTE]\n>   > inner\n',
    );
    const types: string[] = [];
    editor.view.state.doc.descendants((node): void => {
      if (node.type.name === 'alert_block') {
        types.push(node.attrs['alertType'] as string);
      }
    });

    expect(types).toEqual(['tip', 'note']);
    await editor.dispose();
  });
});
