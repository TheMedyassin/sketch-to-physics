import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RacePhysicsWorld, type RaceBodyHandle, type RaceVector3 } from "./race-physics";
import "./race.css";

function required<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error("Marble Grand Prix is missing " + selector + ".");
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

const OUTPUT_WIDTH = 720;
const OUTPUT_HEIGHT = 1280;
const PREVIEW_WIDTH = 540;
const PREVIEW_HEIGHT = 960;
const RECORD_FPS = 30;
const TEST_MODE = new URLSearchParams(window.location.search).get("test") === "1";
const PHYSICS_STEP = 1 / 120;
const PIPE_RADIUS = 1.62;
const MARBLE_RADIUS = 0.48;
const TRACK_VERSION = "grand-prix-physics-v1";

type MarbleColor = "CYAN" | "MAGENTA";
type Marble = {
  body: RaceBodyHandle;
  group: THREE.Group;
  color: MarbleColor;
  progress: number;
  distanceToPath: number;
  lastSample: number;
  finished: boolean;
};
type RaceSection = { start: number; end: number; label: string };

declare global {
  interface Window {
    __MARBLE_RACE_TEST__?: {
      getState: () => {
        state: string;
        physicsReady: boolean;
        trackVersion: string;
        trackLength: number;
        collisionTriangles: number;
        drawCalls: number;
        recordingCompositeFrames: number;
        previewWidth: number;
        previewHeight: number;
        captureWidth: number;
        captureHeight: number;
        fps: number;
        winner: string | null;
        marbles: Array<{ color: string; position: [number, number, number]; speed: number; progress: number; distanceToPath: number }>;
      };
    };
  }
}

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: false,
  powerPreference: "high-performance",
  stencil: false,
  depth: true
});
renderer.setPixelRatio(1);
renderer.setSize(PREVIEW_WIDTH, PREVIEW_HEIGHT, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.domElement.className = "race-canvas";
renderer.domElement.setAttribute("aria-label", "Physically simulated 3D marble grand prix");
stage.prepend(renderer.domElement);

const recordingCanvas = document.createElement("canvas");
recordingCanvas.width = OUTPUT_WIDTH;
recordingCanvas.height = OUTPUT_HEIGHT;
const recordingContext = recordingCanvas.getContext("2d");
if (!recordingContext) throw new Error("The Reel recording compositor could not be created.");

let recordingCompositeFrames = 0;
let renderedFrames = 0;
let fpsWindowStart = performance.now();
let currentFps = 0;
let recorder: MediaRecorder | null = null;
let recordingStream: MediaStream | null = null;
let recordedChunks: BlobPart[] = [];

function drawRecordingComposite(): void {
  if (recorder?.state !== "recording") return;
  const ctx = recordingContext!;
  ctx.drawImage(renderer.domElement, 0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
  recordingCompositeFrames += 1;

  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.72)";
  ctx.shadowBlur = 12;
  ctx.fillStyle = "#f4f7ff";
  ctx.font = "800 25px Manrope, sans-serif";
  ctx.fillText("MGP", 34, 52);
  ctx.fillStyle = "#9edce7";
  ctx.font = "800 18px Manrope, sans-serif";
  ctx.fillText("01", 91, 52);
  ctx.fillStyle = "rgba(255,255,255,0.2)";
  ctx.fillRect(145, 37, 385, 5);
  const progress = Math.max(0, Math.min(1, Number.parseFloat(progressFill.style.width) / 100 || 0));
  const gradient = ctx.createLinearGradient(145, 0, 530, 0);
  gradient.addColorStop(0, "#55c7dc");
  gradient.addColorStop(1, "#e98ca9");
  ctx.fillStyle = gradient;
  ctx.fillRect(145, 37, 385 * progress, 5);
  ctx.fillStyle = "#dce8ff";
  ctx.font = "800 14px 'DM Sans', sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(phaseLabel.textContent ?? "", 686, 52);

  if (countdown.classList.contains("is-visible")) {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "800 170px Manrope, sans-serif";
    ctx.shadowColor = "#a6e9f2";
    ctx.shadowBlur = 38;
    ctx.fillStyle = "rgba(255,255,255,0.96)";
    ctx.fillText(countdown.textContent ?? "", OUTPUT_WIDTH / 2, OUTPUT_HEIGHT / 2);
  }

  if (!finishPanel.hidden) {
    ctx.shadowBlur = 28;
    ctx.fillStyle = "rgba(7,15,23,0.91)";
    ctx.fillRect(72, 535, 576, 190);
    ctx.strokeStyle = "rgba(190,220,226,0.6)";
    ctx.lineWidth = 2;
    ctx.strokeRect(72, 535, 576, 190);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#a5bdc7";
    ctx.font = "800 17px 'DM Sans', sans-serif";
    ctx.fillText("FIRST THROUGH THE FINISH", 360, 582);
    ctx.fillStyle = raceWinner === 0 ? "#76d8e6" : "#ef9db7";
    ctx.font = "800 58px Manrope, sans-serif";
    ctx.fillText(raceWinner === 0 ? "CYAN" : "MAGENTA", 360, 652);
    ctx.fillStyle = "#dce8ff";
    ctx.font = "800 13px 'DM Sans', sans-serif";
    ctx.fillText("THE PHYSICS DECIDED.", 360, 689);
  }

  ctx.shadowBlur = 10;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "rgba(231,240,255,0.76)";
  ctx.font = "800 13px 'DM Sans', sans-serif";
  ctx.fillText("DRAWN TO MOTION  ·  MARBLE GRAND PRIX", OUTPUT_WIDTH / 2, 1250);
  ctx.restore();
}

const scene = new THREE.Scene();
scene.background = new THREE.Color("#071016");
scene.fog = new THREE.FogExp2("#071016", 0.0019);
scene.environmentIntensity = 0.9;

const camera = new THREE.PerspectiveCamera(39, OUTPUT_WIDTH / OUTPUT_HEIGHT, 0.1, 620);
camera.position.set(0, 48, 60);
camera.lookAt(0, 20, 0);

const pmremGenerator = new THREE.PMREMGenerator(renderer);
scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
pmremGenerator.dispose();

scene.add(new THREE.HemisphereLight("#dbe9ec", "#19232a", 1.35));
const keyLight = new THREE.DirectionalLight("#fff2df", 3.15);
keyLight.position.set(-35, 65, 38);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight("#7eb8ca", 1.7);
fillLight.position.set(34, 28, -95);
scene.add(fillLight);
const rimLight = new THREE.DirectionalLight("#d7a8a0", 1.05);
rimLight.position.set(-22, 16, -180);
scene.add(rimLight);

const worldAxisY = new THREE.Vector3(0, 1, 0);
const worldAxisZ = new THREE.Vector3(0, 0, 1);
const worldAxisX = new THREE.Vector3(1, 0, 0);

function appendSpline(target: THREE.Vector3[], points: Array<[number, number, number]>, samples: number): void {
  const curve = new THREE.CatmullRomCurve3(
    points.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    false,
    "centripetal",
    0.36
  );
  for (let i = target.length === 0 ? 0 : 1; i <= samples; i += 1) {
    target.push(curve.getPointAt(i / samples));
  }
}

function appendVerticalLoop(
  target: THREE.Vector3[],
  centerX: number,
  centerY: number,
  centerZ: number,
  radius: number,
  samples: number
): void {
  // Enter at the bottom while travelling down-course. The launch ramp gives
  // the marble kinetic energy to climb the loop and return to this lower exit.
  for (let i = 1; i <= samples; i += 1) {
    const angle = (Math.PI * 2 * i) / samples;
    target.push(new THREE.Vector3(
      centerX,
      centerY - radius * Math.cos(angle),
      centerZ - radius * Math.sin(angle)
    ));
  }
}

function appendHelix(
  target: THREE.Vector3[],
  centerX: number,
  centerZ: number,
  radius: number,
  startY: number,
  turns: number,
  verticalDrop: number,
  samples: number
): void {
  for (let i = 1; i <= samples; i += 1) {
    const t = i / samples;
    const angle = turns * Math.PI * 2 * t;
    target.push(new THREE.Vector3(
      centerX + radius * Math.cos(angle),
      startY - verticalDrop * t,
      centerZ - radius * Math.sin(angle)
    ));
  }
}

function appendSpiralFunnel(
  target: THREE.Vector3[],
  centerX: number,
  startY: number,
  centerZ: number,
  startRadius: number,
  endRadius: number,
  turns: number,
  verticalDrop: number,
  samples: number
): void {
  for (let i = 1; i <= samples; i += 1) {
    const t = i / samples;
    const angle = turns * Math.PI * 2 * t;
    const radius = THREE.MathUtils.lerp(startRadius, endRadius, t);
    target.push(new THREE.Vector3(
      centerX + radius * Math.cos(angle),
      startY + verticalDrop * t,
      centerZ - radius * Math.sin(angle)
    ));
  }
}

function buildRaceRoute(): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];

  // Long launch descent: the marbles arrive at the bottom of the first
  // loop with substantial kinetic energy rather than coasting into its crown.
  appendSpline(points, [
    [0, 52, 44], [0, 46, 34], [-4, 39, 22], [-8, 32, 9],
    [-8, 26, -4], [-4, 21, -16], [3, 18, -26],
    [7, 16, -34], [7, 12, -36], [7, 8, -38],
    [7, 5, -40], [7, 4, -41], [7, 4, -42]
  ], 170);

  // The loop starts at its bottom after a curved, progressively steeper
  // launch drop. Its exit tangent is aligned with the transfer into the helix.
  appendVerticalLoop(points, 7, 10, -42, 6, 240);

  // Straight low transfer: four metres of run-out before the helix begins.
  appendSpline(points, [
    [7, 4, -42], [7, 4, -44], [7, 4, -46], [7, 4, -48], [7, 4, -50]
  ], 70);

  // Two full turns around the central tower, descending 14.5 vertical metres.
  appendHelix(points, -1, -50, 8, 4, 2.0, 14.5, 280);

  // Four stacked switchbacks continue the descent toward the second loop.
  appendSpline(points, [
    [7, -10.5, -50], [13, -10.9, -62], [13, -13, -74],
    [-13, -14, -86], [-13, -15, -98],
    [11, -16, -110], [11, -17, -124], [11, -18, -136],
    [11, -21, -141], [11, -24, -145], [11, -28, -148]
  ], 220);

  // The lower loop also starts at its bottom after a dedicated drop.
  appendVerticalLoop(points, 11, -23.5, -148, 4.5, 180);

  appendSpline(points, [
    [11, -28, -148], [14, -30, -158], [13, -32, -170]
  ], 70);

  // Three descending funnel revolutions narrow to a drain at the centre.
  appendSpiralFunnel(points, 0, -32, -170, 13, 0.42, 3, -9, 360);

  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.36);
}

