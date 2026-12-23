import { defineConfig } from "vitest/config"
import react from "@vitejs/plugin-react"
import path from "path"

export default defineConfig({
  plugins: [react()],
  // react-draggable (under react-grid-layout) reads this on every drag, and
  // browsers have no `process`, so dashboard dragging threw without it.
  define: {
    "process.env.DRAGGABLE_DEBUG": "undefined",
  },
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  server: {
    port: 3000,
    proxy: {
      "/api": { target: "http://localhost:9761" },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
  base: "./",
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
})
