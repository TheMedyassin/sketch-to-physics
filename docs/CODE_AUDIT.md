# Repository audit

This note records the code-quality pass for the current editor foundation.

## Runtime structure

- `src/main.ts` owns the browser UI, Three.js scene, pointer interaction, editor selection and fixed-step animation loop.
- `src/physics/jolt-world.ts` owns the Jolt WASM world and native body/shape lifetimes. The UI communicates through numeric handles and plain JavaScript values.
- `src/physics-smoke.ts` checks the physics adapter independently of the editor.
- `src/benchmark.ts` compares Rapier and Jolt in isolated worlds. It is not used by the live workspace.
- `scripts/benchmark-smoke.mjs` serves the production output and exercises the benchmark and editor in Chromium.
- `.github/workflows/build.yml` type-checks, builds, runs browser checks and deploys the Pages artifact.

## Audit corrections

- Late Jolt initialisation is disposed if the browser page has already started unloading.
- Pointer rays fail safely when the viewport has no measurable bounds; placement no longer reuses an old ray.
- Lost pointer capture is handled so orbit/pan input cannot remain stuck after an interrupted gesture.
- Failed scale updates restore the last scale accepted by Jolt instead of leaving the visible mesh and collider at different sizes.
- Physics shape options are copied when a body is registered, so caller mutations cannot silently change the adapter's scaling basis.
- Manual transforms clear stale linear and angular velocity for dynamic bodies.
- Body creation validates material values and quaternion inputs, and cleans up partially created native objects on failure.
- Benchmark reruns clear old scenario output, failed Jolt comparisons release their native runtime, and failed module initialisation can be retried.
- Project documentation now separates current editor features from planned work and reflects that the live workspace uses Jolt.

## Verification

The browser workflow is the release gate. It checks the Jolt adapter, repeated Rapier/Jolt contact-stack comparisons at 100, 250, 500 and 1,000 bodies, CCD, ramp response, moving-platform carry, graphics presets, camera navigation and the current editor place/select/tool-mode/delete/run/pause/clear flow.

The adapter's transform and scale methods are covered directly. Dragging each visible gizmo axis still benefits from hands-on testing across different browsers and input devices.

## Remaining engineering work

- Add a committed package lockfile, then use `npm ci` in CI for reproducible dependency resolution.
- Expand browser coverage to drag each visible gizmo axis and verify resulting 3D coordinates.
- Add the planned inspector, undo/redo and local project persistence with dedicated tests.
- Revisit graphics preset costs on integrated GPUs and mobile hardware before changing the Low default.
