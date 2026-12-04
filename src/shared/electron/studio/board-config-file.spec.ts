import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOARD_CONFIG_SIZE_LIMIT, type BoardConfigRead } from '@shared/api/board-config';
import { cachedBoardConfigReader, readBoardConfigFile } from './board-config-file';

/**
 * What a file that is not a plain one in the workspace reads as.
 */
const PLAIN: string = 'It must be a plain file in the workspace, not a link, a folder or a device.';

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
      problem: PLAIN,
    });
  });

  it('read_aFolder_isRefused', async () => {
    await mkdir(join(root, '.studio', 'board.json'), { recursive: true });

    expect((await readBoardConfigFile(root)).problem).toBe(PLAIN);
  });

  it('read_throughALinkedStudioFolder_isRefused_whereverItPoints', async () => {
    const elsewhere: string = await mkdtemp(join(tmpdir(), 'board-config-elsewhere-'));
    try {
      await writeFile(join(elsewhere, 'board.json'), '{ "maxAgents": 3 }', 'utf8');
      await symlink(elsewhere, join(root, '.studio'), 'dir');

      expect(await readBoardConfigFile(root)).toEqual({ config: {}, problem: PLAIN });
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    'read_aFifo_isRefused_withoutWaitingOnIt',
    async () => {
      await mkdir(join(root, '.studio'));
      execFileSync('mkfifo', [join(root, '.studio', 'board.json')]);

      expect(await readBoardConfigFile(root)).toEqual({ config: {}, problem: PLAIN });
    },
    5_000,
  );
});

describe('cachedBoardConfigReader (#1680)', () => {
  let root: string;
  let reads: number;
  let reader: (root: string) => Promise<BoardConfigRead>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'board-config-cache-'));
    await mkdir(join(root, '.studio'));
    reads = 0;
    reader = cachedBoardConfigReader((at: string): Promise<BoardConfigRead> => {
      reads++;
      return readBoardConfigFile(at);
    });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('read_ofAnUnchangedFile_isNotReadAgain', async () => {
    await writeFile(join(root, '.studio', 'board.json'), '{ "maxAgents": 2 }');

    expect((await reader(root)).config.maxAgents).toBe(2);
    expect((await reader(root)).config.maxAgents).toBe(2);
    expect(reads).toBe(1);
  });

  it('read_ofAChangedFile_isReadAgain', async () => {
    const file: string = join(root, '.studio', 'board.json');
    await writeFile(file, '{ "maxAgents": 2 }');
    await reader(root);

    await writeFile(file, '{ "maxAgents": 12 }');
    await utimes(file, new Date(), new Date(Date.now() + 5_000));

    expect((await reader(root)).config.maxAgents).toBe(12);
    expect(reads).toBe(2);
  });

  it('read_ofAMissingFile_isCachedUntilOneAppears', async () => {
    expect(await reader(root)).toEqual({ config: {} });
    expect(await reader(root)).toEqual({ config: {} });
    expect(reads).toBe(1);

    await writeFile(join(root, '.studio', 'board.json'), '{ "maxAgents": 5 }');

    expect((await reader(root)).config.maxAgents).toBe(5);
  });
});
