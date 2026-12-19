import RAPIER from "@dimforge/rapier3d-compat";
import initJolt from "jolt-physics/wasm-compat";

function getRequiredElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`The benchmark page is missing "${selector}".`);
  return element;
}

const runButton = getRequiredElement<HTMLButtonElement>("#run");
const countSelect = getRequiredElement<HTMLSelectElement>("#body-count");
const progress = getRequiredElement<HTMLDivElement>("#progress");
const resultsBody = getRequiredElement<HTMLTableSectionElement>("#results");
const ccdResultsBody = getRequiredElement<HTMLTableSectionElement>("#ccd-results");
const rampResultsBody = getRequiredElement<HTMLTableSectionElement>("#ramp-results");
const platformResultsBody = getRequiredElement<HTMLTableSectionElement>("#platform-results");
const logElement = getRequiredElement<HTMLDivElement>("#log");

const FIXED_DT = 1 / 60;
const WARMUP_STEPS = 120;
const SAMPLE_STEPS = 8;
const MEASURED_SAMPLES = 30;
let runNumber = 0;
let rapierInitPromise: Promise<number> | null = null;
let joltModulePromise: Promise<{ api: any; initMs: number }> | null = null;

// Measure module startup once; each comparison still builds independent physics worlds.
function initialiseRapierModule(): Promise<number> {
  if (!rapierInitPromise) {
    rapierInitPromise = (async () => {
      const started = performance.now();
      await RAPIER.init();
      return performance.now() - started;
    })().catch((error) => {
      rapierInitPromise = null;
      throw error;
    });
  }
  return rapierInitPromise;
}

function loadJoltModule(): Promise<{ api: any; initMs: number }> {
  if (!joltModulePromise) {
    joltModulePromise = (async () => {
      const started = performance.now();
      const api = await initJolt();
      return { api, initMs: performance.now() - started };
    })().catch((error) => {
      joltModulePromise = null;
      throw error;
    });
  }
  return joltModulePromise;
}

type EscapeTracePoint = { step: number; x: number; y: number; z: number };

type EscapeDetail = {
  index: number;
  shape: string;
  initialX: number;
  initialY: number;
  initialZ: number;
  x: number;
  y: number;
  z: number;
  speed: number;
  trace: EscapeTracePoint[];
  supportColumn: Array<{
    index: number;
    shape: string;
    initialX: number;
    initialY: number;
    initialZ: number;
    trace: EscapeTracePoint[];
  }>;
};

type Result = {
  engine: string;
  initMs: number;
  buildMs: number;
  p50Ms: number;
  p95Ms: number;
  meanMs: number;
  escaped: number;
  escapedDetails: EscapeDetail[];
};

type CcdResult = {
  engine: string;
  finalX: number;
  detected: boolean;
};

type RampResult = {
  engine: string;
  travel: number;
  passed: boolean;
};

type PlatformResult = {
  engine: string;
  travel: number;
  passed: boolean;
};

function log(message: string): void {
  console.info(`[benchmark] ${message}`);
  logElement.textContent += `\n${message}`;
  logElement.scrollTop = logElement.scrollHeight;
}

