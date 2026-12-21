// Imports a JSON file the build wrote beside the renderer, as a JSON module (#1614). Kept out of the
// bundle on purpose: Angular's build targets browsers (Safari among them) that cannot take import
// attributes, so esbuild drops `with { type: 'json' }` from an import it bundles, and Chromium then
// refuses the file as a script. Copied as it is, this keeps the attribute. See `BuildAssets`.
export default function importJson(url) {
  return import(url, { with: { type: 'json' } });
}
