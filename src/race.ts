import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import "./race.css";

type RaceDiagnostics = {
  getStats: () => Record<string, unknown>;
  getMarbles: () => Array<Record<string, unknown>>;
  getTrace: () => Array<Record<string, unknown>>;
};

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
const MARBLE_RADIUS = 0.44;
const SAMPLE_COUNT = TEST_MODE ? 1200 : 1800;
const COLLISION_SEGMENTS = 640;
const LANE_OFFSET = 1.25;
const TRACK_PROGRESS_BINS = 24;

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
renderer.shadowMap.enabled = false;
renderer.domElement.className = "race-canvas";
renderer.domElement.setAttribute("aria-label", "Two marbles racing through an open banked corkscrew course");
stage.prepend(renderer.domElement);

const recordingCanvas = document.createElement("canvas");
recordingCanvas.width = WIDTH;
recordingCanvas.height = HEIGHT;
const recordingContext = recordingCanvas.getContext("2d");
if (!recordingContext) throw new Error("Could not create the Reel recording compositor.");

let recorder: MediaRecorder | null = null;
let recordingStream: MediaStream | null = null;
let recordedChunks: BlobPart[] = [];
let physicsWorld: any = null;
let marbleBodies: any[] = [];
let marbleColliders: any[] = [];
let trackColliderMeta = new Map<number, { index: number; surface: string }>();
let marbleMeshes: THREE.Group[] = [];
let laneSamples: THREE.Vector3[][] = [];
let lastSampleIndices = [0, 0];
let raceRunning = false;
let raceFinished = false;
let raceWinner = -1;
let winnerName = "";
let raceElapsed = 0;
let finishTimes: Array<number | null> = [null, null];
let firstFinishAt: number | null = null;
let countdownTimers: number[] = [];
let physicsAccumulator = 0;
let totalPhysicsSteps = 0;
let physicsStepMs = 0;
let physicsStepCount = 0;
let fpsElapsed = 0;
let fpsFrames = 0;
let previousFrame = performance.now();
let animationDisposed = false;
let frameCounter = 0;
let trackContactChecks = [0, 0];
let trackContactFrames = [0, 0];
let trackContactBins: number[][] = [
  Array(TRACK_PROGRESS_BINS).fill(0),
  Array(TRACK_PROGRESS_BINS).fill(0)
];
let cameraVisibilityChecks = 0;
let cameraVisibilityFrames = 0;
let raceTrace: Array<Record<string, unknown>> = [];

const scene = new THREE.Scene();
scene.background = new THREE.Color("#07111c");
scene.fog = new THREE.FogExp2("#07111c", 0.00165);
scene.environmentIntensity = 0.72;

const camera = new THREE.PerspectiveCamera(44, WIDTH / HEIGHT, 0.1, 600);
camera.position.set(10, 37, 45);
camera.lookAt(0, 28, 20);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
pmrem.dispose();

scene.add(new THREE.HemisphereLight("#d9f2ff", "#182432", 1.35));
const keyLight = new THREE.DirectionalLight("#fff4df", 2.25);
keyLight.position.set(-26, 54, 34);
scene.add(keyLight);
const coolFill = new THREE.DirectionalLight("#82caff", 1.1);
coolFill.position.set(34, 26, -90);
scene.add(coolFill);
const rimLight = new THREE.DirectionalLight("#ff7cb4", 1.25);
rimLight.position.set(-12, 24, -150);
scene.add(rimLight);

const laneSurfaceMaterials = [
  new THREE.MeshPhysicalMaterial({
    color: "#244b5b",
    metalness: 0.62,
    roughness: 0.36,
    clearcoat: 0.42,
    clearcoatRoughness: 0.28,
    side: THREE.DoubleSide
  }),
  new THREE.MeshPhysicalMaterial({
    color: "#573248",
    metalness: 0.62,
    roughness: 0.36,
    clearcoat: 0.42,
    clearcoatRoughness: 0.28,
    side: THREE.DoubleSide
  })
];
const guardGlassMaterial = new THREE.MeshStandardMaterial({
  color: "#b9ecf7",
  metalness: 0.06,
  roughness: 0.14,
  transparent: true,
  opacity: 0.14,
  depthWrite: false,
  side: THREE.DoubleSide
});
const darkSteel = new THREE.MeshStandardMaterial({
  color: "#172432",
  metalness: 0.84,
  roughness: 0.34
});
const edgeSteel = new THREE.MeshPhysicalMaterial({
  color: "#d2e3ec",
  metalness: 0.94,
  roughness: 0.18,
  clearcoat: 0.85
});
const cyanAccent = new THREE.MeshStandardMaterial({
  color: "#50e4ff",
  metalness: 0.55,
  roughness: 0.2,
  emissive: "#087b9a",
  emissiveIntensity: 0.72
});
const magentaAccent = new THREE.MeshStandardMaterial({
  color: "#ff6ca7",
  metalness: 0.52,
  roughness: 0.2,
  emissive: "#8b1d50",
  emissiveIntensity: 0.72
});
const floorMaterial = new THREE.MeshStandardMaterial({
  color: "#101c29",
  metalness: 0.16,
  roughness: 0.92
});
const worldUp = new THREE.Vector3(0, 1, 0);

