import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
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
const RECORD_FPS = 30;
const FIXED_STEP = 1 / 120;
const MARBLE_RADIUS = 0.58;
const SURFACE_CLEARANCE = 0.12;
const TEST_MODE = new URLSearchParams(window.location.search).get("test") === "1";
const TEST_TIME_SCALE = TEST_MODE ? 6.5 : 1;
const MAX_PHYSICS_STEPS_PER_FRAME = TEST_MODE ? 240 : 36;

const renderer = new THREE.WebGLRenderer({
  antialias: false,
  alpha: false,
  powerPreference: "high-performance"
});
const PREVIEW_WIDTH = TEST_MODE ? 280 : 480;
const PREVIEW_HEIGHT = Math.round(PREVIEW_WIDTH * OUTPUT_HEIGHT / OUTPUT_WIDTH);
renderer.setPixelRatio(1);
renderer.setSize(PREVIEW_WIDTH, PREVIEW_HEIGHT, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = false;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.domElement.className = "race-canvas";
renderer.domElement.setAttribute("aria-label", "Portrait 3D physically simulated marble race");
stage.prepend(renderer.domElement);

const recordingCanvas = document.createElement("canvas");
recordingCanvas.width = OUTPUT_WIDTH;
recordingCanvas.height = OUTPUT_HEIGHT;
const recordingContext = recordingCanvas.getContext("2d");
if (!recordingContext) throw new Error("The Reel recording compositor could not be created.");

const scene = new THREE.Scene();
scene.background = new THREE.Color("#090f15");
scene.fog = new THREE.FogExp2("#090f15", 0.00115);
scene.environmentIntensity = 0.72;

const camera = new THREE.PerspectiveCamera(58, OUTPUT_WIDTH / OUTPUT_HEIGHT, 0.1, 900);
camera.position.set(28, 52, 32);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.035).texture;
pmrem.dispose();

scene.add(new THREE.HemisphereLight("#dce8ed", "#1d2830", 1.35));
const keyLight = new THREE.DirectionalLight("#fff0d8", 3.1);
keyLight.position.set(-48, 92, 55);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 1;
keyLight.shadow.camera.far = 620;
keyLight.shadow.camera.left = -44;
keyLight.shadow.camera.right = 44;
keyLight.shadow.camera.top = 68;
keyLight.shadow.camera.bottom = -34;
keyLight.shadow.bias = -0.00014;
keyLight.shadow.normalBias = 0.035;
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight("#80b7ce", 1.3);
fillLight.position.set(34, 25, -150);
scene.add(fillLight);
const rimLight = new THREE.DirectionalLight("#e2a8a0", 0.72);
rimLight.position.set(-20, 18, -300);
scene.add(rimLight);

const cyanGlow = new THREE.PointLight("#42cfe2", 7, 22, 2);
const pinkGlow = new THREE.PointLight("#ec618d", 7, 22, 2);
const finishGlow = new THREE.PointLight("#e2ad70", 22, 28, 2);
scene.add(cyanGlow, pinkGlow, finishGlow);

type CourseFrame = {
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  side: THREE.Vector3;
  up: THREE.Vector3;
};

function pushPoint(points: THREE.Vector3[], x: number, y: number, z: number): void {
  points.push(new THREE.Vector3(x, y, z));
}

// The course is authored as connected physical events, not one repeated S-bend:
// a steep launch, a full vertical loop, a descending helix, stacked hairpins,
// a second loop, a glass tunnel and a shrinking spiral funnel.
function createCourseCurve(): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [
    // Straight, progressively graded launch ramp: no lateral S-bend at speed.
    new THREE.Vector3(0, 34, 10),
    new THREE.Vector3(0, 30, 2),
    new THREE.Vector3(0, 24, -10),
    new THREE.Vector3(0, 18, -23),
    new THREE.Vector3(0, 12, -34),
    new THREE.Vector3(0, 8.2, -40),
    new THREE.Vector3(0, 7.8, -42)
  ];

  const firstLoopCenterY = 14;
  const firstLoopCenterZ = -42;
  const firstLoopRadius = 6.2;
  for (let i = 1; i <= 96; i += 1) {
    const angle = (i / 96) * Math.PI * 2;
    pushPoint(
      points,
      0,
      firstLoopCenterY - firstLoopRadius * Math.cos(angle),
      firstLoopCenterZ - firstLoopRadius * Math.sin(angle)
    );
  }

  points.push(
    new THREE.Vector3(0, 8.0, -55),
    new THREE.Vector3(4, 10, -68),
    new THREE.Vector3(6, 14, -80),
    new THREE.Vector3(6, 14, -94)
  );

  const helixTurns = 2.25;
  const helixAngle = helixTurns * Math.PI * 2;
  for (let i = 1; i <= 220; i += 1) {
    const t = i / 220;
    const angle = t * helixAngle;
    const radius = 6.2;
    const y = 14 - 10 * t;
    pushPoint(points, radius * Math.cos(angle), y, -94 - radius * Math.sin(angle));
  }

  points.push(
    new THREE.Vector3(-7, 3.6, -106),
    new THREE.Vector3(-13, 3.4, -113),
    new THREE.Vector3(-13, 3.1, -127),
    new THREE.Vector3(-7, 2.8, -134),
    new THREE.Vector3(13, 2.6, -135),
    new THREE.Vector3(13, 2.2, -149),
    new THREE.Vector3(7, 1.9, -156),
    new THREE.Vector3(-13, 1.6, -157),
    new THREE.Vector3(-13, 1.2, -171),
    new THREE.Vector3(-7, 0.9, -178),
    new THREE.Vector3(13, 0.7, -179),
    new THREE.Vector3(13, 0.4, -193),
    new THREE.Vector3(7, 0.2, -200),
    new THREE.Vector3(-13, -0.1, -201),
    new THREE.Vector3(-13, -0.4, -215),
    new THREE.Vector3(-6, -0.8, -222),
    new THREE.Vector3(0, -1.0, -228)
  );

  const secondLoopCenterY = 4.2;
  const secondLoopCenterZ = -228;
  const secondLoopRadius = 5.2;
  for (let i = 1; i <= 88; i += 1) {
    const angle = (i / 88) * Math.PI * 2;
    pushPoint(
      points,
      0,
      secondLoopCenterY - secondLoopRadius * Math.cos(angle),
      secondLoopCenterZ - secondLoopRadius * Math.sin(angle)
    );
  }

  points.push(
    new THREE.Vector3(0, -1.0, -243),
    new THREE.Vector3(5, -3.0, -254),
    new THREE.Vector3(12, -5.5, -268),
    new THREE.Vector3(12, -8.0, -282),
    new THREE.Vector3(12, -10.0, -300)
  );

  const funnelTurns = 2.15;
  const funnelAngle = funnelTurns * Math.PI * 2;
  for (let i = 1; i <= 240; i += 1) {
    const t = i / 240;
    const angle = t * funnelAngle;
    const radius = THREE.MathUtils.lerp(12, 0.82, t);
    const y = THREE.MathUtils.lerp(-10.0, -21.0, t);
    pushPoint(points, radius * Math.cos(angle), y, -300 - radius * Math.sin(angle));
  }

  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal", 0.35);
  curve.arcLengthDivisions = 3600;
  curve.updateArcLengths();
  return curve;
}

