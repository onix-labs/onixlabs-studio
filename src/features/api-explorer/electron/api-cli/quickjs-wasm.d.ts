/**
 * QuickJS's WebAssembly, as esbuild's binary loader hands it to the command-line runner's bundle.
 */
declare module '@jitl/quickjs-wasmfile-release-sync/wasm' {
  /**
   * The module's bytes.
   */
  const bytes: Uint8Array;
  export default bytes;
}