function vector(x: number, y: number, z: number): THREE.Vector3 {
  return new THREE.Vector3(x, y, z);
}

function smoothStep01(value: number): number {
  const t = THREE.MathUtils.clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Original course layout:
 * - steep but readable launch ramp
 * - broad S-bend with two direction changes
 * - open-top 1.5-turn descending corkscrew
 * - final sweep and visible checkered finish gate
 *
 * The corkscrew is a horizontal-plane helix rather than a vertical loop. That
 * keeps the rolling floor under the marbles while still giving the camera a
 * strong multi-level stunt to reveal.
 */
function buildCourseCurve(): THREE.CatmullRomCurve3 {
  const controls = [
    vector(0, 34, 25),
    vector(0, 29, 14),
    vector(3, 24, 2),
    vector(12, 21, -13),
    vector(21, 18, -30),
    vector(22, 16, -46),
    vector(14, 14, -58),
    vector(8, 12, -69),
    vector(0, 10, -73)
  ];

  const helixRadius = 30;
  const helixCentreZ = -103;
  const helixStartAngle = Math.PI / 2;
  const helixTurns = 1.5;
  const helixSteps = 180;

  for (let i = 1; i <= helixSteps; i += 1) {
    const t = i / helixSteps;
    const angle = helixStartAngle + Math.PI * 2 * helixTurns * t;
    controls.push(vector(
      helixRadius * Math.cos(angle),
      THREE.MathUtils.lerp(10, 4, t),
      helixCentreZ + helixRadius * Math.sin(angle)
    ));
  }

  controls.push(
    vector(8, 3.5, -135),
    vector(16, 2, -143),
    vector(18, 0, -156),
    vector(10, -2, -167),
    vector(0, -4, -172)
  );

  return new THREE.CatmullRomCurve3(controls, false, "centripetal", 0.24);
}

const centreCurve = buildCourseCurve();
const courseLength = centreCurve.getLength();

type TransportedFrames = {
  tangents: THREE.Vector3[];
  sides: THREE.Vector3[];
  ups: THREE.Vector3[];
};

function computeTransportedFrames(
  curve: THREE.CatmullRomCurve3,
  segments: number
): TransportedFrames {
  const tangents: THREE.Vector3[] = [];
  const sides: THREE.Vector3[] = [];
  const ups: THREE.Vector3[] = [];
  let previousTangent = curve.getTangentAt(0).normalize();
  let side = new THREE.Vector3().crossVectors(previousTangent, worldUp);

  if (side.lengthSq() < 1e-8) side.set(1, 0, 0);
  side.normalize();

  const distancePerStep = curve.getLength() / segments;
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const tangent = curve.getTangentAt(t).normalize();

    if (i > 0) {
      const transport = new THREE.Quaternion().setFromUnitVectors(previousTangent, tangent);
      side.applyQuaternion(transport);
      side.addScaledVector(tangent, -side.dot(tangent));
      if (side.lengthSq() < 1e-8) side.crossVectors(tangent, worldUp);
      side.normalize();
    }

    const up = side.clone().cross(tangent).normalize();

    // Bank each horizontal turn toward its centre. A speed estimate is used
    // only to shape the fixed track; the marbles remain fully dynamic bodies.
    let bankAngle = 0;
    if (i > 0) {
      const turn = previousTangent.clone().cross(tangent).y;
      const curvature = turn / Math.max(distancePerStep, 0.001);
      bankAngle = -Math.atan((22 * 22 * curvature) / 9.81) * 0.86;
      bankAngle = THREE.MathUtils.clamp(
        bankAngle,
        THREE.MathUtils.degToRad(-56),
        THREE.MathUtils.degToRad(56)
      );
    }

    const cosine = Math.cos(bankAngle);
    const sine = Math.sin(bankAngle);
    const bankedSide = side.clone().multiplyScalar(cosine).addScaledVector(up, -sine);
    const bankedUp = up.clone().multiplyScalar(cosine).addScaledVector(side, sine);

    tangents.push(tangent.clone());
    sides.push(bankedSide.normalize());
    ups.push(bankedUp.normalize());
    previousTangent.copy(tangent);
  }

  return { tangents, sides, ups };
}

const centreFrames = computeTransportedFrames(centreCurve, SAMPLE_COUNT);

function findProgressFor(target: THREE.Vector3): number {
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= SAMPLE_COUNT; i += 1) {
    const point = centreCurve.getPointAt(i / SAMPLE_COUNT);
    const distance = point.distanceToSquared(target);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex / SAMPLE_COUNT;
}

const helixStartProgress = findProgressFor(vector(0, 10, -73));
const helixEndProgress = findProgressFor(vector(0, 4, -133));
const laneSigns = [-1, 1];
const START_PROGRESS = 0.012;
const START_SAMPLE_INDEX = Math.max(1, Math.floor(SAMPLE_COUNT * START_PROGRESS));

