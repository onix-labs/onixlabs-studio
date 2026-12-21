import type {
  ApiImportErrorCode,
  ApiImportFormat,
  ApiImportNote,
} from '@shared/api/api-import-types';

/**
 * Words an import's report in the interface's language. The main process reports codes and
 * details; the sentences are made here, where `$localize` is.
 */

/**
 * Names the kind of file an import read.
 * @param format The kind.
 * @returns Returns its name.
 */
export function formatLabel(format: ApiImportFormat): string {
  switch (format) {
    case 'postman':
      return $localize`:Kind of file an API import read:Postman collection`;
    case 'postman-environment':
      return $localize`:Kind of file an API import read:Postman environment`;
    case 'insomnia':
      return $localize`:Kind of file an API import read:Insomnia export`;
    case 'openapi':
      return $localize`:Kind of file an API import read:OpenAPI description`;
    case 'swagger':
      return $localize`:Kind of file an API import read:Swagger description`;
    case 'har':
      return $localize`:Kind of file an API import read; HAR is a recording of web traffic:HAR recording`;
    case 'opencollection':
      return $localize`:Kind of file an API import read:OpenCollection file`;
  }
}

/**
 * Says what one note of an import's report means.
 * @param note The note.
 * @returns Returns the sentence.
 */
export function noteText(note: ApiImportNote): string {
  const detail: string = note.detail;
  switch (note.code) {
    case 'script':
      return $localize`:Import report line; the placeholder is a kind of script, such as test or pre-request:A ${detail}:kind: script was left out. Scripts from other tools are never run.`;
    case 'auth':
      return $localize`:Import report line; the placeholder is a sign-in scheme such as digest:Its ${detail}:scheme: sign-in isn’t supported, so it was left out.`;
    case 'oauth':
      return $localize`:Import report line; the placeholder is the name of a variable:OAuth sign-in isn’t supported. Put a token in the ${detail}:variable: variable instead.`;
    case 'file':
      return $localize`:Import report line; the placeholder is a form field or file name:The file ${detail}:file: was left out, as requests can’t upload files yet.`;
    case 'method':
      return $localize`:Import report line; the placeholder is an HTTP method such as TRACE:Left out: the ${detail}:method: method isn’t supported.`;
    case 'body':
      return $localize`:Import report line; the placeholder is a kind of body, such as a content type:Its ${detail}:kind: body was left out.`;
    case 'request-type':
      return $localize`:Import report line; the placeholder is a kind of request, such as websocket:Left out: ${detail}:kind: requests aren’t supported.`;
    case 'template':
      return $localize`:Import report line; the placeholder is a dynamic value as written, such as a random identifier:${detail}:value: is kept as written and isn’t worked out when the request is sent.`;
    case 'setting':
      return $localize`:Import report line; the placeholder is the name of a setting:The ${detail}:setting: setting has no counterpart here, so it was left out.`;
    case 'cookie':
      return $localize`:Import report line; the placeholder is a cookie's name:The cookie ${detail}:cookie: was left out.`;
    case 'variables':
      return $localize`:Import report line; the placeholder is where the variables were set, such as collection or folder:Its ${detail}:scope: variables were put into an environment.`;
    case 'secret':
      return $localize`:Import report line; the placeholder is a variable's name:The file has no value for the secret ${detail}:variable:. Fill it in before sending.`;
    case 'examples':
      return $localize`:Import report line; the placeholder is a number:${detail}:count: saved examples were left out.`;
    case 'reference':
      return $localize`:Import report line; the placeholder is a reference to another file or address:${detail}:reference: couldn’t be followed. Only references inside the file are read.`;
    case 'separate-files':
      return $localize`:Import report line:Requests kept in separate files weren’t read. Import a single-file export instead.`;
    case 'body-too-large':
      return $localize`:Import report line; the placeholder is a size in megabytes:Its body is over ${detail}:size: MB, so it was left out.`;
    case 'request-too-large':
      return $localize`:Import report line; the placeholder is a size in megabytes:It holds over ${detail}:size: MB of text, so it was left out.`;
    case 'import-too-large':
      return $localize`:Import report line; the placeholder is a size in megabytes:The import reached its limit of ${detail}:size: MB of text, so the rest was left out.`;
    case 'duplicate-key':
      return $localize`:Import report line; the placeholder is a key in the imported file:The key ${detail}:key: is written more than once. The last one was used.`;
    case 'limit':
      return $localize`:Import report line; the placeholder is what there was too much of, such as requests:There were too many ${detail}:things:, so the rest were left out.`;
  }
}

/**
 * Says why a file could not be imported.
 * @param code Why.
 * @param detail The particulars.
 * @returns Returns the sentence.
 */
export function failureText(code: ApiImportErrorCode, detail: string): string {
  switch (code) {
    case 'too-large':
      return $localize`:Why an API import failed; the placeholder is a size in megabytes:The file is larger than ${detail}:size: MB.`;
    case 'unreadable':
      return $localize`:Why an API import failed:The file couldn’t be read.`;
    case 'invalid':
      return $localize`:Why an API import failed; the placeholder says what is wrong and where:The file isn’t valid JSON or YAML: ${detail}:problem:`;
    case 'too-complex':
      return $localize`:Why an API import failed:The file is nested too deeply or holds too much to import.`;
    case 'not-recognised':
      return $localize`:Why an API import failed:This isn’t a file Studio can import. It imports Postman, Insomnia, OpenAPI, Swagger, HAR and OpenCollection files.`;
    case 'unsupported-version':
      return $localize`:Why an API import failed; the placeholder names a file format and version:${detail}:version: files can’t be imported.`;
  }
}
