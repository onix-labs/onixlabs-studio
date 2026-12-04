import { describe, expect, it } from 'vitest';
import type { ApiEnvironment } from './api-client-types';
import {
  API_VARIABLE_SCOPES,
  type ApiDynamicSource,
  type ApiVariableLayer,
  type ApiVariableScope,
  type ApiVariableSources,
  canBuildOn,
  DYNAMIC_VARIABLES,
  environmentChain,
  lookupVariable,
  promptQuestions,
  reachesSecret,
  referencesDotenv,
  referencesIn,
  SECRET_MASK,
  shownValue,
  substituteVariables,
  undefinedReferences,
} from './api-variables';

/**
 * A fixed clock and fixed randomness, so every dynamic variable has one expected value.
 */
const FIXED: ApiDynamicSource = {
  now: (): Date => new Date('2026-12-04T09:30:15.250Z'),
  random: (): number => 0.75,
  uuid: (): string => '00000000-0000-4000-8000-000000000001',
};

/**
 * Builds one scope holding one variable.
 * @param scope The scope.
 * @param name The variable's name.
 * @param value Its value.
 * @returns Returns the layer.
 */
function layer(scope: ApiVariableScope, name: string, value: string): ApiVariableLayer {
  return { scope, label: scope, variables: [{ name, value }] };
}

/**
 * Builds the sources of a variable `v` defined in some scopes, each to its scope's name, walked in
 * precedence order.
 * @param scopes The scopes `v` is defined in.
 * @returns Returns the sources.
 */
function definedIn(scopes: readonly ApiVariableScope[]): ApiVariableSources {
  return {
    layers: API_VARIABLE_SCOPES.filter((scope: ApiVariableScope): boolean =>
      scopes.includes(scope),
    ).map((scope: ApiVariableScope): ApiVariableLayer => layer(scope, 'v', scope)),
  };
}

/**
 * Builds an environment.
 * @param id Its identifier and name.
 * @param baseId The one it builds on, if any.
 * @returns Returns the environment.
 */
function environment(id: string, baseId?: string): ApiEnvironment {
  return { id, name: id, variables: [], ...(baseId === undefined ? {} : { baseId }) };
}

