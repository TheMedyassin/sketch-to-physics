import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  base: "/sketch-to-physics/",
  input: {
    main: resolve(process.cwd(), "index.html"),
    benchmark: resolve(process.cwd(), "benchmark.html")
  },
  build: {
    target: "es2022",
    sourcemap: false
  }
});