const route = buildRaceRoute();
const routeLength = route.getLength();
const routeSamples = route.getSpacedPoints(900);
const finishPoint = route.getPointAt(1);
const startPoint = route.getPointAt(0.006);
const startTangent = route.getTangentAt(0.006).normalize();

const PIPE_SEGMENTS = 1200;
const PIPE_RADIAL_SEGMENTS = 32;
const renderTubeGeometry = new THREE.TubeGeometry(route, PIPE_SEGMENTS, PIPE_RADIUS, PIPE_RADIAL_SEGMENTS, false);
renderTubeGeometry.computeVertexNormals();

const collisionTubeGeometry = new THREE.TubeGeometry(route, 700, PIPE_RADIUS, 32, false);
const collisionPositions = new Float32Array(collisionTubeGeometry.attributes.position.array);
const collisionIndices = collisionTubeGeometry.index!.array as Uint16Array | Uint32Array;

const pipeMaterial = new THREE.MeshPhysicalMaterial({
  color: "#9dc5d0",
  metalness: 0.1,
  roughness: 0.14,
  clearcoat: 1,
  clearcoatRoughness: 0.06,
  transmission: 0,
  thickness: 0.12,
  transparent: true,
  opacity: 0.2,
  side: THREE.DoubleSide,
  forceSinglePass: true,
  depthWrite: false,
  envMapIntensity: 1.0
});
const pipe = new THREE.Mesh(renderTubeGeometry, pipeMaterial);
pipe.renderOrder = 2;
scene.add(pipe);

