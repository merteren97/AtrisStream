import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { version } from "./package.json";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [react(), {
    name: "lg-tv-bridge",
    apply: "build",
    generateBundle() {
      const source = readFileSync("node_modules/@webos-tools/cli/files/templates/tv-sdk-templates/bootplate-web/webOSTVjs-1.2.13/webOSTV.js");
      if (createHash("sha256").update(source).digest("hex") !== "2e83e028aef8651ef0b79b25a70c7ebc076a36781486a68623634bc0c2162670") {
        throw new Error("Unexpected LG webOSTV.js distribution");
      }
      this.emitFile({ type: "asset", fileName: "webOSTV.js", source });
    },
  }],
  base: "./",
  clearScreen: false,
  build: {
    target: "chrome87",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    minify: "esbuild",
    rollupOptions: {
      output: {
        manualChunks: {
          hls: ["hls.js"],
          vendor: ["react", "react-dom", "zustand", "lucide-react"],
        },
      },
    },
  },
  server: {
    port: 5174,
    strictPort: true,
  },
});
