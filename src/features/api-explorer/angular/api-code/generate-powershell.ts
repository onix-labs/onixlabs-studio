import { CodePair, CodeRequest, headersWithAuth } from './code-request';
import { groupHeaders, powershellString } from './code-strings';

/**
 * Writes a request as PowerShell using `Invoke-RestMethod`, its parameters splatted from a hashtable
 * so each sits on its own line. `-Form`, `-SkipCertificateCheck` and the like need PowerShell 7.
 * @param request The request.
 * @returns Returns the script.
 */
export function generatePowershell(request: CodeRequest): string {
  const all: readonly CodePair[] = groupHeaders(headersWithAuth(request));
  const isType: (header: CodePair) => boolean = (header: CodePair): boolean =>
    header.name.toLowerCase() === 'content-type';
  const type: CodePair | undefined = all.find(isType);
  const headers: readonly CodePair[] = all.filter((header: CodePair): boolean => !isType(header));
  const lines: string[] = [
    '$parameters = @{',
    `    Uri = ${powershellString(request.url)}`,
    `    Method = ${powershellString(request.method)}`,
  ];
  if (headers.length > 0) {
    lines.push('    Headers = @{');
    for (const header of headers) {
      lines.push(`        ${powershellString(header.name)} = ${powershellString(header.value)}`);
    }
    lines.push('    }');
  }
  if (request.body.kind === 'text') {
    if (type !== undefined) {
      lines.push(`    ContentType = ${powershellString(type.value)}`);
    }
    lines.push(`    Body = ${powershellString(request.body.text)}`);
  } else if (request.body.kind === 'multipart') {
    lines.push('    Form = @{');
    for (const field of groupHeaders(request.body.fields)) {
      lines.push(`        ${powershellString(field.name)} = ${powershellString(field.value)}`);
    }
    lines.push('    }');
  }
  lines.push(...settingLines(request), '}', '', 'Invoke-RestMethod @parameters');
  return lines.join('\n');
}

/**
 * Writes the parameters for a request's own settings.
 * @param request The request.
 * @returns Returns the lines.
 */
function settingLines(request: CodeRequest): readonly string[] {
  const lines: string[] = [];
  if (request.verifyTls === false) {
    lines.push('    SkipCertificateCheck = $true');
  }
  if (request.followRedirects === false) {
    lines.push('    MaximumRedirection = 0');
  } else if (request.maxRedirects !== undefined) {
    lines.push(`    MaximumRedirection = ${request.maxRedirects}`);
  }
  if (request.timeoutSeconds !== undefined && request.timeoutSeconds > 0) {
    lines.push(`    TimeoutSec = ${Math.ceil(request.timeoutSeconds)}`);
  }
  return lines;
}
