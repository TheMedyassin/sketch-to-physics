import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import "./race.css";

function required<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error("Missing Marble Grand Prix element: " + selector);
  return element;
}

const stage = required<HTMLDivElement>("#race-stage");
const recordButton = required<HTMLButtonElement>("#record-race");
const raceAgainButton = required<HTMLButtonElement>("#race-again");
const recordStatus = required<HTMLSpanElement>("#record-status");
const progressFill = required<HTMLSpanElement>("#race-progress-fill");
const phaseLabel = required<HTMLDivElement>("#race-phase");
const countdown = required<HTMLDivElement>("#race-countdown");
const finishPanel = required<HTMLDivElement>("#race-finish");
const winnerLabel = required<HTMLElement>("#race-winner");

const WIDTH = 720;
const HEIGHT = 1280;
const FPS = 30;
const TEST_MODE = new URLSearchParams(window.location.search).get("test") === "1";
const FIXED_STEP = 1 / 120;
const MAX_SUBSTEPS = TEST_MODE ? 72 : 12;
const TEST_TIME_SCALE = 8;
const MARBLE_RADIUS = 0.46;
const SAMPLE_COUNT = TEST_MODE ? 1500 : 2500;
const TRACK_SEGMENTS = TEST_MODE ? 620 : 1000;
const LANE_OFFSET = 1.02;
const START_SAMPLE_INDEX = Math.max(2, Math.floor(SAMPLE_COUNT * 0.012));