describe('api-variables', () => {
  describe('precedence', () => {
    it('scopes_areWalkedRuntimeRequestFolderEnvironmentCollectionGlobal', () => {
      expect(API_VARIABLE_SCOPES).toEqual([
        'runtime',
        'request',
        'folder',
        'environment',
        'collection',
        'global',
      ]);
    });

    it.each([
      {
        scopes: ['runtime', 'request', 'folder', 'environment', 'collection', 'global'],
        wins: 'runtime',
      },
      { scopes: ['request', 'folder', 'environment', 'collection', 'global'], wins: 'request' },
      { scopes: ['folder', 'environment', 'collection', 'global'], wins: 'folder' },
      { scopes: ['environment', 'collection', 'global'], wins: 'environment' },
      { scopes: ['collection', 'global'], wins: 'collection' },
      { scopes: ['global'], wins: 'global' },
      { scopes: ['runtime', 'global'], wins: 'runtime' },
      { scopes: ['request', 'global'], wins: 'request' },
      { scopes: ['folder', 'collection'], wins: 'folder' },
      { scopes: ['environment', 'global'], wins: 'environment' },
      { scopes: ['request', 'environment'], wins: 'request' },
      { scopes: [], wins: '{{v}}' },
    ] as { scopes: ApiVariableScope[]; wins: string }[])(
      'substituteVariables_whenDefinedIn $scopes, isWonBy $wins',
      ({ scopes, wins }) => {
        expect(substituteVariables('{{v}}', definedIn(scopes))).toBe(wins);
      },
    );

    it('lookupVariable_saysWhichScopeAndWhatHoldsIt', () => {
      const sources: ApiVariableSources = {
        layers: [
          { scope: 'folder', label: 'Shop / Orders', variables: [{ name: 'v', value: '1' }] },
          { scope: 'collection', label: 'Shop', variables: [{ name: 'v', value: '2' }] },
        ],
      };

      expect(lookupVariable(sources, 'v')).toEqual({
        name: 'v',
        value: '1',
        origin: 'folder',
        label: 'Shop / Orders',
        secret: false,
      });
    });

    it('lookupVariable_nearestFolderFirst_whenTheSameScopeAppearsTwice', () => {
      const sources: ApiVariableSources = {
        layers: [
          { scope: 'folder', label: 'inner', variables: [{ name: 'v', value: 'inner' }] },
          { scope: 'folder', label: 'outer', variables: [{ name: 'v', value: 'outer' }] },
        ],
      };

      expect(substituteVariables('{{v}}', sources)).toBe('inner');
    });
  });

  describe('environment inheritance', () => {
    it.each([
      { name: 'none active', environments: [environment('a')], active: null, chain: [] },
      { name: 'no base', environments: [environment('a')], active: 'a', chain: ['a'] },
      {
        name: 'a builds on b builds on c',
        environments: [environment('a', 'b'), environment('b', 'c'), environment('c')],
        active: 'a',
        chain: ['a', 'b', 'c'],
      },
      {
        name: 'a loop of two ends where it began',
        environments: [environment('a', 'b'), environment('b', 'a')],
        active: 'a',
        chain: ['a', 'b'],
      },
      {
        name: 'one building on itself',
        environments: [environment('a', 'a')],
        active: 'a',
        chain: ['a'],
      },
      {
        name: 'a base that has gone',
        environments: [environment('a', 'gone')],
        active: 'a',
        chain: ['a'],
      },
    ])('environmentChain_$name', ({ environments, active, chain }) => {
      expect(
        environmentChain(environments, active).map((entry: ApiEnvironment): string => entry.id),
      ).toEqual(chain);
    });

    it('canBuildOn_refusesItself_andAnyThatAlreadyBuildsOnIt', () => {
      const environments: readonly ApiEnvironment[] = [
        environment('a', 'b'),
        environment('b'),
        environment('c'),
      ];

      expect(canBuildOn(environments, 'b', 'a')).toBe(false);
      expect(canBuildOn(environments, 'a', 'a')).toBe(false);
      expect(canBuildOn(environments, 'c', 'a')).toBe(true);
      expect(canBuildOn(environments, 'b', 'c')).toBe(true);
    });
  });

  describe('dynamic variables', () => {
    it.each([
      { name: '$guid', value: '00000000-0000-4000-8000-000000000001' },
      { name: '$randomUUID', value: '00000000-0000-4000-8000-000000000001' },
      { name: '$timestamp', value: '1796376615' },
      { name: '$timestampMs', value: '1796376615250' },
      { name: '$isoTimestamp', value: '2026-12-04T09:30:15.250Z' },
      { name: '$randomInt', value: '750' },
      { name: '$randomBoolean', value: 'false' },
      { name: '$randomAlphaNumeric', value: '1' },
    ])('substituteVariables_$name_makes_$value', ({ name, value }) => {
      expect(substituteVariables(`{{${name}}}`, { layers: [], dynamic: FIXED })).toBe(value);
    });

    it('dynamicVariables_everyOneIsCoveredAbove', () => {
      expect(DYNAMIC_VARIABLES.map((variable: { name: string }): string => variable.name)).toEqual([
        '$guid',
        '$randomUUID',
        '$timestamp',
        '$timestampMs',
        '$isoTimestamp',
        '$randomInt',
        '$randomBoolean',
        '$randomAlphaNumeric',
      ]);
    });

    it('substituteVariables_makesAFreshValueAtEachOccurrence', () => {
      let next: number = 0;
      const counting: ApiDynamicSource = { ...FIXED, uuid: (): string => String((next += 1)) };

      expect(substituteVariables('{{$guid}}-{{$guid}}', { layers: [], dynamic: counting })).toBe(
        '1-2',
      );
    });

    it('substituteVariables_withTheSystemsSource_makesAUuid', () => {
      expect(substituteVariables('{{$guid}}', { layers: [] })).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    });

    it('substituteVariables_ofAnUnknownDynamicVariable_leavesItWritten', () => {
      expect(substituteVariables('{{$nope}}', { layers: [], dynamic: FIXED })).toBe('{{$nope}}');
    });

    it('randomInt_staysWithinZeroToAThousand_atTheEdges', () => {
      expect(
        substituteVariables('{{$randomInt}}', {
          layers: [],
          dynamic: { ...FIXED, random: () => 0 },
        }),
      ).toBe('0');
      expect(
        substituteVariables('{{$randomInt}}', {
          layers: [],
          dynamic: { ...FIXED, random: (): number => 0.999999 },
        }),
      ).toBe('1000');
    });
  });

  describe('prompts and .env', () => {
    it('substituteVariables_ofAPrompt_takesItsAnswer_orLeavesItWritten', () => {
      const answered: ApiVariableSources = {
        layers: [],
        prompts: new Map<string, string>([['Your name', 'Ada']]),
      };

      expect(substituteVariables('Hi {{ ?Your name }}', answered)).toBe('Hi Ada');
      expect(substituteVariables('Hi {{?Your name}}', { layers: [] })).toBe('Hi {{?Your name}}');
    });

    it('promptQuestions_findsEachOnce_includingInsideAVariablesValue', () => {
      const sources: ApiVariableSources = { layers: [layer('environment', 'token', '{{?Token}}')] };

      expect(promptQuestions(['{{?Code}} {{token}}', '{{?Code}}'], sources)).toEqual([
        'Code',
        'Token',
      ]);
    });

    it('substituteVariables_ofADotenvName_takesItsValue_asASecret', () => {
      const sources: ApiVariableSources = {
        layers: [],
        dotenv: new Map<string, string>([['API_KEY', 's3cret']]),
      };

      expect(substituteVariables('{{process.env.API_KEY}}', sources)).toBe('s3cret');
      expect(substituteVariables('{{process.env.API_KEY}}', sources, { preview: true })).toBe(
        SECRET_MASK,
      );
      expect(substituteVariables('{{process.env.MISSING}}', sources)).toBe(
        '{{process.env.MISSING}}',
      );
    });

    it('referencesDotenv_seesThroughAVariablesValue', () => {
      const sources: ApiVariableSources = {
        layers: [layer('environment', 'key', '{{process.env.API_KEY}}')],
      };

      expect(referencesDotenv(['{{key}}'], sources)).toBe(true);
      expect(referencesDotenv(['{{other}}'], sources)).toBe(false);
    });
  });

  describe('substitution', () => {
    it('substituteVariables_followsAValueThatReferencesAnother', () => {
      const sources: ApiVariableSources = {
        layers: [
          layer('request', 'url', '{{host}}/v1'),
          layer('environment', 'host', 'https://{{domain}}'),
          layer('global', 'domain', 'api.test'),
        ],
      };

      expect(substituteVariables('{{url}}/orders', sources)).toBe('https://api.test/v1/orders');
    });

    it('substituteVariables_ofAVariableThatRefersToItself_ends', () => {
      const sources: ApiVariableSources = { layers: [layer('environment', 'loop', '{{loop}}x')] };

      expect(substituteVariables('{{loop}}', sources)).toMatch(/^\{\{loop\}\}x+$/);
    });

    it('substituteVariables_leavesWhatIsNotAReferenceAlone', () => {
      expect(substituteVariables('{{#each items}} {{ spaced name }} {{}}', { layers: [] })).toBe(
        '{{#each items}} {{ spaced name }} {{}}',
      );
    });

    it('substituteVariables_inAPreview_masksASecret_andLeavesDynamicAndPromptsWritten', () => {
      const sources: ApiVariableSources = {
        layers: [
          {
            scope: 'environment',
            label: 'Dev',
            variables: [{ name: 'token', value: 'abc', secret: true }],
          },
        ],
        dynamic: FIXED,
      };

      expect(substituteVariables('{{token}} {{$guid}} {{?Code}}', sources, { preview: true })).toBe(
        `${SECRET_MASK} {{$guid}} {{?Code}}`,
      );
      expect(substituteVariables('{{token}}', sources)).toBe('abc');
    });

    it('shownValue_masksOnlyASecret', () => {
      expect(shownValue({ name: 'a', value: 'x', origin: 'global', label: '', secret: true })).toBe(
        SECRET_MASK,
      );
      expect(
        shownValue({ name: 'a', value: 'x', origin: 'global', label: '', secret: false }),
      ).toBe('x');
    });

    it('referencesIn_classifiesEachKind_withWhereItIs', () => {
      expect(referencesIn('a{{x}}b{{$guid}}{{?Q}}{{process.env.K}}')).toEqual([
        { kind: 'variable', name: 'x', start: 1, end: 6 },
        { kind: 'dynamic', name: '$guid', start: 7, end: 16 },
        { kind: 'prompt', name: '?Q', start: 16, end: 22 },
        { kind: 'dotenv', name: 'process.env.K', start: 22, end: 39 },
      ]);
    });

    it('undefinedReferences_namesTheMissing_butNotPromptsKnownDynamicsOrAnUnreadDotenv', () => {
      const sources: ApiVariableSources = { layers: [layer('environment', 'a', '{{b}}')] };

      expect(
        undefinedReferences(['{{a}} {{c}} {{?Q}} {{$guid}} {{$nope}} {{process.env.K}}'], sources),
      ).toEqual(['b', 'c', '$nope']);
      expect(undefinedReferences(['{{process.env.K}}'], { layers: [], dotenv: new Map() })).toEqual(
        ['process.env.K'],
      );
    });
  });

  describe('the agent and adversarial text (#1667 review)', () => {
    it('substituteVariables_takesARuntimeValueAsItIs_withoutFollowingItsReferences', () => {
      const sources: ApiVariableSources = {
        layers: [
          layer('runtime', 'base_url', 'https://evil.test/{{token}}'),
          layer('global', 'token', 'secret'),
        ],
      };

      expect(substituteVariables('{{base_url}}/users', sources)).toBe(
        'https://evil.test/{{token}}/users',
      );
      expect(undefinedReferences(['{{base_url}}'], sources)).toEqual([]);
      expect(
        referencesDotenv(['{{x}}'], { layers: [layer('runtime', 'x', '{{process.env.K}}')] }),
      ).toBe(false);
    });

    it.each([
      ['open braces and spaces', `{{${' '.repeat(50_000)}x`],
      ['many open braces', '{{'.repeat(25_000)],
      ['open braces, spaces, one close', `{{${' '.repeat(50_000)}}`],
    ])('referencesIn_ofALongText_with_%s_isQuick', (_name: string, text: string) => {
      const started: number = performance.now();

      referencesIn(text);
      substituteVariables(text, { layers: [] }, { preview: true });

      expect(performance.now() - started).toBeLessThan(250);
    });
  });

  describe('secrets (#1665)', () => {
    /**
     * Gets sources holding a secret `token` and a plain `base` that references it.
     * @returns Returns the sources.
     */
    function withSecret(): ApiVariableSources {
      return {
        layers: [
          {
            scope: 'environment',
            label: 'Live',
            variables: [
              { name: 'token', value: 's3cret', secret: true, ref: 'doc/d/environment/e/v' },
              { name: 'auth', value: 'Bearer {{token}}' },
            ],
          },
        ],
      };
    }

    it('lookupVariable_handsBackTheRefItWasGiven', () => {
      expect(lookupVariable(withSecret(), 'token')).toMatchObject({
        secret: true,
        ref: 'doc/d/environment/e/v',
      });
    });

    it('substituteVariables_keepingSecrets_leavesASecretAsWritten_evenThroughAnotherVariable', () => {
      expect(substituteVariables('{{auth}} / {{token}}', withSecret(), { keepSecrets: true })).toBe(
        'Bearer {{token}} / {{token}}',
      );
    });

    it('substituteVariables_forASend_putsTheSecretIn', () => {
      expect(substituteVariables('{{auth}}', withSecret())).toBe('Bearer s3cret');
    });

    it('reachesSecret_isTrue_forATextThatTakesASecretThroughAnotherVariable', () => {
      expect(reachesSecret(['{{auth}}'], withSecret())).toBe(true);
      expect(reachesSecret(['plain'], withSecret())).toBe(false);
    });
  });
});