const centerCurve = createCourseCurve();
const COURSE_SAMPLES = 1120;
const courseFrames: CourseFrame[] = [];
const worldUp = new THREE.Vector3(0, 1, 0);
const fallbackAxis = new THREE.Vector3(1, 0, 0);

function buildParallelTransportFrames(curve: THREE.Curve<THREE.Vector3>, count: number): CourseFrame[] {
  const frames: CourseFrame[] = [];
  let previousTangent: THREE.Vector3 | null = null;
  let transportedUp = new THREE.Vector3();
  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    const point = curve.getPointAt(t);
    const tangent = curve.getTangentAt(t).normalize();
    if (!previousTangent) {
      transportedUp.copy(worldUp).addScaledVector(tangent, -worldUp.dot(tangent));
      if (transportedUp.lengthSq() < 0.02) {
        transportedUp.copy(fallbackAxis).addScaledVector(tangent, -fallbackAxis.dot(tangent));
      }
      transportedUp.normalize();
    } else {
      const axis = new THREE.Vector3().crossVectors(previousTangent, tangent);
      const axisLength = axis.length();
      const dot = THREE.MathUtils.clamp(previousTangent.dot(tangent), -1, 1);
      if (axisLength > 1e-6) {
        axis.multiplyScalar(1 / axisLength);
        const angle = Math.atan2(axisLength, dot);
        transportedUp.applyAxisAngle(axis, angle);
      }
      transportedUp.addScaledVector(tangent, -transportedUp.dot(tangent)).normalize();
    }
    // Bank horizontal turns into the bend; leave vertical loops unbanked.
    const before = curve.getTangentAt(Math.max(0, t - 0.004));
    const after = curve.getTangentAt(Math.min(1, t + 0.004));
    const horizontalTurn = before.x * after.z - before.z * after.x;
    const curvatureWindow = Math.max(0.001, curve.getLength() * 0.008);
    const horizontalCurvature = horizontalTurn / curvatureWindow;
    const bankAngle = THREE.MathUtils.clamp(Math.atan((6.0 * 6.0 * horizontalCurvature) / 9.81), -0.45, 0.45);
    const bankedUp = transportedUp.clone().applyAxisAngle(tangent, bankAngle).normalize();
    const side = new THREE.Vector3().crossVectors(tangent, bankedUp).normalize();
    const up = new THREE.Vector3().crossVectors(side, tangent).normalize();
    frames.push({ point, tangent, side, up });
    previousTangent = tangent;
  }
  return frames;
}

courseFrames.push(...buildParallelTransportFrames(centerCurve, COURSE_SAMPLES));
const courseLength = centerCurve.getLength();
const finishPoint = courseFrames[courseFrames.length - 1]!.point.clone();

function frameAt(progress: number): CourseFrame {
  const scaled = THREE.MathUtils.clamp(progress, 0, 1) * COURSE_SAMPLES;
  const index = Math.min(COURSE_SAMPLES - 1, Math.floor(scaled));
  const amount = scaled - index;
  const a = courseFrames[index]!;
  const b = courseFrames[index + 1]!;
  const tangent = a.tangent.clone().lerp(b.tangent, amount).normalize();
  const up = a.up.clone().lerp(b.up, amount).normalize();
  const side = new THREE.Vector3().crossVectors(tangent, up).normalize();
  const correctedUp = new THREE.Vector3().crossVectors(side, tangent).normalize();
  return {
    point: a.point.clone().lerp(b.point, amount),
    tangent,
    side,
    up: correctedUp
  };
}

function makeChannelGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  // A shallow U-shaped cross-section. The flat centre supports rolling while
  // the angled shoulders return lateral motion toward the middle of the lane.
  const crossSection: Array<[number, number]> = [
    [-2.15, 2.70],
    [-2.15, 1.65],
    [-0.85, 0.08],
    [0.85, 0.08],
    [2.15, 1.65],
    [2.15, 2.70]
  ];
  for (const frame of courseFrames) {
    for (const [sideOffset, upOffset] of crossSection) {
      const vertex = frame.point.clone()
        .addScaledVector(frame.side, sideOffset)
        .addScaledVector(frame.up, upOffset);
      positions.push(vertex.x, vertex.y, vertex.z);
    }
  }

  for (let i = 0; i < COURSE_SAMPLES; i += 1) {
    const a = i * crossSection.length;
    const b = (i + 1) * crossSection.length;
    for (let j = 0; j < crossSection.length - 1; j += 1) {
      indices.push(a + j, a + j + 1, b + j);
      indices.push(a + j + 1, b + j + 1, b + j);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function createOffsetCurve(
  start: number,
  end: number,
  sideOffset: number,
  upOffset: number
): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];
  const count = Math.max(24, Math.ceil((end - start) * 520));
  for (let i = 0; i <= count; i += 1) {
    const frame = frameAt(THREE.MathUtils.lerp(start, end, i / count));
    points.push(
      frame.point.clone()
        .addScaledVector(frame.side, sideOffset)
        .addScaledVector(frame.up, upOffset)
    );
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.25);
}

function createBrushedTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create the brushed steel texture.");
  context.fillStyle = "#8c969d";
  context.fillRect(0, 0, 512, 512);
  let seed = 93173;
  const random = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 7200; i += 1) {
    const y = random() * 512;
    const alpha = 0.012 + random() * 0.038;
    context.strokeStyle = random() > 0.5
      ? "rgba(255,255,255," + alpha.toFixed(3) + ")"
      : "rgba(10,17,24," + alpha.toFixed(3) + ")";
    context.lineWidth = 0.3 + random() * 0.75;
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(512, y + (random() - 0.5) * 1.2);
    context.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 42);
  texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const brushedTexture = createBrushedTexture();
