import { CodeRequest } from './code-request';
import { goString } from './code-strings';

/**
 * Writes a request as a Go program using `net/http`, with a client of its own when a setting needs
 * one and `http.DefaultClient` otherwise.
 * @param request The request.
 * @returns Returns the program.
 */
export function generateGo(request: CodeRequest): string {
  const imports: Set<string> = new Set<string>(['fmt', 'io', 'net/http']);
  const body: readonly string[] = bodyLines(request, imports);
  const client: readonly string[] = clientLines(request, imports);
  const headers: readonly string[] = request.headers.map(
    (header: { readonly name: string; readonly value: string }): string =>
      `\treq.Header.Add(${goString(header.name)}, ${goString(header.value)})`,
  );
  const reader: string = request.body.kind === 'none' ? 'nil' : 'body';
  return [
    'package main',
    '',
    'import (',
    ...[...imports].sort().map((name: string): string => `\t"${name}"`),
    ')',
    '',
    'func main() {',
    ...body,
    `\treq, err := http.NewRequest(${goString(request.method)}, ${goString(request.url)}, ${reader})`,
    '\tif err != nil {',
    '\t\tpanic(err)',
    '\t}',
    ...headers,
    ...(request.body.kind === 'multipart'
      ? ['\treq.Header.Set("Content-Type", form.FormDataContentType())']
      : []),
    ...(request.basicAuth === undefined
      ? []
      : [
          `\treq.SetBasicAuth(${goString(request.basicAuth.username)}, ${goString(
            request.basicAuth.password,
          )})`,
        ]),
    ...client,
    '\tresp, err := client.Do(req)',
    '\tif err != nil {',
    '\t\tpanic(err)',
    '\t}',
    '\tdefer resp.Body.Close()',
    '\tdata, err := io.ReadAll(resp.Body)',
    '\tif err != nil {',
    '\t\tpanic(err)',
    '\t}',
    '\tfmt.Println(resp.Status)',
    '\tfmt.Println(string(data))',
    '}',
  ].join('\n');
}

/**
 * Writes the lines that build the body, adding the packages they use.
 * @param request The request.
 * @param imports The packages imported, added to.
 * @returns Returns the lines.
 */
function bodyLines(request: CodeRequest, imports: Set<string>): readonly string[] {
  switch (request.body.kind) {
    case 'none':
      return [];
    case 'text':
      imports.add('strings');
      return [`\tbody := strings.NewReader(${goString(request.body.text)})`];
    case 'multipart':
      imports.add('bytes');
      imports.add('mime/multipart');
      return [
        '\tbody := &bytes.Buffer{}',
        '\tform := multipart.NewWriter(body)',
        ...request.body.fields.map(
          (field: { readonly name: string; readonly value: string }): string =>
            `\tform.WriteField(${goString(field.name)}, ${goString(field.value)})`,
        ),
        '\tform.Close()',
      ];
  }
}

/**
 * Writes the lines that make the client, adding the packages they use: the default client unless a
 * setting needs its own.
 * @param request The request.
 * @param imports The packages imported, added to.
 * @returns Returns the lines.
 */
function clientLines(request: CodeRequest, imports: Set<string>): readonly string[] {
  const fields: string[] = [];
  if (request.verifyTls === false) {
    imports.add('crypto/tls');
    fields.push(
      '\t\tTransport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}},',
    );
  }
  if (request.followRedirects === false) {
    fields.push(
      '\t\tCheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },',
    );
  }
  if (request.timeoutSeconds !== undefined && request.timeoutSeconds > 0) {
    imports.add('time');
    fields.push(`\t\tTimeout: ${request.timeoutSeconds} * time.Second,`);
  }
  if (fields.length === 0) {
    return ['\tclient := http.DefaultClient'];
  }
  return ['\tclient := &http.Client{', ...fields, '\t}'];
}