function buildRollingSamples(sign: number): THREE.Vector3[] {
  const samples: THREE.Vector3[] = [];
  for (let i = 0; i <= SAMPLE_COUNT; i += 1) {
    const point = centreCurve.getPointAt(i / SAMPLE_COUNT)
      .addScaledVector(centreFrames.sides[i]!, sign * LANE_OFFSET)
      .addScaledVector(centreFrames.ups[i]!, 0.08 + MARBLE_RADIUS + 0.005);
    samples.push(point);
  }
  return samples;
}

type ChannelBuild = { geometry: THREE.BufferGeometry };

const channelProfile: Array<[number, number]> = [
  [-0.92, -0.22],
  [-0.96, 0.34],
  [-0.82, 0.52],
  [-0.68, 0.52],
  [-0.64, 0.08],
  [0.64, 0.08],
  [0.68, 0.52],
  [0.82, 0.52],
  [0.96, 0.34],
  [0.92, -0.22],
  [0.70, -0.32],
  [-0.70, -0.32]
];

function buildChannel(sign: number): ChannelBuild {
  const segments = TEST_MODE ? 900 : 1350;
  const positions: number[] = [];
  const indices: number[] = [];
  const profileCount = channelProfile.length;

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const point = centreCurve.getPointAt(t);
    const frameIndex = Math.round(t * SAMPLE_COUNT);
    const side = centreFrames.sides[frameIndex]!;
    const up = centreFrames.ups[frameIndex]!;
    const laneCentre = point.clone().addScaledVector(side, sign * LANE_OFFSET);

    for (const [sideOffset, upOffset] of channelProfile) {
      const vertex = laneCentre.clone()
        .addScaledVector(side, sideOffset)
        .addScaledVector(up, upOffset);
      positions.push(vertex.x, vertex.y, vertex.z);
    }
  }

  for (let i = 0; i < segments; i += 1) {
    for (let j = 0; j < profileCount; j += 1) {
      const next = (j + 1) % profileCount;
      const a = i * profileCount + j;
      const b = (i + 1) * profileCount + j;
      const c = i * profileCount + next;
      const d = (i + 1) * profileCount + next;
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

const trackGroup = new THREE.Group();
trackGroup.name = "MGP · open twin-lane corkscrew raceway";
scene.add(trackGroup);

const laneBuilds = laneSigns.map((sign) => buildChannel(sign));
laneSamples = laneSigns.map((sign) => buildRollingSamples(sign));

laneBuilds.forEach((build, laneIndex) => {
  const surface = new THREE.Mesh(build.geometry, laneSurfaceMaterials[laneIndex]!);
  surface.name = laneIndex === 0 ? "Open cyan rolling trough" : "Open magenta rolling trough";
  surface.castShadow = false;
  surface.receiveShadow = true;
  trackGroup.add(surface);

  for (const railSign of [-1, 1]) {
    const guard = new THREE.Mesh(
      buildGlassGuardPanel(laneSigns[laneIndex]!, railSign),
      guardGlassMaterial
    );
    guard.name = laneIndex === 0 ? "Cyan transparent side guard" : "Magenta transparent side guard";
    guard.renderOrder = 2;
    trackGroup.add(guard);
  }
});

function buildGlassGuardPanel(laneSign: number, railSign: number): THREE.BufferGeometry {
  const segments = 1350;
  const positions: number[] = [];
  const indices: number[] = [];
  const panelSideOffset = railSign * 0.82;
  const panelBottom = 0.47;
  const panelTop = 1.44;

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const frameIndex = Math.round(t * SAMPLE_COUNT);
    const point = centreCurve.getPointAt(t)
      .addScaledVector(centreFrames.sides[frameIndex]!, laneSign * LANE_OFFSET)
      .addScaledVector(centreFrames.sides[frameIndex]!, panelSideOffset);
    const up = centreFrames.ups[frameIndex]!;
    const lower = point.clone().addScaledVector(up, panelBottom);
    const upper = point.clone().addScaledVector(up, panelTop);
    positions.push(lower.x, lower.y, lower.z, upper.x, upper.y, upper.z);
  }

  for (let i = 0; i < segments; i += 1) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function makeRailCurve(laneSign: number, railSign: number): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 420; i += 1) {
    const t = i / 420;
    const frameIndex = Math.round(t * SAMPLE_COUNT);
    const point = centreCurve.getPointAt(t)
      .addScaledVector(centreFrames.sides[frameIndex]!, laneSign * LANE_OFFSET)
      .addScaledVector(centreFrames.ups[frameIndex]!, 1.44)
      .addScaledVector(centreFrames.sides[frameIndex]!, railSign * 0.82);
    points.push(point);
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.3);
}

laneSigns.forEach((laneSign, laneIndex) => {
  const accentMaterial = laneIndex === 0 ? cyanAccent : magentaAccent;
  for (const railSign of [-1, 1]) {
    const rail = new THREE.Mesh(
      new THREE.TubeGeometry(makeRailCurve(laneSign, railSign), 1000, 0.055, 10, false),
      accentMaterial
    );
    rail.name = laneIndex === 0 ? "Cyan luminous rail" : "Magenta luminous rail";
    trackGroup.add(rail);
  }
});

// The track is intentionally uncovered. There is no glass roof or opaque
// tunnel between the portrait camera and the racers.
const startPoint = centreCurve.getPointAt(START_PROGRESS);
const finishPoint = centreCurve.getPointAt(0.995);

