// QuickJS for the command-line runner (#1670), its WebAssembly inside the bundle: the runner is one
// file copied onto a CI machine, with no node_modules beside it to load a `.wasm` file from. esbuild
// inlines the bytes (`--loader:.wasm=binary` in `npm run build:api-cli`).

import releaseVariant from '@jitl/quickjs-wasmfile-release-sync';
import quickJsWasm from '@jitl/quickjs-wasmfile-release-sync/wasm';
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core';

/**
 * Defines the one part of the `WebAssembly` global the runner uses, which a type library without
 * the DOM doesn't name.
 */
interface WebAssemblyCompiler {
  /**
   * Compiles a module.
   * @param bytes The module's bytes.
   * @returns Returns a promise resolving the compiled module.
   */
  compile(bytes: Uint8Array): Promise<object>;
}

/**
 * QuickJS's WebAssembly, compiled once for the whole run.
 */
let compiled: Promise<object> | undefined;

/**
 * Loads a fresh QuickJS module, as each script run has one of its own.
 * @returns Returns a promise resolving the module.
 */
export async function loadQuickJs(): Promise<QuickJSWASMModule> {
  compiled ??= (
    globalThis as unknown as { readonly WebAssembly: WebAssemblyCompiler }
  ).WebAssembly.compile(quickJsWasm);
  return newQuickJSWASMModuleFromVariant(
    newVariant(releaseVariant, { wasmModule: (await compiled) as never }),
  );
}
