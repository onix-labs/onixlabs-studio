import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardProjectConsents } from './board-project-consents';

describe('BoardProjectConsents (#1681)', () => {
  let folder: string;
  let file: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'board-consents-'));
    file = join(folder, 'board-project-consents.json');
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('get_ofNothingAccepted_isUndefined', async () => {
    expect(await new BoardProjectConsents(file).get('/work/app', 'github.com/octo/app')).toBe(
      undefined,
    );
  });

  it('accept_isKeptAcrossRestarts_byFolderAndRepository', async () => {
    const first: BoardProjectConsents = new BoardProjectConsents(file);
    await first.accept('/work/app', 'github.com/octo/app', {
      owner: 'octo',
      number: 3,
      publicAllowed: true,
    });

    const again: BoardProjectConsents = new BoardProjectConsents(file);

    expect(await again.get('/work/app', 'github.com/octo/app')).toEqual({
      owner: 'octo',
      number: 3,
      publicAllowed: true,
    });
    expect(await again.get('/work/other', 'github.com/octo/app')).toBeUndefined();
    expect(await again.get('/work/app', 'github.com/octo/fork')).toBeUndefined();
  });

  it('forget_takesItBack', async () => {
    const consents: BoardProjectConsents = new BoardProjectConsents(file);
    await consents.accept('/work/app', 'k', { owner: 'octo', number: 3, publicAllowed: false });

    await consents.forget('/work/app', 'k');

    expect(await new BoardProjectConsents(file).get('/work/app', 'k')).toBeUndefined();
  });

  it('aFileThatIsNotJson_acceptsNothing', async () => {
    await writeFile(file, 'not json');

    expect(await new BoardProjectConsents(file).get('/work/app', 'k')).toBeUndefined();
  });
});
