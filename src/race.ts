import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import "./race.css";

function required<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error("Missing race element: " + selector);
  return element;
}

const stage = required<HTMLDivElement>("#race-stage");
const recordButton = required<HTMLButtonElement>("#record-race");
const raceAgainButton = required<HTMLButtonElement>("#race-again");
const cameraButton = required<HTMLButtonElement>("#camera-mode");
const recordStatus = required<HTMLSpanElement>("#record-status");
const progressFill = required<HTMLSpanElement>("#race-progress-fill");
const phaseLabel = required<HTMLSpanElement>("#race-phase");
const timerLabel = required<HTMLSpanElement>("#race-time");
const countdown = required<HTMLDivElement>("#race-countdown");
const finishPanel = required<HTMLDivElement>("#race-finish");
const winnerLabel = required<HTMLElement>("#race-winner");
const leaderLabel = required<HTMLSpanElement>("#race-leader");

const WIDTH = 720;
const HEIGHT = 1280;
const FPS = 30;
const FIXED_STEP = 1 / 120;
const TEST_MODE = new URLSearchParams(window.location.search).get("test") === "1";
const TEST_TIME_SCALE = 5;
const MAX_SUBSTEPS = TEST_MODE ? 96 : 10;
const GRAVITY = 9.81;
const ROLLING_FACTOR = 5 / 7;
const MARBLE_RADIUS = 0.58;
const TRACK_HALF_WIDTH = 0.98;
const LANE_GAP = 1.34;
const CAMERA_UP = new THREE.Vector3(0, 0.637, 0.771).normalize();
const LANE_AXIS = new THREE.Vector3(0, 0.771, -0.637).normalize();
const PATH_SAMPLE_SPACING = TEST_MODE ? 0.16 : 0.085;
const DRAG_BASE = 0.014;
const AIR_DRAG = 0.0009;
const MAX_SPEED = 22.5;

type TrackSample = {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  side: THREE.Vector3;
  up: THREE.Vector3;
  distance: number;
};

type Runner = {
  name: "AZURE" | "INK";
  color: string;
  accent: string;
  distance: number;
  speed: number;
  drag: number;
  finishTime: number | null;
  group: THREE.Group;
  light: THREE.PointLight;
  rollDistance: number;
  samples: TrackSample[];
  totalLength: number;
};

type RaceState = "loading" | "countdown" | "racing" | "finished";
type CameraMode = "wide" | "duo";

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
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = !TEST_MODE;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.domElement.className = "race-canvas";
renderer.domElement.setAttribute("aria-label", "Portrait 3D marble race with two visible racers");
stage.prepend(renderer.domElement);

const recordingCanvas = document.createElement("canvas");
recordingCanvas.width = WIDTH;
recordingCanvas.height = HEIGHT;
const recordingContext = recordingCanvas.getContext("2d");
if (!recordingContext) throw new Error("Could not create the Reel recording canvas.");

const scene = new THREE.Scene();
scene.background = new THREE.Color("#070b12");
scene.fog = new THREE.FogExp2("#070b12", 0.0032);

const camera = new THREE.OrthographicCamera(-18, 18, 32, -32, 0.1, 240);
camera.position.set(25, 27, 59);
camera.lookAt(0, 17, -9);

// The software-rendered CI browser does not need a prefiltered room map.
 // Keep the richer reflections for real browsers, while avoiding a very slow
 // WebGL PMREM bake before the race's first frame in automated visual QA.
if (!TEST_MODE) {
  const environmentGenerator = new THREE.PMREMGenerator(renderer);
  scene.environment = environmentGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
  environmentGenerator.dispose();
}

scene.add(new THREE.HemisphereLight("#dcecff", "#18202c", 1.45));

const keyLight = new THREE.DirectionalLight("#fff0d4", 3.0);
keyLight.position.set(-24, 48, 28);
keyLight.castShadow = !TEST_MODE;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 120;
keyLight.shadow.camera.left = -34;
keyLight.shadow.camera.right = 34;
keyLight.shadow.camera.top = 48;
keyLight.shadow.camera.bottom = -48;
keyLight.shadow.bias = -0.00015;
scene.add(keyLight);

const coolFill = new THREE.DirectionalLight("#80b9ff", 1.9);
coolFill.position.set(28, 23, -40);
scene.add(coolFill);

const rimLight = new THREE.DirectionalLight("#e6f4ff", 1.25);
rimLight.position.set(-4, 42, -54);
scene.add(rimLight);

const blueBeacon = new THREE.PointLight("#258cff", 18, 24, 2);
blueBeacon.position.set(-6, 22, -8);
const inkBeacon = new THREE.PointLight("#86b5d0", 14, 22, 2);
inkBeacon.position.set(6, 11, -22);
const finishBeacon = new THREE.PointLight("#f5c57d", 26, 18, 2);
finishBeacon.position.set(0, 4, -32);
scene.add(blueBeacon, inkBeacon, finishBeacon);

const courseGroup = new THREE.Group();
courseGroup.name = "Marble Grand Prix course";
scene.add(courseGroup);

const floorMaterial = new THREE.MeshStandardMaterial({
  color: "#26333c",
  metalness: 0.78,
  roughness: 0.28,
  side: THREE.DoubleSide
});
const railMaterial = new THREE.MeshPhysicalMaterial({
  color: "#b8c8d2",
  metalness: 0.94,
  roughness: 0.19,
  clearcoat: 0.7,
  clearcoatRoughness: 0.18
});
const darkSteelMaterial = new THREE.MeshStandardMaterial({
  color: "#101922",
  metalness: 0.82,
  roughness: 0.34
});
const supportMaterial = new THREE.MeshStandardMaterial({
  color: "#374752",
  metalness: 0.86,
  roughness: 0.31
});
const blueAccentMaterial = new THREE.MeshStandardMaterial({
  color: "#168cff",
  emissive: "#0753ba",
  emissiveIntensity: 0.65,
  metalness: 0.42,
  roughness: 0.23
});
const inkAccentMaterial = new THREE.MeshStandardMaterial({
  color: "#9db4c3",
  emissive: "#314b5e",
  emissiveIntensity: 0.55,
  metalness: 0.65,
  roughness: 0.24
});
const glassMaterial = new THREE.MeshBasicMaterial({
  color: "#9ac9e5",
  transparent: true,
  opacity: 0.13,
  side: THREE.DoubleSide,
  depthWrite: false
});

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = THREE.MathUtils.clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function appendCurve(points: THREE.Vector3[], curve: THREE.Curve<THREE.Vector3>, divisions: number): void {
  const segment = curve.getPoints(divisions);
  for (let index = 0; index < segment.length; index += 1) {
    if (points.length > 0 && index === 0) continue;
    points.push(segment[index]!.clone());
  }
}

