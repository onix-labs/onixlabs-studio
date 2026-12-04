import { describe, expect, it } from 'vitest';
import { isEventStream, ServerSentEvent, ServerSentEventParser } from './api-client-streams';

describe('ServerSentEventParser', () => {
  it('readsAnEventWithItsTypeIdAndData_whenItsBlockEnds', () => {
    const parser: ServerSentEventParser = new ServerSentEventParser();

    expect(parser.push('event: greeting\nid: 7\ndata: hello\n')).toEqual([]);
    expect(parser.push('\n')).toEqual([{ event: 'greeting', data: 'hello', id: '7' }]);
  });

  it('joinsDataLinesWithLineFeeds_andCallsAnUntypedEventAMessage', () => {
    const parser: ServerSentEventParser = new ServerSentEventParser();

    expect(parser.push('data: one\ndata:two\n\n')).toEqual([
      { event: 'message', data: 'one\ntwo', id: '' },
    ]);
  });

  it('readsLinesCutAnywhere_andEndedByCrLfOrCr', () => {
    const parser: ServerSentEventParser = new ServerSentEventParser();
    const events: ServerSentEvent[] = [
      ...parser.push('da'),
      ...parser.push('ta: a\r'),
      ...parser.push('\n\r'),
      ...parser.push('\ndata: b\r\r'),
    ];

    expect(events.map((event: ServerSentEvent): string => event.data)).toEqual(['a', 'b']);
  });

  it('ignoresCommentsUnknownFieldsAndABlockWithNoData', () => {
    const parser: ServerSentEventParser = new ServerSentEventParser();

    expect(parser.push(': keep-alive\nevent: lonely\n\nfoo: bar\ndata: x\n\n')).toEqual([
      { event: 'message', data: 'x', id: '' },
    ]);
  });

  it('carriesTheLastIdOver_andIgnoresAnIdWithANul', () => {
    const parser: ServerSentEventParser = new ServerSentEventParser();
    const events: ServerSentEvent[] = parser.push(
      'id: 1\ndata: a\n\ndata: b\n\nid: x\0y\ndata: c\n\n',
    );

    expect(events.map((event: ServerSentEvent): string => event.id)).toEqual(['1', '1', '1']);
  });

  it('reportsAWholeNumberRetry_onTheEventOfItsBlock', () => {
    const parser: ServerSentEventParser = new ServerSentEventParser();

    expect(parser.push('retry: 3000\ndata: a\n\nretry: soon\ndata: b\n\n')).toEqual([
      { event: 'message', data: 'a', id: '', retry: 3000 },
      { event: 'message', data: 'b', id: '' },
    ]);
  });

  it('dropsAByteOrderMarkAtTheStart_only', () => {
    const parser: ServerSentEventParser = new ServerSentEventParser();

    expect(parser.push('\uFEFFdata: a\n\n')).toEqual([{ event: 'message', data: 'a', id: '' }]);
    expect(parser.push('data: \uFEFFb\n\n')).toEqual([
      { event: 'message', data: '\uFEFFb', id: '' },
    ]);
  });
});

describe('isEventStream', () => {
  it('recognisesTheEventStreamType_withOrWithoutParameters', () => {
    expect(isEventStream('text/event-stream')).toBe(true);
    expect(isEventStream('Text/Event-Stream; charset=utf-8')).toBe(true);
    expect(isEventStream('application/json')).toBe(false);
    expect(isEventStream(undefined)).toBe(false);
  });
});