const channelMaterial = new THREE.MeshStandardMaterial({
  color: "#9da8ae",
  map: brushedTexture,
  metalness: 0.82,
  roughness: 0.3,
  side: THREE.DoubleSide
});
const railMaterial = new THREE.MeshStandardMaterial({
  color: "#c3cdd0",
  metalness: 0.92,
  roughness: 0.2
});
const frameMaterial = new THREE.MeshStandardMaterial({
  color: "#202c35",
  metalness: 0.84,
  roughness: 0.36
});
const hardwareMaterial = new THREE.MeshStandardMaterial({
  color: "#87969d",
  metalness: 0.94,
  roughness: 0.22
});
const cyanMaterial = new THREE.MeshStandardMaterial({
  color: "#62dce8",
  metalness: 0.68,
  roughness: 0.22,
  emissive: "#145a63",
  emissiveIntensity: 0.42
});
const pinkMaterial = new THREE.MeshStandardMaterial({
  color: "#ed7897",
  metalness: 0.68,
  roughness: 0.22,
  emissive: "#67283e",
  emissiveIntensity: 0.38
});
const glassMaterial = new THREE.MeshStandardMaterial({
  color: "#a6c3cb",
  metalness: 0.08,
  roughness: 0.2,
  transparent: true,
  opacity: 0.14,
  side: THREE.DoubleSide,
  depthWrite: false
});
const goldMaterial = new THREE.MeshStandardMaterial({
  color: "#c5a16d",
  metalness: 0.9,
  roughness: 0.2,
  emissive: "#382714",
  emissiveIntensity: 0.18
});

const trackGroup = new THREE.Group();
trackGroup.name = "Marble Grand Prix · multi-level engineering course";
scene.add(trackGroup);

const channelGeometry = makeChannelGeometry();
const channelMesh = new THREE.Mesh(channelGeometry, channelMaterial);
channelMesh.castShadow = true;
channelMesh.receiveShadow = true;
trackGroup.add(channelMesh);

for (const sign of [-1, 1]) {
  const upperRail = new THREE.Mesh(
    new THREE.TubeGeometry(createOffsetCurve(0, 1, sign * 2.15, 2.70), 640, 0.12, 10, false),
    railMaterial
  );
  upperRail.castShadow = true;
  upperRail.receiveShadow = true;
  trackGroup.add(upperRail);

  const lowerRail = new THREE.Mesh(
    new THREE.TubeGeometry(createOffsetCurve(0, 1, sign * 0.85, 0.08), 640, 0.075, 8, false),
    hardwareMaterial
  );
  trackGroup.add(lowerRail);
}

const dividerRanges: Array<[number, number]> = [[0.08, 0.18], [0.40, 0.54], [0.76, 0.88]];
for (const [start, end] of dividerRanges) {
  const divider = new THREE.Mesh(
    new THREE.TubeGeometry(createOffsetCurve(start, end, 0, 0.42), 220, 0.09, 8, false),
    hardwareMaterial
  );
  divider.castShadow = true;
  trackGroup.add(divider);
}

// Transparent containment tunnels mark the fast sections and keep the track
// visually readable without turning the entire course into one glass tube.
const tunnelRanges: Array<[number, number]> = [
  [0.085, 0.18], [0.2, 0.27], [0.48, 0.54], [0.60, 0.71], [0.72, 0.78]
];
for (const [start, end] of tunnelRanges) {
  const points: THREE.Vector3[] = [];
  const count = Math.max(48, Math.ceil((end - start) * 300));
  for (let i = 0; i <= count; i += 1) {
    points.push(frameAt(THREE.MathUtils.lerp(start, end, i / count)).point);
  }
  const tunnelCurve = new THREE.CatmullRomCurve3(points, false, "centripetal", 0.25);
  const tunnel = new THREE.Mesh(
    new THREE.TubeGeometry(tunnelCurve, count, 3.05, 12, false),
    glassMaterial
  );
  tunnel.renderOrder = 2;
  trackGroup.add(tunnel);

  const ringGeometry = new THREE.TorusGeometry(3.02, 0.055, 8, 48);
  for (const t of [start, (start + end) * 0.5, end]) {
    const frame = frameAt(t);
    const ring = new THREE.Mesh(ringGeometry, railMaterial);
    ring.position.copy(frame.point);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), frame.tangent);
    trackGroup.add(ring);
  }
}

// Repeated structural trestles use instancing rather than hundreds of separate
// draw calls. Each post reaches the same industrial base plane.
const supportCount = 38;
const postMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), frameMaterial, supportCount * 2);
const crossBeamMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), frameMaterial, supportCount);
const braceMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), hardwareMaterial, supportCount * 2);
const footPlateMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), frameMaterial, supportCount * 2);
const supportMatrix = new THREE.Matrix4();
const supportPosition = new THREE.Vector3();
const supportQuaternion = new THREE.Quaternion();
const supportScale = new THREE.Vector3();
const yAxis = new THREE.Vector3(0, 1, 0);
const xAxis = new THREE.Vector3(1, 0, 0);

function setBoxBetween(
  mesh: THREE.InstancedMesh,
  index: number,
  start: THREE.Vector3,
  end: THREE.Vector3,
  width: number
): void {
  const direction = end.clone().sub(start);
  supportPosition.copy(start).add(end).multiplyScalar(0.5);
  supportQuaternion.setFromUnitVectors(yAxis, direction.clone().normalize());
  supportScale.set(width, direction.length(), width);
  supportMatrix.compose(supportPosition, supportQuaternion, supportScale);
  mesh.setMatrixAt(index, supportMatrix);
}

