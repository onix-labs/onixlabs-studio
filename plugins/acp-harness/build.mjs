// Builds the ACP agent harness into the layout its manifest names.
//
// The harness has no dependencies: it speaks the Agent Client Protocol and the MCP it serves Studio's
// tools over with Node's own modules, so the bundle is the whole of it. It is still packed as an npm
// package, as the other harnesses are, because a lockfile-provisioned tree may contain nothing but
// `node_modules/` (`isConfined` in `lockfile-provision.ts`): the harness has to BE one of the packages
// in it. `dist/package` is packed into a tarball, published as a release asset, and named by the
// lockfile.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { writePluginLicences } from '../../scripts/licences/plugin.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, 'dist', 'package');

rmSync(join(root, 'dist'), { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const bundled = await build({
  // Read back by writePluginLicences, so the notices list what was actually bundled (#1612).
  metafile: true,
  entryPoints: [join(root, 'src', 'main.ts')],
  bundle: true,
  platform: 'node',
  // Pinned so the output does not depend on where this was run from: esbuild writes each module's path
  // into the bundle as a comment, relative to the working directory, and the tarball's integrity is
  // pinned in a lockfile, so a bundle that differs by a comment is an install that fails verification.
  absWorkingDir: root,
  // Studio runs this under its own runtime — Electron's Node.
  target: 'node22',
  format: 'cjs',
  outfile: join(out, 'main.js'),
});

// Its licence, and the notices of what its bundle carries from others, travel in the tarball (#1612).
writePluginLicences({ root, metafile: bundled.metafile, out });

cpSync(join(root, 'package.json'), join(out, 'package.json'));
cpSync(join(root, 'plugin.json'), join(root, 'dist', 'plugin.json'));

console.log('built plugins/acp-harness/dist');