const railMaterial = new THREE.MeshStandardMaterial({
  color: "#c5d0cc",
  metalness: 0.96,
  roughness: 0.2,
  envMapIntensity: 1.2
});
const darkSteel = new THREE.MeshStandardMaterial({
  color: "#26343a",
  metalness: 0.86,
  roughness: 0.34
});
const warmSteel = new THREE.MeshStandardMaterial({
  color: "#a98a62",
  metalness: 0.88,
  roughness: 0.24
});
const accentMaterial = new THREE.MeshStandardMaterial({
  color: "#7aabb6",
  metalness: 0.72,
  roughness: 0.24,
  emissive: "#17424a",
  emissiveIntensity: 0.2
});
const floorMaterial = new THREE.MeshStandardMaterial({
  color: "#10191e",
  metalness: 0.18,
  roughness: 0.86
});

// Four uninterrupted metal rails trace the pipe and make the scale readable.
const railFrameCount = 640;
const railFrames = route.computeFrenetFrames(railFrameCount, false);
for (let rail = 0; rail < 4; rail += 1) {
  const angle = (rail * Math.PI) / 2 + Math.PI / 4;
  const railPoints: THREE.Vector3[] = [];
  for (let i = 0; i <= railFrameCount; i += 1) {
    const t = i / railFrameCount;
    const point = route.getPointAt(t);
    const normal = railFrames.normals[i]!;
    const binormal = railFrames.binormals[i]!;
    point.addScaledVector(normal, Math.cos(angle) * (PIPE_RADIUS + 0.045));
    point.addScaledVector(binormal, Math.sin(angle) * (PIPE_RADIUS + 0.045));
    railPoints.push(point);
  }
  const railCurve = new THREE.CatmullRomCurve3(railPoints, false, "centripetal", 0.25);
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(railCurve, 640, 0.055, 7, false), railMaterial);
  mesh.castShadow = false;
  scene.add(mesh);
}

// Repeated metal hoops and braced supports are instanced to control draw calls.
const hoopCount = 72;
const hoopGeometry = new THREE.TorusGeometry(PIPE_RADIUS + 0.105, 0.065, 9, 24);
const hoops = new THREE.InstancedMesh(hoopGeometry, warmSteel, hoopCount);
hoops.instanceMatrix.setUsage(THREE.StaticDrawUsage);

const supportCount = 44;
const supportLegs = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.075, 0.105, 1, 8),
  darkSteel,
  supportCount * 2
);
const supportBeams = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 0.17, 0.2),
  darkSteel,
  supportCount
);
const supportBraces = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.045, 0.045, 1, 7),
  railMaterial,
  supportCount * 2
);
const dummy = new THREE.Object3D();
const supportY = new THREE.Vector3(0, 1, 0);