for (let i = 0; i < supportCount; i += 1) {
  const frame = frameAt(0.025 + (i / (supportCount - 1)) * 0.95);
  const leftTop = frame.point.clone().addScaledVector(frame.side, -2.45).addScaledVector(frame.up, -0.12);
  const rightTop = frame.point.clone().addScaledVector(frame.side, 2.45).addScaledVector(frame.up, -0.12);
  const leftFoot = leftTop.clone();
  const rightFoot = rightTop.clone();
  leftFoot.y = -25.0;
  rightFoot.y = -25.0;
  setBoxBetween(postMesh, i * 2, leftFoot, leftTop, 0.18);
  setBoxBetween(postMesh, i * 2 + 1, rightFoot, rightTop, 0.18);

  supportQuaternion.setFromUnitVectors(xAxis, frame.side);
  supportPosition.copy(frame.point).addScaledVector(frame.up, -0.45);
  supportScale.set(6.0, 0.2, 0.22);
  supportMatrix.compose(supportPosition, supportQuaternion, supportScale);
  crossBeamMesh.setMatrixAt(i, supportMatrix);

  const leftBraceEnd = leftFoot.clone().add(new THREE.Vector3(0, 5.2, 0));
  const rightBraceEnd = rightFoot.clone().add(new THREE.Vector3(0, 5.2, 0));
  setBoxBetween(braceMesh, i * 2, leftBraceEnd, rightTop, 0.095);
  setBoxBetween(braceMesh, i * 2 + 1, rightBraceEnd, leftTop, 0.095);
  for (const [plateIndex, foot] of [[i * 2, leftFoot], [i * 2 + 1, rightFoot]] as const) {
    supportPosition.copy(foot).add(new THREE.Vector3(0, -0.12, 0));
    supportQuaternion.identity();
    supportScale.set(2.1, 0.24, 2.1);
    supportMatrix.compose(supportPosition, supportQuaternion, supportScale);
    footPlateMesh.setMatrixAt(plateIndex, supportMatrix);
  }
}
for (const mesh of [postMesh, crossBeamMesh, braceMesh, footPlateMesh]) {
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  trackGroup.add(mesh);
}

function addPortal(progress: number, label: string): void {
  const frame = frameAt(progress);
  const portal = new THREE.Group();
  portal.position.copy(frame.point);
  portal.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), frame.tangent);
  const left = new THREE.Mesh(new THREE.BoxGeometry(0.25, 3.6, 0.32), frameMaterial);
  const right = new THREE.Mesh(new THREE.BoxGeometry(0.25, 3.6, 0.32), frameMaterial);
  const top = new THREE.Mesh(new THREE.BoxGeometry(6.0, 0.24, 0.34), frameMaterial);
  left.position.set(-2.86, 1.42, 0);
  right.position.set(2.86, 1.42, 0);
  top.position.set(0, 3.18, 0);
  for (const part of [left, right, top]) {
    part.castShadow = true;
    part.receiveShadow = true;
    portal.add(part);
  }
  const beacon = new THREE.Mesh(
    new THREE.BoxGeometry(1.0, 0.095, 0.14),
    label === "START" ? goldMaterial : hardwareMaterial
  );
  beacon.position.set(0, 3.37, 0.2);
  portal.add(beacon);
  const leftSignal = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), cyanMaterial);
  const rightSignal = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), pinkMaterial);
  leftSignal.position.set(-2.86, 2.6, 0.2);
  rightSignal.position.set(2.86, 2.6, 0.2);
  portal.add(leftSignal, rightSignal);
  trackGroup.add(portal);
}
addPortal(0.018, "START");
addPortal(0.245, "LOOP");
addPortal(0.49, "HELIX");
addPortal(0.72, "SWITCHBACK");
addPortal(0.91, "FINAL");

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(100, 720),
  new THREE.MeshStandardMaterial({ color: "#10181e", metalness: 0.2, roughness: 0.92 })
);
floor.rotation.x = -Math.PI / 2;
floor.position.set(0, -25.4, -150);
floor.receiveShadow = true;
scene.add(floor);

const hallColumnMaterial = new THREE.MeshStandardMaterial({
  color: "#27343c",
  metalness: 0.76,
  roughness: 0.45
});
const hallColumns = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.42, 0.56, 82, 14),
  hallColumnMaterial,
  24
);
const columnMatrix = new THREE.Matrix4();
const columnPosition = new THREE.Vector3();
for (let i = 0; i < 12; i += 1) {
  for (let side = 0; side < 2; side += 1) {
    const index = i * 2 + side;
    columnPosition.set(side === 0 ? -28 : 28, 16.0, 10 - i * 32);
    columnMatrix.compose(columnPosition, new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
    hallColumns.setMatrixAt(index, columnMatrix);
  }
}
hallColumns.instanceMatrix.needsUpdate = true;
hallColumns.castShadow = false;
scene.add(hallColumns);

const finishFunnel = new THREE.Mesh(
  new THREE.CylinderGeometry(7.6, 0.72, 8.5, 72, 1, true),
  new THREE.MeshStandardMaterial({
    color: "#4a5962",
    metalness: 0.82,
    roughness: 0.3,
    side: THREE.DoubleSide
  })
);
finishFunnel.position.copy(finishPoint).add(new THREE.Vector3(0, -4.35, 0));
finishFunnel.castShadow = true;
trackGroup.add(finishFunnel);
const finishRim = new THREE.Mesh(new THREE.TorusGeometry(7.55, 0.18, 16, 96), goldMaterial);
finishRim.position.copy(finishPoint).add(new THREE.Vector3(0, 0.22, 0));
finishRim.rotation.x = Math.PI / 2;
trackGroup.add(finishRim);
finishGlow.position.copy(finishPoint).add(new THREE.Vector3(0, 2.2, 0));

type Marble = {
  color: "CYAN" | "MAGENTA";
  body: RAPIER.RigidBody | null;
  group: THREE.Group;
  progress: number;
  distanceFromCourse: number;
  finishedAt: number | null;
  trail: THREE.Points;
  trailPositions: Float32Array;
  trailCursor: number;
};

function createMarble(color: "CYAN" | "MAGENTA"): Marble {
  const primary = color === "CYAN" ? "#39c8d9" : "#e75a83";
  const material = new THREE.MeshStandardMaterial({
    color: primary,
    metalness: 0.2,
    roughness: 0.075,
    envMapIntensity: 1.15
  });
  const group = new THREE.Group();
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(MARBLE_RADIUS, 64, 48), material);
  sphere.castShadow = true;
  sphere.receiveShadow = true;
  group.add(sphere);

  const accent = color === "CYAN" ? cyanMaterial : pinkMaterial;
  const band = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 1.002, 0.022, 10, 80),
    accent
  );
  band.rotation.x = Math.PI / 2.3;
  group.add(band);
  const innerBand = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 1.003, 0.011, 8, 80),
    railMaterial
  );
  innerBand.rotation.x = -Math.PI / 2.3;
  group.add(innerBand);
  const glint = new THREE.Mesh(
    new THREE.SphereGeometry(0.075, 16, 12),
    new THREE.MeshBasicMaterial({ color: "#ffffff" })
  );
  glint.position.set(-0.19, 0.24, 0.39);
  group.add(glint);
  scene.add(group);

  const trailPositions = new Float32Array(36 * 3);
  const trailGeometry = new THREE.BufferGeometry();
  trailGeometry.setAttribute("position", new THREE.BufferAttribute(trailPositions, 3));
  trailGeometry.setDrawRange(0, 0);
  const trailMaterial = new THREE.PointsMaterial({
    color: color === "CYAN" ? "#79e6f0" : "#f58aaa",
    size: 0.075,
    transparent: true,
    opacity: 0.3,
    depthWrite: false
  });
  const trail = new THREE.Points(trailGeometry, trailMaterial);
  scene.add(trail);
  return {
    color,
    body: null,
    group,
    progress: 0,
    distanceFromCourse: 0,
    finishedAt: null,
    trail,
    trailPositions,
    trailCursor: 0
  };
}

