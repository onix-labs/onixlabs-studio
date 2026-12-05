import { MergeProposal, MergeToolReveal, MergeTools } from './merge-tools';

describe('MergeTools', () => {
  it('namesAMergeToolByItsFile_andRemembersWhichFileItShows', () => {
    const tools: MergeTools = new MergeTools();
    const id: string = tools.idForPath('/repo/a.ts');

    tools.put(id, '/repo/a.ts');

    expect(id).toBe('merge-tool:/repo/a.ts');
    expect(tools.pathOf(id)).toBe('/repo/a.ts');
    expect(tools.pathOf('merge-tool:/repo/other.ts')).toBeNull();
  });

  it('hearsTheSameConflictAskedForTwice_asTwoRequests', () => {
    const tools: MergeTools = new MergeTools();

    tools.requestReveal('merge-tool:/repo/a.ts', 2);
    const first: MergeToolReveal | null = tools.reveal();
    tools.requestReveal('merge-tool:/repo/a.ts', 2);
    const second: MergeToolReveal | null = tools.reveal();

    expect(first).toEqual({ panelId: 'merge-tool:/repo/a.ts', index: 2, sequence: 1 });
    expect(second?.sequence).toBe(2);
  });

  it('remembersTheLatestProposal_andWhatItReplaced', () => {
    const tools: MergeTools = new MergeTools();
    const second: MergeProposal = {
      documentId: 'doc-1',
      previous: 'first',
      proposed: 'second',
      saved: 'conflicted',
    };

    tools.recordProposal('/repo/a.ts', { ...second, previous: 'conflicted', proposed: 'first' });
    tools.recordProposal('/repo/a.ts', second);

    expect(tools.proposalFor('/repo/a.ts')).toEqual(second);
    expect(tools.proposalFor('/repo/b.ts')).toBeNull();
  });

  it('forgetsAProposal_onceCleared', () => {
    const tools: MergeTools = new MergeTools();
    tools.recordProposal('/repo/a.ts', {
      documentId: 'doc-1',
      previous: 'conflicted',
      proposed: 'merged',
      saved: 'conflicted',
    });

    tools.clearProposal('/repo/a.ts');

    expect(tools.proposalFor('/repo/a.ts')).toBeNull();
    expect(tools.allProposals().size).toBe(0);
  });
});