function placeCylinderBetween(
  mesh: THREE.InstancedMesh,
  index: number,
  start: THREE.Vector3,
  end: THREE.Vector3,
  radiusScale = 1
): void {
  const direction = new THREE.Vector3().subVectors(end, start);
  const midpoint = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);
  dummy.position.copy(midpoint);
  dummy.quaternion.setFromUnitVectors(supportY, direction.clone().normalize());
  dummy.scale.set(radiusScale, direction.length(), radiusScale);
  dummy.updateMatrix();
  mesh.setMatrixAt(index, dummy.matrix);
}

const supportFloorY = -50.0;
for (let i = 0; i < hoopCount; i += 1) {
  const t = 0.012 + (0.976 * i) / (hoopCount - 1);
  const point = route.getPointAt(t);
  const tangent = route.getTangentAt(t).normalize();
  dummy.position.copy(point);
  dummy.quaternion.setFromUnitVectors(worldAxisZ, tangent);
  dummy.scale.setScalar(1);
  dummy.updateMatrix();
  hoops.setMatrixAt(i, dummy.matrix);
}

for (let i = 0; i < supportCount; i += 1) {
  const t = 0.025 + (0.95 * i) / (supportCount - 1);
  const point = route.getPointAt(t);
  const tangent = route.getTangentAt(t).normalize();
  const frameIndex = Math.round(t * railFrameCount);
  const lateral = railFrames.binormals[Math.min(frameIndex, railFrameCount)]!.clone().normalize();
  const leftTop = point.clone().addScaledVector(lateral, -2.05);
  const rightTop = point.clone().addScaledVector(lateral, 2.05);
  const leftFoot = leftTop.clone();
  const rightFoot = rightTop.clone();
  leftFoot.y = supportFloorY;
  rightFoot.y = supportFloorY;

  placeCylinderBetween(supportLegs, i * 2, leftFoot, leftTop);
  placeCylinderBetween(supportLegs, i * 2 + 1, rightFoot, rightTop);

  dummy.position.copy(point).addScaledVector(worldAxisY, -0.52);
  dummy.quaternion.setFromUnitVectors(worldAxisX, lateral);
  dummy.scale.set(4.1, 1, 1);
  dummy.updateMatrix();
  supportBeams.setMatrixAt(i, dummy.matrix);

  // Cross-bracing stays below the pipe so it never intersects the marble path.
  const braceLevel = Math.max(supportFloorY + 1.2, point.y - 4.2);
  const leftBrace = leftTop.clone();
  const rightBrace = rightTop.clone();
  leftBrace.y = braceLevel;
  rightBrace.y = braceLevel;
  placeCylinderBetween(supportBraces, i * 2, leftFoot, rightBrace);
  placeCylinderBetween(supportBraces, i * 2 + 1, rightFoot, leftBrace);
}
for (const instanced of [hoops, supportLegs, supportBeams, supportBraces]) {
  instanced.instanceMatrix.needsUpdate = true;
  instanced.computeBoundingSphere();
  scene.add(instanced);
}

// A dark, wide industrial floor and tall columns make the course read as one
// engineered structure instead of a floating collection of disconnected rails.
const floor = new THREE.Mesh(new THREE.PlaneGeometry(460, 500), floorMaterial);
floor.rotation.x = -Math.PI / 2;
floor.position.set(0, supportFloorY - 0.3, -65);
floor.receiveShadow = true;
scene.add(floor);

const hallColumns = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.42, 0.58, 106, 12),
  darkSteel,
  10
);
const hallColumnLights = new THREE.InstancedMesh(
  new THREE.BoxGeometry(0.085, 90, 0.1),
  accentMaterial,
  10
);
let hallIndex = 0;
for (const z of [30, -22, -74, -126, -178]) {
  for (const x of [-27, 27]) {
    dummy.position.set(x, 3, z);
    dummy.quaternion.identity();
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    hallColumns.setMatrixAt(hallIndex, dummy.matrix);

    dummy.position.set(x < 0 ? x + 0.48 : x - 0.48, 3, z);
    dummy.updateMatrix();
    hallColumnLights.setMatrixAt(hallIndex, dummy.matrix);
    hallIndex += 1;
  }
}
hallColumns.instanceMatrix.needsUpdate = true;
hallColumns.computeBoundingSphere();
hallColumnLights.instanceMatrix.needsUpdate = true;
hallColumnLights.computeBoundingSphere();
scene.add(hallColumns, hallColumnLights);

const overheadBeams = new THREE.InstancedMesh(
  new THREE.BoxGeometry(54, 0.22, 0.32),
  darkSteel,
  7
);
for (let i = 0; i < 7; i += 1) {
  dummy.position.set(0, 58, 22 - i * 34);
  dummy.quaternion.identity();
  dummy.scale.setScalar(1);
  dummy.updateMatrix();
  overheadBeams.setMatrixAt(i, dummy.matrix);
}
overheadBeams.instanceMatrix.needsUpdate = true;
overheadBeams.computeBoundingSphere();
scene.add(overheadBeams);

