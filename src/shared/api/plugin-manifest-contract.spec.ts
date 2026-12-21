import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { PLUGIN_API_VERSION } from './plugin-manifest';

/**
 * The contract's shape, fingerprinted per API version.
 *
 * The plugin manifest is the one contract outside contributors write against, and the version says
 * which shape a build honours. The two must move together, and nothing else enforces that: a field
 * added without a bump ships a 1.3.0 that accepts what 1.3.0 never did, and a build refusing manifests
 * by version becomes a lie. So the exported types are reduced to their structure — names, members,
 * optionality, type text; no comments — and hashed, and the hash is pinned to the version here.
 *
 * When this fails, one of two things is true. The shape changed and the version did not: bump
 * `PLUGIN_API_VERSION` (minor when the contract only grows, major when a field changes meaning), record
 * why above the constant, and add the new version with the printed fingerprint. Or the version was
 * bumped without adding it here: add it. Never edit an existing entry — a published version's shape is
 * history.
 */
const FINGERPRINTS: Readonly<Record<string, string>> = {
  '1.3.0': 'ac21fce464a40790842d4c6f5a3b19e19d4fe6169ae0faf0af44f2d13c73c4a4',
  '1.4.0': '9c77f18a2e7cb7b380519c200c0af02ebeec8b9758684c89144eecd53babdabc',
  '1.5.0': '29eaeea4d996aaade5c5bdb0d96da1b1f18a2b250006a9e4b3b1ca91f1791f4a',
  '1.6.0': '63e7e7fe7f1e33a72ab8b785ca6f7b1579efc555d875335839f1b08948b2f7e5',
  '1.7.0': '2efa2dd56585c43c9d8cf9c5c6bc7ed80440990f59c3f4b988ce3d8c8c856a63',
  '1.8.0': 'ca2420374b95a0de00b38459641323cfadc575e1b7ba19fa0a52fed308f9c6de',
  '1.9.0': '7652256858cf21910c751251c2f88e93d5b5807b4e5b782eda957bbe366ea954',
  '1.10.0': 'bfaf9d60a6dec7cd63abaf5e63fb28cbc67ad1bc85f55e41231e9725f991c35d',
  '1.11.0': 'c1d32ae1b89f75ffe7bf6780d2544df503567775df172730165fa37937bc66c1',
  '1.12.0': '2d7fecd6cdbeb33d81f8fe2ee0e6b5645994d945b3f5c7cdd596715b39cdf400',
  '1.13.0': '5e579c63b36d119cdd68270ede7faf3339f4318e14e3d7903c3b23b724def76f',
  '1.14.0': '0bb0f2fe3350f95cfdb17b6c502fb32899f4defdacd33c9a6e3053e4bd65b2a8',
  '1.15.0': '8fc65a66adb7c8604adb889a8a084c17a40a5df2f3400c97247d9ec020df23fa',
  // The same shape as 1.15.0: what changed is the closed list of hosting capabilities (#851).
  '1.16.0': '8fc65a66adb7c8604adb889a8a084c17a40a5df2f3400c97247d9ec020df23fa',
  '1.17.0': '78cf93349a6999d28eb28405aa783460b193c3ba857443f04f2e9f32de094e07',
  '1.18.0': '791ccdb952a907c8b3c74d3d1f382933c4a71af100dc9ff3614d0ff5210dc552',
  '1.19.0': 'f04620539f8783ebe5d5d0e32acc8c5d08c556cf0d2b57694ae37cd627d60337',
  '1.20.0': '10c07ebba93084b2bb850e5e55ea7aaf707036a82f88063758c40cf7fe5b1d54',
  '1.21.0': 'a264aaf1a111e6b8426362d0f1d35cd2fc2c386eedf28bfff1b6d4f037e56e7b',
  '1.22.0': '2a5aaeda4c88616834ad26c41a652125422da4bfc82a03b72595ff069f008b2c',
  // The same shape as 1.22.0: what changed is the database-engine protocol (#1248).
  '1.23.0': '2a5aaeda4c88616834ad26c41a652125422da4bfc82a03b72595ff069f008b2c',
  // The same shape again: what changed is the container-engine protocol (#1250).
  '1.24.0': '2a5aaeda4c88616834ad26c41a652125422da4bfc82a03b72595ff069f008b2c',
  '1.25.0': '40c9662b3f14ef9fe757ec3b842ee57eada41d09179a53b4a1ff054b528c7b09',
  '1.26.0': '771dd15cbec4d5a234018e26490f6d055b08533c2c48ccd3967a6cf4c2f2eaa0',
  // The same shape as 1.26.0: what changed is the package-manager protocol's capabilities (#907).
  '1.27.0': '771dd15cbec4d5a234018e26490f6d055b08533c2c48ccd3967a6cf4c2f2eaa0',
  '1.28.0': '35047b5a862d4c1306dbe3a7a14ec8e978527460a8d04d233015d20df766e494',
  // The same shape as 1.28.0: what changed is the closed list of hosting capabilities (#1156).
  '1.29.0': '35047b5a862d4c1306dbe3a7a14ec8e978527460a8d04d233015d20df766e494',
  '1.30.0': '23ebb417cf286dda890a73bdfe811f62d4c5fdff0a26344b147ada9c27919dd5',
  '1.31.0': '7cf9df66af80b69c25ac29c9ee74c16021d45997c62682a3a968e578b1f79517',
  '1.32.0': '018e03dde25bf518595f7dd98034b0fd396be555e8f8ff0eb7624647c450bb63',
  '1.33.0': 'd58e7f6a0ed09c4025aa00407796573d70497e1b476c4b6e421bc699c5c06902',
  // The same shape as the version before it: what changed is the closed list of hosting capabilities
  // (#1634).
  '1.34.0': 'd58e7f6a0ed09c4025aa00407796573d70497e1b476c4b6e421bc699c5c06902',
  '1.35.0': 'c846ba80f9466115402ec1eefa08f395adb106fc0a143f81ded84e1b6a41ac15',
  // The same shape as 1.35.0: what changed is the closed list of hosting capabilities (#1681).
  '1.36.0': 'c846ba80f9466115402ec1eefa08f395adb106fc0a143f81ded84e1b6a41ac15',
};