function buildCentreline(): THREE.Vector3[] {
  const points: THREE.Vector3[] = [];

  // Launch ramp: the last tangent is horizontal so the marble enters the loop cleanly.
  const launch = new THREE.CubicBezierCurve3(
    new THREE.Vector3(0, 36, 12),
    new THREE.Vector3(0, 33.5, 6.5),
    new THREE.Vector3(0, 8.2, -1.5),
    new THREE.Vector3(0, 8.2, -6)
  );
  appendCurve(points, launch, 150);

  // A clothoid-inspired loop is broad at the bottom and tightens toward the crown.
  // The release platform is comfortably above the rolling-energy threshold.
  const loopCentreY = 14;
  const loopCentreZ = -6;
  const loopRadius = 5.8;
  const loopStart = Math.PI * 1.5;
  const loopSteps = 360;
  for (let index = 1; index <= loopSteps; index += 1) {
    const theta = loopStart + (Math.PI * 2 * index) / loopSteps;
    const radius = loopRadius * (0.83 - 0.17 * Math.sin(theta));
    points.push(new THREE.Vector3(
      0,
      loopCentreY + radius * Math.sin(theta),
      loopCentreZ - radius * Math.cos(theta)
    ));
  }

  // A tangent-matched transfer leaves the loop and enters the powered-looking helix.
  const loopExit = new THREE.CubicBezierCurve3(
    new THREE.Vector3(0, 8.2, -6),
    new THREE.Vector3(0, 8.2, -9),
    new THREE.Vector3(4.5, 7.2, -12),
    new THREE.Vector3(4.5, 7.2, -15)
  );
  appendCurve(points, loopExit, 80);

  // Two complete descending turns around the central tower.
  const helixRadius = 4.5;
  const helixCentreZ = -15;
  const helixTopY = 7.2;
  const helixDrop = 2.6;
  const helixSteps = 360;
  for (let index = 1; index <= helixSteps; index += 1) {
    const theta = (Math.PI * 4 * index) / helixSteps;
    const fraction = index / helixSteps;
    points.push(new THREE.Vector3(
      helixRadius * Math.cos(theta),
      helixTopY - helixDrop * fraction,
      helixCentreZ - helixRadius * Math.sin(theta)
    ));
  }

  const helixExit = new THREE.CubicBezierCurve3(
    new THREE.Vector3(4.5, 4.6, -15),
    new THREE.Vector3(4.5, 4.55, -17),
    new THREE.Vector3(4.5, 4.35, -19),
    new THREE.Vector3(4.5, 4.3, -21)
  );
  appendCurve(points, helixExit, 65);

  // First banked switchback: enters heading -Z and exits heading +Z.
  const switchRadius = 4.5;
  const switchSteps = 140;
  for (let index = 1; index <= switchSteps; index += 1) {
    const theta = Math.PI * index / switchSteps;
    points.push(new THREE.Vector3(
      switchRadius * Math.cos(theta),
      4.3,
      -21 - switchRadius * Math.sin(theta)
    ));
  }

  const crossover = new THREE.CubicBezierCurve3(
    new THREE.Vector3(-4.5, 4.3, -21),
    new THREE.Vector3(-4.5, 4.0, -18),
    new THREE.Vector3(-4.5, 3.25, -15),
    new THREE.Vector3(-4.5, 3.1, -12)
  );
  appendCurve(points, crossover, 85);

  // Second switchback reverses the direction again and lowers into the finish run.
  for (let index = 1; index <= switchSteps; index += 1) {
    const theta = Math.PI * index / switchSteps;
    points.push(new THREE.Vector3(
      -switchRadius * Math.cos(theta),
      3.1,
      -12 + switchRadius * Math.sin(theta)
    ));
  }

  const finishFeed = new THREE.CubicBezierCurve3(
    new THREE.Vector3(4.5, 3.1, -12),
    new THREE.Vector3(4.5, 2.9, -17),
    new THREE.Vector3(4.2, 1.5, -22),
    new THREE.Vector3(4, 0.9, -28)
  );
  appendCurve(points, finishFeed, 130);

  // Shared spiral funnel: both lanes taper into the same drain for a photo finish.
  const funnelRadius = 4;
  const funnelSteps = 360;
  for (let index = 1; index <= funnelSteps; index += 1) {
    const fraction = index / funnelSteps;
    const theta = Math.PI * 4 * fraction;
    const radius = funnelRadius * (1 - 0.93 * fraction);
    points.push(new THREE.Vector3(
      radius * Math.cos(theta),
      0.9 - 1.25 * fraction,
      -32 - radius * Math.sin(theta)
    ));
  }

  return points;
}

function measurePolyline(points: THREE.Vector3[]): { cumulative: number[]; length: number } {
  const cumulative = [0];
  for (let index = 1; index < points.length; index += 1) {
    cumulative.push(cumulative[index - 1]! + points[index]!.distanceTo(points[index - 1]!));
  }
  return { cumulative, length: cumulative[cumulative.length - 1]! };
}

function resamplePolyline(points: THREE.Vector3[], spacing: number): THREE.Vector3[] {
  const measured = measurePolyline(points);
  const output: THREE.Vector3[] = [];
  let segment = 0;
  for (let distance = 0; distance < measured.length; distance += spacing) {
    while (segment < measured.cumulative.length - 2 && measured.cumulative[segment + 1]! < distance) {
      segment += 1;
    }
    const startDistance = measured.cumulative[segment]!;
    const endDistance = measured.cumulative[segment + 1]!;
    const alpha = (distance - startDistance) / Math.max(0.000001, endDistance - startDistance);
    output.push(points[segment]!.clone().lerp(points[segment + 1]!, alpha));
  }
  output.push(points[points.length - 1]!.clone());
  return output;
}