const floor = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), floorMaterial);
floor.rotation.x = -Math.PI / 2;
floor.position.set(0, -10.5, -62);
floor.receiveShadow = true;
scene.add(floor);

const floorGrid = new THREE.GridHelper(240, 60, "#315069", "#192b3b");
floorGrid.position.set(0, -10.45, -62);
const gridMaterials = Array.isArray(floorGrid.material) ? floorGrid.material : [floorGrid.material];
gridMaterials.forEach((material) => {
  material.transparent = true;
  material.opacity = 0.2;
});
scene.add(floorGrid);

function addGate(progress: number, label: string, finish = false): void {
  const point = centreCurve.getPointAt(progress);
  const tangent = centreCurve.getTangentAt(progress).normalize();
  const gate = new THREE.Group();
  gate.position.copy(point);
  gate.quaternion.setFromUnitVectors(vector(0, 0, 1), tangent);

  const postMaterial = finish ? edgeSteel : darkSteel;
  const postGeometry = new THREE.BoxGeometry(0.24, 3.2, 0.3);
  const left = new THREE.Mesh(postGeometry, postMaterial);
  const right = new THREE.Mesh(postGeometry, postMaterial);
  left.position.set(-3.05, 1.45, 0);
  right.position.set(3.05, 1.45, 0);
  const beam = new THREE.Mesh(new THREE.BoxGeometry(6.45, 0.28, 0.38), postMaterial);
  beam.position.set(0, 3.0, 0);
  gate.add(left, right, beam);

  const accent = new THREE.Mesh(
    new THREE.BoxGeometry(1.8, 0.07, 0.1),
    finish ? cyanAccent : magentaAccent
  );
  accent.position.set(0, 3.19, 0.12);
  gate.add(accent);

  if (finish) {
    for (let i = 0; i < 12; i += 1) {
      const tile = new THREE.Mesh(
        new THREE.BoxGeometry(0.48, 0.12, 0.12),
        i % 2 === 0 ? edgeSteel : darkSteel
      );
      tile.position.set(-2.64 + i * 0.48, 2.66, 0.22);
      gate.add(tile);
    }
  }

  trackGroup.add(gate);
  void label;
}

addGate(0.018, "START");
addGate(0.995, "FINISH", true);

// Minimal supports sit beneath the track, never above the open rolling surface.
const supportBaseY = -10.15;
for (const progress of [0.07, 0.16, 0.26, 0.38, 0.51, 0.65, 0.78, 0.90]) {
  const point = centreCurve.getPointAt(progress);
  const height = point.y - supportBaseY;
  if (height < 1.1) continue;
  const support = new THREE.Mesh(
    new THREE.CylinderGeometry(0.14, 0.21, height, 12),
    darkSteel
  );
  support.position.set(point.x, supportBaseY + height * 0.5, point.z);
  support.castShadow = false;
  support.receiveShadow = true;
  scene.add(support);

  const collar = new THREE.Mesh(
    new THREE.TorusGeometry(0.29, 0.045, 8, 28),
    edgeSteel
  );
  collar.position.set(point.x, point.y - 0.28, point.z);
  collar.rotation.x = Math.PI / 2;
  scene.add(collar);
}

const finishGlow = new THREE.PointLight("#ffd28a", 42, 26, 2);
finishGlow.position.copy(finishPoint).add(vector(0, 5, 0));
scene.add(finishGlow);

function createMarble(color: "CYAN" | "MAGENTA"): THREE.Group {
  const group = new THREE.Group();
  const isCyan = color === "CYAN";
  const bodyMaterial = new THREE.MeshPhysicalMaterial({
    color: isCyan ? "#3ce1ff" : "#ff4d91",
    metalness: 0.12,
    roughness: 0.045,
    clearcoat: 1,
    clearcoatRoughness: 0.018,
    iridescence: 0.22,
    iridescenceIOR: 1.34,
    envMapIntensity: 1.35
  });

  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(MARBLE_RADIUS, 48, 40),
    bodyMaterial
  );
  group.add(sphere);

  const equator = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 1.006, 0.022, 10, 72),
    isCyan ? cyanAccent : magentaAccent
  );
  equator.rotation.x = Math.PI / 2;
  group.add(equator);

  const meridian = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 1.008, 0.009, 8, 72),
    edgeSteel
  );
  meridian.rotation.y = Math.PI / 2.6;
  group.add(meridian);

  const highlight = new THREE.Mesh(
    new THREE.SphereGeometry(0.065, 16, 12),
    new THREE.MeshBasicMaterial({ color: "#ffffff" })
  );
  highlight.position.set(-0.12, 0.19, 0.25);
  group.add(highlight);

  const glow = new THREE.PointLight(isCyan ? "#37e4ff" : "#ff4f9a", 2.8, 7.5, 2);
  glow.position.set(0, 0.16, 0);
  group.add(glow);

  scene.add(group);
  return group;
}

marbleMeshes = [createMarble("CYAN"), createMarble("MAGENTA")];