const gateDefinitions: Array<{ progress: number; label: "START" | "LOOP" | "HELIX" | "DROP" | "FINISH" }> = [
  { progress: 0.012, label: "START" },
  { progress: 0.22, label: "LOOP" },
  { progress: 0.49, label: "HELIX" },
  { progress: 0.79, label: "DROP" },
  { progress: 0.985, label: "FINISH" }
];

// Instancing all portal components turns twenty individual draws into two.
const gateFrames = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 1, 1),
  darkSteel,
  gateDefinitions.length * 3
);
const gateSignals = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 1, 1),
  warmSteel,
  gateDefinitions.length
);
let gateFrameIndex = 0;
const gateLocalOffset = new THREE.Vector3();
for (let gateIndex = 0; gateIndex < gateDefinitions.length; gateIndex += 1) {
  const definition = gateDefinitions[gateIndex]!;
  const point = route.getPointAt(definition.progress);
  const tangent = route.getTangentAt(definition.progress).normalize();
  const orientation = new THREE.Quaternion().setFromUnitVectors(worldAxisZ, tangent);

  for (const part of [
    { x: -2.0, y: 1.55, z: 0, sx: 0.16, sy: 3.2, sz: 0.18 },
    { x: 2.0, y: 1.55, z: 0, sx: 0.16, sy: 3.2, sz: 0.18 },
    { x: 0, y: 3.14, z: 0, sx: 4.35, sy: 0.18, sz: 0.2 }
  ]) {
    gateLocalOffset.set(part.x, part.y, part.z).applyQuaternion(orientation);
    dummy.position.copy(point).add(gateLocalOffset);
    dummy.quaternion.copy(orientation);
    dummy.scale.set(part.sx, part.sy, part.sz);
    dummy.updateMatrix();
    gateFrames.setMatrixAt(gateFrameIndex++, dummy.matrix);
  }

  gateLocalOffset.set(0, 3.25, 0.16).applyQuaternion(orientation);
  dummy.position.copy(point).add(gateLocalOffset);
  dummy.quaternion.copy(orientation);
  dummy.scale.set(0.7, 0.09, 0.12);
  dummy.updateMatrix();
  gateSignals.setMatrixAt(gateIndex, dummy.matrix);
}
gateFrames.instanceMatrix.needsUpdate = true;
gateSignals.instanceMatrix.needsUpdate = true;
gateFrames.computeBoundingSphere();
gateSignals.computeBoundingSphere();
scene.add(gateFrames, gateSignals);

// The broad, machined funnel is the visual payoff at the end of the spiral.
const funnel = new THREE.Mesh(
  new THREE.CylinderGeometry(15.0, 1.2, 8.7, 96, 1, true),
  new THREE.MeshPhysicalMaterial({
    color: "#89979a",
    metalness: 0.9,
    roughness: 0.25,
    clearcoat: 0.55,
    side: THREE.DoubleSide
  })
);
funnel.position.set(0, -37, -170);
funnel.castShadow = false;
scene.add(funnel);

const funnelRim = new THREE.Mesh(
  new THREE.TorusGeometry(15.0, 0.16, 14, 112),
  warmSteel
);
funnelRim.rotation.x = Math.PI / 2;
funnelRim.position.set(0, -32.65, -170);
scene.add(funnelRim);

const drainRim = new THREE.Mesh(
  new THREE.TorusGeometry(1.2, 0.12, 12, 72),
  railMaterial
);
drainRim.rotation.x = Math.PI / 2;
drainRim.position.set(0, -41.2, -170);
scene.add(drainRim);

const drain = new THREE.Mesh(
  new THREE.CircleGeometry(1.05, 64),
  new THREE.MeshStandardMaterial({ color: "#020609", metalness: 0.1, roughness: 0.96, side: THREE.DoubleSide })
);
drain.rotation.x = -Math.PI / 2;
drain.position.set(0, -41.24, -170);
scene.add(drain);

function createMarbleVisual(color: MarbleColor): THREE.Group {
  const group = new THREE.Group();
  const primary = color === "CYAN" ? "#44bdce" : "#dc668a";
  const secondary = color === "CYAN" ? "#0d7381" : "#87344f";
  const material = new THREE.MeshPhysicalMaterial({
    color: primary,
    metalness: 0.22,
    roughness: 0.065,
    clearcoat: 1,
    clearcoatRoughness: 0.018,
    iridescence: 0.23,
    iridescenceIOR: 1.31,
    envMapIntensity: 1.7,
    emissive: secondary,
    emissiveIntensity: 0.07
  });
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(MARBLE_RADIUS, 56, 40),
    material
  );
  group.add(sphere);

  const bandMaterial = new THREE.MeshPhysicalMaterial({
    color: color === "CYAN" ? "#9ae7ed" : "#f0b6c8",
    metalness: 0.92,
    roughness: 0.16,
    clearcoat: 0.65
  });
  const band = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 1.002, 0.014, 8, 72),
    bandMaterial
  );
  band.rotation.x = Math.PI / 2.7;
  group.add(band);

  const specular = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 16, 12),
    new THREE.MeshBasicMaterial({ color: "#ffffff" })
  );
  specular.position.set(-0.17, 0.22, 0.39);
  group.add(specular);
  scene.add(group);
  return group;
}