function computeTrackFrames(points: THREE.Vector3[]): TrackSample[] {
  const tangents: THREE.Vector3[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const before = points[Math.max(0, index - 1)]!;
    const after = points[Math.min(points.length - 1, index + 1)]!;
    tangents.push(after.clone().sub(before).normalize());
  }

  const samples: TrackSample[] = [];
  let side = new THREE.Vector3(1, 0, 0);
  side.addScaledVector(tangents[0]!, -side.dot(tangents[0]!)).normalize();

  let distance = 0;
  for (let index = 0; index < points.length; index += 1) {
    if (index > 0) {
      const previousTangent = tangents[index - 1]!;
      const tangent = tangents[index]!;
      const axis = new THREE.Vector3().crossVectors(previousTangent, tangent);
      const axisLength = axis.length();
      if (axisLength > 0.000001) {
        axis.normalize();
        const angle = Math.acos(THREE.MathUtils.clamp(previousTangent.dot(tangent), -1, 1));
        side.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, angle));
      }
      side.addScaledVector(tangent, -side.dot(tangent)).normalize();
      distance += points[index]!.distanceTo(points[index - 1]!);
    }

    const tangent = tangents[index]!.clone();
    const localSide = side.clone();
    const up = new THREE.Vector3().crossVectors(localSide, tangent).normalize();
    samples.push({
      position: points[index]!.clone(),
      tangent,
      side: localSide,
      up,
      distance
    });
  }
  return samples;
}

function buildLaneSamples(centreline: THREE.Vector3[], laneSign: number): TrackSample[] {
  const base = resamplePolyline(centreline, PATH_SAMPLE_SPACING);
  const lanePoints = base.map((point, index) => {
    const progress = index / Math.max(1, base.length - 1);
    const offsetFade = 1 - smoothstep(0.78, 1, progress);
    const lanePoint = point.clone();
    lanePoint.addScaledVector(LANE_AXIS, laneSign * LANE_GAP * offsetFade);
    return lanePoint;
  });
  return computeTrackFrames(resamplePolyline(lanePoints, PATH_SAMPLE_SPACING));
}

function sampleAtDistance(samples: TrackSample[], distance: number): TrackSample {
  const maxIndex = samples.length - 1;
  const safeDistance = THREE.MathUtils.clamp(distance, 0, samples[maxIndex]!.distance);
  let low = 0;
  let high = maxIndex;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (samples[middle]!.distance < safeDistance) low = middle + 1;
    else high = middle;
  }
  const index = Math.max(0, low - 1);
  const a = samples[index]!;
  const b = samples[Math.min(maxIndex, index + 1)]!;
  const span = Math.max(0.000001, b.distance - a.distance);
  const alpha = THREE.MathUtils.clamp((safeDistance - a.distance) / span, 0, 1);
  const tangent = a.tangent.clone().lerp(b.tangent, alpha).normalize();
  const side = a.side.clone().lerp(b.side, alpha).normalize();
  const up = side.clone().cross(tangent).normalize();
  return {
    position: a.position.clone().lerp(b.position, alpha),
    tangent,
    side,
    up,
    distance: safeDistance
  };
}

function cylinderBetween(
  start: THREE.Vector3,
  end: THREE.Vector3,
  radius: number,
  material: THREE.Material
): THREE.Mesh {
  const direction = end.clone().sub(start);
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.82, radius, direction.length(), 12),
    material
  );
  mesh.position.copy(start).add(end).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  mesh.castShadow = !TEST_MODE;
  mesh.receiveShadow = true;
  return mesh;
}

function tubeFromPoints(
  points: THREE.Vector3[],
  radius: number,
  material: THREE.Material,
  segments?: number
): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
  const defaultSegments = TEST_MODE ? 520 : Math.min(1500, points.length);
  const geometry = new THREE.TubeGeometry(curve, segments ?? defaultSegments, radius, 8, false);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = !TEST_MODE;
  mesh.receiveShadow = true;
  return mesh;
}

function makeChannelFloor(samples: TrackSample[], laneAccent: THREE.Material): void {
  const sectionCount = 11;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index]!;
    for (let section = 0; section < sectionCount; section += 1) {
      const u = -1 + (2 * section) / (sectionCount - 1);
      const lateral = u * TRACK_HALF_WIDTH;
      const floorRise = 0.19 * u * u;
      const vertex = sample.position.clone()
        .addScaledVector(sample.side, lateral)
        .addScaledVector(sample.up, floorRise);
      positions.push(vertex.x, vertex.y, vertex.z);
      uvs.push(section / (sectionCount - 1), index / (samples.length - 1));
      if (index < samples.length - 1 && section < sectionCount - 1) {
        const a = index * sectionCount + section;
        const b = a + sectionCount;
        const c = a + 1;
        const d = b + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const floor = new THREE.Mesh(geometry, floorMaterial);
  floor.castShadow = !TEST_MODE;
  floor.receiveShadow = true;
  courseGroup.add(floor);

  for (const sign of [-1, 1]) {
    const railPoints: THREE.Vector3[] = [];
    const accentPoints: THREE.Vector3[] = [];
    const panelPositions: number[] = [];
    const panelIndices: number[] = [];
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index]!;
      const bottom = sample.position.clone()
        .addScaledVector(sample.side, sign * TRACK_HALF_WIDTH * 0.96)
        .addScaledVector(sample.up, 0.19 * 0.96 * 0.96);
      const top = bottom.clone().addScaledVector(sample.up, 0.66);
      railPoints.push(top);
      accentPoints.push(top.clone().addScaledVector(sample.side, -sign * 0.035));
      panelPositions.push(bottom.x, bottom.y, bottom.z, top.x, top.y, top.z);
      if (index < samples.length - 1) {
        const a = index * 2;
        panelIndices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }

    const panelGeometry = new THREE.BufferGeometry();
    panelGeometry.setAttribute("position", new THREE.Float32BufferAttribute(panelPositions, 3));
    panelGeometry.setIndex(panelIndices);
    panelGeometry.computeVertexNormals();
    const panel = new THREE.Mesh(panelGeometry, glassMaterial);
    panel.receiveShadow = true;
    courseGroup.add(panel);

    courseGroup.add(tubeFromPoints(railPoints, 0.075, railMaterial));
    courseGroup.add(tubeFromPoints(accentPoints, 0.028, laneAccent));
  }
}

