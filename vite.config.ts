import { defineConfig } from "vite";

export default defineConfig({
  base: "/sketch-to-physics/",
  input: {
    main: "index.html",
    benchmark: "benchmark.html",
    physicsSmoke: "physics-smoke.html"
  },
  build: {
    target: "es2022",
    sourcemap: false
  }
});