const renderer = new THREE.WebGLRenderer({
  antialias: !TEST_MODE,
  alpha: false,
  powerPreference: "high-performance",
  stencil: false,
  preserveDrawingBuffer: TEST_MODE
});
renderer.setPixelRatio(1);
renderer.setSize(WIDTH, HEIGHT, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.enabled = !TEST_MODE;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.domElement.className = "race-canvas";
renderer.domElement.setAttribute("aria-label", "Marble Grand Prix twin-lane physical race");
stage.prepend(renderer.domElement);

const recordingCanvas = document.createElement("canvas");
recordingCanvas.width = WIDTH;
recordingCanvas.height = HEIGHT;
const recordingContext = recordingCanvas.getContext("2d");
if (!recordingContext) throw new Error("Could not create the Reel recording compositor.");

let recorder: MediaRecorder | null = null;
let recordingStream: MediaStream | null = null;
let recordedChunks: BlobPart[] = [];
let raceWinner = -1;
let winnerName = "";
let raceElapsed = 0;
let raceRunning = false;
let raceFinished = false;
let finishTimes: Array<number | null> = [null, null];
let firstFinishAt: number | null = null;
let countdownTimers: number[] = [];
let physicsWorld: any = null;
let marbleBodies: any[] = [];
let marbleColliders: any[] = [];
let trackColliders: any[] = [];
let trackColliderMeta = new Map<number, {
  index: number;
  surface: string;
  laneIndex: number;
  segment: number;
  middleT: number;
  pathX: number;
  pathY: number;
  pathZ: number;
}>();
let trackContactChecks = [0, 0];
let trackContactFrames = [0, 0];
let trackContactBins: number[][] = [Array(24).fill(0), Array(24).fill(0)];
let trackTouching = [false, false];
let raceTrace: Array<{ elapsed: number; marbles: Array<{ x: number; y: number; z: number; vx: number; vy: number; vz: number; progress: number; touchingTrack: boolean }> }> = [];
let marbleMeshes: THREE.Group[] = [];
let marbleLights: THREE.PointLight[] = [];
let laneSamples: THREE.Vector3[][] = [];
let lastSampleIndices = [0, 0];
let physicsAccumulator = 0;
let physicsStepMs = 0;
let physicsStepCount = 0;
let totalPhysicsSteps = 0;
let fpsElapsed = 0;
let fpsFrames = 0;
let previousFrame = performance.now();
let animationDisposed = false;
let lastCameraSide = new THREE.Vector3(1, 0, 0);
let lastCameraForward = new THREE.Vector3(0, 0, -1);

const scene = new THREE.Scene();
scene.background = new THREE.Color("#080d16");
scene.fog = new THREE.FogExp2("#080d16", 0.0012);
scene.environmentIntensity = 0.78;

const camera = new THREE.PerspectiveCamera(40, WIDTH / HEIGHT, 0.1, 320);
camera.up.set(0, 1, 0);
camera.position.set(18, 20, 28);
camera.lookAt(0, 10, -10);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
pmrem.dispose();

scene.add(new THREE.HemisphereLight("#d7efff", "#17202b", 1.15));
const keyLight = new THREE.DirectionalLight("#fff2dc", 3.0);
keyLight.position.set(-22, 44, 26);
keyLight.castShadow = !TEST_MODE;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 150;
keyLight.shadow.camera.left = -34;
keyLight.shadow.camera.right = 34;
keyLight.shadow.camera.top = 48;
keyLight.shadow.camera.bottom = -48;
keyLight.shadow.bias = -0.00012;
keyLight.shadow.normalBias = 0.025;
scene.add(keyLight);

const coolFill = new THREE.DirectionalLight("#67bfff", 1.5);
coolFill.position.set(24, 20, -58);
scene.add(coolFill);
const warmRim = new THREE.DirectionalLight("#ffb36c", 1.25);
warmRim.position.set(-18, 6, -78);
scene.add(warmRim);

const stageGlow = new THREE.PointLight("#278cff", 28, 46, 2);
stageGlow.position.set(14, 12, -36);
scene.add(stageGlow);

const trackMaterial = new THREE.MeshPhysicalMaterial({
  color: "#293541",
  metalness: 0.72,
  roughness: 0.31,
  clearcoat: 0.62,
  clearcoatRoughness: 0.2,
  side: THREE.DoubleSide
});
const railMaterial = new THREE.MeshPhysicalMaterial({
  color: "#aebfcb",
  metalness: 0.9,
  roughness: 0.22,
  clearcoat: 0.75
});
const edgeSteel = new THREE.MeshPhysicalMaterial({
  color: "#e1edf5",
  metalness: 0.94,
  roughness: 0.18,
  clearcoat: 0.85
});
const darkSteel = new THREE.MeshStandardMaterial({
  color: "#111b27",
  metalness: 0.82,
  roughness: 0.38
});
const floorMaterial = new THREE.MeshStandardMaterial({
  color: "#0b111a",
  metalness: 0.2,
  roughness: 0.9
});
const cyanAccent = new THREE.MeshStandardMaterial({
  color: "#25e8ff",
  metalness: 0.45,
  roughness: 0.2,
  emissive: "#12a8cb",
  emissiveIntensity: 1.05
});
const coralAccent = new THREE.MeshStandardMaterial({
  color: "#ff6b83",
  metalness: 0.42,
  roughness: 0.2,
  emissive: "#b6204b",
  emissiveIntensity: 0.95
});

function vector(x: number, y: number, z: number): THREE.Vector3 {
  return new THREE.Vector3(x, y, z);
}

function appendParametric(
  target: THREE.Vector3[],
  steps: number,
  pointAt: (t: number) => THREE.Vector3
): void {
  for (let i = target.length === 0 ? 0 : 1; i <= steps; i += 1) {
    const point = pointAt(i / steps);
    if (target.length === 0 || point.distanceToSquared(target[target.length - 1]!) > 1e-8) {
      target.push(point);
    }
  }
}

function appendLine(target: THREE.Vector3[], from: THREE.Vector3, to: THREE.Vector3, steps: number): void {
  appendParametric(target, steps, (t) => from.clone().lerp(to, t));
}

function appendBezier(
  target: THREE.Vector3[],
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  p2: THREE.Vector3,
  p3: THREE.Vector3,
  steps: number
): void {
  appendParametric(target, steps, (t) => {
    const u = 1 - t;
    return p0.clone().multiplyScalar(u * u * u)
      .addScaledVector(p1, 3 * u * u * t)
      .addScaledVector(p2, 3 * u * t * t)
      .addScaledVector(p3, t * t * t);
  });
}

function appendSpline(target: THREE.Vector3[], coordinates: number[][], steps: number): void {
  const controls = coordinates.map(([x, y, z]) => vector(x!, y!, z!));
  const curve = new THREE.CatmullRomCurve3(controls, false, "centripetal", 0.34);
  appendParametric(target, steps, (t) => curve.getPointAt(t));
}

/*
 * Original authored course: a tangent-matched launch, a teardrop loop with a
 * smaller crown radius, a descending double helix, two fast switchbacks and
 * a final spiral chute. There are no covered tunnels or foreground gantries.
 */
function buildCoursePoints(): THREE.Vector3[] {
  const points: THREE.Vector3[] = [];

  // Fast open launch, with a continuous downhill grade.
  appendLine(points, vector(0, 26, 18), vector(0, 16, 4), 100);
  appendBezier(
    points,
    vector(0, 16, 4),
    vector(0, 13, 0),
    vector(0, 9.8, -3),
    vector(0, 9, -8),
    110
  );

  // Sweep into a distant loop bay. At the Z coordinates where the loop's
  // return arc passes the approach, the connector is still many units away
  // in X; it only reaches the loop's entrance at the bottom tangent.
  appendBezier(
    points,
    vector(0, 9, -8),
    vector(1, 8.6, -18),
    vector(15, 6.5, -31),
    vector(16, 6.5, -38),
    280
  );

  // Sculpted teardrop loop with a four-unit lateral drift. The exit half
  // moves into its own lane, so it cannot collide with the incoming approach.
  const loopBaseX = 16;
  const loopBaseY = 6.5;
  const loopBaseZ = -38;
  const loopHeight = 10.2;
  const loopBottomRadius = 6.2;
  const loopTopRadius = 3.7;
  appendParametric(points, 520, (t) => {
    const angle = Math.PI * 2 * t;
    const crownBlend = 0.5 - 0.5 * Math.cos(angle);
    const radius = THREE.MathUtils.lerp(loopBottomRadius, loopTopRadius, crownBlend);
    const lateralDrift = 4 * t * t * (3 - 2 * t);
    return vector(
      loopBaseX + lateralDrift,
      loopBaseY + loopHeight * crownBlend,
      loopBaseZ - radius * Math.sin(angle)
    );
  });

  // Leave on the drifted exit lane and descend into the first helix.
  appendBezier(
    points,
    vector(20, 6.5, -38),
    vector(20, 6.5, -42),
    vector(20, 5.7, -47),
    vector(20, 5, -50),
    160
  );

  const helixCentreX = 24.8;
  const helixCentreZ = -50;
  const helixRadius = 4.8;
  appendParametric(points, 460, (t) => {
    const angle = Math.PI + Math.PI * 4 * t;
    return vector(
      helixCentreX + helixRadius * Math.cos(angle),
      5 - 6.0 * t,
      helixCentreZ + helixRadius * Math.sin(angle)
    );
  });

  // Two long S-switchbacks, shifted downstream and away from the loop bay.
  appendSpline(points, [
    [20, -1, -50],
    [23.5, -1.8, -55],
    [27, -2.6, -60],
    [27.4, -3.3, -65],
    [24.5, -4.0, -70],
    [18.5, -4.8, -75],
    [13.2, -5.5, -80],
    [12.8, -6.2, -85],
    [16.2, -6.9, -90],
    [20, -7.6, -93]
  ], 320);

  appendLine(points, vector(20, -7.6, -93), vector(20, -7.6, -99), 60);

  // Lower descending double helix.
  const lowerCentreX = 24.1;
  const lowerCentreZ = -99;
  const lowerRadius = 4.1;
  appendParametric(points, 360, (t) => {
    const angle = Math.PI + Math.PI * 4 * t;
    return vector(
      lowerCentreX + lowerRadius * Math.cos(angle),
      -7.6 - 5.0 * t,
      lowerCentreZ + lowerRadius * Math.sin(angle)
    );
  });

  appendBezier(
    points,
    vector(20, -12.6, -99),
    vector(20, -13.4, -103),
    vector(22.2, -15.3, -107),
    vector(24.1, -16.1, -111),
    120
  );

  // Tightening spiral finale and a clean tangent outlet.
  const finishCentreX = 24.1;
  const finishCentreZ = -114.2;
  appendParametric(points, 220, (t) => {
    const angle = Math.PI / 2 + Math.PI * 2 * t;
    const radius = THREE.MathUtils.lerp(3.2, 0.72, t);
    return vector(
      finishCentreX + radius * Math.cos(angle),
      -16.1 - 1.1 * t,
      finishCentreZ + radius * Math.sin(angle)
    );
  });

  appendLine(
    points,
    vector(finishCentreX, -17.2, finishCentreZ + 0.72),
    vector(20, -17.3, finishCentreZ + 0.72),
    56
  );
  return points;
}

const coursePoints = buildCoursePoints();
const centreCurve = new THREE.CatmullRomCurve3(coursePoints, false, "centripetal", 0.28);
const centreLength = centreCurve.getLength();

type TransportedFrames = {
  tangents: THREE.Vector3[];
  sides: THREE.Vector3[];
  ups: THREE.Vector3[];
};

function computeTransportedFrames(curve: THREE.CatmullRomCurve3, segments: number): TransportedFrames {
  const tangents: THREE.Vector3[] = [];
  const sides: THREE.Vector3[] = [];
  const ups: THREE.Vector3[] = [];
  const worldUp = vector(0, 1, 0);
  let previousTangent = curve.getTangentAt(0).normalize();
  let side = new THREE.Vector3().crossVectors(previousTangent, worldUp);

  if (side.lengthSq() < 1e-8) {
    side.set(1, 0, 0);
  }
  side.normalize();

  for (let i = 0; i <= segments; i += 1) {
    const tangent = curve.getTangentAt(i / segments).normalize();
    if (i > 0) {
      const transport = new THREE.Quaternion().setFromUnitVectors(previousTangent, tangent);
      side.applyQuaternion(transport);
      side.addScaledVector(tangent, -side.dot(tangent));
      if (side.lengthSq() < 1e-8) {
        side.crossVectors(tangent, worldUp);
        if (side.lengthSq() < 1e-8) side.set(1, 0, 0);
      }
      side.normalize();
    }
    const up = side.clone().cross(tangent).normalize();
    tangents.push(tangent.clone());
    sides.push(side.clone());
    ups.push(up);
    previousTangent.copy(tangent);
  }
  return { tangents, sides, ups };
}

const centreFrames = computeTransportedFrames(centreCurve, SAMPLE_COUNT);
const laneSigns = [-1, 1];

function buildRollingSamples(sign: number): THREE.Vector3[] {
  const samples: THREE.Vector3[] = [];
  for (let i = 0; i <= SAMPLE_COUNT; i += 1) {
    const point = centreCurve.getPointAt(i / SAMPLE_COUNT);
    point
      .addScaledVector(centreFrames.sides[i]!, sign * LANE_OFFSET)
      .addScaledVector(centreFrames.ups[i]!, MARBLE_RADIUS + 0.14 + 0.002);
    samples.push(point);
  }
  return samples;
}

type ChannelBuild = {
  geometry: THREE.BufferGeometry;
};

function buildChannel(sign: number): ChannelBuild {
  const profile: Array<[number, number]> = [
    [-0.94, -0.18], [-0.98, 0.25], [-0.82, 0.75], [-0.70, 0.90],
    [-0.57, 0.15], [0.57, 0.15], [0.70, 0.90], [0.82, 0.75],
    [0.98, 0.25], [0.94, -0.18]
  ];
  const positions: number[] = [];
  const indices: number[] = [];
  const sidesCount = profile.length;

  for (let i = 0; i <= TRACK_SEGMENTS; i += 1) {
    const t = i / TRACK_SEGMENTS;
    const centrePoint = centreCurve.getPointAt(t);
    const frameIndex = Math.round(t * SAMPLE_COUNT);
    const up = centreFrames.ups[frameIndex]!;
    const side = centreFrames.sides[frameIndex]!;
    const lanePoint = centrePoint.clone().addScaledVector(side, sign * LANE_OFFSET);
    for (const [lateral, vertical] of profile) {
      const vertex = lanePoint.clone()
        .addScaledVector(side, lateral)
        .addScaledVector(up, vertical);
      positions.push(vertex.x, vertex.y, vertex.z);
    }
  }

  for (let i = 0; i < TRACK_SEGMENTS; i += 1) {
    for (let j = 0; j < sidesCount; j += 1) {
      const next = (j + 1) % sidesCount;
      const a = i * sidesCount + j;
      const b = (i + 1) * sidesCount + j;
      const c = i * sidesCount + next;
      const d = (i + 1) * sidesCount + next;
      indices.push(a, c, b, c, d, b);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return { geometry };
}

const laneMaterials = [cyanAccent, coralAccent];
laneSamples = laneSigns.map((sign) => buildRollingSamples(sign));
const channelBuilds = laneSigns.map((sign) => buildChannel(sign));
const trackGroup = new THREE.Group();
trackGroup.name = "The Vortex Run · twin open race lanes";
scene.add(trackGroup);

channelBuilds.forEach((build, laneIndex) => {
  const channel = new THREE.Mesh(build.geometry, trackMaterial);
  channel.name = laneIndex === 0 ? "Cyan open race trough" : "Coral open race trough";
  channel.castShadow = true;
  channel.receiveShadow = true;
  trackGroup.add(channel);
});

function makeEdgeCurve(laneSign: number, edgeSign: number): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 360; i += 1) {
    const t = i / 360;
    const frameIndex = Math.round(t * SAMPLE_COUNT);
    const point = centreCurve.getPointAt(t)
      .addScaledVector(centreFrames.sides[frameIndex]!, laneSign * LANE_OFFSET + edgeSign * 0.84)
      .addScaledVector(centreFrames.ups[frameIndex]!, 0.27);
    points.push(point);
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.3);
}

function makeLaneStripe(laneSign: number): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 360; i += 1) {
    const t = i / 360;
    const frameIndex = Math.round(t * SAMPLE_COUNT);
    points.push(
      centreCurve.getPointAt(t)
        .addScaledVector(centreFrames.sides[frameIndex]!, laneSign * LANE_OFFSET)
        .addScaledVector(centreFrames.ups[frameIndex]!, 0.18)
    );
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.3);
}

