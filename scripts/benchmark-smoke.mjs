import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

// Serve the production build and exercise the delivered site in Chromium.
const port = 4173;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}
// Launch Vite directly so terminating this child also terminates the preview
// server. Spawning through "npm run" can leave the Vite child orphaned.
const server = spawn(process.execPath, [
  "node_modules/vite/bin/vite.js",
  "preview",
  "--host",
  "127.0.0.1",
  "--port",
  String(port),
  "--strictPort"
], {
  stdio: ["ignore", "pipe", "pipe"]
});

let serverOutput = "";
server.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
server.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

let browser;
let browserServer;
const browserMessages = [];
const pageErrors = [];
let stage = "starting preview server";

// Test the adapter first, then the engine workloads, and finally editor interactions.
try {
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Preview server exited early.\n${serverOutput}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/sketch-to-physics/benchmark.html`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // The preview server is still starting.
    }
    await delay(500);
  }
  if (!ready) throw new Error(`Preview server did not become ready.\n${serverOutput}`);

  stage = "launching Chromium";
  console.log("[smoke] Launching Chromium.");
  browserServer = await chromium.launchServer({
    headless: true,
    args: [
      "--no-sandbox",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader"
    ]
  });
  browser = await chromium.connect(browserServer.wsEndpoint());
  stage = "creating browser page";
  const page = await browser.newPage();
  console.log("[smoke] Browser page created.");
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("crash", () => pageErrors.push(`Browser page crashed during stage: ${stage}`));
  page.on("console", (message) => {
    const entry = `[${message.type()}] ${message.text()}`;
    browserMessages.push(entry);
    console.log(`[browser] ${entry}`);
    if (message.type() === "error") pageErrors.push(message.text());
  });

  // Check native allocation, stepping, transforms, shape scaling and removal.
  stage = "testing the Jolt physics adapter";
  console.log("[smoke] Loading the Jolt adapter smoke page in a clean browser context.");
  await page.goto(`http://127.0.0.1:${port}/sketch-to-physics/physics-smoke.html`, { waitUntil: "networkidle" });
  console.log("[smoke] Jolt adapter smoke page loaded.");
  await page.waitForFunction(
    () => {
      const result = document.documentElement.dataset.testStatus;
      return result === "pass" || result === "fail";
    },
    null,
    { timeout: 20000 }
  );

  const adapterStatus = await page.locator("#status").textContent();
  const adapterResults = await page.locator("#results").textContent();
  if (!adapterStatus?.startsWith("PASS")) {
    throw new Error(`Jolt adapter smoke test failed. Status: ${adapterStatus}\nResults: ${adapterResults}\nBrowser errors: ${pageErrors.join("\\n")}`);
  }
  if (pageErrors.length > 0) {
    throw new Error(`Browser reported errors during the Jolt adapter smoke test:\n${pageErrors.join("\\n")}`);
  }
  console.log(`[smoke] Jolt adapter result: ${adapterStatus} ${adapterResults}`);

  // Alternate engine order on repeated runs to reduce first-run timing bias.
  stage = "loading benchmark page";
  await page.goto(`http://127.0.0.1:${port}/sketch-to-physics/benchmark.html`, { waitUntil: "networkidle" });
  console.log("[smoke] Benchmark page loaded.");
  // Two runs per size, in opposite engine orders, for a balanced comparison.
  const bodyCounts = ["100", "250", "500", "1000", "1000", "500", "250", "100"];
  const measurements = [];
  for (const bodyCount of bodyCounts) {
    stage = `running the ${bodyCount}-body physics comparison`;
    console.log(`[smoke] Starting ${bodyCount}-body comparison.`);
    await page.locator("#body-count").selectOption(bodyCount);
    await page.locator("#run").click();

    await page.waitForFunction(
      () => {
        const status = document.querySelector("#progress")?.textContent ?? "";
        return status.includes("Comparison complete") || status.startsWith("Benchmark failed:");
      },
      null,
      { timeout: 20000 }
    );

    const progress = await page.locator("#progress").textContent();
    const log = await page.locator("#log").textContent();
    if (!progress?.includes("Comparison complete")) {
      throw new Error(`${bodyCount}-body benchmark did not complete.\nStatus: ${progress}\nBenchmark log: ${log}\nBrowser messages: ${browserMessages.slice(-40).join("\n")}\nBrowser errors: ${pageErrors.join("\n")}`);
    }

    const rows = await page.locator("#results tr").evaluateAll((elements) =>
      elements.map((row) => Array.from(row.children, (cell) => cell.textContent?.trim() ?? ""))
    );
    const engines = rows.map((row) => row[0]);
    if (rows.length !== 2 || !engines.includes("Rapier") || !engines.includes("Jolt")) {
      throw new Error(`Expected Rapier and Jolt result rows for ${bodyCount} bodies, received: ${engines.join(", ")}\nBenchmark log: ${log}`);
    }
    const escaped = rows.map((row) => ({ engine: row[0], escaped: row[6] }));
    if (escaped.some((result) => result.escaped !== "0")) {
      throw new Error(`Bodies escaped the test floor at ${bodyCount} bodies: ${JSON.stringify(escaped)}`);
    }
    console.log(`[smoke] ${bodyCount}-body results: ${JSON.stringify(rows)}`);
    for (const row of rows) {
      measurements.push({
        bodyCount,
        engine: row[0],
        initMs: Number(row[1]),
        buildMs: Number(row[2]),
        p50Ms: Number(row[3]),
        p95Ms: Number(row[4]),
        meanMs: Number(row[5])
      });
    }

    const ccdRows = await page.locator("#ccd-results tr").evaluateAll((elements) =>
      elements.map((row) => Array.from(row.children, (cell) => cell.textContent?.trim() ?? ""))
    );
    if (ccdRows.length !== 2 || ccdRows.some((row) => row[2] !== "PASS")) {
      throw new Error(`CCD wall-impact test failed: ${JSON.stringify(ccdRows)}`);
    }
    console.log(`[smoke] CCD results after ${bodyCount} bodies: ${JSON.stringify(ccdRows)}`);

    const rampRows = await page.locator("#ramp-results tr").evaluateAll((elements) =>
      elements.map((row) => Array.from(row.children, (cell) => cell.textContent?.trim() ?? ""))
    );
    if (rampRows.length !== 2 || rampRows.some((row) => row[2] !== "PASS")) {
      throw new Error(`Inclined-ramp test failed: ${JSON.stringify(rampRows)}`);
    }
    console.log(`[smoke] Ramp results after ${bodyCount} bodies: ${JSON.stringify(rampRows)}`);

    const platformRows = await page.locator("#platform-results tr").evaluateAll((elements) =>
      elements.map((row) => Array.from(row.children, (cell) => cell.textContent?.trim() ?? ""))
    );
    if (platformRows.length !== 2 || platformRows.some((row) => row[2] !== "PASS")) {
      throw new Error(`Moving-platform carry test failed: ${JSON.stringify(platformRows)}`);
    }
    console.log(`[smoke] Moving-platform results after ${bodyCount} bodies: ${JSON.stringify(platformRows)}`);
  }

  if (pageErrors.length > 0) {
    throw new Error(`Browser reported errors:\n${pageErrors.join("\n")}`);
  }

  for (const bodyCount of ["100", "250", "500", "1000"]) {
    for (const engine of ["Rapier", "Jolt"]) {
      const samples = measurements.filter((sample) => sample.bodyCount === bodyCount && sample.engine === engine);
      if (samples.length !== 2) {
        throw new Error(`Expected two balanced-order samples for ${engine} at ${bodyCount} bodies; found ${samples.length}.`);
      }
      console.log(`[smoke] Aggregate ${bodyCount}-body ${engine}: ${JSON.stringify({
        runs: samples.length,
        medianWasmInitMs: Number(median(samples.map((sample) => sample.initMs)).toFixed(2)),
        medianWorldBuildMs: Number(median(samples.map((sample) => sample.buildMs)).toFixed(3)),
        medianP50StepMs: Number(median(samples.map((sample) => sample.p50Ms)).toFixed(3)),
        medianP95StepMs: Number(median(samples.map((sample) => sample.p95Ms)).toFixed(3)),
        medianMeanStepMs: Number(median(samples.map((sample) => sample.meanMs)).toFixed(3))
      })}`);
    }
  }

  console.log("Benchmark browser smoke test passed for 100, 250, 500, and 1000 bodies in two balanced-order runs each.");
  console.log("Both engines completed all contact-stack workloads, passed CCD, ramp, and moving-platform checks.");

  // Finish with graphics presets, camera gestures and the editor workflow.
  stage = "testing the main workspace";
  console.log("[smoke] Loading the main 3D workspace.");
  await page.goto(`http://127.0.0.1:${port}/sketch-to-physics/?test=1`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => document.querySelector("#engine-status")?.textContent === "Jolt physics ready"
      && document.querySelector("#viewport canvas") !== null,
    null,
    { timeout: 20000 }
  );

  const initialState = await page.locator("#simulation-status").textContent();
  const initialCount = await page.locator("#body-count").textContent();
  if (initialState !== "Paused · 0 objects" || initialCount !== "0 objects") {
    throw new Error(`Workspace should start empty and paused. Received: ${initialState}; ${initialCount}`);
  }

  const graphicsQuality = page.locator("#graphics-quality");
  const graphicsCanvas = page.locator("#viewport canvas");
  const initialQuality = await graphicsQuality.inputValue();
  const initialCanvasQuality = await graphicsCanvas.evaluate((canvas) => ({
    quality: canvas.dataset.graphicsQuality,
    shadows: canvas.dataset.shadowMap,
    shadowMapSize: canvas.dataset.shadowMapSize,
    pixelRatio: canvas.dataset.renderPixelRatio
  }));
  if (initialQuality !== "low"
    || initialCanvasQuality.quality !== "low"
    || initialCanvasQuality.shadows !== "false"
    || initialCanvasQuality.pixelRatio !== "1") {
    throw new Error(`Workspace must always start in Low graphics mode. Received: ${JSON.stringify({ initialQuality, initialCanvasQuality })}`);
  }

  await graphicsQuality.selectOption("medium");
  const mediumQuality = await graphicsCanvas.evaluate((canvas) => ({
    quality: canvas.dataset.graphicsQuality,
    shadows: canvas.dataset.shadowMap,
    shadowMapSize: canvas.dataset.shadowMapSize
  }));
  if (mediumQuality.quality !== "medium" || mediumQuality.shadows !== "true" || mediumQuality.shadowMapSize !== "1024") {
    throw new Error(`Medium graphics did not apply its rendering profile: ${JSON.stringify(mediumQuality)}`);
  }

  await graphicsQuality.selectOption("high");
  const highQuality = await graphicsCanvas.evaluate((canvas) => ({
    quality: canvas.dataset.graphicsQuality,
    shadows: canvas.dataset.shadowMap,
    shadowMapSize: canvas.dataset.shadowMapSize
  }));
  if (highQuality.quality !== "high" || highQuality.shadows !== "true" || highQuality.shadowMapSize !== "2048") {
    throw new Error(`High graphics did not apply its rendering profile: ${JSON.stringify(highQuality)}`);
  }

  await graphicsQuality.selectOption("low");
  const restoredQuality = await graphicsCanvas.evaluate((canvas) => ({
    quality: canvas.dataset.graphicsQuality,
    shadows: canvas.dataset.shadowMap,
    pixelRatio: canvas.dataset.renderPixelRatio
  }));
  if (restoredQuality.quality !== "low" || restoredQuality.shadows !== "false" || restoredQuality.pixelRatio !== "1") {
    throw new Error(`Low graphics could not be restored: ${JSON.stringify(restoredQuality)}`);
  }
  console.log("[smoke] Graphics quality passed: Low is the startup default; Medium and High apply only after selection; Low restores cleanly.");

  const viewportCanvas = page.locator("#viewport canvas");
  await page.locator("#add-cylinder").click();
  if (await viewportCanvas.getAttribute("data-placement-mode") !== "cylinder") {
    throw new Error("Cylinder button did not enter placement mode.");
  }
  await page.keyboard.press("Escape");
  if (await viewportCanvas.getAttribute("data-placement-mode") !== "none") {
    throw new Error("Escape did not cancel object placement.");
  }

  const canvasBounds = await viewportCanvas.boundingBox();
  if (!canvasBounds) throw new Error("The workspace canvas has no visible bounds.");
  const centerX = canvasBounds.x + canvasBounds.width / 2;
  const centerY = canvasBounds.y + canvasBounds.height / 2;

  const beforeLeftClick = await viewportCanvas.screenshot();
  await page.mouse.click(centerX, centerY);
  await delay(50);
  const afterLeftClick = await viewportCanvas.screenshot();
  if (!beforeLeftClick.equals(afterLeftClick)) {
    throw new Error("A normal left-click should not move the camera.");
  }

  await page.mouse.move(centerX, centerY);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(centerX + 75, centerY + 32, { steps: 5 });
  await page.mouse.up({ button: "right" });
  await delay(50);
  const afterOrbit = await viewportCanvas.screenshot();
  if (afterLeftClick.equals(afterOrbit)) {
    throw new Error("Right-drag did not change the camera view.");
  }

  await page.mouse.move(centerX, centerY);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(centerX + 55, centerY + 24, { steps: 5 });
  await page.mouse.up({ button: "middle" });
  await delay(50);
  const afterPan = await viewportCanvas.screenshot();
  if (afterOrbit.equals(afterPan)) {
    throw new Error("Middle-drag did not pan the camera view.");
  }

  await page.mouse.move(centerX, centerY);
  await page.mouse.wheel(0, 160);
  await delay(50);
  const afterZoom = await viewportCanvas.screenshot();
  if (afterPan.equals(afterZoom)) {
    throw new Error("Mouse-wheel input did not zoom the camera view.");
  }
  console.log("[smoke] View navigation passed: left-click remains free, right-drag orbits, middle-drag pans, and the wheel zooms.");

  const undoAction = page.locator("#undo-action");
  const redoAction = page.locator("#redo-action");
  let historyState = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getHistoryState() ?? null);
  if (!historyState || historyState.undo !== 0 || historyState.redo !== 0
    || !await undoAction.isDisabled() || !await redoAction.isDisabled()) {
    throw new Error(`History should start empty and disable both controls: ${JSON.stringify(historyState)}`);
  }

  // Exercise add/undo/redo and the Ctrl+Z / Ctrl+Shift+Z shortcuts on an isolated scene.
  await page.locator("#add-box").click();
  await page.mouse.move(centerX + 65, centerY + 55);
  await page.mouse.click(centerX + 65, centerY + 55);
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object",
    null,
    { timeout: 5000 }
  );
  let historyBodies = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies() ?? []);
  historyState = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getHistoryState() ?? null);
  if (historyBodies.length !== 1 || historyBodies[0]?.type !== "box"
    || !historyState || historyState.undo < 1 || historyState.redo !== 0) {
    throw new Error(`Adding a box did not create one undoable history entry: ${JSON.stringify({historyBodies,historyState})}`);
  }

  await undoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );
  if (!await undoAction.isDisabled() || await redoAction.isDisabled()) {
    throw new Error("Undo should return to an empty scene and enable Redo.");
  }

  await redoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object",
    null,
    { timeout: 5000 }
  );
  historyBodies = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies() ?? []);
  if (historyBodies.length !== 1 || historyBodies[0]?.type !== "box") {
    throw new Error("Redo did not restore the placed box.");
  }
  await page.keyboard.press("Control+Z");
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );
  await page.keyboard.press("Control+Shift+Z");
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object",
    null,
    { timeout: 5000 }
  );
  await undoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );
  console.log("[smoke] Undo/Redo passed: add, restore, redo-stack state, Ctrl+Z and Ctrl+Shift+Z.");

  await page.locator("#add-box").click();
  if (await viewportCanvas.getAttribute("data-placement-mode") !== "box") {
    throw new Error("Selecting Box should enter click-to-place mode.");
  }
  await page.mouse.move(centerX + 65, centerY + 55);
  await page.mouse.click(centerX + 65, centerY + 55);
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object"
      && document.querySelector("#viewport canvas")?.dataset.selectedBody,
    null,
    { timeout: 5000 }
  );
  if (!await redoAction.isDisabled()) {
    throw new Error("Creating a new object after Undo should clear the stale Redo history.");
  }

  const firstSelectedBody = await viewportCanvas.getAttribute("data-selected-body");
  if (!firstSelectedBody || await viewportCanvas.getAttribute("data-placement-mode") !== "none") {
    throw new Error("Placing an object should select it and leave placement mode.");
  }

  await page.locator("#rotate-tool").click();
  if (await viewportCanvas.getAttribute("data-transform-mode") !== "rotate") {
    throw new Error("Rotate tool did not activate for the selected object.");
  }
  await page.locator("#scale-tool").click();
  if (await viewportCanvas.getAttribute("data-transform-mode") !== "scale") {
    throw new Error("Scale tool did not activate for the selected object.");
  }
  await page.locator("#move-tool").click();
  if (await viewportCanvas.getAttribute("data-transform-mode") !== "translate") {
    throw new Error("Move tool did not activate for the selected object.");
  }

  // Drag every X/Y/Z gizmo axis with real browser pointer input. The query-gated
  // page helper only locates the actual picker handle and reports object state.
  async function dragGizmoAxis(mode, axis) {
    const toolSelector = mode === "translate"
      ? "#move-tool"
      : mode === "rotate"
        ? "#rotate-tool"
        : "#scale-tool";
    await page.locator(toolSelector).click();

    const handle = await page.evaluate(({ mode, axis }) =>
      window.__DRAWN_TO_MOTION_TEST__?.findHandlePoint(mode, axis) ?? null,
      { mode, axis }
    );
    if (!handle) {
      throw new Error(`Could not locate the ${mode} gizmo's ${axis} axis handle.`);
    }

    await page.mouse.move(handle.x, handle.y, { steps: 2 });
    await delay(30);
    const hoveredAxis = await page.evaluate(() =>
      window.__DRAWN_TO_MOTION_TEST__?.getActiveAxis() ?? null
    );
    if (hoveredAxis !== axis) {
      throw new Error(`Expected to hover the ${mode} ${axis} handle, but TransformControls selected ${hoveredAxis}.`);
    }

    const before = await page.evaluate(() =>
      window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null
    );
    const delta = await page.evaluate(({ mode, axis, worldPoint }) =>
      window.__DRAWN_TO_MOTION_TEST__?.getDragDelta(mode, axis, worldPoint) ?? null,
      { mode, axis, worldPoint: handle.worldPoint }
    );
    if (!before || !delta || Math.hypot(delta.x, delta.y) < 8) {
      throw new Error(`The ${mode} ${axis} drag did not produce a usable pointer movement.`);
    }

    await page.mouse.down();
    await page.mouse.move(handle.x + delta.x, handle.y + delta.y, { steps: 8 });
    await page.mouse.up();
    await delay(100);

    const after = await page.evaluate(() =>
      window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null
    );
    if (!after) throw new Error(`The selected object disappeared after the ${mode} ${axis} drag.`);

    const axisIndex = { X: 0, Y: 1, Z: 2 }[axis];
    const otherAxes = [0, 1, 2].filter((index) => index !== axisIndex);
    const epsilon = 0.015;

    if (mode === "translate") {
      if (Math.abs(after.position[axisIndex] - before.position[axisIndex]) < epsilon) {
        throw new Error(`Dragging Move ${axis} did not change the object's ${axis} position.`);
      }
      if (otherAxes.some((index) => Math.abs(after.position[index] - before.position[index]) > 0.04)) {
        throw new Error(`Dragging Move ${axis} unexpectedly changed another position axis.`);
      }
    } else if (mode === "scale") {
      if (Math.abs(after.scale[axisIndex] - before.scale[axisIndex]) < epsilon) {
        throw new Error(`Dragging Scale ${axis} did not change the object's ${axis} scale.`);
      }
      if (otherAxes.some((index) => Math.abs(after.scale[index] - before.scale[index]) > 0.04)) {
        throw new Error(`Dragging Scale ${axis} unexpectedly changed another scale axis.`);
      }
    } else {
      const [ax, ay, az, aw] = after.quaternion;
      const [bx, by, bz, bw] = before.quaternion;
      // delta = after * inverse(before), isolating this world-axis rotation.
      const deltaRotation = [
        aw * -bx + ax * bw + ay * -bz - az * -by,
        aw * -by - ax * -bz + ay * bw + az * -bx,
        aw * -bz + ax * -by - ay * -bx + az * bw,
        aw * bw - ax * -bx - ay * -by - az * -bz
      ];
      if (Math.abs(deltaRotation[axisIndex]) < 0.01) {
        throw new Error(`Dragging Rotate ${axis} did not rotate around its selected axis.`);
      }
      if (otherAxes.some((index) => Math.abs(deltaRotation[index]) > 0.04)) {
        throw new Error(`Dragging Rotate ${axis} changed an unexpected rotation axis.`);
      }
    }

    console.log(`[smoke] ${mode} ${axis} gizmo drag passed.`);
  }

  for (const mode of ["translate", "rotate", "scale"]) {
    for (const axis of ["X", "Y", "Z"]) {
      await dragGizmoAxis(mode, axis);
    }
  }

  const gizmoTransformBeforeUndo = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  await undoAction.click();
  const gizmoTransformAfterUndo = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  if (!gizmoTransformBeforeUndo || !gizmoTransformAfterUndo
    || Math.abs(gizmoTransformBeforeUndo.scale[2] - gizmoTransformAfterUndo.scale[2]) < 0.015) {
    throw new Error("Undo did not revert the most recent Scale Z gizmo drag.");
  }
  await redoAction.click();
  const gizmoTransformAfterRedo = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  if (!gizmoTransformAfterRedo
    || Math.abs(gizmoTransformAfterRedo.scale[2] - gizmoTransformBeforeUndo.scale[2]) > 0.015) {
    throw new Error("Redo did not restore the Scale Z gizmo drag.");
  }
  console.log("[smoke] TransformControls gizmo drag Undo/Redo passed.");

  // The inspector must edit the selected object and keep Jolt-backed transforms in sync.
  if (!await page.locator("#inspector-content").isVisible()
    || await page.locator("#inspector-object-type").textContent() !== "BOX") {
    throw new Error("Selecting a box should open the Object Inspector.");
  }

  await page.locator("#position-x").fill("2.25");
  await page.locator("#position-x").press("Tab");
  await delay(40);
  let inspectorTransform = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  if (!inspectorTransform || Math.abs(inspectorTransform.position[0] - 2.25) > 0.01) {
    throw new Error(`Object Inspector did not apply Position X: ${JSON.stringify(inspectorTransform)}`);
  }

  await page.locator("#rotation-x").fill("0");
  await page.locator("#rotation-x").press("Tab");
  await page.locator("#rotation-y").fill("0");
  await page.locator("#rotation-y").press("Tab");
  await page.locator("#rotation-z").fill("35");
  await page.locator("#rotation-z").press("Tab");
  await delay(40);
  inspectorTransform = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  if (!inspectorTransform) throw new Error("Object Inspector rotation edit lost the selected object.");
  const [qx, qy, qz, qw] = inspectorTransform.quaternion;
  const yawDegrees = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz)) * 180 / Math.PI;
  if (Math.abs(yawDegrees - 35) > 0.5) {
    throw new Error(`Object Inspector did not apply Rotation Z: ${yawDegrees} degrees`);
  }
  await undoAction.click();
  let rotationAfterUndo = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies()[0]?.quaternion ?? null);
  const originalInspectorYaw = rotationAfterUndo
    ? Math.atan2(2 * (rotationAfterUndo[3] * rotationAfterUndo[2] + rotationAfterUndo[0] * rotationAfterUndo[1]),
      1 - 2 * (rotationAfterUndo[1] * rotationAfterUndo[1] + rotationAfterUndo[2] * rotationAfterUndo[2])) * 180 / Math.PI
    : Number.NaN;
  if (!Number.isFinite(originalInspectorYaw) || Math.abs(originalInspectorYaw - 35) < 0.5) {
    throw new Error("Undo did not revert the Object Inspector rotation.");
  }
  await redoAction.click();
  rotationAfterUndo = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies()[0]?.quaternion ?? null);
  const redoneInspectorYaw = rotationAfterUndo
    ? Math.atan2(2 * (rotationAfterUndo[3] * rotationAfterUndo[2] + rotationAfterUndo[0] * rotationAfterUndo[1]),
      1 - 2 * (rotationAfterUndo[1] * rotationAfterUndo[1] + rotationAfterUndo[2] * rotationAfterUndo[2])) * 180 / Math.PI
    : Number.NaN;
  if (!Number.isFinite(redoneInspectorYaw) || Math.abs(redoneInspectorYaw - 35) > 0.5) {
    throw new Error("Redo did not restore the Object Inspector rotation.");
  }

  const scaleBeforeInspector = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies()[0]?.scale[0] ?? null);
  await page.locator("#scale-x").fill("1.5");
  await page.locator("#scale-x").press("Tab");
  await delay(40);
  inspectorTransform = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  if (!inspectorTransform || Math.abs(inspectorTransform.scale[0] - 1.5) > 0.01) {
    throw new Error(`Object Inspector did not apply Scale X: ${JSON.stringify(inspectorTransform)}`);
  }
  await undoAction.click();
  const scaleAfterUndo = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies()[0]?.scale[0] ?? null);
  if (scaleBeforeInspector === null || scaleAfterUndo === null || Math.abs(scaleAfterUndo - scaleBeforeInspector) > 0.01) {
    throw new Error(`Undo did not restore the previous inspector scale: ${scaleAfterUndo} vs ${scaleBeforeInspector}`);
  }
  await redoAction.click();
  const scaleAfterRedo = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies()[0]?.scale[0] ?? null);
  if (scaleAfterRedo === null || Math.abs(scaleAfterRedo - 1.5) > 0.01) {
    throw new Error(`Redo did not restore the inspector scale: ${scaleAfterRedo}`);
  }

  await page.locator("#physics-friction").fill("0.25");
  await page.locator("#physics-friction").press("Tab");
  await page.locator("#physics-restitution").fill("0.75");
  await page.locator("#physics-restitution").press("Tab");
  const nativeMaterial = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getMaterial() ?? null);
  if (!nativeMaterial
    || Math.abs(nativeMaterial.friction - 0.25) > 0.001
    || Math.abs(nativeMaterial.restitution - 0.75) > 0.001) {
    throw new Error(`Object Inspector did not update native Jolt material values: ${JSON.stringify(nativeMaterial)}`);
  }
  await undoAction.click();
  let historyMaterial = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies()[0] ?? null);
  if (!historyMaterial
    || Math.abs(historyMaterial.friction - 0.25) > 0.001
    || Math.abs(historyMaterial.restitution - 0.02) > 0.001) {
    throw new Error(`Undo did not restore the previous physics material: ${JSON.stringify(historyMaterial)}`);
  }
  await redoAction.click();
  historyMaterial = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies()[0] ?? null);
  if (!historyMaterial
    || Math.abs(historyMaterial.friction - 0.25) > 0.001
    || Math.abs(historyMaterial.restitution - 0.75) > 0.001) {
    throw new Error(`Redo did not restore the edited physics material: ${JSON.stringify(historyMaterial)}`);
  }
  console.log("[smoke] Object Inspector passed: selected-object identity, editable transforms, scale, native Jolt materials, and material Undo/Redo.");

  await page.locator("#add-sphere").click();
  if (await viewportCanvas.getAttribute("data-placement-mode") !== "sphere") {
    throw new Error("Selecting Sphere should enter click-to-place mode.");
  }
  await page.mouse.move(centerX + 150, centerY + 65);
  await page.mouse.click(centerX + 150, centerY + 65);
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "2 objects"
      && document.querySelector("#viewport canvas")?.dataset.selectedBody,
    null,
    { timeout: 5000 }
  );

  await page.locator("#delete-object").click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object"
      && !document.querySelector("#viewport canvas")?.dataset.selectedBody,
    null,
    { timeout: 5000 }
  );
  if (!await page.locator("#inspector-empty").isVisible()
    || await page.locator("#inspector-content").isVisible()) {
    throw new Error("Deleting the selected object should return the inspector to its empty state.");
  }
  await undoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "2 objects",
    null,
    { timeout: 5000 }
  );
  if (await page.locator("#inspector-object-type").textContent() !== "SPHERE") {
    throw new Error("Undoing deletion should restore and reselect the deleted sphere.");
  }
  await redoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object"
      && !document.querySelector("#viewport canvas")?.dataset.selectedBody,
    null,
    { timeout: 5000 }
  );
  console.log("[smoke] Delete Undo/Redo passed and restored selection correctly.");

  await page.locator("#add-sphere").click();
  await page.mouse.move(centerX + 230, centerY + 80);
  await page.mouse.click(centerX + 230, centerY + 80);
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "2 objects",
    null,
    { timeout: 5000 }
  );

  if (await page.locator("#inspector-object-type").textContent() !== "SPHERE") {
    throw new Error("The Object Inspector did not switch to the newly selected sphere.");
  }
  await page.locator("#scale-x").fill("1.4");
  await page.locator("#scale-x").press("Tab");
  const sphereTransform = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  if (!sphereTransform || sphereTransform.scale.some((value) => Math.abs(value - 1.4) > 0.01)) {
    throw new Error(`Sphere scale must remain uniform when edited in the inspector: ${JSON.stringify(sphereTransform)}`);
  }
  console.log("[smoke] Object Inspector preserved uniform sphere scaling.");
  const sphereMaterial = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getMaterial() ?? null);
  if (!sphereMaterial
    || Math.abs(sphereMaterial.friction - 0.68) > 0.001
    || Math.abs(sphereMaterial.restitution - 0.02) > 0.001) {
    throw new Error(`A new object should keep its default Jolt material values: ${JSON.stringify(sphereMaterial)}`);
  }

  await page.locator("#run-simulation").click();
  await page.waitForFunction(
    () => document.querySelector("#simulation-status")?.textContent?.startsWith("Running"),
    null,
    { timeout: 5000 }
  );
  await delay(350);

  await page.locator("#pause-simulation").click();
  await page.waitForFunction(
    () => document.querySelector("#simulation-status")?.textContent?.startsWith("Paused"),
    null,
    { timeout: 5000 }
  );

  await page.locator("#clear-scene").click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );
  if (!await page.locator("#inspector-empty").isVisible()) {
    throw new Error("Clearing the scene should leave the inspector in its empty state.");
  }
  await undoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "2 objects",
    null,
    { timeout: 5000 }
  );
  if (await page.locator("#inspector-object-type").textContent() !== "SPHERE") {
    throw new Error("Undoing Clear should restore the prior scene and selected object.");
  }
  await redoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );
  console.log("[smoke] Clear-scene Undo/Redo passed.");

  // Platforms and ramps are editor-placeable static bodies, not falling primitives.
  await page.locator("#add-platform").click();
  if (await viewportCanvas.getAttribute("data-placement-mode") !== "platform") {
    throw new Error("Platform button did not enter placement mode.");
  }
  await page.mouse.move(centerX + 65, centerY + 55);
  await page.mouse.click(centerX + 65, centerY + 55);
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object"
      && document.querySelector("#viewport canvas")?.dataset.selectedBody,
    null,
    { timeout: 5000 }
  );
  if (await page.locator("#inspector-object-type").textContent() !== "PLATFORM") {
    throw new Error("A placed platform should be selectable in the Object Inspector.");
  }
  let selectedMotionType = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getMotionType() ?? null);
  if (selectedMotionType !== "static") {
    throw new Error(`Platforms must use static Jolt bodies; received ${selectedMotionType}.`);
  }
  await undoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );
  await redoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object",
    null,
    { timeout: 5000 }
  );
  selectedMotionType = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getMotionType() ?? null);
  if (selectedMotionType !== "static") {
    throw new Error("Redo must recreate a platform as a native static Jolt body.");
  }
  const platformBeforeRun = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  await page.locator("#run-simulation").click();
  await delay(250);
  await page.locator("#pause-simulation").click();
  const platformAfterRun = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  if (!platformBeforeRun || !platformAfterRun
    || Math.abs(platformAfterRun.position[1] - platformBeforeRun.position[1]) > 0.001) {
    throw new Error("A placed platform moved during simulation; it must remain static.");
  }
  console.log("[smoke] Static platform placement and simulation behaviour passed.");
  await page.locator("#clear-scene").click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );

  await page.locator("#add-ramp").click();
  if (await viewportCanvas.getAttribute("data-placement-mode") !== "ramp") {
    throw new Error("Ramp button did not enter placement mode.");
  }
  await page.mouse.move(centerX + 65, centerY + 55);
  await page.mouse.click(centerX + 65, centerY + 55);
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object"
      && document.querySelector("#viewport canvas")?.dataset.selectedBody,
    null,
    { timeout: 5000 }
  );
  if (await page.locator("#inspector-object-type").textContent() !== "RAMP") {
    throw new Error("A placed ramp should be selectable in the Object Inspector.");
  }
  selectedMotionType = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getMotionType() ?? null);
  if (selectedMotionType !== "static") {
    throw new Error(`Ramps must use static Jolt bodies; received ${selectedMotionType}.`);
  }
  await undoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );
  await redoAction.click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object",
    null,
    { timeout: 5000 }
  );
  selectedMotionType = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getMotionType() ?? null);
  if (selectedMotionType !== "static") {
    throw new Error("Redo must recreate a ramp as a native static Jolt body.");
  }
  const rampBeforeRun = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  if (!rampBeforeRun) throw new Error("The placed ramp has no transform.");
  const [rampQx, rampQy, rampQz, rampQw] = rampBeforeRun.quaternion;
  const rampAngleDegrees = Math.atan2(
    2 * (rampQw * rampQz + rampQx * rampQy),
    1 - 2 * (rampQy * rampQy + rampQz * rampQz)
  ) * 180 / Math.PI;
  if (Math.abs(rampAngleDegrees - 18) > 0.5) {
    throw new Error(`The ramp should start with an 18-degree incline; received ${rampAngleDegrees.toFixed(2)}.`);
  }
  await page.locator("#run-simulation").click();
  await delay(250);
  await page.locator("#pause-simulation").click();
  const rampAfterRun = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getTransform() ?? null);
  if (!rampAfterRun
    || Math.abs(rampAfterRun.position[1] - rampBeforeRun.position[1]) > 0.001) {
    throw new Error("A placed ramp moved during simulation; it must remain static.");
  }
  console.log("[smoke] Static ramp placement, initial incline and simulation behaviour passed.");
  await page.locator("#clear-scene").click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );

  // Browser-local experiment saving must survive a full reload and recreate
  // the scene's actual Jolt bodies, not only restore a cached render snapshot.
  await page.locator("#add-box").click();
  await page.mouse.move(centerX + 65, centerY + 55);
  await page.mouse.click(centerX + 65, centerY + 55);
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object"
      && document.querySelector("#viewport canvas")?.dataset.selectedBody,
    null,
    { timeout: 5000 }
  );
  await page.locator("#position-x").fill("2.25");
  await page.locator("#position-x").press("Tab");
  await page.locator("#physics-friction").fill("0.33");
  await page.locator("#physics-friction").press("Tab");
  await page.locator("#experiment-name").fill("Browser persistence check");
  await page.locator("#save-experiment").click();

  const savedExperimentId = await page.locator("#experiment-select").evaluate((select) => {
    const options = Array.from((select).options);
    return options.find((option) => option.textContent?.startsWith("Browser persistence check"))?.value ?? null;
  });
  if (!savedExperimentId || await page.locator("#experiments-count").textContent() !== "1 / 20 saved") {
    throw new Error("Saving a named experiment did not create one local saved record.");
  }
  let persistedBodies = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies() ?? []);
  if (persistedBodies.length !== 1
    || Math.abs(persistedBodies[0].position[0] - 2.25) > 0.01
    || Math.abs(persistedBodies[0].friction - 0.33) > 0.01) {
    throw new Error(`Saved experiment did not capture its transform and native material: ${JSON.stringify(persistedBodies)}`);
  }

  await page.locator("#clear-scene").click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "0 objects",
    null,
    { timeout: 5000 }
  );
  await page.locator("#load-experiment").click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object",
    null,
    { timeout: 5000 }
  );
  persistedBodies = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies() ?? []);
  if (persistedBodies.length !== 1
    || Math.abs(persistedBodies[0].position[0] - 2.25) > 0.01
    || Math.abs(persistedBodies[0].friction - 0.33) > 0.01) {
    throw new Error("Loading a saved experiment did not restore native Jolt transforms and materials.");
  }

  await page.reload();
  await page.waitForFunction(
    () => {
      const addButton = document.querySelector("#add-box");
      return addButton !== null && !addButton.disabled;
    },
    null,
    { timeout: 10000 }
  );
  if (await page.locator("#experiments-count").textContent() !== "1 / 20 saved") {
    throw new Error("The saved experiment was not present after a full page reload.");
  }
  await page.locator("#experiment-select").selectOption(savedExperimentId);
  await page.locator("#load-experiment").click();
  await page.waitForFunction(
    () => document.querySelector("#body-count")?.textContent === "1 object",
    null,
    { timeout: 5000 }
  );
  persistedBodies = await page.evaluate(() => window.__DRAWN_TO_MOTION_TEST__?.getBodies() ?? []);
  if (persistedBodies.length !== 1
    || Math.abs(persistedBodies[0].position[0] - 2.25) > 0.01
    || Math.abs(persistedBodies[0].friction - 0.33) > 0.01) {
    throw new Error("Reloading and loading the saved experiment did not restore the same native scene.");
  }

  await page.locator("#delete-experiment").click();
  if (await page.locator("#experiments-count").textContent() !== "0 / 20 saved") {
    throw new Error("Deleting a saved experiment did not remove its local record.");
  }
  if (await page.locator("#body-count").textContent() !== "1 object") {
    throw new Error("Deleting a saved record should not delete the currently open scene.");
  }
  console.log("[smoke] Local experiment persistence passed: save, clear, load, reload, reload/load, native Jolt readback and delete.");

  if (pageErrors.length > 0) {
    throw new Error(`Browser reported errors in the main workspace:\\n${pageErrors.join("\\n")}`);
  }
  console.log("[smoke] Main workspace passed: editor history, local saving, object placement, transforms, deletion, clear, simulation, static platforms and ramps.");

  // Validate the rebuilt broadcast race separately from the editor regressions.
  stage = "testing the new portrait Marble Grand Prix and Reel recorder";
  const raceResponse = await page.goto(`http://127.0.0.1:${port}/sketch-to-physics/race.html?test=1`, { waitUntil: "domcontentloaded" });
  console.log(`[smoke] Race page navigation: status ${raceResponse?.status() ?? "no response"} · ${page.url()}`);
  const raceStage = page.locator("#race-stage");
  await page.screenshot({ path: "marble-grand-prix-startup.png" }).catch((error) => console.log(`[smoke] Startup screenshot unavailable: ${String(error)}`));
  await page.waitForTimeout(1200);
  const startupDiagnostics = await page.evaluate(() => ({
    canvas: document.querySelector("#race-stage canvas") !== null,
    stage: { ...document.querySelector("#race-stage")?.dataset },
    scriptCount: document.scripts.length,
    scripts: Array.from(document.scripts).map(script => script.src),
    title: document.title,
    bodyText: document.body.innerText.slice(0, 300)
  })).catch((error) => ({ evaluationError: String(error) }));
  console.log(`[smoke] Race startup diagnostics: ${JSON.stringify(startupDiagnostics)} · pageErrors=${JSON.stringify(pageErrors.slice(-30))}`);
  try {
    await page.waitForFunction(
      () => document.querySelector("#race-stage canvas") !== null
        && document.querySelector("#race-stage")?.dataset.trackQuality === "broadcast-track-v1"
        && ["countdown", "racing"].includes(document.querySelector("#race-stage")?.dataset.raceState ?? "")
        && typeof window.__MARBLE_RACE_TEST__?.getStats === "function",
      null,
      { timeout: 30000, polling: 50 }
    );
  } catch (error) {
    const diagnostics = await page.evaluate(() => ({
      canvas: document.querySelector("#race-stage canvas") !== null,
      stage: { ...document.querySelector("#race-stage")?.dataset },
      body: document.body.innerText.slice(0, 500)
    })).catch((evaluationError) => ({ evaluationError: String(evaluationError) }));
    throw new Error(`New Marble Grand Prix did not initialise: ${JSON.stringify(diagnostics)}. ${String(error)}. Page errors: ${pageErrors.slice(-40).join(" | ")}`);
  }

  const initialRace = await page.evaluate(() => ({
    stats: window.__MARBLE_RACE_TEST__?.getStats?.(),
    marbles: window.__MARBLE_RACE_TEST__?.getMarbles?.()
  }));
  console.log(`[smoke] New race start diagnostics: ${JSON.stringify(initialRace)}`);

  const stats = initialRace.stats;
  const marbles = initialRace.marbles ?? [];
  await raceStage.screenshot({ path: "marble-grand-prix-start.png" });

  if (stats?.engine !== "fixed-step-track-dynamics"
    || stats?.mode !== "constrained-rolling"
    || stats?.courseLength < 140
    || stats?.pathSamples < 900
    || stats?.visibleMarbles !== 2
    || stats?.unoccludedMarbles !== 2
    || stats?.marbleDiameterPx < 36
    || stats?.frameHeight > 50
    || (stats?.cameraWorldUpAlignment ?? 0) < 0.999
    || marbles.length !== 2
    || marbles.some((marble) => marble.visible !== true
      || marble.distanceFromExpectedRollingCentre > 0.01
      || Math.abs(marble.screen.x) > 0.82
      || Math.abs(marble.screen.y) > 0.72)
    || Math.abs(marbles[0].screen.x - marbles[1].screen.x) < 0.08) {
    throw new Error("Portrait start framing failed: " + JSON.stringify(initialRace));
  }

  const dimensions = await page.locator("#race-stage canvas").evaluate((canvas) => ({
    width: canvas.width,
    height: canvas.height
  }));
  if (dimensions.width !== 720 || dimensions.height !== 1280) {
    throw new Error("The Reel canvas must be exactly 720×1280: " + JSON.stringify(dimensions));
  }

  await page.locator("#record-race").click();
  if (!(await page.locator("#record-race").getAttribute("class"))?.includes("is-recording")) {
    throw new Error("The Reel recorder did not enter its recording state.");
  }
  // Observe the export without allowing a late browser-close rejection to
  // replace the original race assertion with an unhandled promise error.
  const raceDownloadPromise = page.waitForEvent("download", { timeout: 45000 })
    .then((download) => ({ download }))
    .catch((error) => ({ error }));

  try {
    // Remove only the countdown overlay in the QA capture; the production
    // race continues to show its normal 3–2–1–GO countdown.
    await page.locator("#race-countdown").evaluate((element) => element.classList.remove("is-visible"));
    await raceStage.screenshot({ path: "marble-grand-prix-start.png" });
    await page.waitForFunction(
      () => {
        const progress = Number(document.querySelector("#race-stage")?.dataset.progress ?? 0);
        return progress >= 0.35 && progress <= 0.72
          && document.querySelector("#race-stage")?.dataset.raceState === "racing";
      },
      null,
      { timeout: 15000, polling: 40 }
    );
    const midRaceDiagnostics = await page.evaluate(() => ({
      stats: window.__MARBLE_RACE_TEST__?.getStats?.(),
      marbles: window.__MARBLE_RACE_TEST__?.getMarbles?.()
    }));
    console.log(`[smoke] Mid-race visibility diagnostics: ${JSON.stringify(midRaceDiagnostics)}`);
    if (midRaceDiagnostics.stats?.visibleMarbles !== 2
      || midRaceDiagnostics.stats?.unoccludedMarbles !== 2
      || midRaceDiagnostics.marbles?.length !== 2
      || midRaceDiagnostics.marbles.some((marble) => marble.visible !== true
        || Math.abs(marble.screen.x) > 0.86
        || Math.abs(marble.screen.y) > 0.78)
      || Math.abs(midRaceDiagnostics.marbles[0].screen.x - midRaceDiagnostics.marbles[1].screen.x) < 0.12) {
      throw new Error("Both marbles must remain large and separately visible in the mid-race portrait camera: " + JSON.stringify(midRaceDiagnostics));
    }
    await raceStage.screenshot({ path: "marble-grand-prix-midrace.png" });
    await page.waitForFunction(
      () => document.querySelector("#race-stage")?.dataset.raceState === "finished"
        && document.querySelector("#race-finish")?.hidden === false,
      null,
      { timeout: 35000, polling: 50 }
    );
    await raceStage.screenshot({ path: "marble-grand-prix-finish.png" });
  } catch (error) {
    const failureData = await page.evaluate(() => ({
      stage: { ...document.querySelector("#race-stage")?.dataset },
      stats: window.__MARBLE_RACE_TEST__?.getStats?.(),
      marbles: window.__MARBLE_RACE_TEST__?.getMarbles?.(),
      trace: window.__MARBLE_RACE_TEST__?.getTrace?.()
    })).catch((evaluationError) => ({ evaluationError: String(evaluationError) }));
    const failure = { ...failureData, pageErrors: pageErrors.slice(-40) };
    await raceStage.screenshot({ path: "marble-grand-prix-failed.png" }).catch(() => undefined);
    throw new Error(`New marble race failed to reach a visual finish: ${JSON.stringify(failure)}. ${String(error)}`);
  }

  const winner = await page.locator("#race-winner").textContent();
  if (winner !== "AZURE" && winner !== "EMBER") {
    throw new Error("The finish did not reveal a valid winner: " + winner);
  }
  const winnerHudTitle = await page.locator("#race-leader-label").textContent();
  const winnerHudName = await page.locator("#race-leader").textContent();
  if (winnerHudTitle?.trim() !== "WINNER" || winnerHudName?.trim() !== winner) {
    throw new Error("The finish HUD does not match the actual winner: " + JSON.stringify({ winner, winnerHudTitle, winnerHudName }));
  }

  const finalDiagnostics = await page.evaluate(() => {
    const stage = document.querySelector("#race-stage");
    const panel = document.querySelector("#race-finish");
    const stageRect = stage?.getBoundingClientRect();
    const panelRect = panel?.getBoundingClientRect();
    const marbles = window.__MARBLE_RACE_TEST__?.getMarbles?.() ?? [];
    const cardOverlap = marbles.map((marble) => {
      if (!stageRect || !panelRect) return false;
      const x = stageRect.left + ((marble.screen.x + 1) / 2) * stageRect.width;
      const y = stageRect.top + ((1 - marble.screen.y) / 2) * stageRect.height;
      return x >= panelRect.left - 12 && x <= panelRect.right + 12
        && y >= panelRect.top - 12 && y <= panelRect.bottom + 12;
    });
    return {
      stats: window.__MARBLE_RACE_TEST__?.getStats?.() ?? null,
      marbles,
      cardOverlap
    };
  });
  const finalStats = finalDiagnostics.stats;
  console.log(`[smoke] Finish-frame visibility diagnostics: ${JSON.stringify(finalDiagnostics)}`);
  if (!finalStats
    || finalStats.state !== "finished"
    || finalStats.physicsSteps < 100
    || finalStats.progressBins?.length !== 2
    || finalStats.progressBins.some((count) => count < 20)
    || finalStats.visibleMarbles !== 2
    || finalStats.unoccludedMarbles !== 2
    || finalDiagnostics.marbles.length !== 2
    || finalDiagnostics.marbles.some((marble) => !marble.visible)
    || finalDiagnostics.cardOverlap.some(Boolean)
    || finalStats.courseAdherence?.length !== 2
    || finalStats.courseAdherence.some((distance) => distance > 0.01)) {
    throw new Error("Race completion, finish visibility or track-adherence diagnostics failed: " + JSON.stringify(finalDiagnostics));
  }

  const downloadResult = await raceDownloadPromise;
  if (!("download" in downloadResult)) {
    throw new Error("The Reel recorder did not emit a download: " + String(downloadResult.error));
  }
  const raceDownload = downloadResult.download;
  if (!raceDownload.suggestedFilename().endsWith(".webm")
    && !raceDownload.suggestedFilename().endsWith(".mp4")) {
    throw new Error("The Reel recorder did not export an MP4 or WebM file: " + raceDownload.suggestedFilename());
  }
  if (pageErrors.length > 0) {
    throw new Error("Browser errors during Marble Grand Prix: " + pageErrors.slice(-30).join("\\n"));
  }

  console.log(`[smoke] New Marble Grand Prix passed: ${finalStats.courseLength.toFixed(1)}-unit course, two visible marbles, fixed-up portrait camera, winner ${winner}, 9:16 ${raceDownload.suggestedFilename()} export.`);


} finally {
  // Stop the browser process and preview server even if an assertion fails.
  // The connected Browser is only a client. Kill the BrowserServer to terminate
  // the Chromium process itself, rather than waiting on the client close handshake.
  if (browserServer) {
    console.log("[smoke] Stopping Chromium.");
    await browserServer.kill();
    console.log("[smoke] Chromium stopped.");
  }

  if (server.exitCode === null) {
    console.log("[smoke] Stopping Vite preview.");
    server.kill();
    await Promise.race([
      new Promise((resolve) => server.once("exit", resolve)),
      delay(5000)
    ]);
  }
  console.log("[smoke] Cleanup complete.");
}