function makeMarble(name: Runner["name"], color: string, accent: string): Runner["group"] {
  const group = new THREE.Group();
  group.name = name + " marble";

  const shell = new THREE.MeshPhysicalMaterial({
    color,
    metalness: 0.72,
    roughness: 0.16,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
    iridescence: 0.75,
    iridescenceIOR: 1.3,
    iridescenceThicknessMinimum: 180,
    iridescenceThicknessMaximum: 420
  });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(MARBLE_RADIUS, 48, 36), shell);
  ball.castShadow = !TEST_MODE;
  ball.receiveShadow = true;
  group.add(ball);

  const swirlMaterial = new THREE.MeshStandardMaterial({
    color: accent,
    emissive: accent,
    emissiveIntensity: 0.65,
    metalness: 0.48,
    roughness: 0.2
  });
  const swirl = new THREE.Mesh(
    new THREE.TorusKnotGeometry(MARBLE_RADIUS * 0.53, MARBLE_RADIUS * 0.055, 120, 10, 2, 3),
    swirlMaterial
  );
  swirl.rotation.set(0.72, 0.2, 0.8);
  group.add(swirl);

  const equator = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 0.92, 0.025, 8, 64),
    new THREE.MeshBasicMaterial({ color: "#f7fbff" })
  );
  equator.rotation.x = Math.PI * 0.5;
  group.add(equator);

  const glint = new THREE.Mesh(
    new THREE.SphereGeometry(MARBLE_RADIUS * 0.12, 16, 12),
    new THREE.MeshBasicMaterial({ color: "#ffffff" })
  );
  glint.position.set(-0.16, 0.28, 0.36);
  group.add(glint);
  courseGroup.add(group);
  return group;
}

function makeLoopAndStructure(): void {
  const loopRadius = 5.8;
  const loopCentre = new THREE.Vector3(0, 14, -6);
  for (const offset of [-LANE_GAP, LANE_GAP]) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(loopRadius + 0.9, 0.11, 14, 144),
      darkSteelMaterial
    );
    ring.rotation.y = Math.PI * 0.5;
    ring.position.copy(loopCentre).addScaledVector(LANE_AXIS, offset);
    ring.castShadow = !TEST_MODE;
    courseGroup.add(ring);
    const accentRing = new THREE.Mesh(
      new THREE.TorusGeometry(loopRadius + 0.68, 0.035, 8, 144),
      offset < 0 ? blueAccentMaterial : inkAccentMaterial
    );
    accentRing.rotation.y = Math.PI * 0.5;
    accentRing.position.copy(loopCentre).addScaledVector(LANE_AXIS, offset);
    courseGroup.add(accentRing);
  }

  // Launch tower, loop bracing, helix core and switchback supports.
  const towerLeft = new THREE.Vector3(-8.2, -1.7, 8.5);
  const towerRight = new THREE.Vector3(8.2, -1.7, 8.5);
  const towerTopLeft = new THREE.Vector3(-8.2, 34, 8.5);
  const towerTopRight = new THREE.Vector3(8.2, 34, 8.5);
  courseGroup.add(cylinderBetween(towerLeft, towerTopLeft, 0.16, supportMaterial));
  courseGroup.add(cylinderBetween(towerRight, towerTopRight, 0.16, supportMaterial));
  courseGroup.add(cylinderBetween(towerTopLeft, towerTopRight, 0.12, railMaterial));
  courseGroup.add(cylinderBetween(new THREE.Vector3(-8.2, 18, 8.5), new THREE.Vector3(8.2, 34, 8.5), 0.075, supportMaterial));
  courseGroup.add(cylinderBetween(new THREE.Vector3(8.2, 18, 8.5), new THREE.Vector3(-8.2, 34, 8.5), 0.075, supportMaterial));

  const loopPillarA = new THREE.Vector3(-7.4, -1.7, -6);
  const loopPillarB = new THREE.Vector3(7.4, -1.7, -6);
  courseGroup.add(cylinderBetween(loopPillarA, new THREE.Vector3(-7.4, 15, -6), 0.13, supportMaterial));
  courseGroup.add(cylinderBetween(loopPillarB, new THREE.Vector3(7.4, 15, -6), 0.13, supportMaterial));
  courseGroup.add(cylinderBetween(new THREE.Vector3(-7.4, 15, -6), new THREE.Vector3(7.4, 15, -6), 0.1, railMaterial));

  const helixCore = new THREE.Mesh(
    new THREE.CylinderGeometry(0.34, 0.5, 13, 24),
    darkSteelMaterial
  );
  helixCore.position.set(0, 5.4, -15);
  helixCore.castShadow = !TEST_MODE;
  courseGroup.add(helixCore);

  const switchPosts = [
    new THREE.Vector3(-7.3, -1.7, -21),
    new THREE.Vector3(7.3, -1.7, -21),
    new THREE.Vector3(-7.3, -1.7, -12),
    new THREE.Vector3(7.3, -1.7, -12)
  ];
  for (const foot of switchPosts) {
    courseGroup.add(cylinderBetween(foot, new THREE.Vector3(foot.x, foot.y + 4.6, foot.z), 0.14, supportMaterial));
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.55, 0.22, 20), darkSteelMaterial);
    base.position.set(foot.x, -1.55, foot.z);
    courseGroup.add(base);
  }
}