laneSigns.forEach((laneSign, laneIndex) => {
  const accent = laneMaterials[laneIndex]!;
  for (const edgeSign of [-1, 1]) {
    const rail = new THREE.Mesh(
      new THREE.TubeGeometry(makeEdgeCurve(laneSign, edgeSign), 920, 0.065, 8, false),
      railMaterial
    );
    rail.castShadow = true;
    trackGroup.add(rail);
  }
  const stripe = new THREE.Mesh(
    new THREE.TubeGeometry(makeLaneStripe(laneSign), 920, 0.026, 8, false),
    accent
  );
  trackGroup.add(stripe);
});

function addGate(progress: number, label: string, accent: THREE.Material): void {
  const point = centreCurve.getPointAt(progress);
  const tangent = centreCurve.getTangentAt(progress).normalize();
  const frame = new THREE.Group();
  frame.position.copy(point);
  frame.quaternion.setFromUnitVectors(vector(0, 0, 1), tangent);
  const postGeometry = new THREE.BoxGeometry(0.16, 1.95, 0.18);
  const beamGeometry = new THREE.BoxGeometry(4.45, 0.16, 0.2);
  const left = new THREE.Mesh(postGeometry, darkSteel);
  const right = new THREE.Mesh(postGeometry, darkSteel);
  const beam = new THREE.Mesh(beamGeometry, darkSteel);
  left.position.set(-2.15, 0.78, 0);
  right.position.set(2.15, 0.78, 0);
  beam.position.set(0, 1.72, 0);
  frame.add(left, right, beam);
  const marker = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.07, 0.24), accent);
  marker.position.set(0, 1.84, 0.12);
  frame.add(marker);
  frame.name = label + " gate";
  trackGroup.add(frame);
}

