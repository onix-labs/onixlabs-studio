import { describe, expect, it } from 'vitest';
import { ApiTls } from './api-tls';

describe('ApiTls', () => {
  it('ask_isAnsweredByReply_andClosesTheQuestion', async () => {
    const tls: ApiTls = new ApiTls();

    const answered: Promise<string | null> = tls.ask('/c.key', false);
    expect(tls.question()).toEqual({ path: '/c.key', wrong: false });
    tls.reply('hunter2');

    expect(await answered).toBe('hunter2');
    expect(tls.question()).toBeNull();
  });

  it('ask_whileAnotherIsOpen_cancelsTheFirst', async () => {
    const tls: ApiTls = new ApiTls();

    const first: Promise<string | null> = tls.ask('/a.key', false);
    const second: Promise<string | null> = tls.ask('/b.key', true);
    tls.reply('b');

    expect(await first).toBeNull();
    expect(await second).toBe('b');
  });

  it('edit_opensACollectionsDialog_untilClosed', () => {
    const tls: ApiTls = new ApiTls();

    tls.edit('c1');
    expect(tls.editing()).toBe('c1');
    tls.closeEditor();
    expect(tls.editing()).toBeNull();
  });
});
