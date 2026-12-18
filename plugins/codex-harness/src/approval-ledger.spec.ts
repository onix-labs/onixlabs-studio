import { describe, expect, it } from 'vitest';
import { ApprovalLedger } from './approval-ledger';

describe('ApprovalLedger', () => {
  it('readsWhichCardStudioDraws_fromTheVersionItDeclaredAtTheHandshake', () => {
    const ledger: ApprovalLedger = new ApprovalLedger();
    expect(ledger.drawsUnsandboxedCard()).toBe(false);
    ledger.handshake('1.22.0');
    expect(ledger.drawsUnsandboxedCard()).toBe(true);
    ledger.handshake('1.17.0');
    expect(ledger.drawsUnsandboxedCard()).toBe(false);
    ledger.handshake(7);
    expect(ledger.drawsUnsandboxedCard()).toBe(false);
  });

  it('aCommandThatNeverAsked_ranInsideTheSandbox', () => {
    // Codex runs its known-safe reads without asking, and asks again before retrying one outside.
    expect(new ApprovalLedger().audit('c1', true, 'prompt')).toEqual({
      source: 'gated-or-auto',
      sandboxed: true,
    });
    expect(new ApprovalLedger().audit('c1', true, 'auto-all')).toEqual({
      source: 'posture',
      sandboxed: true,
    });
  });

  it('aCommandAllowedOnAnApproval_saysNothingOfWhereItRan_sinceItMayHaveLeft', () => {
    const ledger: ApprovalLedger = new ApprovalLedger();
    ledger.commandAllowed('c1', 'gated-or-auto', undefined);
    expect(ledger.audit('c1', true, 'prompt')).toEqual({ source: 'gated-or-auto' });
  });

  it('aRetryWithoutTheSandbox_isRecordedAsHavingLeft_overTheFirstAnswer', () => {
    const ledger: ApprovalLedger = new ApprovalLedger();
    ledger.commandAllowed('c1', 'policy', undefined);
    ledger.commandAllowed('c1', 'posture', false);
    expect(ledger.audit('c1', true, 'auto-all')).toEqual({ source: 'posture', sandboxed: false });
    // Read once: the next record for the same id starts afresh.
    expect(ledger.audit('c1', true, 'prompt')).toEqual({
      source: 'gated-or-auto',
      sandboxed: true,
    });
  });

  it('anExcludedCommand_isRecordedAsExcluded', () => {
    const ledger: ApprovalLedger = new ApprovalLedger();
    ledger.commandAllowed('c1', 'excluded', false);
    expect(ledger.audit('c1', true, 'prompt')).toEqual({ source: 'excluded', sandboxed: false });
  });

  it('aFileChange_saysWhyButNotWhere_andKnowsItsFilesFromTheItemStartedBeforeItsApproval', () => {
    const ledger: ApprovalLedger = new ApprovalLedger();
    ledger.fileChangeStarted('f1', { changes: [{ path: '/ws/a', kind: { type: 'add' } }] });
    expect(ledger.fileChange('f1', { grantRoot: null })).toEqual({
      paths: ['/ws/a'],
      grantRoot: null,
    });
    expect(ledger.fileChange('f2', {})).toEqual({ paths: null, grantRoot: undefined });
    ledger.fileChangeAllowed('f1', 'policy');
    expect(ledger.audit('f1', false, 'prompt')).toEqual({ source: 'policy' });
  });

  it('clear_forgetsTheTurn_butKeepsTheHandshake', () => {
    const ledger: ApprovalLedger = new ApprovalLedger();
    ledger.handshake('1.22.0');
    ledger.commandAllowed('c1', 'policy', false);
    ledger.fileChangeStarted('f1', { changes: [{ path: '/ws/a' }] });
    ledger.clear();
    expect(ledger.audit('c1', true, 'prompt')).toEqual({
      source: 'gated-or-auto',
      sandboxed: true,
    });
    expect(ledger.fileChange('f1', {}).paths).toBeNull();
    expect(ledger.drawsUnsandboxedCard()).toBe(true);
  });
});
