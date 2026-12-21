import { CodePair, CodeRequest, headersWithAuth } from './code-request';
import { groupHeaders, jsString, MULTIPART_BOUNDARY, multipartText } from './code-strings';

/**
 * Writes a request as JavaScript using `fetch`, which runs as it is in a browser, Deno, Bun and
 * Node 18 or later.
 * @param request The request.
 * @returns Returns the code.
 */
export function generateFetch(request: CodeRequest): string {
  const lines: string[] = [];
  const options: string[] = [`  method: ${jsString(request.method)},`];
  const headers: readonly CodePair[] = headersWithAuth(request);
  if (headers.length > 0) {
    options.push(`  headers: ${headersLiteral(headers, '  ')},`);
  }
  if (request.body.kind === 'multipart') {
    lines.push('const form = new FormData();');
    for (const field of request.body.fields) {
      lines.push(`form.append(${jsString(field.name)}, ${jsString(field.value)});`);
    }
    lines.push('');
    options.push('  body: form,');
  } else if (request.body.kind === 'text') {
    options.push(`  body: ${jsString(request.body.text)},`);
  }
  if (request.followRedirects === false) {
    options.push('  redirect: "manual",');
  }
  if (request.timeoutSeconds !== undefined && request.timeoutSeconds > 0) {
    options.push(`  signal: AbortSignal.timeout(${request.timeoutSeconds * 1000}),`);
  }
  if (request.verifyTls === false) {
    lines.push(
      "// fetch can't skip the server's certificate check; Studio sends this one without it.",
    );
  }
  lines.push(
    `const response = await fetch(${jsString(request.url)}, {`,
    ...options,
    '});',
    '',
    'console.log(response.status, await response.text());',
  );
  return lines.join('\n');
}

/**
 * Writes a request as Node.js using its built-in `https` (or `http`) module. Chosen over Node's
 * `fetch` because the JavaScript tab is already `fetch` and runs in Node 18 or later as it is; this
 * tab is the one for code with no globals assumed, that runs on any Node version, and that can skip
 * the certificate check, which `fetch` cannot.
 * @param request The request.
 * @returns Returns the code.
 */
export function generateNode(request: CodeRequest): string {
  const module: string = /^http:/i.test(request.url) ? 'http' : 'https';
  const headers: CodePair[] = [...headersWithAuth(request)];
  let body: string | null = null;
  if (request.body.kind === 'multipart') {
    headers.push({
      name: 'Content-Type',
      value: `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
    });
    body = multipartText(request.body.fields);
  } else if (request.body.kind === 'text') {
    body = request.body.text;
  }
  const options: string[] = [`  method: ${jsString(request.method)},`];
  if (headers.length > 0 || body !== null) {
    options.push(`  headers: ${headersLiteral(headers, '  ', body !== null)},`);
  }
  if (request.verifyTls === false && module === 'https') {
    options.push('  rejectUnauthorized: false,');
  }
  if (request.timeoutSeconds !== undefined && request.timeoutSeconds > 0) {
    options.push(`  timeout: ${request.timeoutSeconds * 1000},`);
  }
  return [
    `const ${module} = require('node:${module}');`,
    '',
    ...(body === null ? [] : [`const body = ${jsString(body)};`, '']),
    `const request = ${module}.request(${jsString(request.url)}, {`,
    ...options,
    '}, (response) => {',
    "  let data = '';",
    "  response.setEncoding('utf8');",
    "  response.on('data', (chunk) => { data += chunk; });",
    "  response.on('end', () => { console.log(response.statusCode, data); });",
    '});',
    '',
    "request.on('error', (error) => { console.error(error); });",
    ...(request.timeoutSeconds !== undefined && request.timeoutSeconds > 0
      ? ["request.on('timeout', () => { request.destroy(new Error('Timed out')); });"]
      : []),
    body === null ? 'request.end();' : 'request.end(body);',
  ].join('\n');
}

/**
 * Writes headers as an object literal: a repeated header as one, its values joined.
 * @param headers The headers.
 * @param indent The indent of the line the literal starts on.
 * @param withLength Whether to add a `Content-Length` worked out from `body`.
 * @returns Returns the literal.
 */
function headersLiteral(
  headers: readonly CodePair[],
  indent: string,
  withLength: boolean = false,
): string {
  const sent: readonly CodePair[] = withLength
    ? headers.filter((header: CodePair): boolean => header.name.toLowerCase() !== 'content-length')
    : headers;
  const entries: string[] = groupHeaders(sent).map(
    (header: CodePair): string => `${indent}  ${jsString(header.name)}: ${jsString(header.value)},`,
  );
  if (withLength) {
    entries.push(`${indent}  "Content-Length": Buffer.byteLength(body),`);
  }
  return `{\n${entries.join('\n')}\n${indent}}`;
}
