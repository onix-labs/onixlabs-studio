import { describe, expect, it } from 'vitest';
import { RunPermissions } from './agent-permissions';
import {
  hasHiddenCharacter,
  isBroadHost,
  isSensitiveWritePath,
  normaliseWritePath,
  strictestRun,
} from './workspace-permission-safety';
import { parseWorkspacePermissions, WorkspacePermissionSettings } from './workspace-permissions';

describe('normaliseWritePath', () => {
  it.each([
    ['/opt/shared/../shared/./cache/', '/opt/shared/cache'],
    ['/opt//shared', '/opt/shared'],
    ['/opt/../..', '/'],
    ['C:\\tools\\..\\cache', 'C:\\cache'],
    ['c:/tools/x', 'c:\\tools\\x'],
    ['src/../dist', 'dist'],
    ['./.env', '.env'],
  ])('normalise_%s_is_%s', (path: string, normalised: string) => {
    expect(normaliseWritePath(path)).toBe(normalised);
  });

  it.each(['', '   ', '../outside', 'src/../../outside', '/opt/\u202Eevil', 'a\u200Bb'])(
    'normalise_refuses_%j',
    (path: string) => {
      expect(normaliseWritePath(path)).toBeUndefined();
    },
  );
});

describe('hasHiddenCharacter', () => {
  it.each(['\u202E', '\u2066', '\u200B', '\uFEFF', '\u00AD', '\u0007', '\u009B'])(
    'hidden_%j',
    (character: string) => {
      expect(hasHiddenCharacter(`ab${character}cd`)).toBe(true);
    },
  );

  it('hidden_plainTextHasNone', () => {
    expect(hasHiddenCharacter('/Users/me/Projects/café')).toBe(false);
  });

  it('hidden_aLongInput_isDecidedQuickly', () => {
    const started: number = performance.now();

    hasHiddenCharacter('a'.repeat(200_000));

    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('isSensitiveWritePath', () => {
  const home: string = '/Users/me';

  it.each([
    '/',
    'C:\\',
    '/Users',
    '/Users/me',
    '/USERS/ME',
    '/Users/me/.ssh',
    '/Users/me/.config/gh',
    '/Users/me/.zshrc',
    '/Users/me/Library/Keychains',
    '/Users/me/projects/../.aws',
  ])('sensitive_%s', (path: string) => {
    expect(isSensitiveWritePath(path, home)).toBe(true);
  });

  it.each(['/Users/me/projects/cache', '/opt/shared', '/Users/other/.ssh', '/tmp/build'])(
    'notSensitive_%s',
    (path: string) => {
      expect(isSensitiveWritePath(path, home)).toBe(false);
    },
  );

  it('sensitive_onWindows', () => {
    expect(isSensitiveWritePath('C:\\Users\\me\\AppData\\Roaming', 'C:\\Users\\me')).toBe(true);
    expect(isSensitiveWritePath('D:\\cache', 'C:\\Users\\me')).toBe(false);
  });
});

describe('isBroadHost', () => {
  it.each([
    '*.co.uk',
    '*.com.au',
    '*.amazonaws.com',
    '*.s3.amazonaws.com',
    '*.ngrok.io',
    '*.ngrok-free.app',
    '*.trycloudflare.com',
    'trycloudflare.com',
    '*.vercel.app',
    '*.github.io',
  ])('broad_%s', (host: string) => {
    expect(isBroadHost(host)).toBe(true);
  });

  it.each(['*.example.com', 'api.example.com', 'example.co.uk', 'myapp.vercel.app', 'github.com'])(
    'notBroad_%s',
    (host: string) => {
      expect(isBroadHost(host)).toBe(false);
    },
  );
});

describe('strictestRun', () => {
  it('strictest_takesTheStricterPostureAndPolicyForEachTool', () => {
    const window: RunPermissions = {
      permissionPosture: 'auto-edits',
      toolPolicies: { Bash: 'allow', WebSearch: 'allow', WebFetch: 'deny' },
    };
    const main: RunPermissions = {
      permissionPosture: 'auto-all',
      toolPolicies: { WebSearch: 'allow', 'Run outside the sandbox': 'allow' },
    };

    expect(strictestRun(window, main)).toEqual({
      permissionPosture: 'auto-edits',
      toolPolicies: { WebSearch: 'allow', WebFetch: 'deny' },
    });
  });

  it('strictest_ignoresPrototypeNames', () => {
    const run: RunPermissions = { permissionPosture: 'prompt', toolPolicies: {} };

    expect(
      strictestRun(run, {
        permissionPosture: 'prompt',
        toolPolicies: JSON.parse('{"constructor":"allow"}') as RunPermissions['toolPolicies'],
      }),
    ).toEqual(run);
  });
});

describe('parseWorkspacePermissions (review of #1803)', () => {
  it('parse_normalisesPaths_andDropsThoseThatClimbOutOrHideCharacters', () => {
    const parsed: WorkspacePermissionSettings | undefined = parseWorkspacePermissions({
      allowedWritePaths: ['/opt/a/../b', '/opt/\u202Ec', 'relative'],
      deniedWritePaths: ['src/../.env', '../../etc', 'a\u2066b'],
    });

    expect(parsed).toEqual({ allowedWritePaths: ['/opt/b'], deniedWritePaths: ['.env'] });
  });

  it('parse_dropsHostsWithHiddenCharacters', () => {
    expect(
      parseWorkspacePermissions({ allowedHosts: ['git\u200Bhub.com', 'api.example.com'] }),
    ).toEqual({ allowedHosts: ['api.example.com'] });
  });

  it('parse_prototypeKeysInTheLevels_meanNothing', () => {
    const levels: unknown = JSON.parse(
      '{"__proto__":{"shell":"allow"},"constructor":"allow","toString":"allow"}',
    );

    expect(parseWorkspacePermissions({ levels })).toBeUndefined();
  });
});