function setProgress(message: string): void {
  console.info(`[benchmark-status] ${message}`);
  progress.textContent = message;
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

function makeResult(
  engine: string,
  initMs: number,
  buildMs: number,
  timings: number[],
  escaped: number,
  escapedDetails: EscapeDetail[] = []
): Result {
  const meanMs = timings.reduce((sum, value) => sum + value, 0) / Math.max(1, timings.length);
  return {
    engine,
    initMs,
    buildMs,
    p50Ms: percentile(timings, 0.5),
    p95Ms: percentile(timings, 0.95),
    meanMs,
    escaped,
    escapedDetails
  };
}

function renderResults(results: Result[]): void {
  resultsBody.replaceChildren();
  for (const result of results) {
    const row = document.createElement("tr");
    const values = [
      result.engine,
      result.initMs.toFixed(1),
      result.buildMs.toFixed(1),
      result.p50Ms.toFixed(3),
      result.p95Ms.toFixed(3),
      result.meanMs.toFixed(3),
      String(result.escaped)
    ];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    resultsBody.append(row);
  }
}

function renderCcdResults(results: CcdResult[]): void {
  ccdResultsBody.replaceChildren();
  for (const result of results) {
    const row = document.createElement("tr");
    const values = [
      result.engine,
      result.finalX.toFixed(3),
      result.detected ? "PASS" : "FAIL"
    ];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    ccdResultsBody.append(row);
  }
}

function renderRampResults(results: RampResult[]): void {
  rampResultsBody.replaceChildren();
  for (const result of results) {
    const row = document.createElement("tr");
    const values = [result.engine, result.travel.toFixed(3), result.passed ? "PASS" : "FAIL"];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    rampResultsBody.append(row);
  }
}

function renderPlatformResults(results: PlatformResult[]): void {
  platformResultsBody.replaceChildren();
  for (const result of results) {
    const row = document.createElement("tr");
    const values = [result.engine, result.travel.toFixed(3), result.passed ? "PASS" : "FAIL"];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    platformResultsBody.append(row);
  }
}

const FLOOR_HALF_EXTENT = 12;
const FLOOR_ESCAPE_MARGIN = 0.5;

function isEscapedPosition(x: number, y: number, z: number): boolean {
  return !Number.isFinite(x)
    || !Number.isFinite(y)
    || !Number.isFinite(z)
    || y < -2
    || Math.abs(x) > FLOOR_HALF_EXTENT + FLOOR_ESCAPE_MARGIN
    || Math.abs(z) > FLOOR_HALF_EXTENT + FLOOR_ESCAPE_MARGIN;
}

// Both engines receive the same deterministic four-layer contact-stack layout.
function makePositions(count: number): Array<{ x: number; y: number; z: number }> {
  // Use four aligned layers of identical boxes with a small, consistent
  // clearance. This tests repeatable contact-stack stability without the
  // intentional rolling instability of spheres or cylinders stacked together.
  const columns = Math.ceil(Math.sqrt(count / 4));
  const spacing = 0.6;

  return Array.from({ length: count }, (_, index) => {
    const layer = Math.floor(index / (columns * columns));
    const column = index % columns;
    const row = Math.floor(index / columns) % columns;

    return {
      x: (column - (columns - 1) / 2) * spacing,
      y: 0.31 + layer * spacing,
      z: (row - (columns - 1) / 2) * spacing
    };
  });
}

// Run the contact stack in Rapier and free its native world when the test ends.
async function runRapier(count: number): Promise<Result> {
  const buildStart = performance.now();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = FIXED_DT;
  // Rapier documents 8–12 iterations as a useful range for demanding stacks.
  // Use the upper end here and two internal PGS passes to reduce stack drift.
  world.integrationParameters.numSolverIterations = 12;
  world.integrationParameters.numInternalPgsIterations = 2;
  const bodies: RAPIER.RigidBody[] = [];

  try {
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(12, 0.5, 12)
        .setTranslation(0, -0.5, 0)
        .setFriction(0.7)
    );

    const positions = makePositions(count);
    const edgeExtent = Math.max(...positions.flatMap((position) => [Math.abs(position.x), Math.abs(position.z)]));
    const columns = Math.ceil(Math.sqrt(count / 4));
    const layerSize = columns * columns;
    const edgeBodies = positions.flatMap((position, index) =>
      Math.abs(position.x) >= edgeExtent - 0.001 || Math.abs(position.z) >= edgeExtent - 0.001 ? [index] : []
    );
    const traceIndexSet = new Set<number>();
    for (const edgeIndex of edgeBodies) {
      const slot = edgeIndex % layerSize;
      for (let layer = 0; layer * layerSize + slot < count; layer += 1) {
        traceIndexSet.add(layer * layerSize + slot);
      }
    }
    const traceIndices = [...traceIndexSet].sort((a, b) => a - b);
    positions.forEach((position, index) => {
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(position.x, position.y, position.z)
          .setCanSleep(false)
      );

      const collider = RAPIER.ColliderDesc.cuboid(0.29, 0.29, 0.29);
      world.createCollider(collider.setFriction(0.65).setRestitution(0.02), body);
      bodies.push(body);
    });

    const buildMs = performance.now() - buildStart;

    // Measure groups of steps to reduce timer quantisation. Percentiles are
    // calculated from batch-average step times, not individual-step spikes.
    const traceByBody = new Map<number, EscapeTracePoint[]>();
    const inspectPositions = (step: number) => {
      for (const index of traceIndices) {
        const position = bodies[index]!.translation();
        const trace = traceByBody.get(index) ?? [];
        trace.push({ step, x: position.x, y: position.y, z: position.z });
        traceByBody.set(index, trace);
      }
    };

    for (let step = 0; step < WARMUP_STEPS; step += 1) {
      world.step();
      if ((step + 1) % 6 === 0) inspectPositions(step + 1);
    }

    const timings: number[] = [];
    for (let sample = 0; sample < MEASURED_SAMPLES; sample += 1) {
      const start = performance.now();
      for (let step = 0; step < SAMPLE_STEPS; step += 1) world.step();
      timings.push((performance.now() - start) / SAMPLE_STEPS);
      inspectPositions(WARMUP_STEPS + (sample + 1) * SAMPLE_STEPS);
    }

    const escapedDetails: EscapeDetail[] = [];
    bodies.forEach((body, index) => {
      const position = body.translation();
      const velocity = body.linvel();
      if (isEscapedPosition(position.x, position.y, position.z)) {
        escapedDetails.push({
          index,
          shape: "box",
          initialX: positions[index]!.x,
          initialY: positions[index]!.y,
          initialZ: positions[index]!.z,
          x: position.x,
          y: position.y,
          z: position.z,
          speed: Math.hypot(velocity.x, velocity.y, velocity.z),
          trace: traceByBody.get(index) ?? [],
          supportColumn: Array.from(
            { length: Math.ceil(count / layerSize) },
            (_, layer) => layer * layerSize + (index % layerSize)
          )
            .filter((columnIndex) => columnIndex < count)
            .map((columnIndex) => ({
              index: columnIndex,
              shape: "box",
              initialX: positions[columnIndex]!.x,
              initialY: positions[columnIndex]!.y,
              initialZ: positions[columnIndex]!.z,
              trace: traceByBody.get(columnIndex) ?? []
            }))
        });
      }
    });

    return makeResult("Rapier", 0, buildMs, timings, escapedDetails.length, escapedDetails);
  } finally {
    world.free();
  }
}

