import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Builds the UI into build/web for embedding. `HAUL_TARGET=http://<PS5_IP>:8910 npm run dev` runs it against a console. */
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: {
    outDir: "../build/web",
    emptyOutDir: true,
    target: "safari13",
  },
  server: {
    proxy: process.env.HAUL_TARGET ? { "/api": process.env.HAUL_TARGET } : undefined,
  },
});
