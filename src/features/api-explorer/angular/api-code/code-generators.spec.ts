import { describe, expect, it } from 'vitest';
import { ApiRequest } from '@shared/api/api-client-types';
import { CODE_LANGUAGES, codeLanguage, CodeLanguageInfo } from './code-languages';
import { CodeRequest, encodeKeepingVariables, toCodeRequest } from './code-request';
import {
  csharpString,
  goString,
  groupHeaders,
  javaString,
  jsString,
  powershellString,
  pythonString,
  shellString,
} from './code-strings';

/**
 * The texts every language's string literal is checked against.
 */
const TEXTS: readonly (readonly [string, string])[] = [
  ['quotes', 'say "hi"'],
  ['a backslash', 'back\\slash'],
  ['line ends and a tab', 'line\nend\r\ttab'],
  ['unicode', 'é ☃ 😀'],
  ['controls', '\0\x01\x7f\x85'],
  ['separators and a BOM', ' ﻿'],
  ['a lone surrogate', '\ud800'],
  ['quotes of every kind and sigils', "it's ‘smart’ “quotes” $x `y"],
];

describe('string literals', () => {
  it.each(TEXTS)('jsString_readsBackAsTheSameText_%s', (_name: string, text: string) => {
    expect(JSON.parse(jsString(text))).toBe(text);
  });

  it.each<[string, (text: string) => string, readonly string[]]>([
    [
      'Python',
      pythonString,
      [
        '"say \\"hi\\""',
        '"back\\\\slash"',
        '"line\\nend\\r\\ttab"',
        '"é ☃ 😀"',
        '"\\x00\\x01\\x7F\\x85"',
        '"\\u2028\\uFEFF"',
        '"\\uD800"',
        '"it\'s ‘smart’ “quotes” $x `y"',
      ],
    ],
    [
      'Go',
      goString,
      [
        '"say \\"hi\\""',
        '"back\\\\slash"',
        '"line\\nend\\r\\ttab"',
        '"é ☃ 😀"',
        '"\\x00\\x01\\x7F\\u0085"',
        '"\\u2028\\uFEFF"',
        '"\\uFFFD"',
        '"it\'s ‘smart’ “quotes” $x `y"',
      ],
    ],
    [
      'C#',
      csharpString,
      [
        '"say \\"hi\\""',
        '"back\\\\slash"',
        '"line\\nend\\r\\ttab"',
        '"é ☃ 😀"',
        '"\\0\\u0001\\u007F\\u0085"',
        '"\\u2028\\uFEFF"',
        '"\\uD800"',
        '"it\'s ‘smart’ “quotes” $x `y"',
      ],
    ],
    [
      'Java',
      javaString,
      [
        '"say \\"hi\\""',
        '"back\\\\slash"',
        '"line\\nend\\r\\ttab"',
        '"é ☃ 😀"',
        '"\\000\\001\\177\\205"',
        '"\\u2028\\uFEFF"',
        '"\\uD800"',
        '"it\'s ‘smart’ “quotes” $x `y"',
      ],
    ],
    [
      'PowerShell',
      powershellString,
      [
        '\'say "hi"\'',
        "'back\\slash'",
        '"line`nend`r`ttab"',
        "'é ☃ 😀'",
        '"`0`u{0001}`u{007F}`u{0085}"',
        '"`u{2028}`u{FEFF}"',
        '"`u{FFFD}"',
        "'it''s ‘‘smart’’ “quotes” $x `y'",
      ],
    ],
    [
      'a POSIX shell',
      shellString,
      [
        '\'say "hi"\'',
        "'back\\slash'",
        "$'line\\nend\\r\\ttab'",
        "'é ☃ 😀'",
        "$'\\x00\\x01\\x7F\\xC2\\x85'",
        "$'\\xE2\\x80\\xA8\\xEF\\xBB\\xBF'",
        "$'\\xEF\\xBF\\xBD'",
        "'it'\\''s ‘smart’ “quotes” $x `y'",
      ],
    ],
  ])(
    'literals_%s',
    (_language: string, literal: (text: string) => string, expected: readonly string[]) => {
      expect(TEXTS.map(([, text]: readonly [string, string]): string => literal(text))).toEqual(
        expected,
      );
    },
  );

  it('powershellString_whenEscaping_escapesQuotesSigilsAndBackticks', () => {
    expect(powershellString('a"b“c$d`e\n')).toBe('"a`"b`“c`$d``e`n"');
  });

  it('javaString_neverWritesAUnicodeEscapeForALineEnd', () => {
    expect(javaString('\n\r\u000b')).toBe('"\\n\\r\\013"');
  });
});

/**
 * Builds a saved request with defaults for what a row leaves out.
 * @param values The values the row sets.
 * @returns Returns the request.
 */
function request(values: Partial<ApiRequest>): ApiRequest {
  return {
    id: 'r',
    parentId: 'c',
    name: 'Request',
    method: 'GET',
    url: 'https://a.test',
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
    ...values,
  };
}

