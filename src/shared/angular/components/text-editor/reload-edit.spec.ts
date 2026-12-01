import { reloadEdit } from './reload-edit';

describe('reloadEdit (#1598)', () => {
  it('ofTheSameText_isNothing', () => {
    expect(reloadEdit('one\ntwo', 'one\ntwo')).toBeNull();
  });

  it('ofTheSameTextWithOtherLineEndings_isNothing', () => {
    expect(reloadEdit('one\r\ntwo\r\n', 'one\ntwo\n')).toBeNull();
  });

  it('ofALineAddedAtTheTop_insertsItThere_leavingTheLinesBelowUntouched', () => {
    expect(reloadEdit('one\ntwo\nthree', 'zero\none\ntwo\nthree')).toEqual({
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
      text: 'zero\n',
    });
  });

  it('ofAWordChangedMidLine_replacesOnlyTheWord', () => {
    expect(reloadEdit('const a = 1;\nconst b = 2;', 'const a = 1;\nconst c = 2;')).toEqual({
      range: { startLineNumber: 2, startColumn: 7, endLineNumber: 2, endColumn: 8 },
      text: 'c',
    });
  });

  it('ofALineRemoved_deletesItsSpan', () => {
    expect(reloadEdit('a\nb\nc', 'a\nc')).toEqual({
      range: { startLineNumber: 2, startColumn: 1, endLineNumber: 3, endColumn: 1 },
      text: '',
    });
  });

  it('ofCrlfText_countsLinesAsTheEditorDoes', () => {
    expect(reloadEdit('one\r\ntwo\r\nthree', 'one\r\ntwo\r\nthree!')).toEqual({
      range: { startLineNumber: 3, startColumn: 6, endLineNumber: 3, endColumn: 6 },
      text: '!',
    });
  });

  it('ofEverythingReplaced_spansTheWholeText', () => {
    expect(reloadEdit('old', 'new text')).toEqual({
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 4 },
      text: 'new text',
    });
  });

  it('ofAnEmojiChanged_replacesTheWholeEmoji_neverHalfOfIt', () => {
    expect(reloadEdit('// 😀', '// 😁')).toEqual({
      range: { startLineNumber: 1, startColumn: 4, endLineNumber: 1, endColumn: 6 },
      text: '😁',
    });
  });
});