type JoltRuntime = {
  api: any;
  physics: any;
  bodyInterface: any;
  bodies: any[];
  shapes: any[];
  initMs: number;
  setupMs: number;
  assertHandler: any;
  disposed: boolean;
};

// The runtime owns every native body and shape until destroyJolt() releases them.
async function initialiseJolt(): Promise<JoltRuntime> {
  const { api: Jolt, initMs } = await loadJoltModule();
  const setupStarted = performance.now();

  // Keep local references until ownership has moved into JoltSettings or the
  // physics interface. If setup fails, release only the wrappers still owned here.
  let settings: any = null;
  let assertFailed: any = null;
  let objectFilter: any = null;
  let broadPhaseInterface: any = null;
  let objectVsBroadPhaseFilter: any = null;
  let physics: any = null;

  try {
    settings = new Jolt.JoltSettings();
    assertFailed = new Jolt.AssertFailedHandlerJS();
    settings.mMaxWorkerThreads = 0;
    settings.mMaxBodies = 4096;
    settings.mMaxBodyPairs = 32768;
    settings.mMaxContactConstraints = 8192;

    assertFailed.OnAssertFailed = (expression: number, message: number, file: number, line: number) => {
      console.error(
        `Jolt assertion failed: (${Jolt.UTF8ToString(expression)}) ${Jolt.UTF8ToString(message)} at ${Jolt.UTF8ToString(file)}:${line}`
      );
    };
    settings.mAssertFailedHandler = assertFailed;

    // Static bodies use layer 0; dynamic and kinematic bodies use layer 1.
    objectFilter = new Jolt.ObjectLayerPairFilterTable(2);
    objectFilter.EnableCollision(0, 1);
    objectFilter.EnableCollision(1, 1);

    const broadStatic = new Jolt.BroadPhaseLayer(0);
    const broadMoving = new Jolt.BroadPhaseLayer(1);
    broadPhaseInterface = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
    try {
      broadPhaseInterface.MapObjectToBroadPhaseLayer(0, broadStatic);
      broadPhaseInterface.MapObjectToBroadPhaseLayer(1, broadMoving);
    } finally {
      Jolt.destroy(broadStatic);
      Jolt.destroy(broadMoving);
    }

    objectVsBroadPhaseFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(
      broadPhaseInterface,
      2,
      objectFilter,
      2
    );

    // JoltSettings takes ownership when each interface is assigned.
    settings.mObjectLayerPairFilter = objectFilter;
    objectFilter = null;
    settings.mBroadPhaseLayerInterface = broadPhaseInterface;
    broadPhaseInterface = null;
    settings.mObjectVsBroadPhaseLayerFilter = objectVsBroadPhaseFilter;
    objectVsBroadPhaseFilter = null;

    console.info("[jolt] constructing physics interface");
    physics = new Jolt.JoltInterface(settings);
    console.info("[jolt] physics interface ready");

    const ownedSettings = settings;
    settings = null;
    Jolt.destroy(ownedSettings);

    const runtime: JoltRuntime = {
      api: Jolt,
      physics,
      bodyInterface: physics.GetPhysicsSystem().GetBodyInterface(),
      bodies: [],
      shapes: [],
      initMs,
      // Count physics-system construction with scene build, not module startup.
      setupMs: performance.now() - setupStarted,
      // The assertion handler remains live for the lifetime of this runtime.
      assertHandler: assertFailed,
      disposed: false
    };
    physics = null;
    assertFailed = null;
    return runtime;
  } catch (error) {
    // These variables are null once ownership has moved to another Jolt object.
    if (physics) Jolt.destroy(physics);
    if (settings) Jolt.destroy(settings);
    if (objectVsBroadPhaseFilter) Jolt.destroy(objectVsBroadPhaseFilter);
    if (broadPhaseInterface) Jolt.destroy(broadPhaseInterface);
    if (objectFilter) Jolt.destroy(objectFilter);
    if (assertFailed) Jolt.destroy(assertFailed);
    throw error;
  }
}