/**
 * Builds an enabled row.
 * @param name The row's name.
 * @param value The row's value.
 * @returns Returns the row.
 */
function row(
  name: string,
  value: string,
): { id: string; name: string; value: string; enabled: boolean } {
  return { id: name, name, value, enabled: true };
}

describe('toCodeRequest', () => {
  const variables: ReadonlyMap<string, string> = new Map<string, string>([
    ['base', 'https://api.test'],
    ['token', 's3cret'],
  ]);

  it('toCodeRequest_substitutesVariables', () => {
    const resolved: CodeRequest = toCodeRequest(
      request({ url: '{{base}}/x', auth: { kind: 'bearer', token: '{{token}}' } }),
      { variables },
    );

    expect([resolved.url, resolved.headers]).toEqual([
      'https://api.test/x',
      [{ name: 'Authorization', value: 'Bearer s3cret' }],
    ]);
  });

  it('toCodeRequest_keepsVariables_whenAskedTo', () => {
    const resolved: CodeRequest = toCodeRequest(
      request({ url: '{{base}}/x', params: [row('q', '{{token}} x')] }),
      { variables: null },
    );

    expect(resolved.url).toBe('{{base}}/x?q={{token}}%20x');
  });

  it('toCodeRequest_leavesPlaceholdersAsVariables_evenWhenSubstituting', () => {
    const resolved: CodeRequest = toCodeRequest(
      request({ url: '{{base}}/x', headers: [row('X-Key', '{{token}}')] }),
      { variables, placeholders: new Set<string>(['token']) },
    );

    expect([resolved.url, resolved.headers[0].value]).toEqual(['https://api.test/x', '{{token}}']);
  });

  it('toCodeRequest_dropsDisabledRows_andAddsTheContentType', () => {
    const resolved: CodeRequest = toCodeRequest(
      request({
        method: 'POST',
        headers: [{ ...row('X-Off', '1'), enabled: false }],
        body: { kind: 'json', text: '{}', fields: [] },
      }),
      { variables: null },
    );

    expect(resolved.headers).toEqual([{ name: 'Content-Type', value: 'application/json' }]);
  });

  it('toCodeRequest_writesAUrlEncodedBodyAsText', () => {
    const resolved: CodeRequest = toCodeRequest(
      request({
        method: 'POST',
        body: { kind: 'urlencoded', text: '', fields: [row('a b', 'c&d'), row('e', 'f')] },
      }),
      { variables: null },
    );

    expect(resolved.body).toEqual({ kind: 'text', text: 'a%20b=c%26d&e=f' });
  });

  it('toCodeRequest_keepsAFormStructured_andDropsAHandWrittenBoundary', () => {
    const resolved: CodeRequest = toCodeRequest(
      request({
        method: 'POST',
        headers: [row('Content-Type', 'multipart/form-data; boundary=x')],
        body: { kind: 'form', text: '', fields: [row('a', '1')] },
      }),
      { variables: null },
    );

    expect([resolved.headers, resolved.body]).toEqual([
      [],
      { kind: 'multipart', fields: [{ name: 'a', value: '1' }] },
    ]);
  });

  it('toCodeRequest_putsAQueryApiKeyInTheAddress', () => {
    const resolved: CodeRequest = toCodeRequest(
      request({
        url: 'https://a.test/?x=1',
        auth: { kind: 'api-key', key: 'k', value: 'v', in: 'query' },
      }),
      { variables: null },
    );

    expect(resolved.url).toBe('https://a.test/?x=1&k=v');
  });
});

describe('encodeKeepingVariables', () => {
  it('encodeKeepingVariables_encodesAroundVariables', () => {
    expect(encodeKeepingVariables('a b{{ id }}c&d')).toBe('a%20b{{ id }}c%26d');
  });
});

describe('groupHeaders', () => {
  it('groupHeaders_joinsARepeatedHeader_ignoringCase', () => {
    expect(
      groupHeaders([
        { name: 'Accept', value: 'a' },
        { name: 'X', value: '1' },
        { name: 'accept', value: 'b' },
      ]),
    ).toEqual([
      { name: 'Accept', value: 'a, b' },
      { name: 'X', value: '1' },
    ]);
  });
});

/**
 * A request that exercises every part a generator writes.
 */
const FULL: CodeRequest = {
  method: 'PUT',
  url: 'https://a.test/items?id=1',
  headers: [
    { name: 'X-Time', value: '10:20:30' },
    { name: 'Content-Type', value: 'application/json' },
  ],
  body: { kind: 'text', text: '{"name":"Zoë \\"q\\"\\n"}' },
  basicAuth: { username: 'ann', password: 'p:w' },
  verifyTls: false,
  followRedirects: false,
  timeoutSeconds: 30,
};

/**
 * A request with a multipart form.
 */
const FORM: CodeRequest = {
  method: 'POST',
  url: 'https://a.test/upload',
  headers: [],
  body: { kind: 'multipart', fields: [{ name: 'note', value: 'a "b"' }] },
};

