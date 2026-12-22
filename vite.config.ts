import { defineConfig } from "vite";

export default defineConfig({
  // GitHub Pages serves the project beneath this repository-specific path.
  base: "/sketch-to-physics/",
  // Keep the app, benchmark and adapter check as independent HTML entry points.
  input: {
    main: "index.html",
    benchmark: "benchmark.html",
    physicsSmoke: "physics-smoke.html",
    race: "race.html"
  },
  build: {
    target: "es2022",
    sourcemap: false
  }
});