// Create a Jolt box and retain its native shape reference in the active runtime.
function addJoltBox(
  runtime: JoltRuntime,
  position: { x: number; y: number; z: number },
  halfExtents: { x: number; y: number; z: number },
  motionType: number,
  layer: number,
  friction = 0.65,
  restitution = 0.08,
  rotation = { x: 0, y: 0, z: 0, w: 1 }
): any {
  const Jolt = runtime.api;
  let extentVector: any = null;
  let shape: any = null;
  let bodyPosition: any = null;
  let bodyRotation: any = null;
  let settings: any = null;
  let body: any = null;
  let bodyAdded = false;

  try {
    extentVector = new Jolt.Vec3(halfExtents.x, halfExtents.y, halfExtents.z);
    shape = new Jolt.BoxShape(extentVector, 0.05, null);
    shape.AddRef();
    try {
      runtime.shapes.push(shape);
    } catch (error) {
      shape.Release();
      shape = null;
      throw error;
    }

    bodyPosition = new Jolt.RVec3(position.x, position.y, position.z);
    bodyRotation = new Jolt.Quat(rotation.x, rotation.y, rotation.z, rotation.w);
    settings = new Jolt.BodyCreationSettings(shape, bodyPosition, bodyRotation, motionType, layer);
    settings.mFriction = friction;
    settings.mRestitution = restitution;

    body = runtime.bodyInterface.CreateBody(settings);
    if (!body) throw new Error("Jolt could not create a benchmark box body.");
    runtime.bodyInterface.AddBody(body.GetID(), Jolt.EActivation_Activate);
    bodyAdded = true;
    runtime.bodies.push(body);
    return body;
  } catch (error) {
    if (body) {
      if (bodyAdded) {
        try { runtime.bodyInterface.RemoveBody(body.GetID()); } catch { /* DestroyBody is still attempted. */ }
      }
      try { runtime.bodyInterface.DestroyBody(body.GetID()); } catch { /* The runtime cleanup reports any remaining resources. */ }
    }
    throw error;
  } finally {
    if (settings) Jolt.destroy(settings);
    if (bodyPosition) Jolt.destroy(bodyPosition);
    if (bodyRotation) Jolt.destroy(bodyRotation);
    if (extentVector) Jolt.destroy(extentVector);
  }
}

// Add one dynamic primitive to the current Jolt scenario.
function addJoltDynamic(
  runtime: JoltRuntime,
  position: { x: number; y: number; z: number },
  shapeIndex: number,
  sphereRadius = 0.29,
  friction = 0.65,
  restitution = 0.08,
  allowSleeping = true
): any {
  const Jolt = runtime.api;
  let shape: any = null;
  let extentVector: any = null;
  let bodyPosition: any = null;
  let bodyRotation: any = null;
  let settings: any = null;
  let body: any = null;
  let bodyAdded = false;

  try {
    if (shapeIndex === 0) {
      shape = new Jolt.SphereShape(sphereRadius, null);
    } else if (shapeIndex === 1) {
      extentVector = new Jolt.Vec3(0.29, 0.29, 0.29);
      shape = new Jolt.BoxShape(extentVector, 0.05, null);
    } else if (shapeIndex === 2) {
      shape = new Jolt.CylinderShape(0.32, 0.27, 0.05, null);
    } else {
      throw new RangeError(`Unsupported Jolt benchmark shape index: ${shapeIndex}`);
    }

    shape.AddRef();
    try {
      runtime.shapes.push(shape);
    } catch (error) {
      shape.Release();
      shape = null;
      throw error;
    }

    bodyPosition = new Jolt.RVec3(position.x, position.y, position.z);
    bodyRotation = new Jolt.Quat(0, 0, 0, 1);
    settings = new Jolt.BodyCreationSettings(
      shape,
      bodyPosition,
      bodyRotation,
      Jolt.EMotionType_Dynamic,
      1
    );
    settings.mFriction = friction;
    settings.mRestitution = restitution;
    settings.mAllowSleeping = allowSleeping;

    body = runtime.bodyInterface.CreateBody(settings);
    if (!body) throw new Error("Jolt could not create a benchmark dynamic body.");
    runtime.bodyInterface.AddBody(body.GetID(), Jolt.EActivation_Activate);
    bodyAdded = true;
    runtime.bodies.push(body);
    return body;
  } catch (error) {
    if (body) {
      if (bodyAdded) {
        try { runtime.bodyInterface.RemoveBody(body.GetID()); } catch { /* DestroyBody is still attempted. */ }
      }
      try { runtime.bodyInterface.DestroyBody(body.GetID()); } catch { /* The runtime cleanup reports any remaining resources. */ }
    }
    throw error;
  } finally {
    if (settings) Jolt.destroy(settings);
    if (bodyPosition) Jolt.destroy(bodyPosition);
    if (bodyRotation) Jolt.destroy(bodyRotation);
    if (extentVector) Jolt.destroy(extentVector);
  }
}

