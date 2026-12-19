# Repository audit

_Last reviewed: 19 December 2026_

This document records the engineering review of the repository as it stands, including changes made during the audit and the work that remains open.

## Runtime structure

- `src/main.ts` owns the editor UI, Three.js scene, camera input, object placement/selection, transform gizmo and fixed-step render loop.
- `src/physics/jolt-world.ts` owns the Jolt WASM world, rigid bodies and native collision-shape references. The editor only receives numeric handles and plain JavaScript transform values.
- `src/physics-smoke.ts` tests the physics adapter without relying on the editor renderer.
- `src/benchmark.ts` runs isolated Rapier/Jolt comparison scenarios. It is not imported by the live workspace.
- `scripts/benchmark-smoke.mjs` serves the production build and exercises the benchmark and editor in Chromium.
- `.github/workflows/build.yml` type-checks, builds, runs the browser suite and publishes the Pages artifact.

## Corrections made

- The Jolt adapter is loaded after the renderer is ready, so the editor can display its loading state before the physics module is fetched.
- Rejected editor transforms restore the last transform accepted by Jolt instead of leaving a render-only change.
- The physics adapter validates body motion types, sleeping flags, shape types, material values, quaternions and scale limits before calling native code.
- Caller-owned shape definitions are copied when a body is created; later mutations cannot silently change the collider used as the scaling basis.
- Scale values are constrained to the editor's supported range, and sphere/cylinder scale rules match their primitive geometry.
- Benchmark initialisation uses settled promise results so a successful Jolt runtime is not lost if Rapier module startup fails.
- Benchmark Jolt creation helpers now clean up temporary WASM wrappers when an intermediate body-creation call throws. Runtime cleanup is idempotent and attempts all body, shape and handler releases.
- The benchmark page uses checked DOM lookups instead of non-null assertions for its required controls.
- The Actions concurrency group is scoped to the triggering ref, so a pull-request validation run cannot cancel a deployment from `main`.
- GitHub Actions steps were moved to Node 24-compatible action releases.

## Verification

The release workflow is the authoritative verification path. It type-checks and builds the production site, then exercises:

- Jolt module startup, body creation/removal, transform updates and collision-shape scaling.
- Rejection of invalid sphere and undersized collider scales.
- Rapier/Jolt contact stacks at 100, 250, 500 and 1,000 bodies in alternating engine order.
- Continuous collision detection, ramp response and moving-platform carry.
- Low/Medium/High graphics profiles, with Low confirmed as the startup default.
- Camera orbit, pan and zoom.
- Object placement, selection, transform-mode switching, deletion, run, pause and clear.

The audit changes were verified by [GitHub Actions run #126](https://github.com/TheMedyassin/sketch-to-physics/actions/runs/50532441930), on commit `4c15b35225f93da7a5d3542e279d4206ce2e3cab`. Type-checking, the production build, the full Chromium browser suite, artifact upload and GitHub Pages deployment all completed successfully.

## Remaining engineering work

- **Reproducible installs:** the repository still has no `package-lock.json`, so CI currently uses `npm install`. Generate and commit a lockfile from a working npm environment, then switch CI and the README to `npm ci`.
- **Gizmo integration:** the browser suite verifies mode selection and adapter transforms, but does not yet drag each visible Move/Rotate/Scale axis and assert the resulting world-space values. Keep this as a manual cross-browser check until reliable pointer-driven coverage is added.
- **Device performance:** compare the graphics presets on integrated GPUs and mobile hardware before changing the Low default. High currently raises pixel density and shadow-map quality; it does not switch on MSAA.
- **Bundle warnings:** the latest build still reports a browser-externalisation warning from `jolt-physics/wasm-compat` for `node:module`, and Vite reports large chunks. Current output: editor bundle about 580 kB raw / 145 kB gzip; Jolt compatibility chunk about 3.58 MB raw / 955 kB gzip; benchmark bundle about 4.35 MB raw / 1.67 MB gzip. The browser tests confirm the compatibility chunk works in Chromium, but its size and the externalisation notice remain worth investigating. Review code splitting separately rather than hiding the warning with a larger size threshold.
- **Third-party audit:** dependency versions are pinned at the top level, but without a lockfile transitive versions are not fixed. Run dependency/security checks once the lockfile is committed.
