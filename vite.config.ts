import { defineConfig } from "vite";

export default defineConfig({
  base: "/sketch-to-physics/",
  build: {
    target: "es2022",
    sourcemap: false
  }
});