const marbles = [createMarble("CYAN"), createMarble("MAGENTA")];
const marbleLights = [cyanGlow, pinkGlow];

function updateTrail(marble: Marble): void {
  const positions = marble.trailPositions;
  const p = marble.group.position;
  positions[marble.trailCursor * 3] = p.x;
  positions[marble.trailCursor * 3 + 1] = p.y;
  positions[marble.trailCursor * 3 + 2] = p.z;
  marble.trailCursor = (marble.trailCursor + 1) % 36;
  const attribute = marble.trail.geometry.getAttribute("position") as THREE.BufferAttribute;
  attribute.needsUpdate = true;
  marble.trail.geometry.setDrawRange(0, Math.min(36, marble.trailCursor + 1));
}

function closestCourseIndex(position: THREE.Vector3): { index: number; distance: number } {
  let bestIndex = 0;
  let bestDistanceSquared = Number.POSITIVE_INFINITY;
  // A full scan is inexpensive at this sample count and remains reliable even
  // when the course crosses itself at a different elevation.
  for (let i = 0; i < courseFrames.length; i += 2) {
    const distanceSquared = position.distanceToSquared(courseFrames[i]!.point);
    if (distanceSquared < bestDistanceSquared) {
      bestDistanceSquared = distanceSquared;
      bestIndex = i;
    }
  }
  return { index: bestIndex, distance: Math.sqrt(bestDistanceSquared) };
}

let physicsWorld: RAPIER.World | null = null;
let raceElapsed = 0;
let raceStartedAt: number | null = null;
let winnerIndex: number | null = null;
let winnerTime: number | null = null;
let raceFinished = false;
let countdownToken = 0;
let accumulator = 0;
let previousFrame = performance.now();
let animationFrame = 0;
let renderFrameCount = 0;
let renderFpsWindowStart = performance.now();
let lastRenderFps = 0;
let lastTelemetryAt = performance.now();

const COLLISION_SEGMENTS = 210;

function addSegmentedPhysicalChannel(world: RAPIER.World, fixedTrack: RAPIER.RigidBody): number {
  const orientationMatrix = new THREE.Matrix4();
  const orientationQuaternion = new THREE.Quaternion();
  let colliderCount = 0;

  for (let i = 0; i < COLLISION_SEGMENTS; i += 1) {
    const startFrame = frameAt(i / COLLISION_SEGMENTS);
    const endFrame = frameAt((i + 1) / COLLISION_SEGMENTS);
    const frame = frameAt((i + 0.5) / COLLISION_SEGMENTS);
    const segmentLength = startFrame.point.distanceTo(endFrame.point);
    // Adjacent boxes overlap by approximately 24% to avoid hairline gaps
    // while keeping collision edges short enough to follow the vertical loops.
    const halfLength = segmentLength * 0.74 + 0.06;

    // Three.js course frames use side/up/tangent with a left-handed basis.
    // Rapier's cuboid rotation must be a proper rotation, so local +Z follows
    // the reverse tangent. The cuboids are symmetric along Z.
    orientationMatrix.makeBasis(
      frame.side,
      frame.up,
      frame.tangent.clone().negate()
    );
    orientationQuaternion.setFromRotationMatrix(orientationMatrix);
    const rotation = {
      x: orientationQuaternion.x,
      y: orientationQuaternion.y,
      z: orientationQuaternion.z,
      w: orientationQuaternion.w
    };

    // Centre floor strip.
    const floorCenter = frame.point.clone().addScaledVector(frame.up, 0.08);
    const floor = RAPIER.ColliderDesc.cuboid(0.85, 0.08, halfLength)
      .setTranslation(floorCenter.x, floorCenter.y, floorCenter.z)
      .setRotation(rotation)
      .setFriction(0.22)
      .setRestitution(0.01);
    world.createCollider(floor, fixedTrack);
    colliderCount += 1;

    // Two inward-facing shoulder plates form the trough. Their collider
    // rotations match the rendered slope, so gravity naturally guides balls
    // away from the outer edges rather than pinning them against a flat wall.
    for (const sign of [-1, 1]) {
      const shoulderCenter = frame.point.clone()
        .addScaledVector(frame.side, sign * 1.50)
        .addScaledVector(frame.up, 0.865);
      const localBank = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0, 1),
        sign * 0.877
      );
      const shoulderRotation = orientationQuaternion.clone().multiply(localBank);
      const shoulder = RAPIER.ColliderDesc.cuboid(1.02, 0.08, halfLength)
        .setTranslation(shoulderCenter.x, shoulderCenter.y, shoulderCenter.z)
        .setRotation({
          x: shoulderRotation.x,
          y: shoulderRotation.y,
          z: shoulderRotation.z,
          w: shoulderRotation.w
        })
        .setFriction(0.22)
        .setRestitution(0.01);
      world.createCollider(shoulder, fixedTrack);
      colliderCount += 1;

      // Raised containment flange at the outside of the trough.
      const wallCenter = frame.point.clone()
        .addScaledVector(frame.side, sign * 2.15)
        .addScaledVector(frame.up, 2.175);
      const wall = RAPIER.ColliderDesc.cuboid(0.10, 0.55, halfLength)
        .setTranslation(wallCenter.x, wallCenter.y, wallCenter.z)
        .setRotation(rotation)
        .setFriction(0.16)
        .setRestitution(0.01);
      world.createCollider(wall, fixedTrack);
      colliderCount += 1;
    }

    // Close the tube over the two vertical-loop ranges. A roof is essential
    // when gravity points away from the running surface near the loop crowns.
    const inFirstLoop = i / COLLISION_SEGMENTS >= 0.085 && i / COLLISION_SEGMENTS <= 0.18;
    const inSecondLoop = i / COLLISION_SEGMENTS >= 0.60 && i / COLLISION_SEGMENTS <= 0.71;
    if (inFirstLoop || inSecondLoop) {
      const roofCenter = frame.point.clone().addScaledVector(frame.up, 2.70);
      const roof = RAPIER.ColliderDesc.cuboid(2.15, 0.10, halfLength)
        .setTranslation(roofCenter.x, roofCenter.y, roofCenter.z)
        .setRotation(rotation)
        .setFriction(0.16)
        .setRestitution(0.01);
      world.createCollider(roof, fixedTrack);
      colliderCount += 1;
    }
  }

  return colliderCount;
}