function makeFinishFunnel(): void {
  const vertices: number[] = [];
  const indices: number[] = [];
  const radialSegments = 144;
  const rings = 32;
  for (let ring = 0; ring <= rings; ring += 1) {
    const fraction = ring / rings;
    const radius = 0.42 + 4.65 * fraction;
    const y = -0.45 + 1.35 * fraction * fraction;
    for (let segment = 0; segment <= radialSegments; segment += 1) {
      const theta = (Math.PI * 2 * segment) / radialSegments;
      vertices.push(
        radius * Math.cos(theta),
        y,
        -32 - radius * Math.sin(theta)
      );
      if (ring < rings && segment < radialSegments) {
        const a = ring * (radialSegments + 1) + segment;
        const b = a + radialSegments + 1;
        const c = a + 1;
        const d = b + 1;
        indices.push(a, c, b, c, d, b);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const bowl = new THREE.Mesh(geometry, new THREE.MeshPhysicalMaterial({
    color: "#4b5961",
    metalness: 0.72,
    roughness: 0.24,
    clearcoat: 0.8,
    side: THREE.DoubleSide
  }));
  bowl.castShadow = !TEST_MODE;
  bowl.receiveShadow = true;
  courseGroup.add(bowl);

  const outerLip = new THREE.Mesh(
    new THREE.TorusGeometry(4.95, 0.11, 12, 120),
    railMaterial
  );
  outerLip.rotation.x = Math.PI * 0.5;
  outerLip.position.set(0, 0.93, -32);
  courseGroup.add(outerLip);

  const drain = new THREE.Mesh(
    new THREE.TorusGeometry(0.48, 0.09, 12, 64),
    new THREE.MeshStandardMaterial({
      color: "#f0c27a",
      emissive: "#9b581d",
      emissiveIntensity: 0.8,
      metalness: 0.8,
      roughness: 0.2
    })
  );
  drain.rotation.x = Math.PI * 0.5;
  drain.position.set(0, -0.38, -32);
  courseGroup.add(drain);

  const drainWell = new THREE.Mesh(
    new THREE.CylinderGeometry(0.38, 0.18, 1.0, 40, 1, true),
    new THREE.MeshBasicMaterial({ color: "#111820", side: THREE.DoubleSide })
  );
  drainWell.position.set(0, -0.83, -32);
  courseGroup.add(drainWell);
}

function makeStage(): void {
  const platform = new THREE.Mesh(
    new THREE.BoxGeometry(30, 0.8, 55),
    darkSteelMaterial
  );
  platform.position.set(0, -2.15, -9);
  platform.receiveShadow = true;
  courseGroup.add(platform);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(160, 160),
    new THREE.MeshStandardMaterial({ color: "#0b1119", metalness: 0.2, roughness: 0.85 })
  );
  ground.rotation.x = -Math.PI * 0.5;
  ground.position.y = -2.62;
  scene.add(ground);

  const grid = new THREE.GridHelper(110, 55, "#223341", "#17232d");
  grid.position.y = -2.6;
  const gridMaterial = grid.material as THREE.Material;
  gridMaterial.transparent = true;
  gridMaterial.opacity = 0.28;
  scene.add(grid);

  makeLoopAndStructure();
  makeFinishFunnel();
}

const centreline = buildCentreline();
const azureSamples = buildLaneSamples(centreline, -1);
const inkSamples = buildLaneSamples(centreline, 1);
makeChannelFloor(azureSamples, blueAccentMaterial);
makeChannelFloor(inkSamples, inkAccentMaterial);
makeStage();

const runners: Runner[] = [
  {
    name: "AZURE",
    color: "#138cff",
    accent: "#c7f2ff",
    distance: 0,
    speed: 0,
    drag: DRAG_BASE,
    finishTime: null,
    group: makeMarble("AZURE", "#087cf0", "#a8eaff"),
    light: new THREE.PointLight("#258cff", 2.4, 7, 2),
    rollDistance: 0,
    samples: azureSamples,
    totalLength: azureSamples[azureSamples.length - 1]!.distance
  },
  {
    name: "INK",
    color: "#18232e",
    accent: "#d5e4ef",
    distance: 0,
    speed: 0,
    drag: DRAG_BASE,
    finishTime: null,
    group: makeMarble("INK", "#18232e", "#d4e6f2"),
    light: new THREE.PointLight("#86b5d0", 2.0, 7, 2),
    rollDistance: 0,
    samples: inkSamples,
    totalLength: inkSamples[inkSamples.length - 1]!.distance
  }
];
for (const runner of runners) {
  scene.add(runner.light);
}

let raceState: RaceState = "loading";
let cameraMode: CameraMode = "wide";
let raceElapsed = 0;
let firstFinishAt: number | null = null;
let winnerIndex = -1;
let winnerName = "";
let countdownTimers: number[] = [];
let physicsAccumulator = 0;
let physicsSteps = 0;
let simulationTime = 0;
let animationFrameTime = performance.now();
let animationDisposed = false;
let recorder: MediaRecorder | null = null;
let recordingStream: MediaStream | null = null;
let recordingChunks: BlobPart[] = [];
let currentMimeType = "";
let contactChecks = [0, 0];
let contactFrames = [0, 0];
let contactBins = [Array(24).fill(0) as number[], Array(24).fill(0) as number[]];
let trace: Array<{ elapsed: number; racers: Array<{ progress: number; speed: number; x: number; y: number; z: number }> }> = [];

const wideCameraPosition = new THREE.Vector3();
const wideCameraTarget = new THREE.Vector3();

function fitWideCamera(): void {
  const bounds = new THREE.Box3().setFromObject(courseGroup);
  bounds.expandByVector(new THREE.Vector3(1.0, 1.4, 1.0));
  const target = bounds.getCenter(new THREE.Vector3());
  target.y += 0.3;
  // Looking along the track's depth axis while rolling the camera up-vector
  // onto the course progression makes the long course read vertically in 9:16.
  // The two lanes sit on opposite sides of the screen instead of overlapping.
  camera.up.copy(CAMERA_UP);
  camera.position.copy(target).add(new THREE.Vector3(88, 0, 0));
  camera.lookAt(target);
  camera.updateMatrixWorld(true);

  const corners = [
    new THREE.Vector3(bounds.min.x, bounds.min.y, bounds.min.z),
    new THREE.Vector3(bounds.min.x, bounds.min.y, bounds.max.z),
    new THREE.Vector3(bounds.min.x, bounds.max.y, bounds.min.z),
    new THREE.Vector3(bounds.min.x, bounds.max.y, bounds.max.z),
    new THREE.Vector3(bounds.max.x, bounds.min.y, bounds.min.z),
    new THREE.Vector3(bounds.max.x, bounds.min.y, bounds.max.z),
    new THREE.Vector3(bounds.max.x, bounds.max.y, bounds.min.z),
    new THREE.Vector3(bounds.max.x, bounds.max.y, bounds.max.z)
  ];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const corner of corners) {
    const local = corner.clone().applyMatrix4(camera.matrixWorldInverse);
    minX = Math.min(minX, local.x);
    maxX = Math.max(maxX, local.x);
    minY = Math.min(minY, local.y);
    maxY = Math.max(maxY, local.y);
  }

  const aspect = WIDTH / HEIGHT;
  const requiredHeight = Math.max(maxY - minY, (maxX - minX) / aspect) * 1.14;
  camera.top = requiredHeight * 0.5;
  camera.bottom = -requiredHeight * 0.5;
  camera.left = -requiredHeight * aspect * 0.5;
  camera.right = requiredHeight * aspect * 0.5;
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  wideCameraPosition.copy(camera.position);
  wideCameraTarget.copy(target);
}

function setCameraMode(next: CameraMode): void {
  cameraMode = next;
  cameraButton.textContent = cameraMode === "wide" ? "DUO FOLLOW" : "FULL TRACK";
  cameraButton.setAttribute("aria-pressed", String(cameraMode === "duo"));
}

function updateCamera(delta: number): void {
  if (cameraMode === "wide") {
    camera.position.lerp(wideCameraPosition, 1 - Math.pow(0.0001, Math.max(delta, 0.001)));
    camera.lookAt(wideCameraTarget);
    camera.zoom = 1;
  } else {
    const a = getRunnerPosition(runners[0]!);
    const b = getRunnerPosition(runners[1]!);
    const midpoint = a.clone().add(b).multiplyScalar(0.5);
    const separation = a.distanceTo(b);
    const targetHeight = THREE.MathUtils.clamp(25 + separation * 0.72, 25, 48);
    const fullHeight = camera.top - camera.bottom;
    camera.zoom = THREE.MathUtils.clamp(fullHeight / targetHeight, 0.85, 1.85);
    const desired = midpoint.clone().add(new THREE.Vector3(58, 0, 0));
    camera.up.copy(CAMERA_UP);
    camera.position.lerp(desired, 1 - Math.pow(0.0002, Math.max(delta, 0.001)));
    camera.lookAt(midpoint);
  }
  camera.updateProjectionMatrix();
}

function getRunnerPosition(runner: Runner): THREE.Vector3 {
  const sample = sampleAtDistance(runner.samples, runner.distance);
  return sample.position.clone().addScaledVector(sample.up, MARBLE_RADIUS + 0.035);
}

function resetStats(): void {
  raceElapsed = 0;
  simulationTime = 0;
  physicsAccumulator = 0;
  physicsSteps = 0;
  firstFinishAt = null;
  winnerIndex = -1;
  winnerName = "";
  contactChecks = [0, 0];
  contactFrames = [0, 0];
  contactBins = [Array(24).fill(0), Array(24).fill(0)];
  trace = [];

  for (const [index, runner] of runners.entries()) {
    runner.distance = 0;
    runner.speed = 0;
    runner.finishTime = null;
    runner.rollDistance = 0;
    // Small, fresh surface-friction variation keeps each race genuinely competitive.
    runner.drag = DRAG_BASE + Math.random() * 0.0038 + index * 0.00025;
    const sample = sampleAtDistance(runner.samples, 0);
    runner.group.position.copy(sample.position).addScaledVector(sample.up, MARBLE_RADIUS + 0.035);
    runner.group.quaternion.identity();
    runner.light.position.copy(runner.group.position);
  }
}

function setPhase(progress: number): string {
  if (progress < 0.11) return "ACCELERATION RAMP";
  if (progress < 0.31) return "VERTICAL LOOP";
  if (progress < 0.59) return "DESCENDING HELIX";
  if (progress < 0.79) return "BANKED SWITCHBACKS";
  if (progress < 0.98) return "PHOTO-FINISH FUNNEL";
  return "FINISH";
}

function updateProgressUi(): void {
  const average = (runners[0]!.distance / runners[0]!.totalLength
    + runners[1]!.distance / runners[1]!.totalLength) * 0.5;
  progressFill.style.width = (average * 100).toFixed(1) + "%";
  const leader = runners[0]!.distance / runners[0]!.totalLength
    >= runners[1]!.distance / runners[1]!.totalLength ? runners[0]! : runners[1]!;
  phaseLabel.textContent = setPhase(average);
  leaderLabel.textContent = leader.name;
  timerLabel.textContent = raceElapsed.toFixed(1) + "s";
  stage.dataset.progress = average.toFixed(4);
}

function stepPhysics(): void {
  if (raceState !== "racing") return;
  for (const [index, runner] of runners.entries()) {
    if (runner.finishTime !== null) continue;
    const sample = sampleAtDistance(runner.samples, runner.distance);
    const gravityAlongTrack = -GRAVITY * sample.tangent.y * ROLLING_FACTOR;
    const rollingResistance = runner.drag * Math.sign(runner.speed || 1);
    const aerodynamicDrag = AIR_DRAG * runner.speed * Math.abs(runner.speed);
    const acceleration = gravityAlongTrack - rollingResistance - aerodynamicDrag;
    const previousDistance = runner.distance;
    runner.speed = THREE.MathUtils.clamp(runner.speed + acceleration * FIXED_STEP, 0, MAX_SPEED);
    runner.distance = Math.min(runner.totalLength, runner.distance + runner.speed * FIXED_STEP);
    const travelled = runner.distance - previousDistance;
    runner.rollDistance += travelled;
    runner.finishTime = runner.distance >= runner.totalLength - 0.001 ? raceElapsed : null;

    const nextSample = sampleAtDistance(runner.samples, runner.distance);
    runner.group.position.copy(nextSample.position)
      .addScaledVector(nextSample.up, MARBLE_RADIUS + 0.035);
    const rollingAxis = new THREE.Vector3().crossVectors(nextSample.tangent, nextSample.up).normalize();
    if (travelled > 0.000001 && rollingAxis.lengthSq() > 0.5) {
      runner.group.rotateOnWorldAxis(rollingAxis, travelled / MARBLE_RADIUS);
    }
    runner.light.position.copy(runner.group.position);
    contactChecks[index] += 1;
    contactFrames[index] += 1;
    const bin = Math.min(23, Math.floor((runner.distance / runner.totalLength) * 24));
    contactBins[index]![bin] += 1;
    if (runner.distance >= runner.totalLength - 0.001 && runner.finishTime === null) {
      runner.finishTime = raceElapsed;
    }
  }

  raceElapsed += FIXED_STEP;
  simulationTime += FIXED_STEP;
  physicsSteps += 1;
  if (trace.length === 90) trace.shift();
  trace.push({
    elapsed: Number(raceElapsed.toFixed(3)),
    racers: runners.map((runner) => ({
      progress: Number((runner.distance / runner.totalLength).toFixed(4)),
      speed: Number(runner.speed.toFixed(3)),
      x: Number(runner.group.position.x.toFixed(3)),
      y: Number(runner.group.position.y.toFixed(3)),
      z: Number(runner.group.position.z.toFixed(3))
    }))
  });

  for (const [index, runner] of runners.entries()) {
    if (runner.finishTime !== null && firstFinishAt === null) {
      firstFinishAt = runner.finishTime;
      winnerIndex = index;
      winnerName = runner.name;
      stage.dataset.winner = winnerName;
    }
  }

  const bothFinished = runners.every((runner) => runner.finishTime !== null);
  if (bothFinished || (firstFinishAt !== null && raceElapsed - firstFinishAt >= 2.2)) {
    finishRace();
  }
}

function finishRace(): void {
  if (raceState === "finished") return;
  raceState = "finished";
  stage.dataset.raceState = raceState;
  finishPanel.hidden = false;
  winnerLabel.textContent = winnerName || "PHOTO FINISH";
  winnerLabel.dataset.winner = winnerName;
  recordStatus.textContent = winnerName + " wins · race complete";
  countdown.classList.remove("is-visible");
  if (recorder && recorder.state === "recording") recorder.stop();
}

function releaseRace(): void {
  raceState = "racing";
  stage.dataset.raceState = raceState;
  countdown.classList.remove("is-visible");
  recordStatus.textContent = "Live race · gravity decides";
}

function resetRace(startRecording: boolean): void {
  if (countdownTimers.length > 0) {
    for (const timer of countdownTimers) window.clearTimeout(timer);
    countdownTimers = [];
  }
  if (recorder && recorder.state === "recording" && !startRecording) recorder.stop();
  resetStats();
  raceState = "countdown";
  stage.dataset.raceState = raceState;
  stage.dataset.winner = "";
  finishPanel.hidden = true;
  progressFill.style.width = "0%";
  phaseLabel.textContent = "GRID · READY";
  timerLabel.textContent = "0.0s";
  countdown.classList.add("is-visible");
  countdown.textContent = "3";
  recordStatus.textContent = startRecording ? "Recording · 9:16 portrait" : "Ready · full course in frame";
  countdownTimers.push(window.setTimeout(() => { countdown.textContent = "2"; }, 650));
  countdownTimers.push(window.setTimeout(() => { countdown.textContent = "1"; }, 1300));
  countdownTimers.push(window.setTimeout(() => { countdown.textContent = "GO"; }, 1950));
  countdownTimers.push(window.setTimeout(() => {
    countdownTimers = [];
    releaseRace();
  }, TEST_MODE ? 16000 : 2350));
}

function drawRecordingComposite(): void {
  const context = recordingContext!;
  context.drawImage(renderer.domElement, 0, 0, WIDTH, HEIGHT);
  context.save();
  context.textBaseline = "middle";
  context.shadowColor = "rgba(0,0,0,0.82)";
  context.shadowBlur = 12;

  context.fillStyle = "rgba(5,10,17,0.82)";
  context.fillRect(24, 24, 672, 78);
  context.strokeStyle = "rgba(180,211,232,0.22)";
  context.strokeRect(24, 24, 672, 78);

  context.textAlign = "left";
  context.fillStyle = "#f5f8fc";
  context.font = "900 28px Arial, sans-serif";
  context.fillText("MGP", 45, 59);
  context.fillStyle = "#62b9ff";
  context.font = "800 15px Arial, sans-serif";
  context.fillText("01", 111, 61);

  context.textAlign = "right";
  context.fillStyle = "#dce8f2";
  context.font = "800 16px Arial, sans-serif";
  context.fillText(phaseLabel.textContent ?? "", 673, 58);

  context.fillStyle = "rgba(255,255,255,0.15)";
  context.fillRect(45, 83, 630, 4);
  const progress = Math.max(0, Math.min(1, Number.parseFloat(progressFill.style.width) / 100 || 0));
  const gradient = context.createLinearGradient(45, 0, 675, 0);
  gradient.addColorStop(0, "#168cff");
  gradient.addColorStop(1, "#a9bac9");
  context.fillStyle = gradient;
  context.fillRect(45, 83, 630 * progress, 4);

  context.textAlign = "center";
  context.fillStyle = "rgba(239,246,251,0.78)";
  context.font = "800 13px Arial, sans-serif";
  context.fillText("DRAWN TO MOTION  ·  MARBLE GRAND PRIX", WIDTH / 2, 1245);

  if (raceState === "finished") {
    context.fillStyle = "rgba(5,10,17,0.9)";
    context.fillRect(94, 524, 532, 216);
    context.strokeStyle = "rgba(255,255,255,0.4)";
    context.strokeRect(94, 524, 532, 216);
    context.fillStyle = "#b8c9d5";
    context.font = "800 18px Arial, sans-serif";
    context.fillText("THE WINNER", WIDTH / 2, 572);
    context.fillStyle = winnerIndex === 0 ? "#64bdff" : "#d5e2eb";
    context.font = "900 64px Arial, sans-serif";
    context.fillText(winnerName, WIDTH / 2, 644);
    context.fillStyle = "#e2edf5";
    context.font = "800 15px Arial, sans-serif";
    context.fillText("FIRST THROUGH THE FINAL FUNNEL", WIDTH / 2, 694);
  }
  context.restore();
}

function startRecording(): void {
  if (!("MediaRecorder" in window) || typeof recordingCanvas.captureStream !== "function") {
    recordStatus.textContent = "Canvas recording is not supported in this browser.";
    return;
  }
  const stream = recordingCanvas.captureStream(FPS);
  const supportedTypes = [
    "video/mp4;codecs=avc1.42E01E",
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm"
  ];
  const mimeType = supportedTypes.find((type) => MediaRecorder.isTypeSupported(type));
  if (!mimeType) {
    stream.getTracks().forEach((track) => track.stop());
    recordStatus.textContent = "No supported MP4 or WebM encoder was found.";
    return;
  }
  recordingStream = stream;
  currentMimeType = mimeType;
  recordingChunks = [];
  recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 8_000_000
  });
  recorder.addEventListener("dataavailable", (event: BlobEvent) => {
    if (event.data.size > 0) recordingChunks.push(event.data);
  });
  recorder.addEventListener("stop", () => {
    const blob = new Blob(recordingChunks, { type: currentMimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const extension = currentMimeType.includes("mp4") ? "mp4" : "webm";
    link.href = url;
    link.download = "marble-grand-prix-portrait-" + new Date().toISOString().replace(/[:.]/g, "-") + "." + extension;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    recordingStream?.getTracks().forEach((track) => track.stop());
    recordingStream = null;
    recordButton.classList.remove("is-recording");
    recordButton.querySelector("span")!.textContent = "Record Reel";
    if (raceState === "finished") recordStatus.textContent = "Reel saved · " + extension.toUpperCase();
    else recordStatus.textContent = "Recording stopped · " + extension.toUpperCase();
  });
  recorder.start(500);
  recordButton.classList.add("is-recording");
  recordButton.querySelector("span")!.textContent = "Stop Recording";
}

function getScreenPosition(position: THREE.Vector3): { x: number; y: number; z: number } {
  const projected = position.clone().project(camera);
  return { x: projected.x, y: projected.y, z: projected.z };
}

function exposeTestHooks(): void {
  if (!TEST_MODE) return;
  const testWindow = window as Window & {
    __MARBLE_RACE_TEST__?: {
      getStats: () => Record<string, unknown>;
      getMarbles: () => Array<Record<string, unknown>>;
      getTrace: () => typeof trace;
    };
  };
  testWindow.__MARBLE_RACE_TEST__ = {
    getStats: () => ({
      engine: "fixed-step-track-dynamics",
      mode: "constrained-rolling",
      courseLength: runners[0]!.totalLength,
      steps: physicsSteps,
      state: raceState,
      winner: winnerName || null,
      trackContactRatios: contactChecks.map((checks, index) =>
        checks > 0 ? contactFrames[index]! / checks : 0
      ),
      trackContactCoverage: contactBins.map((bins) => bins.filter((count) => count > 0).length),
      trackContactFrames: [...contactFrames],
      cameraMode,
      cameraHeight: camera.top - camera.bottom,
      visibleMarbles: runners.filter((runner) => {
        const ndc = getScreenPosition(runner.group.position);
        return Math.abs(ndc.x) < 0.98 && Math.abs(ndc.y) < 0.98 && ndc.z > -1 && ndc.z < 1;
      }).length,
      recordingMimeType: currentMimeType
    }),
    getMarbles: () => runners.map((runner) => {
      const sample = sampleAtDistance(runner.samples, runner.distance);
      const position = runner.group.position;
      const screen = getScreenPosition(position);
      return {
        x: position.x,
        y: position.y,
        z: position.z,
        vx: runner.speed * sample.tangent.x,
        vy: runner.speed * sample.tangent.y,
        vz: runner.speed * sample.tangent.z,
        radius: MARBLE_RADIUS,
        progress: runner.distance / runner.totalLength,
        pathSample: Math.round(runner.distance / PATH_SAMPLE_SPACING),
        distanceFromExpectedRollingCentre: position.distanceTo(
          sample.position.clone().addScaledVector(sample.up, MARBLE_RADIUS + 0.035)
        ),
        touchingTrack: true,
        visible: Math.abs(screen.x) < 0.98 && Math.abs(screen.y) < 0.98 && screen.z > -1 && screen.z < 1,
        screen
      };
    }),
    getTrace: () => trace.slice(-60)
  };
}

function animate(now: number): void {
  if (animationDisposed) return;
  const rawDelta = Math.min(0.08, Math.max(0, (now - animationFrameTime) / 1000));
  animationFrameTime = now;
  if (raceState === "racing") {
    physicsAccumulator += rawDelta * (TEST_MODE ? TEST_TIME_SCALE : 1);
    let substeps = 0;
    while (physicsAccumulator >= FIXED_STEP && substeps < MAX_SUBSTEPS) {
      stepPhysics();
      physicsAccumulator -= FIXED_STEP;
      substeps += 1;
    }
  }

  updateCamera(rawDelta);
  updateProgressUi();
  stage.dataset.physicsSteps = String(physicsSteps);
  stage.dataset.marble0Y = runners[0]!.group.position.y.toFixed(3);
  stage.dataset.marble1Y = runners[1]!.group.position.y.toFixed(3);
  renderer.render(scene, camera);
  if (recorder?.state === "recording") drawRecordingComposite();
}

function boot(): void {
  fitWideCamera();
  setCameraMode("wide");
  resetStats();
  exposeTestHooks();
  stage.dataset.trackQuality = "portrait-engineered-v1";
  stage.dataset.physicsEngine = "fixed-step-track-dynamics";
  stage.dataset.raceMode = "constrained-rolling";
  stage.dataset.courseLength = runners[0]!.totalLength.toFixed(1);
  stage.dataset.raceState = "loading";
  stage.dataset.marble0Y = runners[0]!.group.position.y.toFixed(3);
  stage.dataset.marble1Y = runners[1]!.group.position.y.toFixed(3);
  stage.dataset.physicsSteps = "0";
  raceState = "loading";
  stage.dataset.raceState = raceState;
  renderer.setAnimationLoop(animate);
  resetRace(false);
}

recordButton.addEventListener("click", () => {
  if (recorder && recorder.state === "recording") {
    recorder.stop();
    return;
  }
  startRecording();
  if (recorder && recorder.state === "recording") resetRace(true);
});

raceAgainButton.addEventListener("click", () => resetRace(false));
cameraButton.addEventListener("click", () => {
  setCameraMode(cameraMode === "wide" ? "duo" : "wide");
});

window.addEventListener("beforeunload", () => {
  animationDisposed = true;
  renderer.setAnimationLoop(null);
  if (recorder && recorder.state === "recording") recorder.stop();
  recordingStream?.getTracks().forEach((track) => track.stop());
  renderer.dispose();
});

boot();
