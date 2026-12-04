import { CodePair, CodeRequest, headersWithAuth } from './code-request';
import { javaString, MULTIPART_BOUNDARY, multipartText } from './code-strings';

/**
 * The headers `java.net.http` sets itself and refuses to be given.
 */
const RESTRICTED_HEADERS: ReadonlySet<string> = new Set<string>([
  'connection',
  'content-length',
  'expect',
  'host',
  'upgrade',
]);

/**
 * Writes a request as a Java program using `java.net.http` (Java 11 or later). It follows redirects
 * unless the request says not to, as the other languages do, though Java's own default is never.
 * @param request The request.
 * @returns Returns the program.
 */
export function generateJava(request: CodeRequest): string {
  const headers: CodePair[] = [...headersWithAuth(request)];
  let publisher: string = 'HttpRequest.BodyPublishers.noBody()';
  if (request.body.kind === 'text') {
    publisher = `HttpRequest.BodyPublishers.ofString(${javaString(request.body.text)})`;
  } else if (request.body.kind === 'multipart') {
    headers.push({
      name: 'Content-Type',
      value: `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
    });
    publisher = `HttpRequest.BodyPublishers.ofString(${javaString(
      multipartText(request.body.fields),
    )})`;
  }
  const timed: boolean = request.timeoutSeconds !== undefined && request.timeoutSeconds > 0;
  const builder: string[] = [
    `        HttpRequest request = HttpRequest.newBuilder(URI.create(${javaString(request.url)}))`,
    `            .method(${javaString(request.method)}, ${publisher})`,
  ];
  for (const header of headers) {
    builder.push(
      RESTRICTED_HEADERS.has(header.name.toLowerCase())
        ? `            // ${header.name} is set by HttpClient itself.`
        : `            .header(${javaString(header.name)}, ${javaString(header.value)})`,
    );
  }
  if (timed) {
    builder.push(
      `            .timeout(Duration.ofMillis(${Math.round((request.timeoutSeconds ?? 0) * 1000)}))`,
    );
  }
  builder.push('            .build();');
  return [
    'import java.net.URI;',
    'import java.net.http.HttpClient;',
    'import java.net.http.HttpRequest;',
    'import java.net.http.HttpResponse;',
    ...(timed ? ['import java.time.Duration;'] : []),
    '',
    'public class Main {',
    '    public static void main(String[] args) throws Exception {',
    ...clientLines(request),
    ...builder,
    '        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());',
    '        System.out.println(response.statusCode());',
    '        System.out.println(response.body());',
    '    }',
    '}',
  ].join('\n');
}

/**
 * Writes the lines that make the client.
 * @param request The request.
 * @returns Returns the lines.
 */
function clientLines(request: CodeRequest): readonly string[] {
  const lines: string[] = [];
  if (request.verifyTls === false) {
    lines.push(
      "        // HttpClient has no switch to skip the server's certificate check; Studio sends this",
      '        // request without it.',
    );
  }
  lines.push(
    '        HttpClient client = HttpClient.newBuilder()',
    `            .followRedirects(HttpClient.Redirect.${request.followRedirects === false ? 'NEVER' : 'NORMAL'})`,
  );
  if (request.allowHttp2 === false) {
    lines.push('            .version(HttpClient.Version.HTTP_1_1)');
  }
  lines.push('            .build();');
  return lines;
}