async function initialisePhysics(): Promise<void> {
  await RAPIER.init();
  if (physicsWorld) physicsWorld.free();
  physicsWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physicsWorld.timestep = FIXED_STEP;
  physicsWorld.integrationParameters.numSolverIterations = 12;
  physicsWorld.integrationParameters.numInternalPgsIterations = 2;

  const fixedTrack = physicsWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const physicalColliderCount = addSegmentedPhysicalChannel(physicsWorld, fixedTrack);

  for (let index = 0; index < marbles.length; index += 1) {
    const marble = marbles[index]!;
    const sideOffset = index === 0 ? -0.38 : 0.38;
    const startFrame = frameAt(0.006);
    const startPosition = startFrame.point.clone()
      .addScaledVector(startFrame.side, sideOffset)
      .addScaledVector(startFrame.up, MARBLE_RADIUS + SURFACE_CLEARANCE + 0.08);
    const body = physicsWorld.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(startPosition.x, startPosition.y, startPosition.z)
        .setCanSleep(false)
        .setCcdEnabled(true)
        .setLinearDamping(0.14)
        .setAngularDamping(0.012)
    );
    physicsWorld.createCollider(
      RAPIER.ColliderDesc.ball(MARBLE_RADIUS)
        .setDensity(2.8)
        .setFriction(0.34)
        .setRestitution(0.012)
        .setContactSkin(0.008),
      body
    );
    body.sleep();
    marble.body = body;
    marble.group.position.copy(startPosition);
    marble.group.quaternion.identity();
    marble.group.visible = true;
    marble.group.scale.setScalar(1);
    marble.progress = 0;
    marble.distanceFromCourse = 0;
    marble.finishedAt = null;
    marble.trail.visible = true;
    marble.trailPositions.fill(0);
    marble.trailCursor = 0;
    marble.trail.geometry.setDrawRange(0, 0);
    marbleLights[index]!.position.copy(startPosition).add(new THREE.Vector3(0, 1.0, 0));
  }

  stage.dataset.physicsEngine = "Rapier";
  stage.dataset.physicsReady = "true";
  stage.dataset.physicsBodies = "2 dynamic marbles + 1 static track";
  stage.dataset.physicsColliderCount = String(physicalColliderCount);
  stage.dataset.physicsTrackShape = "raised-inward-banked-u-channel-with-loop-roofs";
  stage.dataset.trackQuality = "vertical-engineering-v4-u-channel";
  stage.dataset.trackLength = courseLength.toFixed(1);
  stage.dataset.trackSamples = String(COURSE_SAMPLES);
  stage.dataset.surfaceClearance = SURFACE_CLEARANCE.toFixed(2);
}

function updateMarbleFromPhysics(marble: Marble, index: number): void {
  const body = marble.body;
  if (!body) return;
  const position = body.translation();
  const rotation = body.rotation();
  marble.group.position.set(position.x, position.y, position.z);
  marble.group.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);

  const nearest = closestCourseIndex(marble.group.position);
  marble.progress = Math.max(marble.progress, nearest.index / COURSE_SAMPLES);
  marble.distanceFromCourse = nearest.distance;
  const light = marbleLights[index]!;
  light.position.copy(marble.group.position).add(new THREE.Vector3(0, 0.85, 0));
  updateTrail(marble);
}

