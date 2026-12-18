import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApprovalLedger, userRulesMayApply } from './approval-ledger';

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

  it('aCommandThatNeverAsked_ranInsideTheSandbox_whenNoCodexRuleOfTheUsersCouldApply', () => {
    // Codex runs its known-safe reads without asking, and asks again before retrying one outside.
    const ledger: ApprovalLedger = new ApprovalLedger();
    ledger.userRules(false);
    expect(ledger.audit('c1', true, 'prompt')).toEqual({
      source: 'gated-or-auto',
      sandboxed: true,
    });
    expect(ledger.audit('c1', true, 'auto-all')).toEqual({ source: 'posture', sandboxed: true });
  });

  it('aCommandThatNeverAsked_claimsNothing_whereAUserRuleMayHaveLetItOut', () => {
    // A rule allowing a command outright runs it without asking, and outside the sandbox.
    const ledger: ApprovalLedger = new ApprovalLedger();
    ledger.userRules(true);
    expect(ledger.audit('c1', true, 'prompt')).toEqual({ source: 'gated-or-auto' });
    // Not knowing is the default.
    expect(new ApprovalLedger().audit('c1', true, 'prompt')).toEqual({ source: 'gated-or-auto' });
  });

  it('userRulesMayApply_findsARulesFile_inCodexsHomeOrTheWorkspace', () => {
    const scratch: string = mkdtempSync(join(tmpdir(), 'b1169-rules-'));
    try {
      const home: string = join(scratch, 'home');
      const workspace: string = join(scratch, 'ws');
      mkdirSync(join(home, 'rules'), { recursive: true });
      mkdirSync(join(workspace, '.codex', 'rules'), { recursive: true });
      expect(userRulesMayApply(home, workspace)).toBe(false);
      expect(userRulesMayApply(join(scratch, 'absent'), null)).toBe(false);
      writeFileSync(join(workspace, '.codex', 'rules', 'default.rules'), '');
      expect(userRulesMayApply(home, workspace)).toBe(true);
      expect(userRulesMayApply(home, null)).toBe(false);
      writeFileSync(join(home, 'rules', 'mine.rules'), '');
      expect(userRulesMayApply(home, null)).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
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
    expect(ledger.audit('c1', true, 'prompt')).toEqual({ source: 'gated-or-auto' });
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
    expect(ledger.audit('c1', true, 'prompt')).toEqual({ source: 'gated-or-auto' });
    expect(ledger.fileChange('f1', {}).paths).toBeNull();
    expect(ledger.drawsUnsandboxedCard()).toBe(true);
  });
});
