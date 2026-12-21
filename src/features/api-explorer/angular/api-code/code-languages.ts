import { CodeRequest } from './code-request';
import { generateCsharp } from './generate-csharp';
import { generateCurl } from './generate-curl';
import { generateGo } from './generate-go';
import { generateJava } from './generate-java';
import { generateFetch, generateNode } from './generate-javascript';
import { generatePowershell } from './generate-powershell';
import { generatePython } from './generate-python';

/**
 * Specifies a language code can be generated in.
 */
export type CodeLanguage =
  'curl' | 'fetch' | 'node' | 'python' | 'go' | 'csharp' | 'java' | 'powershell';

/**
 * Defines a language code can be generated in, as the picker offers it.
 */
export interface CodeLanguageInfo {
  /**
   * Gets the language's identifier.
   */
  readonly id: CodeLanguage;

  /**
   * Gets the name the picker shows.
   */
  readonly label: string;

  /**
   * Gets the editor language the code is coloured as.
   */
  readonly editorLanguage: string;

  /**
   * Gets the generator.
   */
  readonly generate: (request: CodeRequest) => string;
}

/**
 * The languages code can be generated in, in the order the picker offers them.
 */
export const CODE_LANGUAGES: readonly CodeLanguageInfo[] = [
  { id: 'curl', label: 'cURL', editorLanguage: 'shell', generate: generateCurl },
  {
    id: 'fetch',
    label: 'JavaScript (fetch)',
    editorLanguage: 'javascript',
    generate: generateFetch,
  },
  { id: 'node', label: 'Node.js (https)', editorLanguage: 'javascript', generate: generateNode },
  {
    id: 'python',
    label: 'Python (requests)',
    editorLanguage: 'python',
    generate: generatePython,
  },
  { id: 'go', label: 'Go (net/http)', editorLanguage: 'go', generate: generateGo },
  { id: 'csharp', label: 'C# (HttpClient)', editorLanguage: 'csharp', generate: generateCsharp },
  { id: 'java', label: 'Java (java.net.http)', editorLanguage: 'java', generate: generateJava },
  {
    id: 'powershell',
    // 7, not Windows PowerShell 5.1: the script uses -Form, -SkipCertificateCheck and `u{…}.
    label: 'PowerShell 7 (Invoke-RestMethod)',
    editorLanguage: 'powershell',
    generate: generatePowershell,
  },
];

/**
 * Finds a language by its identifier.
 * @param id The identifier, as the agent or a remembered choice gives it.
 * @returns Returns the language, or undefined when there is none by that identifier.
 */
export function codeLanguage(id: string): CodeLanguageInfo | undefined {
  return CODE_LANGUAGES.find((language: CodeLanguageInfo): boolean => language.id === id);
}