function drawRecordingComposite(): void {
  if (!recordingContext) return;
  const context = recordingContext;
  context.drawImage(renderer.domElement, 0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
  context.save();
  context.shadowColor = "rgba(0,0,0,0.75)";
  context.shadowBlur = 12;
  context.fillStyle = "#f4f7ff";
  context.font = "800 25px Manrope, sans-serif";
  context.fillText("MGP", 34, 52);
  context.fillStyle = "#64e7ff";
  context.font = "800 18px Manrope, sans-serif";
  context.fillText("01", 91, 52);
  context.fillStyle = "rgba(255,255,255,0.22)";
  context.fillRect(145, 37, 385, 5);
  const progress = Math.max(0, Math.min(1, Number.parseFloat(progressFill.style.width) / 100 || 0));
  const gradient = context.createLinearGradient(145, 0, 530, 0);
  gradient.addColorStop(0, "#45e7ff");
  gradient.addColorStop(1, "#ff65a4");
  context.fillStyle = gradient;
  context.fillRect(145, 37, 385 * progress, 5);
  context.fillStyle = "#dce8ff";
  context.font = "800 14px 'DM Sans', sans-serif";
  context.textAlign = "right";
  context.fillText(phaseLabel.textContent ?? "", 686, 52);

  if (countdown.classList.contains("is-visible")) {
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = "800 170px Manrope, sans-serif";
    context.shadowColor = "#55dfff";
    context.shadowBlur = 45;
    context.fillStyle = "rgba(255,255,255,0.96)";
    context.fillText(countdown.textContent ?? "", OUTPUT_WIDTH / 2, OUTPUT_HEIGHT / 2);
  }

  if (!finishPanel.hidden) {
    context.shadowBlur = 30;
    context.fillStyle = "rgba(8,17,38,0.9)";
    context.fillRect(72, 535, 576, 190);
    context.strokeStyle = "rgba(255,255,255,0.55)";
    context.lineWidth = 2;
    context.strokeRect(72, 535, 576, 190);
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
    context.shadowBlur = 0;
    context.fillStyle = "#9fb0d1";
    context.font = "800 17px 'DM Sans', sans-serif";
    context.fillText("THE WINNER", 360, 582);
    context.fillStyle = winnerIndex === 0 ? "#53e9ff" : "#ff6ca8";
    context.font = "800 58px Manrope, sans-serif";
    context.fillText(winnerIndex === 0 ? "CYAN" : "MAGENTA", 360, 652);
    context.fillStyle = "#dce8ff";
    context.font = "800 13px 'DM Sans', sans-serif";
    context.fillText("DECIDED BY PHYSICS.", 360, 689);
  }

  context.shadowBlur = 10;
  context.textAlign = "center";
  context.textBaseline = "alphabetic";
  context.fillStyle = "rgba(231,240,255,0.76)";
  context.font = "800 13px 'DM Sans', sans-serif";
  context.fillText("DRAWN TO MOTION  ·  MARBLE GRAND PRIX", OUTPUT_WIDTH / 2, 1250);
  context.restore();
}

function updateCamera(delta: number): void {
  const visibleMarbles = marbles.filter((marble) => marble.body && marble.group.visible);
  const midpoint = new THREE.Vector3();
  if (visibleMarbles.length > 0) {
    for (const marble of visibleMarbles) midpoint.add(marble.group.position);
    midpoint.multiplyScalar(1 / visibleMarbles.length);
  } else {
    midpoint.copy(finishPoint);
  }

  const averageProgress = visibleMarbles.length > 0
    ? visibleMarbles.reduce((sum, marble) => sum + marble.progress, 0) / visibleMarbles.length
    : 1;
  const frame = frameAt(averageProgress);
  const overview = raceStartedAt === null || performance.now() - raceStartedAt < 2400;
  const wideShot = averageProgress < 0.24;
  const desiredPosition = overview
    ? new THREE.Vector3(28, 52, 32)
    : midpoint.clone()
      .add(new THREE.Vector3(0, wideShot ? 21 : 13.5, 0))
      .addScaledVector(frame.side, wideShot ? 9 : 6)
      .addScaledVector(frame.tangent, wideShot ? -34 : -23);
  const target = overview
    ? new THREE.Vector3(0, 15, -48)
    : midpoint.clone()
      .addScaledVector(frame.tangent, wideShot ? 9.5 : 6.5)
      .addScaledVector(frame.up, 0.5);
  camera.position.lerp(desiredPosition, 1 - Math.pow(0.001, delta));
  camera.lookAt(target);
}

function updateRaceState(): void {
  if (raceFinished) return;
  for (const marble of marbles) {
    if (marble.finishedAt !== null) continue;
    if (marble.group.position.distanceTo(finishPoint) < 3.2) {
      marble.finishedAt = raceElapsed;
      if (winnerIndex === null) {
        winnerIndex = marble.color === "CYAN" ? 0 : 1;
        winnerTime = raceElapsed;
        stage.dataset.winner = marble.color;
      }
    }
  }

  const [cyan, magenta] = marbles;
  const allFinished = cyan!.finishedAt !== null && magenta!.finishedAt !== null;
  const winnerHasWaited = winnerTime !== null && raceElapsed - winnerTime > 2.2;
  const bothLost = marbles.every((marble) =>
    marble.group.position.y < -26 || marble.distanceFromCourse > 8.5
  );
  const timedOut = raceElapsed > 105;

  // Only a marble that physically reaches the finish can win. A lost or
  // stalled race is reported as failed instead of inventing a winner.
  if (winnerIndex !== null && (allFinished || winnerHasWaited)) {
    raceFinished = true;
    stage.dataset.raceState = "finished";
    stage.dataset.finishProgress = Math.max(cyan!.progress, magenta!.progress).toFixed(3);
    stage.dataset.winnerFinishDistance = marbles[winnerIndex]!.group.position.distanceTo(finishPoint).toFixed(2);
    finishPanel.hidden = false;
    winnerLabel.textContent = winnerIndex === 0 ? "CYAN" : "MAGENTA";
    winnerLabel.style.color = winnerIndex === 0 ? "#53e9ff" : "#ff6ca8";
    phaseLabel.textContent = "FINISH · PHOTO";
    recordStatus.textContent = "Race complete · both marbles simulated by physics · record or race again";
  } else if (bothLost || timedOut) {
    raceFinished = true;
    stage.dataset.raceState = "failed";
    stage.dataset.raceFailure = bothLost ? "both-marbles-lost" : "finish-timeout";
    phaseLabel.textContent = bothLost ? "RACE STOPPED" : "FINISH NOT REACHED";
    recordStatus.textContent = "The marbles did not reach the finish. Reset the physical race and try again.";
    finishPanel.hidden = true;
  }
}

function updateTelemetry(now: number): void {
  renderFrameCount += 1;
  const elapsed = now - renderFpsWindowStart;
  if (elapsed >= 1000) {
    lastRenderFps = (renderFrameCount * 1000) / elapsed;
    renderFrameCount = 0;
    renderFpsWindowStart = now;
  }
  if (now - lastTelemetryAt >= 250) {
    stage.dataset.renderFps = lastRenderFps.toFixed(1);
    stage.dataset.physicsTime = raceElapsed.toFixed(2);
    stage.dataset.cyanProgress = marbles[0]!.progress.toFixed(3);
    stage.dataset.magentaProgress = marbles[1]!.progress.toFixed(3);
    stage.dataset.cyanTrackDistance = marbles[0]!.distanceFromCourse.toFixed(2);
    stage.dataset.magentaTrackDistance = marbles[1]!.distanceFromCourse.toFixed(2);
    const cyanVelocity = marbles[0]!.body?.linvel();
    const magentaVelocity = marbles[1]!.body?.linvel();
    stage.dataset.cyanSpeed = cyanVelocity
      ? Math.hypot(cyanVelocity.x, cyanVelocity.y, cyanVelocity.z).toFixed(2)
      : "0";
    stage.dataset.magentaSpeed = magentaVelocity
      ? Math.hypot(magentaVelocity.x, magentaVelocity.y, magentaVelocity.z).toFixed(2)
      : "0";
    stage.dataset.cyanPosition = JSON.stringify([
      marbles[0]!.group.position.x, marbles[0]!.group.position.y, marbles[0]!.group.position.z
    ]);
    stage.dataset.magentaPosition = JSON.stringify([
      marbles[1]!.group.position.x, marbles[1]!.group.position.y, marbles[1]!.group.position.z
    ]);
    lastTelemetryAt = now;
  }
}

function animate(now: number): void {
  animationFrame = window.requestAnimationFrame(animate);
  const frameDelta = Math.min(0.05, Math.max(0, (now - previousFrame) / 1000));
  previousFrame = now;

  if (physicsWorld && raceStartedAt !== null && !raceFinished) {
    accumulator += frameDelta * TEST_TIME_SCALE;
    let steps = 0;
    while (accumulator >= FIXED_STEP && steps < MAX_PHYSICS_STEPS_PER_FRAME) {
      physicsWorld.step();
      raceElapsed += FIXED_STEP;
      accumulator -= FIXED_STEP;
      steps += 1;
    }
    updateMarbleFromPhysics(marbles[0]!, 0);
    updateMarbleFromPhysics(marbles[1]!, 1);
    updateRaceState();
  }

  const progress = Math.max(marbles[0]!.progress, marbles[1]!.progress);
  progressFill.style.width = (progress * 100).toFixed(1) + "%";
  if (!raceFinished) {
    if (progress < 0.16) phaseLabel.textContent = "LAUNCH · DESCENT";
    else if (progress < 0.32) phaseLabel.textContent = "VERTICAL LOOP";
    else if (progress < 0.47) phaseLabel.textContent = "DESCENDING HELIX";
    else if (progress < 0.69) phaseLabel.textContent = "STACKED SWITCHBACKS";
    else if (progress < 0.82) phaseLabel.textContent = "SECOND LOOP";
    else if (progress < 0.94) phaseLabel.textContent = "HIGH-SPEED TUNNEL";
    else phaseLabel.textContent = "FINAL SPIRAL";
  }

  updateCamera(frameDelta);
  renderer.render(scene, camera);
  if (recordingActive()) drawRecordingComposite();
  updateTelemetry(now);
}

function recordingActive(): boolean {
  return recorder !== null && recorder.state === "recording";
}

let recorder: MediaRecorder | null = null;
let recordingStream: MediaStream | null = null;
let recordedChunks: BlobPart[] = [];

function stopRecording(): void {
  if (recorder && recorder.state !== "inactive") recorder.stop();
}

recordButton.addEventListener("click", () => {
  if (recordingActive()) {
    stopRecording();
    return;
  }
  if (!("MediaRecorder" in window) || typeof recordingCanvas.captureStream !== "function") {
    recordStatus.textContent = "This browser does not support canvas recording.";
    return;
  }
  try {
    if (!TEST_MODE) {
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.needsUpdate = true;
      renderer.setSize(OUTPUT_WIDTH, OUTPUT_HEIGHT, false);
    }
    recordingStream = recordingCanvas.captureStream(RECORD_FPS);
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
      videoBitsPerSecond: 7_000_000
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
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      recordingStream?.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      if (!TEST_MODE) {
        renderer.shadowMap.enabled = false;
        renderer.setSize(PREVIEW_WIDTH, PREVIEW_HEIGHT, false);
      }
      recordButton.classList.remove("is-recording");
      recordButton.querySelector("span")!.textContent = "Record Reel";
      recordStatus.textContent = "Your silent 9:16 Reel video has been saved.";
    });
    recorder.start(1000);
    recordButton.classList.add("is-recording");
    recordButton.querySelector("span")!.textContent = "Stop & Save";
    recordStatus.textContent = "Recording the 720 × 1280 portrait simulation · 30 FPS";
  } catch (error) {
    console.error("Unable to start the canvas recorder:", error);
    recordStatus.textContent = "Recording could not start. Try a current desktop browser.";
    recordingStream?.getTracks().forEach((track) => track.stop());
    recordingStream = null;
    if (!TEST_MODE) {
      renderer.shadowMap.enabled = false;
      renderer.setSize(PREVIEW_WIDTH, PREVIEW_HEIGHT, false);
    }
  }
});

