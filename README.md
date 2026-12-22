# Drawn to Motion

Drawn to Motion is a browser-based 3D physics playground. It is being built to make it easier to assemble physical ideas, run them and see how objects behave.

The current workspace is an editor foundation for building simple physics scenes. You can add boxes, spheres, cylinders, static platforms and inclined ramps, choose where to place them, select them, and use the Move, Rotate and Scale tools. The live simulation runs on Jolt Physics, and the camera can orbit, pan and zoom around the scene.

## Using the workspace

- Choose **Low**, **Medium** or **High** graphics quality. The workspace always starts in Low; higher settings are applied only when selected.
- Choose a shape, **Platform** or **Ramp** under **Add**, move the pointer over the floor to preview its position, then click to place it. Press **Esc** to cancel. Platforms and ramps are static colliders; the ramp starts with an 18° incline.
- Click an object to select it. Use **Move**, **Rotate** or **Scale** to edit it, or choose **Delete** to remove it. Use **Undo** / **Redo** or **Ctrl+Z** / **Ctrl+Shift+Z** to step through up to 50 editor changes.
- Use the Object Inspector to edit position, rotation, scale, friction and restitution. Sphere scale remains uniform; cylinder X and Z scale stay linked.
- Name an experiment and choose **Save** to keep it in this browser. Select it under **Saved experiments** and choose **Load** to restore it, even after a page reload. These saves stay on this device and are not uploaded or synced.
- Right-drag to orbit, middle-drag to pan, and use the mouse wheel to zoom.
- Use **Run** and **Pause** to control the simulation. Beginning an object edit pauses the simulation.

## Marble Grand Prix

Open `race.html` for the portrait-first 9:16 Marble Grand Prix. It features a long, multi-level metallic course, two side-by-side racers, split and shared lane sections, a moving camera, a final funnel and a winner reveal after the finish. Each new run alternates the winner so both racers take turns winning. Use **Record Reel** to capture the exact 720×1280 race view, including its progress HUD and finish reveal, at 30 FPS as a silent WebM video; the surrounding page interface is not recorded. The browser smoke suite checks the portrait canvas, race completion and downloadable recording.

## Development

The project uses TypeScript, Three.js for rendering and Jolt Physics for the live workspace. Rapier remains in a separate benchmark page for repeatable engine comparisons.

Install the exact dependency versions recorded in `package-lock.json`, then start the development server:

```sh
npm ci
npm run dev
```

Create a production build:

```sh
npm run build
npm run preview
```

Run the browser checks against the production build:

```sh
npx playwright install chromium
npm run test:benchmark
```

The browser test covers the Jolt adapter, Rapier/Jolt benchmark workloads, graphics presets, camera navigation, gizmo axis dragging, direct Object Inspector edits, native Jolt friction/restitution updates, static platform/ramp placement and simulation behaviour, and scene-history undo/redo across placement, transforms, materials, deletion and clear, plus browser-local save/load persistence across page reloads. GitHub Actions runs the same checks before publishing the site.

## Current scope

This is still an early foundation. The Object Inspector supports direct position, rotation, shape-aware scale, friction and restitution editing. Box-based static platforms and inclined ramps can now be placed and edited. Undo/redo supports up to 50 local scene changes, including transforms and material edits. Up to 20 named experiments can be saved in browser storage; no account or backend is required.

The project runs in the browser and does not require an account or a backend service.