// Destroy bodies before releasing their caller-owned shapes and physics system.
function destroyJolt(runtime: JoltRuntime): void {
  if (runtime.disposed) return;
  runtime.disposed = true;

  const Jolt = runtime.api;
  const cleanupErrors: unknown[] = [];

  // Destroy every body before the physics system and its caller-owned shapes.
  for (const body of runtime.bodies) {
    const id = body.GetID();
    try {
      runtime.bodyInterface.RemoveBody(id);
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      runtime.bodyInterface.DestroyBody(id);
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  runtime.bodies.length = 0;

  // Destroying the system releases any remaining internal body references.
  try {
    Jolt.destroy(runtime.physics);
  } catch (error) {
    cleanupErrors.push(error);
  }

  for (const shape of runtime.shapes) {
    try {
      shape.Release();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  runtime.shapes.length = 0;

  try {
    Jolt.destroy(runtime.assertHandler);
  } catch (error) {
    cleanupErrors.push(error);
  }

  if (cleanupErrors.length > 0) {
    console.error("Jolt benchmark cleanup encountered errors:", cleanupErrors);
  }
}

// Run the same stack, warm-up and timing batches used by the Rapier comparison.
async function runJolt(count: number, runtime: JoltRuntime): Promise<Result> {
  const buildStart = performance.now();
  console.info("[jolt] creating floor body");
  addJoltBox(runtime, { x: 0, y: -0.5, z: 0 }, { x: 12, y: 0.5, z: 12 }, runtime.api.EMotionType_Static, 0, 0.7, 0.08);
  console.info("[jolt] floor body ready");

  const positions = makePositions(count);
  const edgeExtent = Math.max(...positions.flatMap((position) => [Math.abs(position.x), Math.abs(position.z)]));
  const columns = Math.ceil(Math.sqrt(count / 4));
  const layerSize = columns * columns;
  const edgeBodies = positions.flatMap((position, index) =>
    Math.abs(position.x) >= edgeExtent - 0.001 || Math.abs(position.z) >= edgeExtent - 0.001 ? [index] : []
  );
  const traceIndexSet = new Set<number>();
  for (const edgeIndex of edgeBodies) {
    const slot = edgeIndex % layerSize;
    for (let layer = 0; layer * layerSize + slot < count; layer += 1) {
      traceIndexSet.add(layer * layerSize + slot);
    }
  }
  const traceIndices = [...traceIndexSet].sort((a, b) => a - b);
  positions.forEach((position, index) => {
    addJoltDynamic(runtime, position, 1, 0.29, 0.65, 0.02, false);
    if ((index + 1) % 25 === 0 || index === positions.length - 1) {
      console.info(`[jolt] created ${index + 1}/${positions.length} dynamic bodies`);
    }
  });
  const buildMs = runtime.setupMs + performance.now() - buildStart;

  const dynamicBodies = runtime.bodies.slice(1);
  const traceByBody = new Map<number, EscapeTracePoint[]>();
  const inspectPositions = (step: number) => {
    for (const index of traceIndices) {
      const positionView = dynamicBodies[index]!.GetPosition();
      const point = { step, x: positionView.GetX(), y: positionView.GetY(), z: positionView.GetZ() };
      const trace = traceByBody.get(index) ?? [];
      trace.push(point);
      traceByBody.set(index, trace);
    }
  };

  console.info("[jolt] beginning warm-up steps");
  for (let step = 0; step < WARMUP_STEPS; step += 1) {
    runtime.physics.Step(FIXED_DT, 1);
    if ((step + 1) % 6 === 0) inspectPositions(step + 1);
  }
  console.info("[jolt] warm-up complete");

  // Measure groups of steps to reduce timer quantisation. Trace inspection is
  // performed after each timed batch, outside the measured interval.
  const timings: number[] = [];
  for (let sample = 0; sample < MEASURED_SAMPLES; sample += 1) {
    const start = performance.now();
    for (let step = 0; step < SAMPLE_STEPS; step += 1) runtime.physics.Step(FIXED_DT, 1);
    timings.push((performance.now() - start) / SAMPLE_STEPS);
    inspectPositions(WARMUP_STEPS + (sample + 1) * SAMPLE_STEPS);
  }
  console.info("[jolt] measured steps complete");

  const escapedDetails: EscapeDetail[] = [];
  dynamicBodies.forEach((body, index) => {
    const positionView = body.GetPosition();
    const x = positionView.GetX();
    const y = positionView.GetY();
    const z = positionView.GetZ();
    const velocityView = body.GetLinearVelocity();
    const vx = velocityView.GetX();
    const vy = velocityView.GetY();
    const vz = velocityView.GetZ();

    if (isEscapedPosition(x, y, z)) {
      escapedDetails.push({
        index,
        shape: "box",
        initialX: positions[index]!.x,
        initialY: positions[index]!.y,
        initialZ: positions[index]!.z,
        x,
        y,
        z,
        speed: Math.hypot(vx, vy, vz),
        trace: traceByBody.get(index) ?? [],
        supportColumn: Array.from(
          { length: Math.ceil(count / layerSize) },
          (_, layer) => layer * layerSize + (index % layerSize)
        )
          .filter((columnIndex) => columnIndex < count)
          .map((columnIndex) => ({
            index: columnIndex,
            shape: "box",
            initialX: positions[columnIndex]!.x,
            initialY: positions[columnIndex]!.y,
            initialZ: positions[columnIndex]!.z,
            trace: traceByBody.get(columnIndex) ?? []
          }))
      });
    }
  });

  return makeResult("Jolt", runtime.initMs, buildMs, timings, escapedDetails.length, escapedDetails);
}

// A fast projectile crosses several body diameters per step; CCD must stop tunnelling.
function runRapierCcd(): CcdResult {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  world.timestep = FIXED_DT;

  try {
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.05, 2, 2));
    const bullet = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(-5, 0, 0)
        .setLinvel(300, 0, 0)
        .setGravityScale(0)
        .setCanSleep(false)
        .setCcdEnabled(true)
    );
    world.createCollider(RAPIER.ColliderDesc.ball(0.1).setFriction(0).setRestitution(0), bullet);

    for (let step = 0; step < 8; step += 1) world.step();

    const finalX = bullet.translation().x;
    return {
      engine: "Rapier",
      finalX,
      detected: finalX >= -0.8 && finalX <= -0.05
    };
  } finally {
    world.free();
  }
}

// Match the Rapier wall test with Jolt's linear-cast motion quality.
function runJoltCcd(runtime: JoltRuntime): CcdResult {
  const Jolt = runtime.api;
  addJoltBox(
    runtime,
    { x: 0, y: 0, z: 0 },
    { x: 0.05, y: 2, z: 2 },
    Jolt.EMotionType_Static,
    0,
    0,
    0
  );

  const shape = new Jolt.SphereShape(0.1, null);
  shape.AddRef();
  try {
    runtime.shapes.push(shape);
  } catch (error) {
    shape.Release();
    throw error;
  }

  let bodyPosition: any = null;
  let bodyRotation: any = null;
  let settings: any = null;
  let body: any = null;
  let bodyAdded = false;
  try {
    bodyPosition = new Jolt.RVec3(-5, 0, 0);
    bodyRotation = new Jolt.Quat(0, 0, 0, 1);
    settings = new Jolt.BodyCreationSettings(
      shape,
      bodyPosition,
      bodyRotation,
      Jolt.EMotionType_Dynamic,
      1
    );
    settings.mGravityFactor = 0;
    settings.mFriction = 0;
    settings.mRestitution = 0;

    body = runtime.bodyInterface.CreateBody(settings);
    if (!body) throw new Error("Jolt could not create the CCD projectile body.");
    runtime.bodyInterface.AddBody(body.GetID(), Jolt.EActivation_Activate);
    bodyAdded = true;
    runtime.bodies.push(body);
  } catch (error) {
    if (body) {
      if (bodyAdded) {
        try { runtime.bodyInterface.RemoveBody(body.GetID()); } catch { /* DestroyBody is still attempted. */ }
      }
      try { runtime.bodyInterface.DestroyBody(body.GetID()); } catch { /* The runtime cleanup reports any remaining resources. */ }
    }
    throw error;
  } finally {
    if (settings) Jolt.destroy(settings);
    if (bodyPosition) Jolt.destroy(bodyPosition);
    if (bodyRotation) Jolt.destroy(bodyRotation);
  }

  const velocity = new Jolt.Vec3(300, 0, 0);
  try {
    runtime.bodyInterface.SetMotionQuality(body.GetID(), Jolt.EMotionQuality_LinearCast);
    runtime.bodyInterface.SetLinearVelocity(body.GetID(), velocity);
  } finally {
    Jolt.destroy(velocity);
  }

  for (let step = 0; step < 8; step += 1) runtime.physics.Step(FIXED_DT, 1);

  const positionView = body.GetPosition();
  const finalX = positionView.GetX();
  return {
    engine: "Jolt",
    finalX,
    detected: finalX >= -0.8 && finalX <= -0.05
  };
}

// Check gravity and contact response by measuring sphere travel down an incline.
function runRapierRamp(): RampResult {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = FIXED_DT;

  try {
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(12, 0.25, 12).setTranslation(0, -4, 0)
    );

    const angle = -0.3;
    const rotation = { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) };
    const ramp = world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed()
        .setTranslation(0, 3, 0)
        .setRotation(rotation)
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(4, 0.15, 2).setFriction(0.8).setRestitution(0),
      ramp
    );

    const startX = -3;
    const ball = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(startX, 4.3, 0)
        .setCanSleep(false)
    );
    world.createCollider(RAPIER.ColliderDesc.ball(0.25).setFriction(0.8).setRestitution(0), ball);

    for (let step = 0; step < 120; step += 1) world.step();

    const travel = ball.translation().x - startX;
    return { engine: "Rapier", travel, passed: travel > 2 };
  } finally {
    world.free();
  }
}