function getFrameQuaternion(index: number): { x: number; y: number; z: number; w: number } {
  const side = centreFrames.sides[index]!;
  const up = centreFrames.ups[index]!;
  const tangent = centreFrames.tangents[index]!;
  const basis = new THREE.Matrix4().makeBasis(side, up, tangent.clone().negate());
  const rotation = new THREE.Quaternion().setFromRotationMatrix(basis);
  return { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w };
}

function createTrackCollider(
  fixedBody: any,
  position: THREE.Vector3,
  rotation: { x: number; y: number; z: number; w: number },
  halfExtents: [number, number, number],
  surface: string,
  friction: number
): void {
  const desc = RAPIER.ColliderDesc.cuboid(halfExtents[0], halfExtents[1], halfExtents[2])
    .setTranslation(position.x, position.y, position.z)
    .setRotation(rotation)
    .setFriction(friction)
    .setRestitution(0.012);
  const collider = physicsWorld.createCollider(desc, fixedBody);
  const index = trackColliderMeta.size;
  trackColliderMeta.set(collider.handle, { index, surface });
}

async function createPhysics(): Promise<void> {
  await RAPIER.init();
  physicsWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physicsWorld.timestep = FIXED_STEP;
  physicsWorld.numSolverIterations = 8;
  physicsWorld.numInternalPgsIterations = 2;
  const fixedBody = physicsWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed());

  trackColliderMeta = new Map();
  const floorHalfWidth = 0.66;
  const floorHalfThickness = 0.08;
  const railHalfWidth = 0.14;
  const railHalfHeight = 0.78;
  const railOffset = 0.82;
  const overlap = 0.025;

  for (let laneIndex = 0; laneIndex < laneSigns.length; laneIndex += 1) {
    const laneSign = laneSigns[laneIndex]!;
    for (let segment = 0; segment < COLLISION_SEGMENTS; segment += 1) {
      const startT = segment / COLLISION_SEGMENTS;
      const endT = (segment + 1) / COLLISION_SEGMENTS;
      const midT = (startT + endT) * 0.5;
      const frameIndex = Math.round(midT * SAMPLE_COUNT);
      const side = centreFrames.sides[frameIndex]!;
      const up = centreFrames.ups[frameIndex]!;
      const rotation = getFrameQuaternion(frameIndex);
      const start = centreCurve.getPointAt(startT)
        .addScaledVector(centreFrames.sides[Math.round(startT * SAMPLE_COUNT)]!, laneSign * LANE_OFFSET);
      const end = centreCurve.getPointAt(endT)
        .addScaledVector(centreFrames.sides[Math.round(endT * SAMPLE_COUNT)]!, laneSign * LANE_OFFSET);
      const pathCentre = centreCurve.getPointAt(midT)
        .addScaledVector(side, laneSign * LANE_OFFSET);
      const halfLength = start.distanceTo(end) * 0.5 + overlap;

      createTrackCollider(
        fixedBody,
        pathCentre,
        rotation,
        [floorHalfWidth, floorHalfThickness, halfLength],
        "channel-floor",
        0.045
      );

      for (const railSign of [-1, 1]) {
        const railCentre = pathCentre.clone()
          .addScaledVector(side, railSign * railOffset)
          .addScaledVector(up, floorHalfThickness + railHalfHeight);
        createTrackCollider(
          fixedBody,
          railCentre,
          rotation,
          [railHalfWidth, railHalfHeight, halfLength],
          "channel-rail",
          0.12
        );
      }
    }
  }

  marbleBodies = [];
  marbleColliders = [];
  laneSamples.forEach((samples, index) => {
    const start = samples[START_SAMPLE_INDEX]!;
    const body = physicsWorld.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(start.x, start.y, start.z)
        .setCanSleep(false)
        .setCcdEnabled(true)
        .setLinearDamping(0.015)
        .setAngularDamping(0.025)
    );
    const collider = physicsWorld.createCollider(
      RAPIER.ColliderDesc.ball(MARBLE_RADIUS)
        .setFriction(0.06)
        .setRestitution(0.025),
      body
    );
    marbleBodies.push(body);
    marbleColliders.push(collider);
    marbleMeshes[index]!.position.copy(start);
  });
}

function getTrackContactDetails(index: number): Array<{ colliderIndex: number; surface: string; contacts: number }> {
  if (!physicsWorld || !marbleColliders[index]) return [];
  const contacts: Array<{ colliderIndex: number; surface: string; contacts: number }> = [];
  physicsWorld.contactPairsWith(marbleColliders[index], (other: any) => {
    const metadata = trackColliderMeta.get(other.handle);
    if (!metadata) return;
    physicsWorld.contactPair(marbleColliders[index], other, (manifold: any) => {
      const count = manifold.numContacts();
      if (count <= 0) return;
      const existing = contacts.find((item) => item.colliderIndex === metadata.index);
      if (existing) existing.contacts += count;
      else contacts.push({
        colliderIndex: metadata.index,
        surface: metadata.surface,
        contacts: count
      });
    });
  });
  return contacts;
}