/**
 * Collapses runs of whitespace so a reformatted type reads the same as before.
 * @param text The source text.
 * @returns Returns the text with single spaces.
 */
function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Renders one exported declaration as a single canonical line, or null when it is not part of the
 * contract's shape (functions, private helpers, the version constant itself).
 * @param node The top-level statement.
 * @param source The file it came from.
 * @returns Returns the canonical line, or null.
 */
function describeDeclaration(node: ts.Node, source: ts.SourceFile): string | null {
  const isExported: boolean =
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (modifier: ts.Modifier): boolean => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );
  if (!isExported) {
    return null;
  }
  if (ts.isInterfaceDeclaration(node)) {
    const members: string[] = node.members.map((member: ts.TypeElement): string => {
      const name: string = member.name === undefined ? '' : member.name.getText(source);
      const optional: string = member.questionToken === undefined ? '' : '?';
      const type: string =
        ts.isPropertySignature(member) && member.type !== undefined
          ? collapse(member.type.getText(source))
          : collapse(member.getText(source));
      return `${name}${optional}: ${type}`;
    });
    return `interface ${node.name.text} { ${members.join('; ')} }`;
  }
  if (ts.isTypeAliasDeclaration(node)) {
    return `type ${node.name.text} = ${collapse(node.type.getText(source))}`;
  }
  if (ts.isVariableStatement(node)) {
    const constants: string[] = node.declarationList.declarations
      .filter(
        (declaration: ts.VariableDeclaration): boolean =>
          declaration.initializer !== undefined &&
          ts.isArrayLiteralExpression(declaration.initializer),
      )
      .map(
        (declaration: ts.VariableDeclaration): string =>
          `const ${declaration.name.getText(source)} = ${collapse(declaration.initializer!.getText(source))}`,
      );
    return constants.length === 0 ? null : constants.join('\n');
  }
  return null;
}

/**
 * Reduces the contract file to its shape and hashes it.
 * @returns Returns the shape's SHA-256, and the shape itself for the failure message.
 */
function fingerprint(): { readonly hash: string; readonly shape: string } {
  const source: ts.SourceFile = ts.createSourceFile(
    'plugin-manifest.ts',
    readFileSync('src/shared/api/plugin-manifest.ts', 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const lines: string[] = source.statements
    .map((statement: ts.Statement): string | null => describeDeclaration(statement, source))
    .filter((line: string | null): line is string => line !== null);
  const shape: string = lines.join('\n');
  return { hash: createHash('sha256').update(shape).digest('hex'), shape };
}

describe('plugin manifest contract', () => {
  it('currentVersion_isRecorded', () => {
    expect(
      Object.keys(FINGERPRINTS),
      `PLUGIN_API_VERSION is ${PLUGIN_API_VERSION} but no fingerprint is recorded for it — add it`,
    ).toContain(PLUGIN_API_VERSION);
  });

  it('shape_matchesTheFingerprintOfItsVersion', () => {
    const { hash, shape } = fingerprint();
    expect(
      hash,
      `The plugin manifest's shape changed but PLUGIN_API_VERSION is still ${PLUGIN_API_VERSION}. ` +
        `Bump the version, record why, and pin the new fingerprint ${hash}.\n\nShape:\n${shape}`,
    ).toBe(FINGERPRINTS[PLUGIN_API_VERSION]);
  });
});