addGate(0.018, "START", cyanAccent);
addGate(0.985, "FINISH", coralAccent);

const ground = new THREE.Mesh(new THREE.PlaneGeometry(240, 220), floorMaterial);
ground.rotation.x = -Math.PI / 2;
ground.position.set(0, -20.2, -50);
ground.receiveShadow = true;
scene.add(ground);

function createMarble(color: "CYAN" | "CORAL"): THREE.Group {
  const group = new THREE.Group();
  const baseColor = color === "CYAN" ? "#35e6ff" : "#ff607e";
  const bodyMaterial = new THREE.MeshPhysicalMaterial({
    color: baseColor,
    metalness: 0.08,
    roughness: 0.035,
    clearcoat: 1,
    clearcoatRoughness: 0.018,
    iridescence: 0.32,
    iridescenceIOR: 1.34,
    envMapIntensity: 1.7,
    emissive: color === "CYAN" ? "#087f9f" : "#871b3a",
    emissiveIntensity: 0.22
  });
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(MARBLE_RADIUS, 48, 36),
    bodyMaterial
  );
  sphere.castShadow = true;
  sphere.receiveShadow = true;
  group.add(sphere);

  const bandMaterial = color === "CYAN" ? cyanAccent : coralAccent;
  const equator = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 0.88, 0.026, 10, 72),
    bandMaterial
  );
  equator.rotation.x = Math.PI / 2.7;
  group.add(equator);

  const meridian = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 0.9, 0.014, 8, 72),
    edgeSteel
  );
  meridian.rotation.set(1.0, 0.7, 0.35);
  group.add(meridian);

  const highlight = new THREE.Mesh(
    new THREE.SphereGeometry(0.072, 16, 12),
    new THREE.MeshBasicMaterial({ color: "#ffffff" })
  );
  highlight.position.set(-0.15, 0.20, 0.28);
  group.add(highlight);

  const light = new THREE.PointLight(color === "CYAN" ? "#22dcff" : "#ff527a", 2.2, 5.5, 2);
  group.add(light);
  marbleLights.push(light);

  scene.add(group);
  return group;
}

marbleMeshes = [createMarble("CYAN"), createMarble("CORAL")];

