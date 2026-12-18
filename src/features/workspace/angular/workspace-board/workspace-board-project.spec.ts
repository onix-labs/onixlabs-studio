import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AgentBoardChannel } from '@shared/api/agent-board-channels';
import { Bridge } from '@shared/api/bridge';
import type { ForgeRepositoryRef } from '@shared/api/forge-types';
import type { DirectoryListing } from '@shared/api/workspace-channels';
import { ForgeRepository } from '@shared/angular/services/forge-repository/forge-repository';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import { WorkspaceBoardProject } from './workspace-board-project';

/**
 * Stands in for the main process: records each request, answers each from a table, and pushes what
 * the test says.
 */
class FakeBridge implements Bridge {
  /**
   * Holds the requests made, as the channel and its arguments.
   */
  public readonly calls: { readonly channel: string; readonly args: readonly unknown[] }[] = [];

  /**
   * Holds the answer to each channel.
   */
  public readonly answers: Map<string, unknown> = new Map<string, unknown>();

  /**
   * Holds the listeners, by channel.
   */
  private readonly listeners: Map<string, (payload: unknown) => void> = new Map<
    string,
    (payload: unknown) => void
  >();

  /**
   * Answers a request.
   * @param channel The channel.
   * @param args Its arguments.
   * @returns Returns the table's answer.
   */
  public invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    this.calls.push({ channel, args });
    return Promise.resolve((this.answers.get(channel) ?? null) as T);
  }

  /**
   * Sends nothing.
   */
  public send(): void {
    return undefined;
  }

  /**
   * Listens to a channel.
   * @param channel The channel.
   * @param listener The listener.
   * @returns Returns a function that stops it.
   */
  public on(channel: string, listener: (payload: unknown) => void): () => void {
    this.listeners.set(channel, listener);
    return (): void => void this.listeners.delete(channel);
  }

  /**
   * Pushes a message, as the main process would.
   * @param channel The channel.
   * @param payload The message.
   */
  public push(channel: string, payload: unknown): void {
    this.listeners.get(channel)?.(payload);
  }

  /**
   * Lists the channels asked, in order.
   * @returns Returns them.
   */
  public channels(): readonly string[] {
    return this.calls.map((call: { readonly channel: string }): string => call.channel);
  }
}

describe('WorkspaceBoardProject (#1681)', () => {
  let bridge: FakeBridge;
  let reference: WritableSignal<ForgeRepositoryRef | null>;
  let project: WorkspaceBoardProject;

  /**
   * Lets the effects and promises in flight settle.
   * @returns Returns a promise that resolves once they have.
   */
  async function settle(): Promise<void> {
    TestBed.tick();
    await Promise.resolve();
    await Promise.resolve();
  }

  beforeEach(() => {
    bridge = new FakeBridge();
    (window as unknown as { bridge: Bridge }).bridge = bridge;
    reference = signal<ForgeRepositoryRef | null>(null);
    TestBed.configureTestingModule({
      providers: [
        WorkspaceBoardProject,
        {
          provide: Workspace,
          useValue: {
            root: signal<DirectoryListing | null>({
              path: '/work/app',
              name: 'app',
            } as DirectoryListing),
          },
        },
        { provide: ForgeRepository, useValue: { repositoryRef: reference } },
      ],
    });
    project = TestBed.inject(WorkspaceBoardProject);
  });

  afterEach(() => {
    delete (window as unknown as { bridge?: Bridge }).bridge;
  });

  it('follow_waitsForTheRepository_thenFollowsTheWorkspace', async () => {
    await settle();
    expect(bridge.calls).toEqual([]);

    bridge.answers.set(AgentBoardChannel.ProjectFollow, { state: 'synced', title: 'App board' });
    reference.set({ provider: 'onixlabs.github', host: 'github.com', owner: 'octo', name: 'app' });
    await settle();

    expect(bridge.calls).toEqual([
      {
        channel: AgentBoardChannel.ProjectFollow,
        // Only the folder: the main process works the repository out from its remotes.
        args: ['/work/app'],
      },
    ]);
    expect(project.status()).toEqual({ state: 'synced', title: 'App board' });
  });

  it('status_followsWhatTheMainProcessPushes_forThisWorkspaceOnly', async () => {
    reference.set({ provider: 'onixlabs.github', host: 'github.com', owner: 'octo', name: 'app' });
    await settle();

    bridge.push(AgentBoardChannel.ProjectChanged, {
      root: '/elsewhere',
      status: { state: 'problem', problem: 'Not ours' },
    });
    bridge.push(AgentBoardChannel.ProjectChanged, {
      root: '/work/app',
      status: { state: 'problem', problem: 'No Review column' },
    });

    expect(project.status()).toEqual({ state: 'problem', problem: 'No Review column' });
  });

  it('link_sendsTheChoice_andShowsWhyWhenItFails', async () => {
    reference.set({ provider: 'onixlabs.github', host: 'github.com', owner: 'octo', name: 'app' });
    await settle();
    bridge.answers.set(AgentBoardChannel.ProjectLink, {
      ok: false,
      error: 'Studio needs the project permission.',
    });

    await project.link({ owner: 'octo', number: 3, title: 'App board' });

    expect(bridge.calls.at(-1)?.args.at(-1)).toEqual({ owner: 'octo', number: 3 });
    expect(project.error()).toBe('Studio needs the project permission.');
    expect(project.busy()).toBe(false);
  });

  it('accept_sendsTheProjectTheUserWasShown', async () => {
    reference.set({ provider: 'onixlabs.github', host: 'github.com', owner: 'octo', name: 'app' });
    await settle();
    bridge.push(AgentBoardChannel.ProjectChanged, {
      root: '/work/app',
      status: { state: 'awaiting', awaiting: { owner: 'octo', number: 3, public: true } },
    });

    await project.accept();

    expect(bridge.calls.at(-1)).toEqual({
      channel: AgentBoardChannel.ProjectAccept,
      args: ['/work/app', { owner: 'octo', number: 3, public: true }],
    });
  });

  it('listProjects_keepsTheChoices', async () => {
    reference.set({ provider: 'onixlabs.github', host: 'github.com', owner: 'octo', name: 'app' });
    await settle();
    bridge.answers.set(AgentBoardChannel.ProjectList, {
      ok: true,
      value: [{ owner: 'octo', number: 3, title: 'App board' }],
    });

    await project.listProjects();

    expect(project.choices()).toEqual([{ owner: 'octo', number: 3, title: 'App board' }]);
  });

  it('aNewRepository_unfollowsTheOld_andFollowsTheNew', async () => {
    reference.set({ provider: 'onixlabs.github', host: 'github.com', owner: 'octo', name: 'app' });
    await settle();

    reference.set({ provider: 'onixlabs.github', host: 'github.com', owner: 'octo', name: 'fork' });
    await settle();

    expect(bridge.channels()).toEqual([
      AgentBoardChannel.ProjectFollow,
      AgentBoardChannel.ProjectUnfollow,
      AgentBoardChannel.ProjectFollow,
    ]);
  });
});