async function startRace(): Promise<void> {
  countdownToken += 1;
  const token = countdownToken;
  raceAgainButton.disabled = true;
  recordStatus.textContent = "Building the physical track and resetting the marbles…";
  finishPanel.hidden = true;
  countdown.classList.remove("is-visible");
  winnerIndex = null;
  winnerTime = null;
  raceElapsed = 0;
  raceStartedAt = null;
  raceFinished = false;
  accumulator = 0;
  progressFill.style.width = "0%";
  stage.dataset.raceState = "loading";
  stage.dataset.physicsReady = "false";
  try {
    await initialisePhysics();
    if (token !== countdownToken) return;
    phaseLabel.textContent = "GRID · READY";
    countdown.textContent = "3";
    countdown.classList.add("is-visible");
    await new Promise((resolve) => window.setTimeout(resolve, 650));
    if (token !== countdownToken) return;
    countdown.textContent = "2";
    countdown.classList.remove("is-visible");
    void countdown.offsetWidth;
    countdown.classList.add("is-visible");
    await new Promise((resolve) => window.setTimeout(resolve, 650));
    if (token !== countdownToken) return;
    countdown.textContent = "1";
    countdown.classList.remove("is-visible");
    void countdown.offsetWidth;
    countdown.classList.add("is-visible");
    await new Promise((resolve) => window.setTimeout(resolve, 650));
    if (token !== countdownToken) return;
    countdown.classList.remove("is-visible");
    for (const marble of marbles) marble.body?.wakeUp();
    raceStartedAt = performance.now();
    stage.dataset.raceState = "racing";
    raceAgainButton.disabled = false;
    recordStatus.textContent = "Live · gravity, rolling friction and marble collisions enabled";
  } catch (error) {
    stage.dataset.raceState = "error";
    stage.dataset.physicsReady = "false";
    recordStatus.textContent = "The physical race could not start. See the browser console.";
    console.error("Marble Grand Prix initialisation failed:", error);
    raceAgainButton.disabled = false;
  }
}

raceAgainButton.addEventListener("click", () => {
  void startRace();
});

window.addEventListener("beforeunload", () => {
  stopRecording();
  window.cancelAnimationFrame(animationFrame);
  if (physicsWorld) physicsWorld.free();
  brushedTexture.dispose();
  renderer.dispose();
});

stage.dataset.trackQuality = "vertical-engineering-v4-u-channel";
stage.dataset.trackLength = courseLength.toFixed(1);
stage.dataset.surfaceClearance = SURFACE_CLEARANCE.toFixed(2);
stage.dataset.previewResolution = PREVIEW_WIDTH + "x" + PREVIEW_HEIGHT;
stage.dataset.raceState = "loading";
animationFrame = window.requestAnimationFrame(animate);
void startRace();