describe('generators', () => {
  it.each<[string, readonly string[]]>([
    [
      'curl',
      [
        "curl -X PUT 'https://a.test/items?id=1'",
        "-H 'X-Time: 10:20:30'",
        "-u 'ann:p:w'",
        `--data-raw '{"name":"Zoë \\"q\\"\\n"}'`,
        '-k',
        '-m 30',
      ],
    ],
    [
      'fetch',
      [
        'await fetch("https://a.test/items?id=1", {',
        'method: "PUT",',
        '"X-Time": "10:20:30",',
        '"Authorization": "Basic YW5uOnA6dw==",',
        'body: "{\\"name\\":\\"Zoë \\\\\\"q\\\\\\"\\\\n\\"}",',
        'redirect: "manual",',
        'signal: AbortSignal.timeout(30000),',
      ],
    ],
    [
      'node',
      [
        "const https = require('node:https');",
        'const body = "{\\"name\\":\\"Zoë \\\\\\"q\\\\\\"\\\\n\\"}";',
        '"Content-Length": Buffer.byteLength(body),',
        'rejectUnauthorized: false,',
        'request.end(body);',
      ],
    ],
    [
      'python',
      [
        'url = "https://a.test/items?id=1"',
        '"X-Time": "10:20:30",',
        'data = "{\\"name\\":\\"Zoë \\\\\\"q\\\\\\"\\\\n\\"}".encode("utf-8")',
        'auth=("ann", "p:w"),',
        'verify=False,',
        'allow_redirects=False,',
        'timeout=30,',
      ],
    ],
    [
      'go',
      [
        '"crypto/tls"',
        '"strings"',
        '"time"',
        'body := strings.NewReader("{\\"name\\":\\"Zoë \\\\\\"q\\\\\\"\\\\n\\"}")',
        'req, err := http.NewRequest("PUT", "https://a.test/items?id=1", body)',
        'req.Header.Add("X-Time", "10:20:30")',
        'req.SetBasicAuth("ann", "p:w")',
        'InsecureSkipVerify: true',
        'return http.ErrUseLastResponse',
        'Timeout: 30 * time.Second,',
      ],
    ],
    [
      'csharp',
      [
        'new HttpMethod("PUT"), "https://a.test/items?id=1");',
        'request.Headers.TryAddWithoutValidation("X-Time", "10:20:30");',
        'request.Headers.TryAddWithoutValidation("Authorization", "Basic YW5uOnA6dw==");',
        'request.Content.Headers.TryAddWithoutValidation("Content-Type", "application/json");',
        'DangerousAcceptAnyServerCertificateValidator',
        'AllowAutoRedirect = false,',
        'Timeout = TimeSpan.FromSeconds(30)',
      ],
    ],
    [
      'java',
      [
        'URI.create("https://a.test/items?id=1")',
        '.method("PUT", HttpRequest.BodyPublishers.ofString("{\\"name\\":\\"Zoë \\\\\\"q\\\\\\"\\\\n\\"}"))',
        '.header("X-Time", "10:20:30")',
        '.followRedirects(HttpClient.Redirect.NEVER)',
        '.timeout(Duration.ofMillis(30000))',
      ],
    ],
    [
      'powershell',
      [
        "Uri = 'https://a.test/items?id=1'",
        "Method = 'PUT'",
        "'X-Time' = '10:20:30'",
        "ContentType = 'application/json'",
        `Body = '{"name":"Zoë \\"q\\"\\n"}'`,
        'SkipCertificateCheck = $true',
        'MaximumRedirection = 0',
        'TimeoutSec = 30',
      ],
    ],
  ])('generate_%s_writesEveryPart', (id: string, fragments: readonly string[]) => {
    const code: string = codeLanguage(id)!.generate(FULL);

    expect(fragments.filter((fragment: string): boolean => !code.includes(fragment))).toEqual([]);
  });

  it.each<[string, string]>([
    ['curl', `--form-string 'note=a "b"'`],
    ['fetch', 'form.append("note", "a \\"b\\"");'],
    ['node', 'multipart/form-data; boundary=----StudioFormBoundary'],
    ['python', '("note", (None, "a \\"b\\"")),'],
    ['go', 'form.WriteField("note", "a \\"b\\"")'],
    ['csharp', 'form.Add(new StringContent("a \\"b\\""), "note");'],
    ['java', 'Content-Disposition: form-data; name=\\"note\\"'],
    ['powershell', `'note' = 'a "b"'`],
  ])('generate_%s_writesAForm', (id: string, fragment: string) => {
    expect(codeLanguage(id)!.generate(FORM)).toContain(fragment);
  });

  it.each(CODE_LANGUAGES.map((language: CodeLanguageInfo): [string] => [language.id]))(
    'generate_%s_writesABareGet',
    (id: string) => {
      const code: string = codeLanguage(id)!.generate({
        method: 'GET',
        url: 'https://a.test',
        headers: [],
        body: { kind: 'none' },
      });

      expect(code).toContain('https://a.test');
    },
  );

  it('codeLanguage_whenUnknown_returnsUndefined', () => {
    expect(codeLanguage('cobol')).toBeUndefined();
  });
});