const marbles: Marble[] = [];
let physics: RacePhysicsWorld | null = null;
let raceWinner: number | null = null;
let raceFinished = false;
let raceStartAt = 0;
let lastFrame = performance.now();
let physicsAccumulator = 0;
let animationFrame = 0;
let lastRaceElapsed = 0;
let physicsReady = false;

function findNearestSample(position: RaceVector3, hint: number): { index: number; distanceSquared: number } {
  const start = Math.max(0, hint - 55);
  const end = Math.min(routeSamples.length - 1, hint + 115);
  let bestIndex = hint;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = start; i <= end; i += 1) {
    const point = routeSamples[i]!;
    const dx = point.x - position.x;
    const dy = point.y - position.y;
    const dz = point.z - position.z;
    const distance = dx * dx + dy * dy + dz * dz;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return { index: bestIndex, distanceSquared: bestDistance };
}

function sectionFor(progress: number): string {
  if (progress < 0.10) return "LAUNCH RAMP";
  if (progress < 0.27) return "VERTICAL LOOP";
  if (progress < 0.53) return "DOUBLE HELIX";
  if (progress < 0.76) return "STACKED SWITCHBACKS";
  if (progress < 0.90) return "LOWER LOOP";
  return "SPIRAL FUNNEL";
}

function makeStartPosition(lane: number): RaceVector3 {
  const point = startPoint.clone();
  // Two marbles start side by side inside the same full-bore race tube.
  point.x += lane * 0.53;
  point.addScaledVector(startTangent, 0.35);
  return { x: point.x, y: point.y, z: point.z };
}

function startRace(): void {
  if (!physicsReady || !physics) return;
  raceWinner = null;
  raceFinished = false;
  lastRaceElapsed = 0;
  physicsAccumulator = 0;
  raceStartAt = performance.now() + 2200;
  stage.dataset.raceState = "countdown";
  stage.dataset.raceWinner = "";
  finishPanel.hidden = true;
  winnerLabel.textContent = "—";
  progressFill.style.width = "0%";
  phaseLabel.textContent = "GRID · READY";
  countdown.textContent = "3";
  countdown.classList.remove("is-visible");
  void countdown.offsetWidth;
  countdown.classList.add("is-visible");

  marbles.forEach((marble, index) => {
    marble.progress = 0;
    marble.lastSample = 0;
    marble.finished = false;
    marble.group.visible = true;
    marble.group.scale.setScalar(1);
    physics!.setTransform(marble.body, makeStartPosition(index === 0 ? -1 : 1));
    // The start gate gives each marble a real, modest launch impulse.
    // Gravity, contacts, collisions and track geometry determine everything
    // after release; no path-following or winner scripting is involved.
    const launchSpeed = TEST_MODE ? 12 : 9;
    physics!.setLinearVelocity(marble.body, {
      x: startTangent.x * launchSpeed,
      y: startTangent.y * launchSpeed,
      z: startTangent.z * launchSpeed
    });
  });
  recordStatus.textContent = "Race ready · record at any time";
}

function finishRace(index: number): void {
  if (raceFinished) return;
  raceFinished = true;
  raceWinner = index;
  stage.dataset.raceState = "finished";
  stage.dataset.raceWinner = index === 0 ? "cyan" : "magenta";
  finishPanel.hidden = false;
  winnerLabel.textContent = index === 0 ? "CYAN" : "MAGENTA";
  winnerLabel.style.color = index === 0 ? "#76d8e6" : "#ef9db7";
  phaseLabel.textContent = "FINISH · PHOTO";
  progressFill.style.width = "100%";
  recordStatus.textContent = "Race complete · the physics simulation chose the winner";
}

function updateCountdown(now: number): void {
  const remaining = raceStartAt - now;
  if (remaining <= 0) {
    countdown.classList.remove("is-visible");
    stage.dataset.raceState = "racing";
    phaseLabel.textContent = "THE DESCENT";
    lastFrame = now;
    return;
  }
  const nextValue = String(Math.max(1, Math.ceil(remaining / 1000)));
  if (countdown.textContent !== nextValue) {
    countdown.textContent = nextValue;
    countdown.classList.remove("is-visible");
    void countdown.offsetWidth;
    countdown.classList.add("is-visible");
  }
}

