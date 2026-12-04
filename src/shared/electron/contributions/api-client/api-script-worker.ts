// The entry point of the worker thread a request script runs on (#1669). Bundled on its own, with
// QuickJS inside it, to `dist-electron/electron/api-script-worker.js` (`npm run build:script-worker`).
// The main process starts one worker per run, hands it the run and the compiled QuickJS module, and
// takes back the outcome, so even a run that reaches its limits never freezes the main thread.

import releaseVariant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import { parentPort, workerData } from 'node:worker_threads';
import type { ApiScriptOutcome } from '@shared/api/api-scripts';
import { DEFAULT_SANDBOX_LIMITS, runScriptInSandbox } from './api-script-sandbox';
import type { ScriptWorkerData } from './api-script-runner';

const data: ScriptWorkerData = workerData as ScriptWorkerData;

void runScriptInSandbox(data.run, DEFAULT_SANDBOX_LIMITS, () =>
  newQuickJSWASMModuleFromVariant(
    // `module` is a WebAssembly.Module, compiled once by the main process.
    newVariant(releaseVariant, { wasmModule: data.module }),
  ),
).then((outcome: ApiScriptOutcome): void => {
  parentPort?.postMessage(outcome);
});