// Jolt counterpart to the same ramp geometry, ball size and simulated duration.
function runJoltRamp(runtime: JoltRuntime): RampResult {
  const Jolt = runtime.api;
  addJoltBox(runtime, { x: 0, y: -4, z: 0 }, { x: 12, y: 0.25, z: 12 }, Jolt.EMotionType_Static, 0);
  const angle = -0.3;
  const rotation = { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) };
  addJoltBox(
    runtime,
    { x: 0, y: 3, z: 0 },
    { x: 4, y: 0.15, z: 2 },
    Jolt.EMotionType_Static,
    0,
    0.8,
    0,
    rotation
  );

  const startX = -3;
  const ball = addJoltDynamic(runtime, { x: startX, y: 4.3, z: 0 }, 0, 0.25, 0.8, 0);
  for (let step = 0; step < 120; step += 1) runtime.physics.Step(FIXED_DT, 1);

  const positionView = ball.GetPosition();
  const travel = positionView.GetX() - startX;
  return { engine: "Jolt", travel, passed: travel > 2 };
}

// Measure how far a resting sphere is carried by a moving kinematic platform.
function runRapierPlatform(): PlatformResult {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = FIXED_DT;

  try {
    const startX = -1;
    const platform = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(startX, 0, 0)
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(2, 0.15, 1).setFriction(0.95).setRestitution(0),
      platform
    );

    const ball = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(startX, 0.4, 0)
        .setCanSleep(false)
    );
    world.createCollider(RAPIER.ColliderDesc.ball(0.25).setFriction(0.95).setRestitution(0), ball);

    // Let the sphere settle and establish a resting contact before the platform moves.
    for (let step = 0; step < 30; step += 1) world.step();

    for (let step = 0; step < 120; step += 1) {
      const nextX = startX + (2 * (step + 1)) / 120;
      platform.setNextKinematicTranslation({ x: nextX, y: 0, z: 0 });
      world.step();
    }

    const travel = ball.translation().x - startX;
    return { engine: "Rapier", travel, passed: travel > 0.4 };
  } finally {
    world.free();
  }
}

