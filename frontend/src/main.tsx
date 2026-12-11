import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Buffer } from "buffer";
import process from "process";

// MeshJS (and its crypto stack) use the Node `Buffer` / `process` globals,
// including at module-evaluation time — so the globals must exist before
// any Mesh module is evaluated. The polyfill plugin's own global injection
// cannot be used (it injects an unresolvable shim specifier into modules
// outside this package), and @rollup/plugin-inject breaks CJS dependencies
// that mention Buffer. So: set the globals here, then import the app
// dynamically, so every Mesh module evaluates after the globals exist.
if (typeof globalThis.Buffer === "undefined") {
  (globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;
}
if (typeof (globalThis as unknown as { process?: unknown }).process === "undefined") {
  (globalThis as unknown as { process: typeof process }).process = process;
}
if (typeof (globalThis as unknown as { global?: unknown }).global === "undefined") {
  (globalThis as unknown as { global: typeof globalThis }).global = globalThis;
}

const { default: App } = await import("./App.js");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