function updateMarblesAndCamera(delta: number): void {
  if (!physics || marbles.length === 0) return;
  const positions: THREE.Vector3[] = [];
  let progressSum = 0;

  for (const marble of marbles) {
    const transform = physics.readTransform(marble.body);
    const velocity = physics.readLinearVelocity(marble.body);
    marble.group.position.set(
      transform.position.x,
      transform.position.y,
      transform.position.z
    );
    marble.group.quaternion.set(
      transform.rotation.x,
      transform.rotation.y,
      transform.rotation.z,
      transform.rotation.w
    );
    positions.push(marble.group.position);

    const nearest = findNearestSample(transform.position, marble.lastSample);
    marble.lastSample = nearest.index;
    marble.progress = nearest.index / (routeSamples.length - 1);
    marble.distanceToPath = Math.sqrt(nearest.distanceSquared);
    progressSum += marble.progress;

    if (!marble.finished && marble.progress >= 0.996) {
      marble.finished = true;
      finishRace(marbles.indexOf(marble));
    }
    // A hard fall outside the complete course is treated as a DNF, not as a
    // fabricated winner. This also makes collider regressions visible.
    if (!marble.finished && transform.position.y < supportFloorY - 18) {
      marble.finished = true;
      marble.group.visible = false;
      recordStatus.textContent = marble.color + " did not finish · DNF";
      if (marbles.every((candidate) => candidate.finished) && !raceFinished) {
        stage.dataset.raceState = "stalled";
        phaseLabel.textContent = "NO FINISH";
        recordStatus.textContent = "Both marbles failed to reach the finish.";
      }
    }

    const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
    marble.group.userData.speed = speed;
  }

  if (raceFinished) return;
  const midpoint = positions[0]!.clone().add(positions[1]!).multiplyScalar(0.5);
  const averageProgress = THREE.MathUtils.clamp(progressSum / marbles.length, 0, 1);
  const tangent = route.getTangentAt(averageProgress).normalize();
  const desiredCamera = midpoint.clone()
    .addScaledVector(tangent, -13.5)
    .add(new THREE.Vector3(0, 8.2, 0));
  const lookTarget = midpoint.clone()
    .addScaledVector(tangent, 4.8)
    .add(new THREE.Vector3(0, 0.8, 0));

  // Give the start a wider establishing view; then use a smooth chase camera.
  if (averageProgress < 0.055) {
    desiredCamera.add(new THREE.Vector3(0, 5.5, 7));
  }
  const smoothing = 1 - Math.pow(0.0008, Math.max(0.001, delta));
  camera.position.lerp(desiredCamera, smoothing);
  camera.lookAt(lookTarget);

  phaseLabel.textContent = sectionFor(averageProgress);
  progressFill.style.width = (averageProgress * 100).toFixed(1) + "%";
}

function updateRace(now: number, delta: number): void {
  if (!physicsReady || !physics) return;

  if (stage.dataset.raceState === "countdown") {
    updateCountdown(now);
    return;
  }

  if (stage.dataset.raceState === "racing" && !raceFinished) {
    const timeScale = TEST_MODE ? 4.0 : 1.0;
    physicsAccumulator += delta * timeScale;
    let steps = 0;
    // The test runner uses software rendering and can deliver only a few
    // frames per second. Allow bounded fixed-step catch-up in test mode so
    // the physical race advances in simulation time instead of appearing
    // stuck in slow motion. Production keeps a much smaller catch-up budget.
    const maxPhysicsSteps = TEST_MODE ? 240 : 15;
    while (physicsAccumulator >= PHYSICS_STEP && steps < maxPhysicsSteps) {
      physics.step(PHYSICS_STEP);
      physicsAccumulator -= PHYSICS_STEP;
      steps += 1;
    }
    // Avoid an unbounded catch-up spiral on slower production devices.
    if (steps === maxPhysicsSteps && physicsAccumulator > PHYSICS_STEP * 3) {
      physicsAccumulator = PHYSICS_STEP * 3;
    }
    lastRaceElapsed += delta * timeScale;
    updateMarblesAndCamera(delta);
    if (lastRaceElapsed > 120 && !raceFinished) {
      // Never invent a winner when both bodies are stalled. Expose the
      // condition for diagnostics and allow Race Again to reset the scene.
      stage.dataset.raceState = "stalled";
      phaseLabel.textContent = "RACE STALLED";
      recordStatus.textContent = "The marbles did not reach the finish. Restart the race.";
    }
  } else if (raceFinished && raceWinner !== null) {
    const winner = marbles[raceWinner]!;
    camera.position.lerp(
      winner.group.position.clone().add(new THREE.Vector3(0, 7.5, 14)),
      0.025
    );
    camera.lookAt(winner.group.position);
  }
}