// Move the Jolt platform in fixed increments and step it at the same timestep.
function runJoltPlatform(runtime: JoltRuntime): PlatformResult {
  const Jolt = runtime.api;
  const startX = -1;
  const platform = addJoltBox(
    runtime,
    { x: startX, y: 0, z: 0 },
    { x: 2, y: 0.15, z: 1 },
    Jolt.EMotionType_Kinematic,
    1,
    0.95,
    0
  );
  const ball = addJoltDynamic(runtime, { x: startX, y: 0.4, z: 0 }, 0, 0.25, 0.95, 0);
  const rotation = new Jolt.Quat(0, 0, 0, 1);

  try {
    // Let the sphere settle and establish a resting contact before the platform moves.
    for (let step = 0; step < 30; step += 1) runtime.physics.Step(FIXED_DT, 1);

    for (let step = 0; step < 120; step += 1) {
      const nextX = startX + (2 * (step + 1)) / 120;
      const target = new Jolt.RVec3(nextX, 0, 0);
      try {
        runtime.bodyInterface.MoveKinematic(platform.GetID(), target, rotation, FIXED_DT);
        runtime.physics.Step(FIXED_DT, 1);
      } finally {
        Jolt.destroy(target);
      }
    }

    const positionView = ball.GetPosition();
    const travel = positionView.GetX() - startX;
    return { engine: "Jolt", travel, passed: travel > 0.4 };
  } finally {
    Jolt.destroy(rotation);
  }
}

