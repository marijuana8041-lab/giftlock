import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// MeshJS uses Node built-ins (crypto, stream, …); the polyfill plugin
// supplies browser implementations so the bundle builds.
//
// Buffer/global/process as bare globals: the plugin's own global injection
// cannot be used — it injects `import "vite-plugin-node-polyfills/shims/…"`
// into every module that mentions Buffer, and that specifier fails to
// resolve from modules that live outside this package (giftlock-off-chain),
// because the plugin maps bare "buffer" to the shim specifier and the alias
// plugin returns that replacement as the final id without re-resolving it.
// @rollup/plugin-inject was tried and breaks CJS dependencies that mention
// Buffer (it turns them into ESM, losing their exports). Instead, main.tsx
// sets the globals itself and dynamically imports the app afterwards, so
// every Mesh module evaluates after the globals exist. The direct aliases
// below cover ordinary `import "buffer"` / `import "process"` statements.
const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const bufferFile = file("./node_modules/buffer/index.js");
const processFile = file("./node_modules/process/index.js");
const shimFile = (name: string) =>
  file(`./node_modules/vite-plugin-node-polyfills/shims/${name}/dist/index.js`);

export default defineConfig({
  plugins: [
    react(),
    nodePolyfills({ globals: { Buffer: false, global: false, process: false } }),
  ],
  resolve: {
    alias: {
      buffer: bufferFile,
      process: processFile,
      global: shimFile("global"),
      "vite-plugin-node-polyfills/shims/buffer": shimFile("buffer"),
      "vite-plugin-node-polyfills/shims/global": shimFile("global"),
      "vite-plugin-node-polyfills/shims/process": shimFile("process"),
    },
  },
  server: { port: 5173 },
  // Top-level await in main.tsx (globals first, then dynamic app import)
  // needs es2022.
  build: { target: "es2022" },
});