function closestSample(position: THREE.Vector3, samples: THREE.Vector3[], previousIndex: number): number {
  let bestIndex = previousIndex;
  let bestDistance = Number.POSITIVE_INFINITY;
  const start = Math.max(0, previousIndex - 110);
  const end = Math.min(samples.length - 1, previousIndex + 190);
  for (let i = start; i <= end; i += 1) {
    const distance = position.distanceToSquared(samples[i]!);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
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

    if (finishTimes[i] === null && index >= SAMPLE_COUNT - 10
      && position.distanceTo(finishPoint) < 3.6) {
      finishTimes[i] = raceElapsed;
      if (firstFinishAt === null) {
        firstFinishAt = raceElapsed;
        raceWinner = i;
        winnerName = i === 0 ? "CYAN" : "MAGENTA";
        stage.dataset.winner = winnerName;
      }
    }
  }
  return progress;
}

function cameraSideFor(_progress: number, frameIndex: number): THREE.Vector3 {
  const side = centreFrames.sides[frameIndex]!.clone();
  side.y = 0;
  if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
  side.normalize();
  // Keep the camera on one consistent side of the transported frame. This
  // avoids a left/right camera flip at the entry and exit of the corkscrew.
  return side.negate();
}

function updateCamera(progress: number[], delta: number): void {
  if (marbleMeshes.length !== 2) return;
  const a = marbleMeshes[0]!.position;
  const b = marbleMeshes[1]!.position;
  const midpoint = a.clone().add(b).multiplyScalar(0.5);

  if (!raceRunning && !raceFinished) {
    const tangent = centreFrames.tangents[START_SAMPLE_INDEX]!;
    const side = cameraSideFor(START_PROGRESS, START_SAMPLE_INDEX);
    const desired = midpoint.clone()
      .addScaledVector(side, 14)
      .add(vector(0, 8, 0))
      .addScaledVector(tangent, -17);
    camera.position.lerp(desired, 1 - Math.exp(-delta * 7));
    camera.up.copy(worldUp);
    camera.lookAt(midpoint.clone().addScaledVector(tangent, 2));
    return;
  }

  const averageProgress = (progress[0]! + progress[1]!) * 0.5;
  const frameIndex = Math.round(THREE.MathUtils.clamp(averageProgress, 0, 1) * SAMPLE_COUNT);
  const tangent = centreFrames.tangents[frameIndex]!.clone();
  const side = cameraSideFor(averageProgress, frameIndex);
  const separation = a.distanceTo(b);
  const distance = THREE.MathUtils.clamp(18 + separation * 0.45, 18, 32);
  const desiredPosition = midpoint.clone()
    .addScaledVector(side, distance * 0.62)
    .add(vector(0, distance * 0.42, 0))
    .addScaledVector(tangent, -distance * 0.72);
  const desiredTarget = midpoint.clone()
    .addScaledVector(tangent, 2.6)
    .add(vector(0, 0.48, 0));

  camera.position.lerp(desiredPosition, 1 - Math.exp(-delta * 5.2));
  camera.up.copy(worldUp);
  camera.lookAt(desiredTarget);
}