async function createPhysics(): Promise<void> {
  await RAPIER.init();
  physicsWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physicsWorld.timestep = FIXED_STEP;
  physicsWorld.numSolverIterations = 10;
  physicsWorld.numInternalPgsIterations = 2;

  const fixedTrackBody = physicsWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  trackColliders = [];
  trackColliderMeta = new Map();

  /*
   * Every collider is derived from the exact centre-curve frame. Short
   * overlapping segments keep the physical trough aligned through the loop
   * and both helices; unlike the previous build, there is no guessed launch
   * transition index and no glass roof collider hiding the racers.
   */
  const collisionIntervals = Math.max(1, Math.ceil(centreLength / 0.42));
  const floorHalfWidth = 0.57;
  const floorHalfThickness = 0.13;
  const railHalfWidth = 0.13;
  const railHalfHeight = 0.43;
  const segmentOverlap = 0.14;

  laneSigns.forEach((laneSign, laneIndex) => {
    for (let segment = 0; segment < collisionIntervals; segment += 1) {
      const startT = segment / collisionIntervals;
      const endT = (segment + 1) / collisionIntervals;
      const middleT = (startT + endT) * 0.5;
      const frameIndex = Math.round(middleT * SAMPLE_COUNT);
      const side = centreFrames.sides[frameIndex]!;
      const up = centreFrames.ups[frameIndex]!;
      const tangent = centreFrames.tangents[frameIndex]!;
      const laneStart = centreCurve.getPointAt(startT)
        .addScaledVector(centreFrames.sides[Math.round(startT * SAMPLE_COUNT)]!, laneSign * LANE_OFFSET);
      const laneEnd = centreCurve.getPointAt(endT)
        .addScaledVector(centreFrames.sides[Math.round(endT * SAMPLE_COUNT)]!, laneSign * LANE_OFFSET);
      const chordLength = laneStart.distanceTo(laneEnd);
      const halfLength = chordLength * 0.5 + segmentOverlap;
      const pathCentre = centreCurve.getPointAt(middleT)
        .addScaledVector(side, laneSign * LANE_OFFSET);

      const basis = new THREE.Matrix4().makeBasis(side, up, tangent.clone().negate());
      const rotation = new THREE.Quaternion().setFromRotationMatrix(basis);
      const rapierRotation = { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w };

      const floor = RAPIER.ColliderDesc.cuboid(floorHalfWidth, floorHalfThickness, halfLength)
        .setTranslation(
          pathCentre.x + up.x * 0.02,
          pathCentre.y + up.y * 0.02,
          pathCentre.z + up.z * 0.02
        )
        .setRotation(rapierRotation)
        .setFriction(0.16)
        .setRestitution(0.004);
      const floorCollider = physicsWorld.createCollider(floor, fixedTrackBody);
      const floorIndex = trackColliders.push(floorCollider) - 1;
      trackColliderMeta.set(floorCollider.handle, {
        index: floorIndex, surface: "channel-floor", laneIndex, segment, middleT,
        pathX: pathCentre.x, pathY: pathCentre.y, pathZ: pathCentre.z
      });

      for (const railSign of [-1, 1]) {
        const railCentre = pathCentre.clone()
          .addScaledVector(side, railSign * 0.70)
          .addScaledVector(up, 0.55);
        const rail = RAPIER.ColliderDesc.cuboid(railHalfWidth, railHalfHeight, halfLength)
          .setTranslation(railCentre.x, railCentre.y, railCentre.z)
          .setRotation(rapierRotation)
          .setFriction(0.16)
          .setRestitution(0.006);
        const railCollider = physicsWorld.createCollider(rail, fixedTrackBody);
        const railIndex = trackColliders.push(railCollider) - 1;
        trackColliderMeta.set(railCollider.handle, {
          index: railIndex, surface: "channel-rail", laneIndex, segment, middleT,
          pathX: pathCentre.x, pathY: pathCentre.y, pathZ: pathCentre.z
        });
      }
    }
  });

  marbleBodies = [];
  marbleColliders = [];
  laneSamples.forEach((samples, index) => {
    const startPoint = samples[START_SAMPLE_INDEX]!.clone();
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(startPoint.x, startPoint.y, startPoint.z)
      .setCanSleep(false)
      .setCcdEnabled(true)
      .setLinearDamping(0.018)
      .setAngularDamping(0.012);
    const body = physicsWorld.createRigidBody(bodyDesc);
    const collider = physicsWorld.createCollider(
      RAPIER.ColliderDesc.ball(MARBLE_RADIUS)
        .setFriction(0.15)
        .setRestitution(0.018),
      body
    );
    marbleBodies.push(body);
    marbleColliders.push(collider);
    marbleMeshes[index]!.position.copy(startPoint);
    marbleMeshes[index]!.visible = true;
  });
}

function resetRace(): void {
  if (!physicsWorld || marbleBodies.length !== 2) return;

  raceRunning = false;
  raceFinished = false;
  raceWinner = -1;
  winnerName = "";
  raceElapsed = 0;
  finishTimes = [null, null];
  firstFinishAt = null;
  physicsAccumulator = 0;
  totalPhysicsSteps = 0;
  lastSampleIndices = [START_SAMPLE_INDEX, START_SAMPLE_INDEX];
  trackContactChecks = [0, 0];
  trackContactFrames = [0, 0];
  trackContactBins = [Array(24).fill(0), Array(24).fill(0)];
  trackTouching = [false, false];
  raceTrace = [];
  finishPanel.hidden = true;
  countdown.classList.remove("is-visible");
  if (countdownTimers.length) {
    countdownTimers.forEach((timer) => window.clearTimeout(timer));
    countdownTimers = [];
  }

  laneSamples.forEach((samples, index) => {
    const body = marbleBodies[index]!;
    const point = samples[START_SAMPLE_INDEX]!.clone();
    body.setTranslation({ x: point.x, y: point.y, z: point.z }, true);
    body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    marbleMeshes[index]!.position.copy(point);
    marbleMeshes[index]!.quaternion.identity();
    marbleMeshes[index]!.visible = true;
    marbleMeshes[index]!.scale.setScalar(1);
  });

  stage.dataset.raceState = "countdown";
  progressFill.style.width = "0%";
  phaseLabel.textContent = "GRID · READY";
  recordStatus.textContent = "Ready to capture · vertical 9:16 Reel";
  stage.dataset.cameraReady = "false";

  const releaseDelay = TEST_MODE ? 1800 : 3200;
  countdown.textContent = TEST_MODE ? "GO" : "3";
  countdown.classList.add("is-visible");
  if (!TEST_MODE) {
    countdownTimers.push(window.setTimeout(() => {
      countdown.textContent = "2";
      countdown.classList.remove("is-visible");
      void countdown.offsetWidth;
      countdown.classList.add("is-visible");
    }, 1060));
    countdownTimers.push(window.setTimeout(() => {
      countdown.textContent = "1";
      countdown.classList.remove("is-visible");
      void countdown.offsetWidth;
      countdown.classList.add("is-visible");
    }, 2120));
  }
  countdownTimers.push(window.setTimeout(() => countdown.classList.remove("is-visible"), releaseDelay - 200));
  countdownTimers.push(window.setTimeout(() => {
    raceRunning = true;
    raceElapsed = 0;
    physicsAccumulator = 0;
    stage.dataset.raceState = "racing";
    phaseLabel.textContent = "THE DROP";
    recordStatus.textContent = "Live physical race · recording at 9:16";
  }, releaseDelay));
}

