import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isInside, pathOf, resolveRequest, ResolvedRequest, segmentsOf } from './resolve-request';

describe('resolveRequest (#1062)', () => {
  let scratch: string = '';
  let root: string = '';

  beforeAll(() => {
    scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'live-server-resolve-')));
    root = path.join(scratch, 'site');
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(root, 'empty'));
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(scratch, 'secret'));
    fs.writeFileSync(path.join(root, 'index.html'), '<p>home</p>');
    fs.writeFileSync(path.join(root, 'docs', 'index.html'), '<p>docs</p>');
    fs.writeFileSync(path.join(root, 'a b.css'), 'p {}');
    fs.writeFileSync(path.join(root, '.env'), 'TOKEN=1');
    fs.writeFileSync(path.join(root, '.git', 'config'), '[core]');
    fs.writeFileSync(path.join(scratch, 'secret', 'passwd'), 'root');
    fs.writeFileSync(path.join(scratch, 'site-other.txt'), 'sibling');
    fs.symlinkSync(path.join(scratch, 'secret'), path.join(root, 'out'));
    fs.symlinkSync(path.join(scratch, 'secret', 'passwd'), path.join(root, 'linked.txt'));
    fs.symlinkSync(path.join(root, 'index.html'), path.join(root, 'alias.html'));
    // Links that stay inside the folder but land on what a dot name hides.
    fs.symlinkSync(path.join(root, '.git'), path.join(root, 'public'));
    fs.mkdirSync(path.join(root, 'sub'));
    fs.symlinkSync(path.join(root, '.env'), path.join(root, 'sub', 'env.txt'));
    fs.mkdirSync(path.join(root, '.drafts'));
    fs.writeFileSync(path.join(root, '.drafts', 'index.html'), '<p>draft</p>');
    fs.mkdirSync(path.join(root, 'preview'));
    fs.symlinkSync(
      path.join(root, '.drafts', 'index.html'),
      path.join(root, 'preview', 'index.html'),
    );
  });

  afterAll(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it('serves_aFile_atItsPath', async () => {
    expect(await resolveRequest(root, '/a%20b.css?v=1#x')).toEqual({
      kind: 'file',
      file: path.join(root, 'a b.css'),
    });
  });

  it('serves_theFolder_asItsIndexPage', async () => {
    expect(await resolveRequest(root, '/')).toEqual({
      kind: 'file',
      file: path.join(root, 'index.html'),
    });
    expect(await resolveRequest(root, '/docs/')).toEqual({
      kind: 'file',
      file: path.join(root, 'docs', 'index.html'),
    });
  });

  it('redirects_aFolderAskedForWithoutItsSlash', async () => {
    expect(await resolveRequest(root, '/docs')).toEqual({ kind: 'redirect', location: '/docs/' });
  });

  it('redirects_onlyWithinTheSite_whateverTheSlashesAskedFor', async () => {
    // A folder named like a host, asked for as `//example.com`, must not redirect off-site.
    fs.mkdirSync(path.join(root, 'example.com', 'a b'), { recursive: true });
    expect(await resolveRequest(root, '//example.com')).toEqual({
      kind: 'redirect',
      location: '/example.com/',
    });
    expect(await resolveRequest(root, '//example.com//a%20b')).toEqual({
      kind: 'redirect',
      location: '/example.com/a%20b/',
    });
  });

  it('redirects_onlyWithinTheSite_whateverEncodedSlashesOrBackslashesAskFor', async () => {
    // An encoded slash must not rebuild the `//` the segments were split on, and browsers read a
    // Location of `/\host` as `//host`, so a backslash is refused rather than redirected.
    fs.mkdirSync(path.join(root, 'example.com'), { recursive: true });
    fs.mkdirSync(path.join(root, '\\evil.example'), { recursive: true });
    const encodedSlashes: ResolvedRequest = await resolveRequest(root, '/%2F%2Fexample.com');
    expect(encodedSlashes.kind).toBe('redirect');
    const location: string = encodedSlashes.kind === 'redirect' ? encodedSlashes.location : '';
    expect(new URL(location, 'http://127.0.0.1:5500/').host).toBe('127.0.0.1:5500');
    expect(await resolveRequest(root, '/%5Cevil.example')).toEqual({ kind: 'forbidden' });
    expect(await resolveRequest(root, '/\\evil.example')).toEqual({ kind: 'forbidden' });
  });

  it('lists_noFolder_withoutAnIndexPage', async () => {
    expect(await resolveRequest(root, '/empty/')).toEqual({ kind: 'not-found' });
  });

  it('serves_aLinkThatStaysInside', async () => {
    expect(await resolveRequest(root, '/alias.html')).toEqual({
      kind: 'file',
      file: path.join(root, 'index.html'),
    });
  });

  it.each<string>(['/.env', '/.git/config', '/missing.html'])(
    'serves_nothing_for %s',
    async (target: string) => {
      expect(await resolveRequest(root, target)).toEqual({ kind: 'not-found' });
    },
  );

  it.each<string>([
    '/../secret/passwd',
    '/..%2fsecret%2fpasswd',
    '/%2e%2e/secret/passwd',
    '/%252e%252e/secret/passwd',
    '/docs/../../secret/passwd',
    '/....//secret/passwd',
    '/..\\secret\\passwd',
    '/%5c..%5csecret%5cpasswd',
    '/index.html%00.png',
    '/%E0%A4%A',
    '/out/passwd',
    '/linked.txt',
    'secret/passwd',
  ])('refuses %s', async (target: string) => {
    const resolved: ResolvedRequest = await resolveRequest(root, target);

    expect(resolved.kind === 'forbidden' || resolved.kind === 'not-found').toBe(true);
    expect(resolved.kind).not.toBe('file');
  });

  it.each<string>(['/public/config', '/public/', '/sub/env.txt', '/preview/'])(
    'serves_nothing_throughALinkToADotName %s',
    async (target: string) => {
      expect(await resolveRequest(root, target)).toEqual({ kind: 'not-found' });
    },
  );

  it('refuses_aTraversal_asForbidden', async () => {
    expect(await resolveRequest(root, '/../secret/passwd')).toEqual({ kind: 'forbidden' });
    expect(await resolveRequest(root, '/out/passwd')).toEqual({ kind: 'forbidden' });
  });

  it('splits_theQueryAndFragment_offThePath', () => {
    expect(pathOf('/a.html?x=1#top')).toBe('/a.html');
    expect(pathOf('/a.html#top?x')).toBe('/a.html');
  });

  it('decodes_onceAndRefusesWhatIsNotAPlainPath', () => {
    expect(segmentsOf('/a/%2e/b')).toBeNull();
    expect(segmentsOf('/a//b/')).toEqual(['a', 'b']);
    expect(segmentsOf('relative')).toBeNull();
  });

  it('compares_wholeSegments_notPrefixes', () => {
    expect(isInside(root, path.join(scratch, 'site-other.txt'))).toBe(false);
    expect(isInside(root, root)).toBe(true);
    expect(isInside(root, path.join(root, 'x'))).toBe(true);
  });
});
