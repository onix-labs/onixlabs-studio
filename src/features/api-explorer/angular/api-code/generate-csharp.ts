import { CodePair, CodeRequest, headersWithAuth } from './code-request';
import { csharpString } from './code-strings';

/**
 * The headers .NET keeps on the content rather than on the request; added to the request, they are
 * refused.
 */
const CONTENT_HEADERS: ReadonlySet<string> = new Set<string>([
  'allow',
  'content-disposition',
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-md5',
  'content-range',
  'content-type',
  'expires',
  'last-modified',
]);

/**
 * Writes a request as C# top-level statements using `HttpClient`.
 * @param request The request.
 * @returns Returns the code.
 */
export function generateCsharp(request: CodeRequest): string {
  const headers: readonly CodePair[] = headersWithAuth(request);
  const onContent: (header: CodePair) => boolean = (header: CodePair): boolean =>
    CONTENT_HEADERS.has(header.name.toLowerCase());
  const lines: string[] = [
    'using System.Net.Http;',
    'using System.Text;',
    '',
    ...clientLines(request),
  ];
  lines.push(
    `using var request = new HttpRequestMessage(new HttpMethod(${csharpString(
      request.method,
    )}), ${csharpString(request.url)});`,
  );
  for (const header of headers.filter((candidate: CodePair): boolean => !onContent(candidate))) {
    lines.push(
      `request.Headers.TryAddWithoutValidation(${csharpString(header.name)}, ${csharpString(
        header.value,
      )});`,
    );
  }
  lines.push(...contentLines(request, headers.filter(onContent)));
  lines.push(
    '',
    'using var response = await client.SendAsync(request);',
    'Console.WriteLine((int)response.StatusCode);',
    'Console.WriteLine(await response.Content.ReadAsStringAsync());',
  );
  return lines.join('\n');
}

/**
 * Writes the lines that make the client, with a handler of its own when a setting needs one.
 * @param request The request.
 * @returns Returns the lines.
 */
function clientLines(request: CodeRequest): readonly string[] {
  const handler: string[] = [];
  if (request.verifyTls === false) {
    handler.push(
      '    ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator,',
    );
  }
  if (request.followRedirects === false) {
    handler.push('    AllowAutoRedirect = false,');
  }
  if (request.maxRedirects !== undefined && request.followRedirects !== false) {
    handler.push(`    MaxAutomaticRedirections = ${request.maxRedirects},`);
  }
  const timeout: string =
    request.timeoutSeconds !== undefined && request.timeoutSeconds > 0
      ? ` { Timeout = TimeSpan.FromSeconds(${request.timeoutSeconds}) }`
      : '';
  if (handler.length === 0) {
    return [`using var client = new HttpClient()${timeout};`];
  }
  return [
    'using var handler = new HttpClientHandler',
    '{',
    ...handler,
    '};',
    `using var client = new HttpClient(handler)${timeout};`,
  ];
}

/**
 * Writes the lines that set the body and the headers that belong on it.
 * @param request The request.
 * @param headers The content headers.
 * @returns Returns the lines.
 */
function contentLines(request: CodeRequest, headers: readonly CodePair[]): readonly string[] {
  switch (request.body.kind) {
    case 'none':
      return [];
    case 'multipart':
      return [
        'var form = new MultipartFormDataContent();',
        ...request.body.fields.map(
          (field: CodePair): string =>
            `form.Add(new StringContent(${csharpString(field.value)}), ${csharpString(field.name)});`,
        ),
        'request.Content = form;',
      ];
    case 'text':
      return [
        `request.Content = new ByteArrayContent(Encoding.UTF8.GetBytes(${csharpString(
          request.body.text,
        )}));`,
        ...headers
          .filter((header: CodePair): boolean => header.name.toLowerCase() !== 'content-length')
          .map(
            (header: CodePair): string =>
              `request.Content.Headers.TryAddWithoutValidation(${csharpString(
                header.name,
              )}, ${csharpString(header.value)});`,
          ),
      ];
  }
}
