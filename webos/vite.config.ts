import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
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
