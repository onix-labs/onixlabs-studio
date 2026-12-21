import { CodeRequest } from './code-request';
import { groupHeaders, pythonString } from './code-strings';

/**
 * Writes a request as Python using `requests`. The body is sent as UTF-8 bytes, because `requests`
 * would otherwise encode a text body as Latin-1 and fail on anything outside it.
 * @param request The request.
 * @returns Returns the code.
 */
export function generatePython(request: CodeRequest): string {
  const lines: string[] = ['import requests', '', `url = ${pythonString(request.url)}`];
  const call: string[] = [`    ${pythonString(request.method)},`, '    url,'];
  if (request.headers.length > 0) {
    lines.push('headers = {');
    for (const header of groupHeaders(request.headers)) {
      lines.push(`    ${pythonString(header.name)}: ${pythonString(header.value)},`);
    }
    lines.push('}');
    call.push('    headers=headers,');
  }
  if (request.body.kind === 'text') {
    lines.push(`data = ${pythonString(request.body.text)}.encode("utf-8")`);
    call.push('    data=data,');
  } else if (request.body.kind === 'multipart') {
    // A list rather than a dict, so a field can repeat; (None, value) makes it a plain field.
    lines.push('files = [');
    for (const field of request.body.fields) {
      lines.push(`    (${pythonString(field.name)}, (None, ${pythonString(field.value)})),`);
    }
    lines.push(']');
    call.push('    files=files,');
  }
  call.push(...settingArguments(request));
  lines.push(
    '',
    'response = requests.request(',
    ...call,
    ')',
    '',
    'print(response.status_code)',
    'print(response.text)',
  );
  return lines.join('\n');
}

/**
 * Writes the keyword arguments for basic auth and a request's own settings.
 * @param request The request.
 * @returns Returns the arguments, one to a line.
 */
function settingArguments(request: CodeRequest): readonly string[] {
  const settings: string[] = [];
  if (request.basicAuth !== undefined) {
    const { username, password }: { readonly username: string; readonly password: string } =
      request.basicAuth;
    settings.push(`    auth=(${pythonString(username)}, ${pythonString(password)}),`);
  }
  if (request.verifyTls === false) {
    settings.push('    verify=False,');
  }
  if (request.followRedirects !== undefined) {
    settings.push(`    allow_redirects=${request.followRedirects ? 'True' : 'False'},`);
  }
  if (request.timeoutSeconds !== undefined && request.timeoutSeconds > 0) {
    settings.push(`    timeout=${request.timeoutSeconds},`);
  }
  return settings;
}