function recordCameraVisibility(): void {
  if (!TEST_MODE || !raceRunning) return;
  camera.updateMatrixWorld();
  const visible = marbleMeshes.map((mesh) => {
    const projected = mesh.position.clone().project(camera);
    return projected.z >= -1 && projected.z <= 1
      && Math.abs(projected.x) <= 0.88
      && Math.abs(projected.y) <= 0.88;
  });
  cameraVisibilityChecks += 1;
  if (visible.length === 2 && visible.every(Boolean)) cameraVisibilityFrames += 1;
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
      const bin = Math.min(TRACK_PROGRESS_BINS - 1, Math.max(0, Math.floor(progress[i]! * TRACK_PROGRESS_BINS)));
      const touching = getTrackContactDetails(i).length > 0;
      if (touching) {
        trackContactFrames[i] += 1;
        trackContactBins[i]![bin] += 1;
      }
    }
    frameCounter += 1;
    if (frameCounter % 4 === 0) {
      raceTrace.push({
        elapsed: Number(raceElapsed.toFixed(3)),
        marbles: marbleBodies.map((body, index) => {
          const p = body.translation();
          const v = body.linvel();
          return {
            x: Number(p.x.toFixed(3)),
            y: Number(p.y.toFixed(3)),
            z: Number(p.z.toFixed(3)),
            vx: Number(v.x.toFixed(3)),
            vy: Number(v.y.toFixed(3)),
            vz: Number(v.z.toFixed(3)),
            progress: Number(progress[index]!.toFixed(4)),
            contacts: getTrackContactDetails(index)
          };
        })
      });
      if (raceTrace.length > 80) raceTrace.shift();
    }
  }

  const averageProgress = (progress[0]! + progress[1]!) * 0.5;
  progressFill.style.width = (averageProgress * 100).toFixed(1) + "%";

  if (averageProgress < 0.17) phaseLabel.textContent = "THE LAUNCH";
  else if (averageProgress < helixStartProgress) phaseLabel.textContent = "THE SWITCHBACK";
  else if (averageProgress < helixEndProgress) phaseLabel.textContent = "THE CORKSCREW";
  else if (averageProgress < 0.94) phaseLabel.textContent = "THE FINAL SWEEP";
  else phaseLabel.textContent = "PHOTO FINISH";

  if (firstFinishAt !== null && !raceFinished
    && ((finishTimes[0] !== null && finishTimes[1] !== null) || raceElapsed - firstFinishAt > 3.8)) {
    raceFinished = true;
    raceRunning = false;
    stage.dataset.raceState = "finished";
    finishPanel.hidden = false;
    winnerLabel.textContent = winnerName || "FINISH";
    winnerLabel.style.color = raceWinner === 0 ? "#54e8ff" : "#ff71aa";
    phaseLabel.textContent = "FINISH · PHOTO";
    recordStatus.textContent = winnerName + " crossed the line first · Reel ready";
  }

  updateCamera(progress, delta);
  recordCameraVisibility();

  if (TEST_MODE) {
    stage.dataset.marble0Y = marbleMeshes[0]!.position.y.toFixed(3);
    stage.dataset.marble1Y = marbleMeshes[1]!.position.y.toFixed(3);
    stage.dataset.physicsSteps = String(totalPhysicsSteps);
    stage.dataset.cameraVisibleRatio = cameraVisibilityChecks > 0
      ? (cameraVisibilityFrames / cameraVisibilityChecks).toFixed(3)
      : "0";
  }

  void now;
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
  lastSampleIndices = [START_SAMPLE_INDEX, START_SAMPLE_INDEX];
  trackContactChecks = [0, 0];
  trackContactFrames = [0, 0];
  trackContactBins = [
    Array(TRACK_PROGRESS_BINS).fill(0),
    Array(TRACK_PROGRESS_BINS).fill(0)
  ];
  cameraVisibilityChecks = 0;
  cameraVisibilityFrames = 0;
  raceTrace = [];
  frameCounter = 0;
  finishPanel.hidden = true;

  countdownTimers.forEach((timer) => window.clearTimeout(timer));
  countdownTimers = [];

  laneSamples.forEach((samples, index) => {
    const point = samples[START_SAMPLE_INDEX]!;
    const body = marbleBodies[index]!;
    body.setTranslation({ x: point.x, y: point.y, z: point.z }, true);
    body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    body.wakeUp();
    marbleMeshes[index]!.position.copy(point);
    marbleMeshes[index]!.quaternion.identity();
    marbleMeshes[index]!.visible = true;
    marbleMeshes[index]!.scale.setScalar(1);
  });

  stage.dataset.raceState = "countdown";
  stage.dataset.winner = "";
  stage.dataset.cameraVisibleRatio = "0";
  progressFill.style.width = "0%";
  phaseLabel.textContent = "GRID · READY";
  countdown.textContent = TEST_MODE ? "GO" : "3";
  countdown.classList.add("is-visible");
  recordStatus.textContent = "Two racers ready · vertical 9:16 capture";

  if (!TEST_MODE) {
    countdownTimers.push(window.setTimeout(() => {
      countdown.textContent = "2";
    }, 720));
    countdownTimers.push(window.setTimeout(() => {
      countdown.textContent = "1";
    }, 1440));
  }

  const releaseDelay = TEST_MODE ? 9000 : 2180;
  countdownTimers.push(window.setTimeout(() => {
    countdown.classList.remove("is-visible");
    raceRunning = true;
    raceElapsed = 0;
    physicsAccumulator = 0;
    stage.dataset.raceState = "racing";
    phaseLabel.textContent = "THE LAUNCH";
    recordStatus.textContent = "Live physics race · recording in portrait";
  }, releaseDelay));
}

function drawRecordingComposite(): void {
  const context = recordingContext!;
  context.drawImage(renderer.domElement, 0, 0, WIDTH, HEIGHT);
  context.save();

  context.shadowColor = "rgba(0,0,0,0.82)";
  context.shadowBlur = 14;
  context.fillStyle = "#f4f8ff";
  context.font = "800 24px Manrope, sans-serif";
  context.fillText("MGP", 30, 48);
  context.fillStyle = "#6eeaff";
  context.font = "800 15px Manrope, sans-serif";
  context.fillText("01", 85, 48);

  context.fillStyle = "rgba(255,255,255,0.22)";
  context.fillRect(142, 34, 420, 5);
  const progress = Math.max(0, Math.min(1, Number.parseFloat(progressFill.style.width) / 100 || 0));
  const gradient = context.createLinearGradient(142, 0, 562, 0);
  gradient.addColorStop(0, "#48eaff");
  gradient.addColorStop(1, "#ff69a7");
  context.fillStyle = gradient;
  context.fillRect(142, 34, 420 * progress, 5);

  context.fillStyle = "#e7f1ff";
  context.font = "800 13px 'DM Sans', sans-serif";
  context.textAlign = "right";
  context.fillText(phaseLabel.textContent ?? "", 690, 49);

  if (countdown.classList.contains("is-visible")) {
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = "800 154px Manrope, sans-serif";
    context.shadowColor = "#53eaff";
    context.shadowBlur = 38;
    context.fillStyle = "#ffffff";
    context.fillText(countdown.textContent ?? "", WIDTH / 2, HEIGHT / 2);
  }

  if (!finishPanel.hidden) {
    context.shadowBlur = 24;
    context.fillStyle = "rgba(5,12,22,0.9)";
    context.fillRect(74, 520, 572, 208);
    context.strokeStyle = "rgba(255,255,255,0.48)";
    context.lineWidth = 2;
    context.strokeRect(74, 520, 572, 208);
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
    context.shadowBlur = 0;
    context.fillStyle = "#afc1d4";
    context.font = "800 16px 'DM Sans', sans-serif";
    context.fillText("THE WINNER", WIDTH / 2, 570);
    context.fillStyle = raceWinner === 0 ? "#54e8ff" : "#ff71aa";
    context.font = "800 58px Manrope, sans-serif";
    context.fillText(winnerName, WIDTH / 2, 642);
    context.fillStyle = "#dbe8f4";
    context.font = "800 13px 'DM Sans', sans-serif";
    context.fillText("FIRST TO THE CHECKERED LINE", WIDTH / 2, 683);
  }

  context.shadowBlur = 10;
  context.textAlign = "center";
  context.fillStyle = "rgba(231,240,248,0.78)";
  context.font = "800 12px 'DM Sans', sans-serif";
  context.fillText("DRAWN TO MOTION  ·  MARBLE GRAND PRIX", WIDTH / 2, 1252);
  context.restore();
}