// Run the stack comparison, then independent CCD, ramp and moving-platform scenarios.
async function runComparison(): Promise<void> {
  runButton.disabled = true;
  resultsBody.innerHTML = "<tr><td colspan=\"7\">Running…</td></tr>";
  ccdResultsBody.innerHTML = "<tr><td colspan=\"3\">Waiting for CCD test…</td></tr>";
  rampResultsBody.innerHTML = "<tr><td colspan=\"3\">Waiting for ramp test…</td></tr>";
  platformResultsBody.innerHTML = "<tr><td colspan=\"3\">Waiting for platform test…</td></tr>";
  logElement.textContent = "Starting benchmark.";
  const count = Number(countSelect.value);

  if (![100, 250, 500, 1000].includes(count)) {
    setProgress("Benchmark failed: choose one of the supported body counts.");
    runButton.disabled = false;
    return;
  }

  try {
    setProgress("Initialising both engines…");
    const [rapierInitResult, joltInitResult] = await Promise.allSettled([
      initialiseRapierModule(),
      initialiseJolt()
    ]);

    // Promise.all would lose a successfully-created Jolt runtime if Rapier
    // rejected first. allSettled lets us release whichever side did initialise.
    if (joltInitResult.status === "fulfilled" && rapierInitResult.status === "rejected") {
      destroyJolt(joltInitResult.value);
    }
    if (rapierInitResult.status === "rejected") throw rapierInitResult.reason;
    if (joltInitResult.status === "rejected") throw joltInitResult.reason;

    const rapierInitMs = rapierInitResult.value;
    const joltRuntime = joltInitResult.value;
    const rapierFirst = runNumber % 2 === 0;
    runNumber += 1;
    const results: Result[] = [];
    const rapierRun = async () => {
      setProgress("Running Rapier simulation…");
      log(`Rapier: building and stepping ${count} bodies.`);
      const result = await runRapier(count);
      result.initMs = rapierInitMs;
      results.push(result);
      log(`Rapier complete: p50 ${result.p50Ms.toFixed(3)} ms, p95 ${result.p95Ms.toFixed(3)} ms, escaped ${result.escaped}.`);
      if (result.escapedDetails.length > 0) {
        log(`Rapier escaped-body details: ${JSON.stringify(result.escapedDetails)}`);
      }
    };
    const joltRun = async () => {
      setProgress("Running Jolt simulation…");
      log(`Jolt: building and stepping ${count} bodies.`);
      const result = await runJolt(count, joltRuntime);
      results.push(result);
      log(`Jolt complete: p50 ${result.p50Ms.toFixed(3)} ms, p95 ${result.p95Ms.toFixed(3)} ms, escaped ${result.escaped}.`);
      if (result.escapedDetails.length > 0) {
        log(`Jolt escaped-body details: ${JSON.stringify(result.escapedDetails)}`);
      }
    };

    // Release native resources even if body creation or a simulation step throws.
    try {
      if (rapierFirst) {
        await rapierRun();
        await joltRun();
      } else {
        await joltRun();
        await rapierRun();
      }
    } finally {
      destroyJolt(joltRuntime);
    }

    renderResults(results);

    setProgress("Testing fast-projectile collision…");
    log("CCD test: firing a fast sphere at a thin wall.");
    const ccdRuntime = await initialiseJolt();
    const ccdResults: CcdResult[] = [];
    try {
      ccdResults.push(runRapierCcd());
      ccdResults.push(runJoltCcd(ccdRuntime));
    } finally {
      destroyJolt(ccdRuntime);
    }
    renderCcdResults(ccdResults);
    for (const result of ccdResults) {
      log(`${result.engine} CCD: ${result.detected ? "wall impact detected" : "projectile tunnelled"}, final X ${result.finalX.toFixed(3)} m.`);
    }

    setProgress("Testing ramp response…");
    log("Ramp test: rolling a sphere down an inclined surface.");
    const rampRuntime = await initialiseJolt();
    const rampResults: RampResult[] = [];
    try {
      rampResults.push(runRapierRamp());
      rampResults.push(runJoltRamp(rampRuntime));
    } finally {
      destroyJolt(rampRuntime);
    }
    renderRampResults(rampResults);
    for (const result of rampResults) {
      log(`${result.engine} ramp: travelled ${result.travel.toFixed(3)} m; ${result.passed ? "pass" : "insufficient movement"}.`);
    }

    setProgress("Testing moving-platform contact…");
    log("Moving-platform test: carrying a sphere across a kinematic surface.");
    const platformRuntime = await initialiseJolt();
    const platformResults: PlatformResult[] = [];
    try {
      platformResults.push(runRapierPlatform());
      platformResults.push(runJoltPlatform(platformRuntime));
    } finally {
      destroyJolt(platformRuntime);
    }
    renderPlatformResults(platformResults);
    for (const result of platformResults) {
      log(`${result.engine} moving platform: travelled ${result.travel.toFixed(3)} m; ${result.passed ? "pass" : "insufficient carry"}.`);
    }

    setProgress("Comparison complete. Run it again to reverse engine order and check whether the result is consistent.");
    log("Finished. Results are measured on this device and browser; repeat the run before drawing conclusions.");
  } catch (error) {
    console.error(error);
    const detail = error instanceof Error ? error.message : String(error);
    setProgress(`Benchmark failed: ${detail}`);
    log(`ERROR: ${detail}`);
    resultsBody.innerHTML = "<tr><td colspan=\"7\">Run failed. See the log above.</td></tr>";
  } finally {
    runButton.disabled = false;
  }
}

runButton.addEventListener("click", () => {
  void runComparison();
});