function closestSample(position: THREE.Vector3, samples: THREE.Vector3[], previousIndex: number): number {
  let bestIndex = previousIndex;
  let bestDistance = Number.POSITIVE_INFINITY;
  const start = Math.max(0, previousIndex - 110);
  const end = Math.min(samples.length - 1, previousIndex + 210);
  for (let i = start; i <= end; i += 1) {
    const distance = position.distanceToSquared(samples[i]!);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
}

function getTrackContactDetails(index: number): Array<{
  colliderIndex: number; surface: string; contacts: number;
  laneIndex: number; segment: number; middleT: number;
  pathX: number; pathY: number; pathZ: number;
}> {
  if (!physicsWorld || !marbleColliders[index]) return [];
  const contacts: Array<{
    colliderIndex: number; surface: string; contacts: number;
    laneIndex: number; segment: number; middleT: number;
    pathX: number; pathY: number; pathZ: number;
  }> = [];
  physicsWorld.contactPairsWith(marbleColliders[index], (otherCollider: any) => {
    const metadata = trackColliderMeta.get(otherCollider.handle);
    if (!metadata) return;
    physicsWorld.contactPair(marbleColliders[index], otherCollider, (manifold: any) => {
      const count = manifold.numContacts();
      if (count <= 0) return;
      const existing = contacts.find((contact) => contact.colliderIndex === metadata.index);
      if (existing) existing.contacts += count;
      else contacts.push({
        colliderIndex: metadata.index,
        surface: metadata.surface,
        contacts: count,
        laneIndex: metadata.laneIndex,
        segment: metadata.segment,
        middleT: metadata.middleT,
        pathX: Number(metadata.pathX.toFixed(3)),
        pathY: Number(metadata.pathY.toFixed(3)),
        pathZ: Number(metadata.pathZ.toFixed(3))
      });
    });
  });
  return contacts;
}

function hasTrackContact(index: number): boolean {
  return getTrackContactDetails(index).length > 0;
}

function updateProgress(): number[] {
  const progress: number[] = [];
  for (let i = 0; i < marbleBodies.length; i += 1) {
    const translation = marbleBodies[i]!.translation();
    const position = vector(translation.x, translation.y, translation.z);
    const index = closestSample(position, laneSamples[i]!, lastSampleIndices[i]!);
    lastSampleIndices[i] = Math.max(lastSampleIndices[i]!, index);
    progress.push(index / (laneSamples[i]!.length - 1));
    marbleMeshes[i]!.position.copy(position);
    const rotation = marbleBodies[i]!.rotation();
    marbleMeshes[i]!.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);

    if (finishTimes[i] === null && progress[i]! >= 0.995) {
      finishTimes[i] = raceElapsed;
      if (firstFinishAt === null) {
        firstFinishAt = raceElapsed;
        raceWinner = i;
        winnerName = i === 0 ? "CYAN" : "CORAL";
        stage.dataset.winner = winnerName;
      }
    }
  }
  return progress;
}

function cameraSideAt(sampleIndex: number): THREE.Vector3 {
  const candidate = centreFrames.sides[sampleIndex]!.clone();
  candidate.y = 0;
  if (candidate.lengthSq() < 0.08) candidate.copy(lastCameraSide);
  candidate.normalize();
  if (candidate.dot(lastCameraSide) < 0) candidate.negate();
  lastCameraSide.copy(candidate);
  return candidate;
}

function cameraForwardAt(sampleIndex: number): THREE.Vector3 {
  const candidate = centreFrames.tangents[sampleIndex]!.clone();
  candidate.y = 0;
  if (candidate.lengthSq() < 0.08) candidate.copy(lastCameraForward);
  candidate.normalize();
  if (candidate.dot(lastCameraForward) < -0.35) candidate.negate();
  lastCameraForward.copy(candidate);
  return candidate;
}

function updateCamera(delta: number, progress: number[]): void {
  const a = marbleMeshes[0]!.position;
  const b = marbleMeshes[1]!.position;
  const midpoint = a.clone().add(b).multiplyScalar(0.5);
  const averageIndex = Math.round((lastSampleIndices[0]! + lastSampleIndices[1]!) * 0.5);
  const tangent = centreFrames.tangents[averageIndex]!;
  const side = cameraSideAt(averageIndex);
  const forward = cameraForwardAt(averageIndex);

  let desiredCamera: THREE.Vector3;
  let lookTarget: THREE.Vector3;
  if (!raceRunning && !raceFinished) {
    const startIndex = START_SAMPLE_INDEX;
    const startPoint = centreCurve.getPointAt(startIndex / SAMPLE_COUNT);
    const startSide = cameraSideAt(startIndex);
    const startForward = cameraForwardAt(startIndex);
    // High three-quarter angle looks down into the open trough instead of
    // shooting across the near wall, which used to hide most of each marble.
    // A near-overhead follow composition looks down through the open lanes;
    // it avoids putting the loop shell between the lens and the marbles.
    desiredCamera = startPoint.clone()
      .addScaledVector(startSide, 3)
      .add(vector(0, 28, 0))
      .addScaledVector(startForward, -2);
    lookTarget = startPoint.clone().addScaledVector(startForward, 1.5).add(vector(0, 0.35, 0));
    camera.position.copy(desiredCamera);
  } else if (raceFinished) {
    desiredCamera = midpoint.clone()
      .addScaledVector(side, 13)
      .add(vector(0, 17, 0))
      .addScaledVector(forward, -7);
    lookTarget = midpoint.clone().addScaledVector(tangent, 1.5);
    camera.position.lerp(desiredCamera, 1 - Math.exp(-Math.max(delta, 0.001) * 2.4));
  } else {
    // Stay above the inner retaining rail so the lenses of both marbles
    // remain visible through inversions and banked corners.
    desiredCamera = midpoint.clone()
      .addScaledVector(side, 3)
      .add(vector(0, 28, 0))
      .addScaledVector(forward, -2);
    lookTarget = midpoint.clone().addScaledVector(forward, 0.8).add(vector(0, 0.25, 0));
    camera.position.lerp(desiredCamera, 1 - Math.exp(-Math.max(delta, 0.001) * 3.8));
  }

  camera.up.set(0, 1, 0);
  camera.lookAt(lookTarget);
  stage.dataset.cameraReady = "true";
  void progress;
}

function getCameraVisibility(): Array<{ x: number; y: number; depth: number; visible: boolean }> {
  camera.updateMatrixWorld(true);
  trackGroup.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster();
  return marbleMeshes.map((mesh) => {
    const screen = mesh.position.clone().project(camera);
    const direction = mesh.position.clone().sub(camera.position);
    const marbleDistance = direction.length();
    raycaster.set(camera.position, direction.normalize());
    // The race lanes are open. A rail, support or another track section
    // intersecting the sightline before the marble means the camera is blocked.
    const blocked = raycaster.intersectObject(trackGroup, true)
      .some((hit) => hit.distance < marbleDistance - MARBLE_RADIUS * 0.7);
    return {
      x: Number(((screen.x + 1) * 0.5).toFixed(4)),
      y: Number(((1 - screen.y) * 0.5).toFixed(4)),
      depth: Number(screen.z.toFixed(4)),
      visible: !blocked
    };
  });
}

