# Drawn to Motion

Drawn to Motion is a browser-based 3D physics playground. It is being built to make it easier to assemble physical ideas, run them and see how objects behave.

The current workspace is an early editor foundation. You can add boxes, spheres and cylinders, choose where to place them, select them, and use the Move, Rotate and Scale tools. The live simulation runs on Jolt Physics, and the camera can orbit, pan and zoom around the scene.

## Using the workspace

- Choose **Low**, **Medium** or **High** graphics quality. The workspace always starts in Low; higher settings are applied only when selected.
- Choose a primitive under **Add**, move the pointer over the floor to preview its position, then click to place it. Press **Esc** to cancel.
- Click an object to select it. Use **Move**, **Rotate** or **Scale** to edit it, or choose **Delete** to remove it.
- Right-drag to orbit, middle-drag to pan, and use the mouse wheel to zoom.
- Use **Run** and **Pause** to control the simulation. Beginning an object edit pauses the simulation.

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

The browser test covers the Jolt adapter, Rapier/Jolt benchmark workloads, graphics presets, camera navigation, gizmo axis dragging and direct Object Inspector edits. GitHub Actions runs the same checks before publishing the site.

## Current scope

This is still an early foundation. The first Object Inspector supports direct position, rotation and shape-aware scale editing. Editable physical material properties, platforms and ramps, undo/redo, and local experiment saving remain planned work.

The project runs in the browser and does not require an account or a backend service.