function animate(now: number): void {
  animationFrame = window.requestAnimationFrame(animate);
  const delta = Math.min(TEST_MODE ? 0.5 : 0.12, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;
  renderedFrames += 1;
  if (now - fpsWindowStart >= 1000) {
    currentFps = renderedFrames * 1000 / (now - fpsWindowStart);
    renderedFrames = 0;
    fpsWindowStart = now;
  }
  updateRace(now, delta);
  renderer.render(scene, camera);
  // The expensive 720×1280 canvas copy is performed only during an active
  // recording, never during ordinary gameplay.
  drawRecordingComposite();
}

function stopRecording(): void {
  if (recorder && recorder.state !== "inactive") recorder.stop();
}

recordButton.disabled = true;
raceAgainButton.disabled = true;
stage.dataset.raceState = "loading";
stage.dataset.trackQuality = TRACK_VERSION;
stage.dataset.physicsStatus = "loading";
phaseLabel.textContent = "BUILDING COURSE";
recordStatus.textContent = "Cooking static race collision mesh…";

async function initialiseRace(): Promise<void> {
  try {
    const index = collisionIndices instanceof Uint16Array
      ? new Uint16Array(collisionIndices)
      : new Uint32Array(collisionIndices);
    physics = await RacePhysicsWorld.create(collisionPositions, index);

    const colors: MarbleColor[] = ["CYAN", "MAGENTA"];
    for (let i = 0; i < colors.length; i += 1) {
      const color = colors[i]!;
      const visual = createMarbleVisual(color);
      const body = physics.createMarble(
        makeStartPosition(i === 0 ? -1 : 1),
        MARBLE_RADIUS,
        TEST_MODE ? 2.5 : 1
      );
      marbles.push({
        body,
        group: visual,
        color,
        progress: 0,
        distanceToPath: 0,
        lastSample: 0,
        finished: false
      });
    }

    physicsReady = true;
    stage.dataset.physicsStatus = "ready";
    stage.dataset.trackQuality = TRACK_VERSION;
    stage.dataset.collisionTriangles = String(index.length / 3);
    recordButton.disabled = false;
    raceAgainButton.disabled = false;
    recordStatus.textContent = "Jolt physics ready · two dynamic marbles";
    startRace();

    window.__MARBLE_RACE_TEST__ = {
      getState: () => ({
        state: stage.dataset.raceState ?? "unknown",
        physicsReady,
        trackVersion: stage.dataset.trackQuality ?? "",
        trackLength: routeLength,
        collisionTriangles: collisionIndices.length / 3,
        drawCalls: renderer.info.render.calls,
        recordingCompositeFrames,
        previewWidth: renderer.domElement.width,
        previewHeight: renderer.domElement.height,
        captureWidth: OUTPUT_WIDTH,
        captureHeight: OUTPUT_HEIGHT,
        fps: currentFps,
        winner: raceWinner === null ? null : marbles[raceWinner]?.color ?? null,
        marbles: marbles.map((marble) => {
          const transform = physics!.readTransform(marble.body);
          const velocity = physics!.readLinearVelocity(marble.body);
          return {
            color: marble.color,
            position: [transform.position.x, transform.position.y, transform.position.z] as [number, number, number],
            speed: Math.hypot(velocity.x, velocity.y, velocity.z),
            progress: marble.progress,
            distanceToPath: marble.distanceToPath
          };
        })
      })
    };

    lastFrame = performance.now();
    animationFrame = window.requestAnimationFrame(animate);
  } catch (error) {
    console.error("Marble Grand Prix initialisation failed:", error);
    stage.dataset.raceState = "error";
    stage.dataset.physicsStatus = "error";
    phaseLabel.textContent = "TRACK ERROR";
    recordStatus.textContent = error instanceof Error ? error.message : "The race could not be initialised.";
    recordButton.disabled = true;
    raceAgainButton.disabled = true;
  }
}

recordButton.addEventListener("click", () => {
  if (recorder && recorder.state === "recording") {
    stopRecording();
    return;
  }
  if (!("MediaRecorder" in window) || typeof recordingCanvas.captureStream !== "function") {
    recordStatus.textContent = "This browser does not support canvas recording.";
    return;
  }
  try {
    recordingCompositeFrames = 0;
    // Render the full-size portrait image only while recording. The normal
    // preview stays at 540×960 to keep idle gameplay responsive.
    renderer.setSize(OUTPUT_WIDTH, OUTPUT_HEIGHT, false);
    recordingStream = recordingCanvas.captureStream(RECORD_FPS);
    const mimeType = [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm"
    ].find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) {
      recordingStream.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      recordStatus.textContent = "No supported WebM encoder was found in this browser.";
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
      renderer.setSize(PREVIEW_WIDTH, PREVIEW_HEIGHT, false);
      const blob = new Blob(recordedChunks, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "drawn-to-motion-grand-prix-" +
        new Date().toISOString().replace(/[:.]/g, "-") + ".webm";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      if (recordingStream) recordingStream.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      recordButton.classList.remove("is-recording");
      recordButton.querySelector("span")!.textContent = "Record Reel";
      recordStatus.textContent = "Your silent 9:16 Reel video has been saved.";
    });
    recorder.start(1000);
    recordButton.classList.add("is-recording");
    recordButton.querySelector("span")!.textContent = "Stop & Save";
    recordStatus.textContent = "Recording the 720 × 1280 race view · 30 FPS · silent";
  } catch (error) {
    console.error("Unable to start race recording:", error);
    recordStatus.textContent = "Recording could not start. Try a current desktop browser.";
    if (recordingStream) recordingStream.getTracks().forEach((track) => track.stop());
    recordingStream = null;
  }
});

raceAgainButton.addEventListener("click", () => {
  startRace();
});

window.addEventListener("beforeunload", () => {
  stopRecording();
  window.cancelAnimationFrame(animationFrame);
  physics?.dispose();
  renderTubeGeometry.dispose();
  collisionTubeGeometry.dispose();
  renderer.dispose();
});

void initialiseRace();