function updateRace(now: number, delta: number): void {
  if (raceRunning && !raceFinished && physicsWorld) {
    const scaledDelta = Math.min(TEST_MODE ? 0.6 : 0.12, delta * (TEST_MODE ? TEST_TIME_SCALE : 1));
    physicsAccumulator += scaledDelta;
    let substeps = 0;
    while (physicsAccumulator >= FIXED_STEP && substeps < MAX_SUBSTEPS) {
      const started = performance.now();
      physicsWorld.step();
      physicsStepMs += performance.now() - started;
      physicsStepCount += 1;
      totalPhysicsSteps += 1;
      raceElapsed += FIXED_STEP;
      physicsAccumulator -= FIXED_STEP;
      substeps += 1;
    }
  }

  const progress = updateProgress();
  if (raceRunning && TEST_MODE) {
    for (let i = 0; i < marbleBodies.length; i += 1) {
      trackContactChecks[i] += 1;
      const bin = Math.min(23, Math.max(0, Math.floor(progress[i]! * 24)));
      trackTouching[i] = hasTrackContact(i);
      if (trackTouching[i]) {
        trackContactFrames[i] += 1;
        trackContactBins[i]![bin] += 1;
      }
    }
    raceTrace.push({
      elapsed: Number(raceElapsed.toFixed(3)),
      marbles: marbleBodies.map((body, index) => {
        const position = body.translation();
        const velocity = body.linvel();
        return {
          x: Number(position.x.toFixed(3)),
          y: Number(position.y.toFixed(3)),
          z: Number(position.z.toFixed(3)),
          vx: Number(velocity.x.toFixed(3)),
          vy: Number(velocity.y.toFixed(3)),
          vz: Number(velocity.z.toFixed(3)),
          progress: Number(progress[index]!.toFixed(4)),
          touchingTrack: trackTouching[index]!
        };
      })
    });
    if (raceTrace.length > 90) raceTrace.shift();
  }

  const averageProgress = (progress[0]! + progress[1]!) * 0.5;
  progressFill.style.width = (averageProgress * 100).toFixed(1) + "%";
  if (averageProgress < 0.18) phaseLabel.textContent = "THE DROP";
  else if (averageProgress < 0.39) phaseLabel.textContent = "THE LOOP";
  else if (averageProgress < 0.65) phaseLabel.textContent = "DOUBLE HELIX";
  else if (averageProgress < 0.84) phaseLabel.textContent = "SPEED SWITCHBACKS";
  else phaseLabel.textContent = "FINAL SPIRAL";

  if (firstFinishAt !== null && !raceFinished
    && ((finishTimes[0] !== null && finishTimes[1] !== null) || raceElapsed - firstFinishAt > 4.5)) {
    raceFinished = true;
    raceRunning = false;
    stage.dataset.raceState = "finished";
    finishPanel.hidden = false;
    winnerLabel.textContent = winnerName || "FINISH";
    winnerLabel.style.color = raceWinner === 0 ? "#35e6ff" : "#ff607e";
    phaseLabel.textContent = "PHOTO FINISH";
    recordStatus.textContent = winnerName + " crossed first · replay or save your Reel";
  }

  updateCamera(delta, progress);

  

  if (TEST_MODE) {
    stage.dataset.marble0Y = marbleMeshes[0]!.position.y.toFixed(3);
    stage.dataset.marble1Y = marbleMeshes[1]!.position.y.toFixed(3);
    stage.dataset.physicsSteps = String(totalPhysicsSteps);
    stage.dataset.raceProgress = (averageProgress * 100).toFixed(1);
  }
  void now;
}

function drawRecordingComposite(): void {
  const context = recordingContext!;
  context.drawImage(renderer.domElement, 0, 0, WIDTH, HEIGHT);
  context.save();
  context.shadowColor = "rgba(0,0,0,0.86)";
  context.shadowBlur = 14;
  context.fillStyle = "#f5fbff";
  context.font = "800 28px Manrope, sans-serif";
  context.fillText("MGP", 34, 53);
  context.fillStyle = "#44e6ff";
  context.font = "800 18px Manrope, sans-serif";
  context.fillText("01", 93, 53);
  context.fillStyle = "rgba(255,255,255,0.22)";
  context.fillRect(145, 39, 385, 5);
  const progress = Math.max(0, Math.min(1, Number.parseFloat(progressFill.style.width) / 100 || 0));
  const gradient = context.createLinearGradient(145, 0, 530, 0);
  gradient.addColorStop(0, "#30e8ff");
  gradient.addColorStop(1, "#ff637f");
  context.fillStyle = gradient;
  context.fillRect(145, 39, 385 * progress, 5);
  context.fillStyle = "#eff7ff";
  context.font = "800 15px 'DM Sans', sans-serif";
  context.textAlign = "right";
  context.fillText(phaseLabel.textContent ?? "", 686, 53);

  if (countdown.classList.contains("is-visible")) {
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = "800 168px Manrope, sans-serif";
    context.shadowColor = "#40deff";
    context.shadowBlur = 42;
    context.fillStyle = "#ffffff";
    context.fillText(countdown.textContent ?? "", WIDTH / 2, HEIGHT / 2);
  }

  if (!finishPanel.hidden) {
    context.shadowBlur = 28;
    context.fillStyle = "rgba(7,14,25,0.92)";
    context.fillRect(72, 535, 576, 190);
    context.strokeStyle = "rgba(255,255,255,0.55)";
    context.lineWidth = 2;
    context.strokeRect(72, 535, 576, 190);
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
    context.shadowBlur = 0;
    context.fillStyle = "#aabacb";
    context.font = "800 17px 'DM Sans', sans-serif";
    context.fillText("THE WINNER", 360, 582);
    context.fillStyle = raceWinner === 0 ? "#35e6ff" : "#ff607e";
    context.font = "800 60px Manrope, sans-serif";
    context.fillText(winnerName, 360, 654);
    context.fillStyle = "#dce7f1";
    context.font = "800 13px 'DM Sans', sans-serif";
    context.fillText("FIRST THROUGH THE FINAL SPIRAL", 360, 690);
  }

  context.shadowBlur = 12;
  context.textAlign = "center";
  context.textBaseline = "alphabetic";
  context.fillStyle = "rgba(231,240,248,0.82)";
  context.font = "800 13px 'DM Sans', sans-serif";
  context.fillText("DRAWN TO MOTION  ·  MARBLE GRAND PRIX", WIDTH / 2, 1250);
  context.restore();
}

