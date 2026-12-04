import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOARD_CONFIG_SIZE_LIMIT, type BoardConfigRead } from '@shared/api/board-config';
import { readBoardConfigFile } from './board-config-file';

describe('readBoardConfigFile (#1680)', () => {
  let root: string;

  /**
   * Writes the workspace's board settings.
   * @param contents The file's contents.
   */
  async function writeBoard(contents: string): Promise<void> {
    await mkdir(join(root, '.studio'), { recursive: true });
    await writeFile(join(root, '.studio', 'board.json'), contents, 'utf8');
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'board-config-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('read_withoutAStudioFolder_isStudiosDefaults_withNoProblem', async () => {
    expect(await readBoardConfigFile(root)).toEqual({ config: {} });
  });

  it('read_aValidFile_isTheTeamsSettings', async () => {
    await writeBoard(
      JSON.stringify({
        columns: [
          { name: 'Waiting', stages: ['open'] },
          {
            name: 'Moving',
            stages: ['in-progress', 'testing', 'pull-request', 'review', 'merged', 'closed'],
          },
        ],
        maxAgents: 2,
      }),
    );

    const read: BoardConfigRead = await readBoardConfigFile(root);

    expect(read.problem).toBeUndefined();
    expect(read.config.columns?.map((column): string => column.name)).toEqual([
      'Waiting',
      'Moving',
    ]);
    expect(read.config.maxAgents).toBe(2);
  });

  it('read_anInvalidFile_namesTheProblem', async () => {
    await writeBoard('{ "maxAgents": 0 }');

    expect(await readBoardConfigFile(root)).toEqual({
      config: {},
      problem: 'Its "maxAgents" must be a whole number from 1 to 50.',
    });
  });

  it('read_aFileOverTheLimit_isRefused_unparsed', async () => {
    await writeBoard(`{${' '.repeat(BOARD_CONFIG_SIZE_LIMIT)}}`);

    expect((await readBoardConfigFile(root)).problem).toBe('It is larger than 64 KB.');
  });

  it('read_aLink_isRefused_whereverItPoints', async () => {
    const elsewhere: string = join(root, 'elsewhere.json');
    await writeFile(elsewhere, '{ "maxAgents": 3 }', 'utf8');
    await mkdir(join(root, '.studio'));
    await symlink(elsewhere, join(root, '.studio', 'board.json'));

    expect(await readBoardConfigFile(root)).toEqual({
      config: {},
      problem: 'It must be a plain file, not a link or a folder.',
    });
  });

  it('read_aFolder_isRefused', async () => {
    await mkdir(join(root, '.studio', 'board.json'), { recursive: true });

    expect((await readBoardConfigFile(root)).problem).toBe(
      'It must be a plain file, not a link or a folder.',
    );
  });
});
