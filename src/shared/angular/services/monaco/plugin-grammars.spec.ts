import { TestBed } from '@angular/core/testing';
import { Bridge } from '@shared/api/bridge';
import { ContributedGrammar, PluginChannel } from '@shared/api/plugin-channels';
import { PluginGrammars } from './plugin-grammars';

/**
 * Builds a grammar a plugin contributes.
 * @param language The language it colours.
 * @returns Returns the grammar.
 */
function grammar(language: string): ContributedGrammar {
  return {
    pluginId: 'stylesheet-grammars',
    sideloaded: false,
    language,
    extensions: [],
    grammar: { tokenizer: { root: [] } },
  };
}

describe('PluginGrammars', () => {
  let installed: readonly ContributedGrammar[];
  let asked: number;
  let changed: (() => void) | null;

  beforeEach(() => {
    installed = [grammar('less')];
    asked = 0;
    changed = null;
    const bridge: Bridge = {
      invoke: <T>(channel: string): Promise<T> => {
        if (channel !== (PluginChannel.Grammars as string)) {
          return Promise.reject(new Error(`Unexpected ${channel}`));
        }
        asked++;
        return Promise.resolve(installed as T);
      },
      send: (): void => undefined,
      on: (channel: string, listener: () => void): (() => void) => {
        if (channel === (PluginChannel.Changed as string)) {
          changed = listener;
        }
        return (): void => undefined;
      },
    };
    (window as unknown as { bridge: Bridge }).bridge = bridge;
  });

  afterEach(() => {
    delete (window as unknown as { bridge?: unknown }).bridge;
  });

  it('readsTheInstalledGrammars_asItStarts', async () => {
    const service: PluginGrammars = TestBed.inject(PluginGrammars);

    await vi.waitFor(() => expect(service.grammars()).toEqual([grammar('less')]));
  });

  it('readsThemAgain_whenAPluginChanges', async () => {
    const service: PluginGrammars = TestBed.inject(PluginGrammars);
    await vi.waitFor(() => expect(asked).toBe(1));
    installed = [];

    changed?.();

    await vi.waitFor(() => expect(service.grammars()).toEqual([]));
  });

  it('keepsTheSameList_whenAChangeLeftTheGrammarsAsTheyWere', async () => {
    const service: PluginGrammars = TestBed.inject(PluginGrammars);
    await vi.waitFor(() => expect(service.grammars()).toHaveLength(1));
    const before: readonly ContributedGrammar[] = service.grammars();
    installed = [grammar('less')];

    changed?.();
    await vi.waitFor(() => expect(asked).toBe(2));

    expect(service.grammars()).toBe(before);
  });
});