function updatePerformance(now: number, delta: number): void {
  fpsElapsed += delta;
  fpsFrames += 1;
  if (fpsElapsed >= 1) {
    stage.dataset.avgFps = (fpsFrames / fpsElapsed).toFixed(1);
    stage.dataset.drawCalls = String(renderer.info.render.calls);
    stage.dataset.triangles = String(renderer.info.render.triangles);
    stage.dataset.avgPhysicsMs = physicsStepCount > 0
      ? (physicsStepMs / physicsStepCount).toFixed(3)
      : "0";
    fpsElapsed = 0;
    fpsFrames = 0;
    physicsStepMs = 0;
    physicsStepCount = 0;
  }
  void now;
}

async function boot(): Promise<void> {
  stage.dataset.trackQuality = "vortex-twin-lane-v1";
  stage.dataset.physicsEngine = "rapier3d";
  stage.dataset.raceMode = "rigid-body";
  stage.dataset.courseLength = centreLength.toFixed(1);
  stage.dataset.raceState = "loading";
  await createPhysics();

  if (TEST_MODE) {
    const testWindow = window as Window & { __MARBLE_RACE_TEST__?: unknown };
    testWindow.__MARBLE_RACE_TEST__ = {
      getStats: () => ({
        engine: "rapier3d",
        mode: "rigid-body",
        courseLength: centreLength,
        steps: totalPhysicsSteps,
        fps: Number(stage.dataset.avgFps ?? 0),
        drawCalls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        state: stage.dataset.raceState,
        winner: winnerName || null,
        trackContactChecks: [...trackContactChecks],
        trackContactFrames: [...trackContactFrames],
        trackContactRatios: trackContactChecks.map((checks, index) =>
          checks > 0 ? trackContactFrames[index]! / checks : 0
        ),
        trackContactCoverage: trackContactBins.map((bins) => bins.filter((count) => count > 0).length),
        trackContactBins: trackContactBins.map((bins) => [...bins]),
        cameraVisibility: getCameraVisibility()
      }),
      getTrace: () => raceTrace.slice(-60),
      getMarbles: () => marbleBodies.map((body, index) => {
        const position = body.translation();
        const pathSample = lastSampleIndices[index]!;
        const surfaceCentre = laneSamples[index]![pathSample]!;
        const distanceFromTrackCentre = Math.hypot(
          position.x - surfaceCentre.x,
          position.y - surfaceCentre.y,
          position.z - surfaceCentre.z
        );
        const velocity = body.linvel();
        return {
          x: position.x, y: position.y, z: position.z,
          vx: velocity.x, vy: velocity.y, vz: velocity.z,
          radius: MARBLE_RADIUS,
          pathSample,
          progress: pathSample / (laneSamples[index]!.length - 1),
          distanceFromExpectedRollingCentre: distanceFromTrackCentre,
          touchingTrack: hasTrackContact(index),
          touchingTrackSurfaces: getTrackContactDetails(index)
        };
      })
    };
  }

  resetRace();
  updateCamera(1 / 60, [0, 0]);
  renderer.setAnimationLoop(animate);
}

function animate(now: number): void {
  if (animationDisposed) return;
  const delta = Math.min(0.08, Math.max(0, (now - previousFrame) / 1000));
  previousFrame = now;
  updateRace(now, delta);
  renderer.render(scene, camera);
  updatePerformance(now, delta);
  if (recorder?.state === "recording") drawRecordingComposite();
}

function stopRecording(): void {
  if (recorder && recorder.state !== "inactive") recorder.stop();
}

recordButton.addEventListener("click", () => {
  if (recorder && recorder.state === "recording") {
    stopRecording();
    return;
  }
  if (!(typeof MediaRecorder !== "undefined") || typeof recordingCanvas.captureStream !== "function") {
    recordStatus.textContent = "This browser does not support canvas recording.";
    return;
  }
  try {
    recordingStream = recordingCanvas.captureStream(TEST_MODE ? 2 : FPS);
    const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
      .find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) {
      recordingStream.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      recordStatus.textContent = "No supported WebM encoder was found in this browser.";
      return;
    }
    recordedChunks = [];
    recorder = new MediaRecorder(recordingStream, {
      mimeType,
      videoBitsPerSecond: TEST_MODE ? 1_500_000 : 8_000_000
    });
    recorder.addEventListener("dataavailable", (event: BlobEvent) => {
      if (event.data.size > 0) recordedChunks.push(event.data);
    });
    recorder.addEventListener("stop", () => {
      const blob = new Blob(recordedChunks, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "drawn-to-motion-marble-grand-prix-" +
        new Date().toISOString().replace(/[:.]/g, "-") + ".webm";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      recordingStream?.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      recordButton.classList.remove("is-recording");
      recordButton.querySelector("span")!.textContent = "Record Reel";
      recordStatus.textContent = "Your silent 9:16 Reel video has been saved.";
    });
    recorder.start(1000);
    recordButton.classList.add("is-recording");
    recordButton.querySelector("span")!.textContent = "Stop & Save";
    recordStatus.textContent = "Recording the 720 × 1280 physics race · 30 FPS";
  } catch (error) {
    console.error("Unable to start canvas recording:", error);
    recordStatus.textContent = "Recording could not start. Try a current desktop browser.";
    recordingStream?.getTracks().forEach((track) => track.stop());
    recordingStream = null;
  }
});

raceAgainButton.addEventListener("click", () => resetRace());

window.addEventListener("beforeunload", () => {
  stopRecording();
  animationDisposed = true;
  renderer.setAnimationLoop(null);
  physicsWorld?.free();
  renderer.dispose();
});

boot().catch((error: unknown) => {
  console.error("Marble Grand Prix failed to initialise:", error);
  stage.dataset.raceState = "error";
  recordStatus.textContent = "The race could not initialise. Reload this page to retry.";
});