function updatePerformance(delta: number): void {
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
}

function getTestDiagnostics(): RaceDiagnostics {
  return {
    getStats: () => ({
      engine: "rapier3d",
      mode: "rigid-body",
      courseLength,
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
      cameraVisibilityChecks,
      cameraVisibilityFrames,
      cameraVisibilityRatio: cameraVisibilityChecks > 0
        ? cameraVisibilityFrames / cameraVisibilityChecks
        : 0
    }),
    getMarbles: () => marbleBodies.map((body, index) => {
      const p = body.translation();
      const velocity = body.linvel();
      const sampleIndex = lastSampleIndices[index]!;
      const expected = laneSamples[index]![sampleIndex]!;
      const position = vector(p.x, p.y, p.z);
      return {
        x: p.x,
        y: p.y,
        z: p.z,
        vx: velocity.x,
        vy: velocity.y,
        vz: velocity.z,
        radius: MARBLE_RADIUS,
        pathSample: sampleIndex,
        progress: sampleIndex / SAMPLE_COUNT,
        distanceFromExpectedRollingCentre: position.distanceTo(expected),
        touchingTrack: getTrackContactDetails(index).length > 0,
        touchingTrackSurfaces: getTrackContactDetails(index)
      };
    }),
    getTrace: () => raceTrace.slice(-60)
  };
}

async function boot(): Promise<void> {
  stage.dataset.trackQuality = "open-track-visibility-v4";
  stage.dataset.physicsEngine = "rapier3d";
  stage.dataset.raceMode = "rigid-body";
  stage.dataset.courseLength = courseLength.toFixed(1);
  stage.dataset.raceState = "loading";
  await createPhysics();

  if (TEST_MODE) {
    (window as Window & { __MARBLE_RACE_TEST__?: RaceDiagnostics }).__MARBLE_RACE_TEST__ =
      getTestDiagnostics();
  }

  resetRace();
  renderer.setAnimationLoop(animate);
}

function animate(now: number): void {
  if (animationDisposed) return;
  const delta = Math.min(0.08, Math.max(0, (now - previousFrame) / 1000));
  previousFrame = now;

  updateRace(now, delta);
  renderer.render(scene, camera);
  updatePerformance(delta);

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

  if (!("MediaRecorder" in window) || typeof recordingCanvas.captureStream !== "function") {
    recordStatus.textContent = "This browser cannot record the Reel. Try a current desktop browser.";
    return;
  }

  try {
    recordingStream = recordingCanvas.captureStream(FPS);
    const mimeType = [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm"
    ].find((type) => MediaRecorder.isTypeSupported(type));

    if (!mimeType) {
      recordStatus.textContent = "This browser does not support WebM recording.";
      recordingStream.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      return;
    }

    recordedChunks = [];
    recorder = new MediaRecorder(recordingStream, {
      mimeType,
      videoBitsPerSecond: 8_000_000
    });

    recorder.addEventListener("dataavailable", (event: BlobEvent) => {
      if (event.data.size > 0) recordedChunks.push(event.data);
    });

    recorder.addEventListener("stop", () => {
      const blob = new Blob(recordedChunks, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "marble-grand-prix-" + new Date().toISOString().replace(/[:.]/g, "-") + ".webm";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      recordingStream?.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      recordButton.classList.remove("is-recording");
      recordButton.querySelector("span")!.textContent = "Record Reel";
      recordStatus.textContent = "Reel exported · 720 × 1280 · WebM";
    });

    recorder.start(1000);
    recordButton.classList.add("is-recording");
    recordButton.querySelector("span")!.textContent = "Stop & Save";
    recordStatus.textContent = "Recording the full 9:16 race · 30 FPS";
  } catch (error) {
    console.error("Unable to start race recording:", error);
    recordStatus.textContent = "Recording could not start. Reload and try again.";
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
  recordStatus.textContent = "The physical race could not initialise. Reload to retry.";
});
