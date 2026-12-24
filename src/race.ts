import * as THREE from "three";
import "./race.css";

const WIDTH = 720;
const HEIGHT = 1280;
const FPS = 30;
const ASPECT = WIDTH / HEIGHT;
const FIXED_STEP = 1 / 120;
const TEST_MODE = new URLSearchParams(window.location.search).get("test") === "1";
const TEST_TIME_SCALE = 3;
const MAX_SUBSTEPS = TEST_MODE ? 96 : 10;
const GRAVITY = 9.81;
const ROLLING_FACTOR = 5 / 7;
const MARBLE_RADIUS = 0.82;
const LANE_OFFSET = 1.68;
const TRACK_HALF_WIDTH = 1.18;
const PATH_SPACING = TEST_MODE ? 0.15 : 0.08;
const MAX_SPEED = 26;
const MIN_PROGRESS_SPEED = 3.2;
const AIR_DRAG = 0.00115;

type TrackFrame = {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  side: THREE.Vector3;
  up: THREE.Vector3;
  distance: number;
};

type RunnerName = "AZURE" | "EMBER";
type RaceState = "loading" | "countdown" | "racing" | "finished";
type CameraMode = "duo" | "aerial";

type Runner = {
  name: RunnerName;
  color: string;
  accent: string;
  distance: number;
  speed: number;
  resistance: number;
  finishTime: number | null;
  samples: TrackFrame[];
  totalLength: number;
  mesh: THREE.Group;
  light: THREE.PointLight;
  travelled: number;
};

type RaceTestHooks = {
  getStats: () => Record<string, unknown>;
  getMarbles: () => Array<Record<string, unknown>>;
  getTrace: () => Array<Record<string, unknown>>;
};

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
const leaderLabel = required<HTMLSpanElement>("#race-leader");
const leaderTitle = required<HTMLSpanElement>("#race-leader-label");
const countdown = required<HTMLDivElement>("#race-countdown");
const finishPanel = required<HTMLDivElement>("#race-finish");
const winnerLabel = required<HTMLElement>("#race-winner");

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
renderer.toneMappingExposure = 1.16;
renderer.shadowMap.enabled = !TEST_MODE;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.domElement.className = "race-canvas";
renderer.domElement.setAttribute("aria-label", "Two visible marbles racing through a 3D portrait course");
stage.prepend(renderer.domElement);

const recordingCanvas = document.createElement("canvas");
recordingCanvas.width = WIDTH;
recordingCanvas.height = HEIGHT;
const recordingContext = recordingCanvas.getContext("2d");
if (!recordingContext) throw new Error("Could not create the Reel recording canvas.");

const scene = new THREE.Scene();
scene.background = new THREE.Color("#07111d");
scene.fog = new THREE.FogExp2("#07111d", 0.0021);

const camera = new THREE.OrthographicCamera(-8, 8, 14, -14, 0.1, 260);
camera.up.set(0, 1, 0);

const hemisphere = new THREE.HemisphereLight("#dceeff", "#172331", 1.45);
scene.add(hemisphere);

const keyLight = new THREE.DirectionalLight("#fff0d8", 2.25);
keyLight.position.set(-25, 38, 34);
keyLight.castShadow = !TEST_MODE;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 150;
keyLight.shadow.camera.left = -32;
keyLight.shadow.camera.right = 32;
keyLight.shadow.camera.top = 42;
keyLight.shadow.camera.bottom = -42;
keyLight.shadow.bias = -0.00012;
scene.add(keyLight);

const blueFill = new THREE.DirectionalLight("#67baff", 1.55);
blueFill.position.set(28, 18, 20);
scene.add(blueFill);

const warmRim = new THREE.DirectionalLight("#ffc987", 1.05);
warmRim.position.set(-8, 22, -44);
scene.add(warmRim);

const courseGroup = new THREE.Group();
courseGroup.name = "Broadcast marble course";
scene.add(courseGroup);

const decorationGroup = new THREE.Group();
decorationGroup.name = "Course structure and stage";
scene.add(decorationGroup);

const floorMaterial = new THREE.MeshPhysicalMaterial({
  color: "#83abc4",
  metalness: 0.12,
  roughness: 0.17,
  transparent: true,
  opacity: 0.18,
  depthWrite: false,
  clearcoat: 1,
  clearcoatRoughness: 0.075,
  side: THREE.DoubleSide
});

const edgeMaterial = new THREE.MeshPhysicalMaterial({
  color: "#e7f1f7",
  metalness: TEST_MODE ? 0.24 : 0.72,
  roughness: 0.22,
  clearcoat: 0.9,
  clearcoatRoughness: 0.12
});

const transparentRailMaterial = new THREE.MeshPhysicalMaterial({
  color: "#a6d9f4",
  metalness: 0.14,
  roughness: 0.14,
  transparent: true,
  opacity: 0.24,
  depthWrite: false,
  clearcoat: 1,
  clearcoatRoughness: 0.06
});

const undersideMaterial = new THREE.MeshStandardMaterial({
  color: "#2e465a",
  metalness: TEST_MODE ? 0.22 : 0.48,
  roughness: 0.4,
  transparent: true,
  opacity: 0.3,
  depthWrite: false
});

const blueAccentMaterial = new THREE.MeshStandardMaterial({
  color: "#168cff",
  emissive: "#0874dc",
  emissiveIntensity: 0.54,
  metalness: 0.34,
  roughness: 0.22,
  transparent: true,
  opacity: 0.62,
  depthWrite: false
});

const amberAccentMaterial = new THREE.MeshStandardMaterial({
  color: "#ffc45d",
  emissive: "#9a4b12",
  emissiveIntensity: 0.46,
  metalness: 0.38,
  roughness: 0.24,
  transparent: true,
  opacity: 0.62,
  depthWrite: false
});

const supportMaterial = new THREE.MeshStandardMaterial({
  color: "#8da5b6",
  metalness: TEST_MODE ? 0.2 : 0.48,
  roughness: 0.38,
  transparent: true,
  opacity: 0.24,
  depthWrite: false
});

const funnelMaterial = new THREE.MeshPhysicalMaterial({
  color: "#83abc4",
  metalness: 0.08,
  roughness: 0.2,
  transparent: true,
  opacity: 0.025,
  depthWrite: false,
  clearcoat: 0.72,
  side: THREE.DoubleSide
});

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = THREE.MathUtils.clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function appendCurve(
  target: THREE.Vector3[],
  curve: THREE.Curve<THREE.Vector3>,
  divisions: number
): void {
  const points = curve.getPoints(divisions);
  for (let i = target.length === 0 ? 0 : 1; i < points.length; i += 1) {
    const point = points[i]!;
    if (target.length === 0 || point.distanceToSquared(target[target.length - 1]!) > 1e-7) {
      target.push(point.clone());
    }
  }
}

function buildCentreline(): THREE.Vector3[] {
  const points: THREE.Vector3[] = [];

  // 01 — a long, tangent-controlled launch. The final control point makes
  // the marble enter the loop horizontally instead of hitting a sharp kink.
  const launch = new THREE.CubicBezierCurve3(
    new THREE.Vector3(-3.2, 24, 10),
    new THREE.Vector3(-3.2, 19, 3),
    new THREE.Vector3(2.6, 11.8, -9),
    new THREE.Vector3(5.0, 11.8, -9)
  );
  appendCurve(points, launch, 240);

  // 02 — a broad vertical loop in the camera-facing plane. The shape is
  // elliptical rather than a tight circle, keeping the top transition smooth.
  const loopCentre = new THREE.Vector3(5, 17, -9);
  const loopSteps = 520;
  for (let i = 1; i <= loopSteps; i += 1) {
    const theta = -Math.PI / 2 + (Math.PI * 2 * i) / loopSteps;
    const radiusX = 5.0 - 0.14 * Math.cos(theta);
    const radiusY = 5.2 - 0.22 * Math.max(0, Math.sin(theta));
    points.push(new THREE.Vector3(
      loopCentre.x + radiusX * Math.cos(theta),
      loopCentre.y + radiusY * Math.sin(theta),
      -9
    ));
  }

  // 03 — a broad quarter-turn moves the return arc into its own helix bay.
  const loopExit = new THREE.CubicBezierCurve3(
    new THREE.Vector3(5, 11.8, -9),
    new THREE.Vector3(6.8, 11.8, -9),
    new THREE.Vector3(8, 11.8, -11),
    new THREE.Vector3(8, 11.8, -14)
  );
  appendCurve(points, loopExit, 90);

  // 04 — two complete descending corkscrew turns around a clean central mast.
  // It remains open to the camera; there is no transparent roof or foreground cage.
  const helixCentreX = 13;
  const helixCentreZ = -14;
  const helixRadius = 5;
  const helixSteps = 700;
  for (let i = 1; i <= helixSteps; i += 1) {
    const t = i / helixSteps;
    const theta = Math.PI + Math.PI * 4 * t;
    points.push(new THREE.Vector3(
      helixCentreX + helixRadius * Math.cos(theta),
      THREE.MathUtils.lerp(11.8, 3.4, t),
      helixCentreZ + helixRadius * Math.sin(theta)
    ));
  }

  // 05 — three long, readable direction changes. These are spaced apart so
  // neither lane crosses the other or hides a marble behind a nearby wall.
  const switchbacks = new THREE.CatmullRomCurve3([
    new THREE.Vector3(8, 3.4, -14),
    new THREE.Vector3(8, 3.0, -18),
    new THREE.Vector3(4, 2.0, -22),
    new THREE.Vector3(-3, 1.0, -22),
    new THREE.Vector3(-8, 0.0, -18),
    new THREE.Vector3(-8, -1.0, -12),
    new THREE.Vector3(-4, -2.0, -8),
    new THREE.Vector3(3, -3.0, -9),
    new THREE.Vector3(8, -4.0, -14),
    new THREE.Vector3(8, -5.0, -20),
    new THREE.Vector3(4, -6.0, -24),
    new THREE.Vector3(2, -6.2, -25)
  ], false, "centripetal", 0.45);
  appendCurve(points, switchbacks, 520);

  // 06 — a smooth feed into a wide twin spiral. The two lanes gradually
  // converge only in the final section, creating a close photo-finish.
  const funnelFeed = new THREE.CubicBezierCurve3(
    new THREE.Vector3(2, -6.2, -25),
    new THREE.Vector3(1, -6.5, -25),
    new THREE.Vector3(0, -6.5, -25),
    new THREE.Vector3(0, -6.5, -25)
  );
  appendCurve(points, funnelFeed, 36);

  const funnelCentreX = 0;
  const funnelCentreZ = -31;
  const funnelSteps = 580;
  for (let i = 1; i <= funnelSteps; i += 1) {
    const t = i / funnelSteps;
    const theta = Math.PI / 2 + Math.PI * 5 * t;
    const radius = THREE.MathUtils.lerp(6, 0.62, t);
    points.push(new THREE.Vector3(
      funnelCentreX + radius * Math.cos(theta),
      -6.5 - 2.35 * t,
      funnelCentreZ + radius * Math.sin(theta)
    ));
  }

  // The finish chute is short and straight, with the gate across both lanes.
  appendCurve(points, new THREE.LineCurve3(
    new THREE.Vector3(0, -8.85, -31.62),
    new THREE.Vector3(4.2, -8.95, -31.62)
  ), 48);

  return points;
}

function measurePolyline(points: THREE.Vector3[]): { cumulative: number[]; length: number } {
  const cumulative = [0];
  for (let i = 1; i < points.length; i += 1) {
    cumulative.push(cumulative[i - 1]! + points[i]!.distanceTo(points[i - 1]!));
  }
  return { cumulative, length: cumulative[cumulative.length - 1]! };
}

function resamplePolyline(points: THREE.Vector3[], spacing: number): THREE.Vector3[] {
  const measured = measurePolyline(points);
  const output: THREE.Vector3[] = [];
  let segment = 0;

  for (let distance = 0; distance < measured.length; distance += spacing) {
    while (
      segment < measured.cumulative.length - 2
      && measured.cumulative[segment + 1]! < distance
    ) {
      segment += 1;
    }
    const startDistance = measured.cumulative[segment]!;
    const endDistance = measured.cumulative[segment + 1]!;
    const alpha = (distance - startDistance) / Math.max(1e-7, endDistance - startDistance);
    output.push(points[segment]!.clone().lerp(points[segment + 1]!, alpha));
  }

  output.push(points[points.length - 1]!.clone());
  return output;
}

function computeFrames(points: THREE.Vector3[]): TrackFrame[] {
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const before = points[Math.max(0, i - 1)]!;
    const after = points[Math.min(points.length - 1, i + 1)]!;
    tangents.push(after.clone().sub(before).normalize());
  }

  const frames: TrackFrame[] = [];
  const worldUp = new THREE.Vector3(0, 1, 0);
  let side = new THREE.Vector3().crossVectors(tangents[0]!, worldUp);

  if (side.lengthSq() < 1e-8) {
    side.set(1, 0, 0).addScaledVector(tangents[0]!, -tangents[0]!.x).normalize();
  } else {
    side.normalize();
  }

  let distance = 0;
  for (let i = 0; i < points.length; i += 1) {
    const tangent = tangents[i]!.clone();

    if (i > 0) {
      const previousTangent = tangents[i - 1]!;
      const axis = new THREE.Vector3().crossVectors(previousTangent, tangent);
      const axisLength = axis.length();

      if (axisLength > 1e-8) {
        axis.normalize();
        const angle = Math.atan2(
          axisLength,
          THREE.MathUtils.clamp(previousTangent.dot(tangent), -1, 1)
        );
        side.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, angle));
      }

      side.addScaledVector(tangent, -side.dot(tangent));
      if (side.lengthSq() < 1e-8) {
        side.copy(new THREE.Vector3().crossVectors(tangent, worldUp));
      }
      if (side.lengthSq() < 1e-8) side.set(1, 0, 0);
      side.normalize();
      distance += points[i]!.distanceTo(points[i - 1]!);
    }

    const up = new THREE.Vector3().crossVectors(side, tangent).normalize();
    frames.push({
      position: points[i]!.clone(),
      tangent,
      side: side.clone(),
      up,
      distance
    });
  }
  return frames;
}

function buildLaneFrames(centreline: THREE.Vector3[], sign: number): TrackFrame[] {
  const centreFrames = computeFrames(resamplePolyline(centreline, PATH_SPACING));
  const lanePoints = centreFrames.map((frame, index) => {
    const progress = index / Math.max(1, centreFrames.length - 1);
    const separation = LANE_OFFSET * (1 - smoothstep(0.88, 1, progress));
    return frame.position.clone().addScaledVector(frame.side, sign * separation);
  });
  return computeFrames(resamplePolyline(lanePoints, PATH_SPACING));
}

function sampleAtDistance(samples: TrackFrame[], distance: number): TrackFrame {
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
  const span = Math.max(1e-7, b.distance - a.distance);
  const alpha = THREE.MathUtils.clamp((safeDistance - a.distance) / span, 0, 1);
  const tangent = a.tangent.clone().lerp(b.tangent, alpha).normalize();
  const side = a.side.clone().lerp(b.side, alpha).normalize();
  const up = new THREE.Vector3().crossVectors(side, tangent).normalize();

  return {
    position: a.position.clone().lerp(b.position, alpha),
    tangent,
    side,
    up,
    distance: safeDistance
  };
}

function createTube(
  points: THREE.Vector3[],
  radius: number,
  material: THREE.Material,
  radialSegments = 8
): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
  const geometry = new THREE.TubeGeometry(
    curve,
    Math.max(120, Math.min(1800, points.length)),
    radius,
    radialSegments,
    false
  );
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = !TEST_MODE;
  mesh.receiveShadow = true;
  return mesh;
}

function makeLaneTrack(samples: TrackFrame[], accent: THREE.Material): void {
  const profile: Array<[number, number]> = [
    [-1.18, 0.32],
    [-1.08, 0.12],
    [-0.82, 0.015],
    [-0.42, -0.075],
    [0, -0.12],
    [0.42, -0.075],
    [0.82, 0.015],
    [1.08, 0.12],
    [1.18, 0.32]
  ];
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!;
    for (const [lateral, height] of profile) {
      const vertex = sample.position.clone()
        .addScaledVector(sample.side, lateral)
        .addScaledVector(sample.up, height);
      positions.push(vertex.x, vertex.y, vertex.z);
    }
  }

  const stride = profile.length;
  for (let i = 0; i < samples.length - 1; i += 1) {
    for (let j = 0; j < stride - 1; j += 1) {
      const a = i * stride + j;
      const b = a + stride;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const floor = new THREE.Mesh(geometry, floorMaterial);
  floor.castShadow = !TEST_MODE;
  floor.receiveShadow = true;
  courseGroup.add(floor);

  const outerRailA: THREE.Vector3[] = [];
  const outerRailB: THREE.Vector3[] = [];
  const accentRail: THREE.Vector3[] = [];

  for (const sample of samples) {
    outerRailA.push(
      sample.position.clone()
        .addScaledVector(sample.side, -1.08)
        .addScaledVector(sample.up, 0.33)
    );
    outerRailB.push(
      sample.position.clone()
        .addScaledVector(sample.side, 1.08)
        .addScaledVector(sample.up, 0.33)
    );
    accentRail.push(
      sample.position.clone()
        .addScaledVector(sample.side, -0.66)
        .addScaledVector(sample.up, 0.02)
    );
  }

  courseGroup.add(createTube(outerRailA, 0.075, transparentRailMaterial));
  courseGroup.add(createTube(outerRailB, 0.075, transparentRailMaterial));
  courseGroup.add(createTube(accentRail, 0.034, accent));

  const underPoints = samples.filter((_, index) => index % 3 === 0).map((sample) =>
    sample.position.clone().addScaledVector(sample.up, -0.28)
  );
  courseGroup.add(createTube(underPoints, 0.12, undersideMaterial, 7));
}

function makeFunnelBowl(): void {
  const radialSegments = 96;
  const rings = 26;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let ring = 0; ring <= rings; ring += 1) {
    const t = ring / rings;
    const radius = THREE.MathUtils.lerp(0.72, 7.2, t);
    const y = -9.25 + 2.55 * t * t;
    for (let segment = 0; segment <= radialSegments; segment += 1) {
      const theta = (segment / radialSegments) * Math.PI * 2;
      positions.push(
        radius * Math.cos(theta),
        y,
        -31 + radius * Math.sin(theta)
      );
    }
  }

  const row = radialSegments + 1;
  for (let ring = 0; ring < rings; ring += 1) {
    for (let segment = 0; segment < radialSegments; segment += 1) {
      const a = ring * row + segment;
      const b = a + row;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const bowl = new THREE.Mesh(geometry, funnelMaterial);
  bowl.position.y = 0;
  bowl.castShadow = !TEST_MODE;
  bowl.receiveShadow = true;
  decorationGroup.add(bowl);

  const drainRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.78, 0.11, 12, 64),
    transparentRailMaterial
  );
  drainRing.rotation.x = Math.PI / 2;
  drainRing.position.set(0, -9.12, -31);
  decorationGroup.add(drainRing);
}

function cylinderBetween(
  start: THREE.Vector3,
  end: THREE.Vector3,
  radius: number,
  material: THREE.Material
): THREE.Mesh {
  const direction = end.clone().sub(start);
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.9, radius, direction.length(), 10),
    material
  );
  mesh.position.copy(start).add(end).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  mesh.castShadow = !TEST_MODE;
  mesh.receiveShadow = true;
  return mesh;
}

function makeStageStructure(centreline: THREE.Vector3[]): void {
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(100, 110),
    new THREE.MeshStandardMaterial({
      color: "#06101c",
      metalness: 0.12,
      roughness: 0.88
    })
  );
  ground.name = "Stage backdrop ground";
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(4, -11.5, -17);
  ground.receiveShadow = true;
  decorationGroup.add(ground);

  const loopHalo = new THREE.Mesh(
    new THREE.TorusGeometry(6.35, 0.13, 12, 160),
    supportMaterial
  );
  loopHalo.position.set(5, 17, -10.6);
  decorationGroup.add(loopHalo);

  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.48, 0.72, 14, 24),
    supportMaterial
  );
  mast.position.set(13, 5.6, -14);
  mast.castShadow = !TEST_MODE;
  mast.receiveShadow = true;
  decorationGroup.add(mast);

  // Sparse supports sit behind the course and outside the marble sightline.
  for (let i = 120; i < centreline.length - 200; i += 220) {
    const point = centreline[i]!;
    if (point.y < -1 || point.y > 7) continue;
    const start = point.clone().add(new THREE.Vector3(0, -0.38, -1.45));
    const end = new THREE.Vector3(start.x, -10.9, start.z);
    if (start.y - end.y < 0.7) continue;
    decorationGroup.add(cylinderBetween(start, end, 0.085, supportMaterial));
    const foot = new THREE.Mesh(
      new THREE.BoxGeometry(0.72, 0.18, 0.72),
      undersideMaterial
    );
    foot.position.set(end.x, -10.92, end.z);
    decorationGroup.add(foot);
  }

  makeFunnelBowl();

  const beacon = new THREE.PointLight("#2b91ff", 28, 32, 2);
  beacon.position.set(13, 7, -14);
  decorationGroup.add(beacon);

  const finishLight = new THREE.PointLight("#ffbf69", 26, 22, 2);
  finishLight.position.set(0, -4, -31);
  decorationGroup.add(finishLight);
}

function makeFinishGate(samples: TrackFrame[]): void {
  // A low checkered strip marks the line without an overhead arch that can
  // cross the camera sightline or hide either marble in the photo finish.
  const finish = sampleAtDistance(samples, samples[samples.length - 1]!.distance - 0.8);
  const basis = new THREE.Matrix4().makeBasis(
    finish.side.clone(),
    finish.up.clone(),
    finish.tangent.clone()
  );
  const orientation = new THREE.Quaternion().setFromRotationMatrix(basis);

  for (let i = 0; i < 8; i += 1) {
    const checker = new THREE.Mesh(
      new THREE.BoxGeometry(0.25, 0.045, 0.16),
      i % 2 === 0 ? transparentRailMaterial : undersideMaterial
    );
    checker.position.copy(finish.position)
      .addScaledVector(finish.side, (i - 3.5) * 0.27)
      .addScaledVector(finish.up, 0.17);
    checker.quaternion.copy(orientation);
    checker.castShadow = !TEST_MODE;
    checker.receiveShadow = true;
    decorationGroup.add(checker);
  }
}

function makeMarble(name: RunnerName, color: string, accent: string): THREE.Group {
  const group = new THREE.Group();
  group.name = name + " marble";

  const sphereMaterial = new THREE.MeshPhysicalMaterial({
    color,
    metalness: TEST_MODE ? 0.14 : 0.62,
    roughness: 0.16,
    clearcoat: 1,
    clearcoatRoughness: 0.055
  });
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(MARBLE_RADIUS, 40, 32),
    sphereMaterial
  );
  sphere.castShadow = !TEST_MODE;
  sphere.receiveShadow = true;
  group.add(sphere);

  const stripeMaterial = new THREE.MeshStandardMaterial({
    color: accent,
    emissive: accent,
    emissiveIntensity: 0.48,
    metalness: 0.48,
    roughness: 0.16
  });

  const equator = new THREE.Mesh(
    new THREE.TorusGeometry(0.475, 0.061, 10, 64),
    stripeMaterial
  );
  equator.rotation.x = Math.PI / 2;
  group.add(equator);

  const meridian = new THREE.Mesh(
    new THREE.TorusGeometry(0.475, 0.048, 10, 64),
    edgeMaterial
  );
  meridian.rotation.y = Math.PI / 2;
  group.add(meridian);

  const highlight = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 16, 12),
    new THREE.MeshBasicMaterial({ color: "#ffffff" })
  );
  highlight.position.set(-0.18, 0.29, 0.33);
  group.add(highlight);

  // Draw racer meshes after the translucent track skins. Depth testing stays
  // enabled, so opaque blockers still work, but glass/alpha surfaces cannot
  // visually wash out or bury the two focal marbles.
  for (const child of group.children) {
    child.renderOrder = 20;
  }

  return group;
}

const centreline = buildCentreline();
const azureSamples = buildLaneFrames(centreline, -1);
const obsidianSamples = buildLaneFrames(centreline, 1);

makeLaneTrack(azureSamples, blueAccentMaterial);
makeLaneTrack(obsidianSamples, amberAccentMaterial);
makeStageStructure(centreline);
makeFinishGate(azureSamples);

const runners: Runner[] = [
  {
    name: "AZURE",
    color: "#168cff",
    accent: "#a8f1ff",
    distance: 0,
    speed: 0,
    resistance: 0.06,
    finishTime: null,
    samples: azureSamples,
    totalLength: azureSamples[azureSamples.length - 1]!.distance,
    mesh: makeMarble("AZURE", "#168cff", "#a8f1ff"),
    light: new THREE.PointLight("#238fff", 5.8, 12, 2),
    travelled: 0
  },
  {
    name: "EMBER",
    color: "#ff693d",
    accent: "#ffe2cb",
    distance: 0,
    speed: 0,
    resistance: 0.06,
    finishTime: null,
    samples: obsidianSamples,
    totalLength: obsidianSamples[obsidianSamples.length - 1]!.distance,
    mesh: makeMarble("EMBER", "#ff693d", "#ffe2cb"),
    light: new THREE.PointLight("#ff754d", 5.2, 12, 2),
    travelled: 0
  }
];

for (const runner of runners) {
  scene.add(runner.mesh, runner.light);
}

let raceState: RaceState = "loading";
let cameraMode: CameraMode = "duo";
let cameraTarget = new THREE.Vector3();
let raceElapsed = 0;
let firstFinishAt: number | null = null;
let winnerName: RunnerName | "" = "";
let winnerIndex = -1;
let physicsAccumulator = 0;
let physicsSteps = 0;
let countdownTimers: number[] = [];
let finishTimer: number | null = null;
let animationDisposed = false;
let previousFrame = performance.now();
let recorder: MediaRecorder | null = null;
let recordingStream: MediaStream | null = null;
let recordingChunks: BlobPart[] = [];
let recordingMime = "";
let trace: Array<{
  time: number;
  azure: number;
  obsidian: number;
  azureSpeed: number;
  obsidianSpeed: number;
}> = [];
const progressBins = [Array(24).fill(0) as number[], Array(24).fill(0) as number[]];

function marbleOffset(): number {
  return MARBLE_RADIUS - 0.12 + 0.035;
}

function runnerPosition(runner: Runner): THREE.Vector3 {
  const sample = sampleAtDistance(runner.samples, runner.distance);
  return sample.position.clone().addScaledVector(sample.up, marbleOffset());
}

function screenPosition(position: THREE.Vector3): { x: number; y: number; z: number } {
  const projected = position.clone().project(camera);
  return { x: projected.x, y: projected.y, z: projected.z };
}

function setCameraMode(next: CameraMode): void {
  cameraMode = next;
  cameraButton.textContent = cameraMode === "duo" ? "AERIAL VIEW" : "DUO CAMERA";
  cameraButton.setAttribute("aria-pressed", String(cameraMode === "aerial"));
}

function updateCamera(delta: number): void {
  const a = runnerPosition(runners[0]!);
  const b = runnerPosition(runners[1]!);
  const midpoint = a.clone().add(b).multiplyScalar(0.5);
  const target = midpoint.clone().add(new THREE.Vector3(0, 0.8, 0));
  const separation = a.distanceTo(b);

  // Broadcast camera: follow the pair from an elevated, off-course side angle.
  // Unlike a trailing camera this avoids looking through the loop and funnel
  // structures. The azimuth stays fixed; only the target translates.
  const duoOffset = new THREE.Vector3(-34, 23, 36);
  const aerialOffset = new THREE.Vector3(-26, 48, 42);
  const frameHeight = cameraMode === "duo"
    ? THREE.MathUtils.clamp(34 + Math.max(0, separation - 8) * 0.42, 34, 48)
    : 54;
  const desiredPosition = target.clone().add(
    cameraMode === "duo" ? duoOffset : aerialOffset
  );

  const alpha = 1 - Math.pow(0.00008, Math.max(delta, 0.001));
  cameraTarget.lerp(target, alpha);
  camera.position.lerp(desiredPosition, alpha);

  // Never bank with the track. The portrait horizon remains world-up.
  camera.up.set(0, 1, 0);
  camera.lookAt(cameraTarget);
  camera.top = frameHeight * 0.5;
  camera.bottom = -frameHeight * 0.5;
  camera.left = -frameHeight * ASPECT * 0.5;
  camera.right = frameHeight * ASPECT * 0.5;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

function resetSimulation(): void {
  raceElapsed = 0;
  physicsAccumulator = 0;
  physicsSteps = 0;
  firstFinishAt = null;
  winnerName = "";
  winnerIndex = -1;
  trace = [];
  progressBins[0]!.fill(0);
  progressBins[1]!.fill(0);

  for (const [index, runner] of runners.entries()) {
    runner.distance = 0;
    runner.speed = 0.7 + index * 0.1;
    runner.resistance = 0.052 + Math.random() * 0.025 + index * 0.004;
    runner.finishTime = null;
    runner.travelled = 0;
    const sample = sampleAtDistance(runner.samples, 0);
    runner.mesh.position.copy(sample.position).addScaledVector(sample.up, marbleOffset());
    runner.mesh.quaternion.identity();
    runner.light.position.copy(runner.mesh.position);
  }

  const startA = runnerPosition(runners[0]!);
  const startB = runnerPosition(runners[1]!);
  cameraTarget.copy(startA.add(startB).multiplyScalar(0.5));
  camera.position.copy(cameraTarget).add(new THREE.Vector3(-34, 23, 36));
  camera.up.set(0, 1, 0);
  camera.lookAt(cameraTarget);
  camera.top = 17;
  camera.bottom = -17;
  camera.left = -17 * ASPECT;
  camera.right = 17 * ASPECT;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

function setPhase(progress: number): string {
  if (progress < 0.13) return "LAUNCH RAMP";
  if (progress < 0.31) return "VERTICAL LOOP";
  if (progress < 0.55) return "DOUBLE CORKSCREW";
  if (progress < 0.79) return "BANKED SWITCHBACKS";
  if (progress < 0.98) return "TWIN SPIRAL";
  return "PHOTO FINISH";
}

function updateProgressUi(): void {
  const p0 = runners[0]!.distance / runners[0]!.totalLength;
  const p1 = runners[1]!.distance / runners[1]!.totalLength;
  const average = (p0 + p1) * 0.5;
  progressFill.style.width = (average * 100).toFixed(1) + "%";
  phaseLabel.textContent = setPhase(average);
  if (raceState === "finished") {
    leaderTitle.textContent = "WINNER";
    leaderLabel.textContent = winnerName || "NO FINISHER";
  } else {
    leaderTitle.textContent = "CURRENT LEAD";
    leaderLabel.textContent = p0 >= p1 ? runners[0]!.name : runners[1]!.name;
  }
  timerLabel.textContent = raceElapsed.toFixed(1) + "s";
  stage.dataset.progress = average.toFixed(4);
}

function stepPhysics(): void {
  if (raceState !== "racing") return;

  for (const [index, runner] of runners.entries()) {
    if (runner.finishTime !== null) continue;

    const current = sampleAtDistance(runner.samples, runner.distance);
    const gravityAlongTrack = -GRAVITY * current.tangent.y * ROLLING_FACTOR;
    const rollingResistance = runner.resistance * Math.sign(runner.speed || 1);
    const aerodynamicDrag = AIR_DRAG * runner.speed * Math.abs(runner.speed);
    const acceleration = gravityAlongTrack - rollingResistance - aerodynamicDrag;

    const before = runner.distance;
    // The course includes vertical loops and banked climbs. A small
    // arcade anti-stall floor preserves forward motion through those sections
    // so a runner cannot stop forever on a locally uphill segment.
    runner.speed = THREE.MathUtils.clamp(
      runner.speed + acceleration * FIXED_STEP,
      MIN_PROGRESS_SPEED,
      MAX_SPEED
    );
    runner.distance = Math.min(
      runner.totalLength,
      runner.distance + runner.speed * FIXED_STEP
    );

    const travelled = runner.distance - before;
    runner.travelled += travelled;

    const next = sampleAtDistance(runner.samples, runner.distance);
    runner.mesh.position.copy(next.position).addScaledVector(next.up, marbleOffset());

    if (travelled > 1e-7) {
      const rollingAxis = new THREE.Vector3().crossVectors(next.tangent, next.up).normalize();
      if (rollingAxis.lengthSq() > 0.5) {
        runner.mesh.rotateOnWorldAxis(rollingAxis, travelled / MARBLE_RADIUS);
      }
    }

    runner.light.position.copy(runner.mesh.position).add(new THREE.Vector3(0, 0.5, 0));

    const bin = Math.min(23, Math.floor((runner.distance / runner.totalLength) * 24));
    progressBins[index]![bin] += 1;

    if (runner.distance >= runner.totalLength - 0.002) {
      runner.finishTime = raceElapsed;
      if (firstFinishAt === null) {
        firstFinishAt = raceElapsed;
        winnerIndex = index;
        winnerName = runner.name;
      }
    }
  }

  raceElapsed += FIXED_STEP;
  physicsSteps += 1;

  if (TEST_MODE && physicsSteps % 12 === 0) {
    trace.push({
      time: Number(raceElapsed.toFixed(3)),
      azure: Number((runners[0]!.distance / runners[0]!.totalLength).toFixed(4)),
      obsidian: Number((runners[1]!.distance / runners[1]!.totalLength).toFixed(4)),
      azureSpeed: Number(runners[0]!.speed.toFixed(3)),
      obsidianSpeed: Number(runners[1]!.speed.toFixed(3))
    });
    if (trace.length > 120) trace.shift();
  }
}

function finishRace(): void {
  if (raceState === "finished") return;
  raceState = "finished";
  stage.dataset.raceState = raceState;
  stage.dataset.winner = winnerName;
  finishPanel.hidden = false;
  winnerLabel.textContent = winnerName || "NO FINISHER";
  winnerLabel.style.color = winnerIndex === 0 ? "#76c8ff" : "#ffc45d";
  phaseLabel.textContent = "PHOTO FINISH";
  leaderTitle.textContent = "WINNER";
  leaderLabel.textContent = winnerName || "NO FINISHER";
  recordStatus.textContent = winnerName
    ? winnerName + " wins · saving the Reel"
    : "Race ended without a finisher";
  if (recorder?.state === "recording") {
    finishTimer = window.setTimeout(() => stopRecording(), 2200);
  }
}

function updateRace(delta: number): void {
  if (raceState === "racing") {
    physicsAccumulator += delta * (TEST_MODE ? TEST_TIME_SCALE : 1);
    let substeps = 0;
    while (physicsAccumulator >= FIXED_STEP && substeps < MAX_SUBSTEPS) {
      stepPhysics();
      physicsAccumulator -= FIXED_STEP;
      substeps += 1;
    }

    const bothFinished = runners.every((runner) => runner.finishTime !== null);
    const finishWindowExpired = firstFinishAt !== null && raceElapsed - firstFinishAt > 8.0;
    const timeout = raceElapsed > 55;
    if (bothFinished || finishWindowExpired || timeout) finishRace();
  }

  updateCamera(delta);
  updateProgressUi();
  stage.dataset.physicsSteps = String(physicsSteps);
  stage.dataset.marble0Y = runners[0]!.mesh.position.y.toFixed(3);
  stage.dataset.marble1Y = runners[1]!.mesh.position.y.toFixed(3);
}

function releaseRace(): void {
  countdown.classList.remove("is-visible");
  raceState = "racing";
  stage.dataset.raceState = raceState;
  recordStatus.textContent = "Race live · gravity decides";
}

function startCountdown(): void {
  for (const timer of countdownTimers) window.clearTimeout(timer);
  countdownTimers = [];

  resetSimulation();
  raceState = "countdown";
  stage.dataset.raceState = raceState;
  stage.dataset.winner = "";
  finishPanel.hidden = true;
  progressFill.style.width = "0%";
  phaseLabel.textContent = "ON THE GRID";
  timerLabel.textContent = "0.0s";
  countdown.classList.add("is-visible");
  countdown.textContent = "3";

  const interval = TEST_MODE ? 180 : 720;
  countdownTimers.push(window.setTimeout(() => { countdown.textContent = "2"; }, interval));
  countdownTimers.push(window.setTimeout(() => { countdown.textContent = "1"; }, interval * 2));
  countdownTimers.push(window.setTimeout(() => { countdown.textContent = "GO"; }, interval * 3));
  countdownTimers.push(window.setTimeout(() => {
    countdownTimers = [];
    releaseRace();
  }, interval * 4));
}

function drawRecordingComposite(): void {
  const context = recordingContext!;
  context.drawImage(renderer.domElement, 0, 0, WIDTH, HEIGHT);
  context.save();

  context.fillStyle = "rgba(4, 11, 19, 0.8)";
  context.fillRect(24, 24, WIDTH - 48, 86);
  context.strokeStyle = "rgba(181, 211, 232, 0.24)";
  context.strokeRect(24, 24, WIDTH - 48, 86);

  context.textBaseline = "middle";
  context.textAlign = "left";
  context.fillStyle = "#f6faff";
  context.font = "900 28px Arial, sans-serif";
  context.fillText("MGP", 44, 52);
  context.fillStyle = "#7cc8ff";
  context.font = "800 14px Arial, sans-serif";
  context.fillText("01", 108, 54);

  context.textAlign = "right";
  context.fillStyle = "#dceaf6";
  context.font = "800 15px Arial, sans-serif";
  context.fillText(phaseLabel.textContent ?? "", 675, 52);

  context.fillStyle = "rgba(255,255,255,0.18)";
  context.fillRect(44, 84, 632, 5);
  const progress = Math.max(0, Math.min(1, Number.parseFloat(progressFill.style.width) / 100 || 0));
  const gradient = context.createLinearGradient(44, 0, 676, 0);
  gradient.addColorStop(0, "#168cff");
  gradient.addColorStop(1, "#ffc45d");
  context.fillStyle = gradient;
  context.fillRect(44, 84, 632 * progress, 5);

  if (countdown.classList.contains("is-visible")) {
    context.textAlign = "center";
    context.fillStyle = "#ffffff";
    context.shadowColor = "#58baff";
    context.shadowBlur = 34;
    context.font = "900 150px Arial, sans-serif";
    context.fillText(countdown.textContent ?? "", WIDTH / 2, HEIGHT / 2);
    context.shadowBlur = 0;
  }

  if (raceState === "finished") {
    context.fillStyle = "rgba(4, 11, 19, 0.92)";
    context.fillRect(76, 520, 568, 220);
    context.strokeStyle = "rgba(233, 244, 252, 0.5)";
    context.strokeRect(76, 520, 568, 220);
    context.textAlign = "center";
    context.fillStyle = "#c0d2e0";
    context.font = "800 18px Arial, sans-serif";
    context.fillText("THE WINNER", WIDTH / 2, 575);
    context.fillStyle = winnerIndex === 0 ? "#76c8ff" : "#ffc45d";
    context.font = "900 62px Arial, sans-serif";
    context.fillText(winnerName || "RACE COMPLETE", WIDTH / 2, 645);
    context.fillStyle = "#e4edf5";
    context.font = "800 14px Arial, sans-serif";
    context.fillText("FIRST THROUGH THE PHOTO FINISH", WIDTH / 2, 694);
  }

  context.textAlign = "center";
  context.fillStyle = "rgba(230, 240, 249, 0.72)";
  context.font = "800 13px Arial, sans-serif";
  context.fillText("DRAWN TO MOTION  ·  MARBLE GRAND PRIX", WIDTH / 2, 1252);
  context.restore();
}

function stopRecording(): void {
  if (finishTimer !== null) {
    window.clearTimeout(finishTimer);
    finishTimer = null;
  }
  if (recorder && recorder.state !== "inactive") recorder.stop();
}

function startRecording(): void {
  if (!("MediaRecorder" in window) || typeof recordingCanvas.captureStream !== "function") {
    recordStatus.textContent = "This browser cannot record video.";
    return;
  }

  const stream = recordingCanvas.captureStream(FPS);
  const supported = [
    "video/mp4;codecs=avc1.42E01E",
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm"
  ];
  const mimeType = supported.find((type) => MediaRecorder.isTypeSupported(type));
  if (!mimeType) {
    stream.getTracks().forEach((track) => track.stop());
    recordStatus.textContent = "No supported MP4 or WebM encoder was found.";
    return;
  }

  recordingStream = stream;
  recordingMime = mimeType;
  recordingChunks = [];

  recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 8_000_000
  });

  recorder.addEventListener("dataavailable", (event: BlobEvent) => {
    if (event.data.size > 0) recordingChunks.push(event.data);
  });

  recorder.addEventListener("stop", () => {
    const blob = new Blob(recordingChunks, { type: recordingMime });
    const url = URL.createObjectURL(blob);
    const extension = recordingMime.includes("mp4") ? "mp4" : "webm";
    const link = document.createElement("a");
    link.href = url;
    link.download = "marble-grand-prix-" + new Date().toISOString().replace(/[:.]/g, "-") + "." + extension;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);

    recordingStream?.getTracks().forEach((track) => track.stop());
    recordingStream = null;
    recordButton.classList.remove("is-recording");
    recordButton.querySelector("span")!.textContent = "Record Reel";
    recordStatus.textContent = "Reel exported · 720 × 1280 · " + extension.toUpperCase();
  });

  recorder.start(500);
  recordButton.classList.add("is-recording");
  recordButton.querySelector("span")!.textContent = "Stop & Save";
  recordStatus.textContent = "Recording the portrait race · 30 FPS";
}

function exposeTestHooks(): void {
  if (!TEST_MODE) return;
  const testWindow = window as Window & { __MARBLE_RACE_TEST__?: RaceTestHooks };

  testWindow.__MARBLE_RACE_TEST__ = {
    getStats: () => ({
      engine: "fixed-step-track-dynamics",
      mode: "constrained-rolling",
      state: raceState,
      winner: winnerName || null,
      courseLength: runners[0]!.totalLength,
      pathSamples: runners[0]!.samples.length,
      physicsSteps,
      visibleMarbles: runners.filter((runner) => {
        const ndc = screenPosition(runner.mesh.position);
        return Math.abs(ndc.x) < 0.9 && Math.abs(ndc.y) < 0.82 && ndc.z > -1 && ndc.z < 1;
      }).length,
      frameHeight: camera.top - camera.bottom,
      marbleDiameterPx: (MARBLE_RADIUS * 2 / (camera.top - camera.bottom)) * HEIGHT,
      cameraMode,
      cameraWorldUpAlignment: (() => {
        const viewDirection = new THREE.Vector3();
        camera.getWorldDirection(viewDirection);
        const projectedWorldUp = new THREE.Vector3(0, 1, 0)
          .addScaledVector(viewDirection, -viewDirection.y)
          .normalize();
        const actualCameraUp = new THREE.Vector3(0, 1, 0)
          .applyQuaternion(camera.quaternion)
          .normalize();
        return actualCameraUp.dot(projectedWorldUp);
      })(),
      unoccludedMarbles: runners.filter((runner) => {
        const targetPosition = runner.mesh.position.clone();
        const direction = targetPosition.clone().sub(camera.position);
        const targetDistance = direction.length();
        direction.normalize();
        // Stop short of the marble centre so its own contact trough does not
        // count as a blocker; transparent glass/acrylic track is see-through.
        const raycaster = new THREE.Raycaster(
          camera.position,
          direction,
          0.1,
          Math.max(0.1, targetDistance - MARBLE_RADIUS * 1.25)
        );
        const visibleCourseObjects = [
          ...courseGroup.children,
          ...decorationGroup.children
        ];
        const hits = raycaster.intersectObjects(visibleCourseObjects, true);
        const opaqueBlocker = hits.find((hit) => {
          // The distant stage floor is a backdrop, not an obstacle between
          // the camera and a racer; every other rendered course object counts.
          if (hit.object.name === "Stage backdrop ground") return false;
          const mesh = hit.object as THREE.Mesh;
          const material = mesh.material;
          const materials = Array.isArray(material) ? material : [material];
          return materials.some((entry) => !entry.transparent || entry.opacity >= 0.9);
        });
        return opaqueBlocker === undefined;
      }).length,
      progressBins: progressBins.map((bins) => bins.filter((value) => value > 0).length),
      courseAdherence: runners.map((runner) => {
        const sample = sampleAtDistance(runner.samples, runner.distance);
        const expected = sample.position.clone().addScaledVector(sample.up, marbleOffset());
        return runner.mesh.position.distanceTo(expected);
      })
    }),
    getMarbles: () => runners.map((runner) => {
      const ndc = screenPosition(runner.mesh.position);
      const sample = sampleAtDistance(runner.samples, runner.distance);
      const expected = sample.position.clone().addScaledVector(sample.up, marbleOffset());
      return {
        name: runner.name,
        x: runner.mesh.position.x,
        y: runner.mesh.position.y,
        z: runner.mesh.position.z,
        speed: runner.speed,
        radius: MARBLE_RADIUS,
        progress: runner.distance / runner.totalLength,
        distanceFromExpectedRollingCentre: runner.mesh.position.distanceTo(expected),
        visible: Math.abs(ndc.x) < 0.9 && Math.abs(ndc.y) < 0.82 && ndc.z > -1 && ndc.z < 1,
        screen: { x: ndc.x, y: ndc.y, z: ndc.z }
      };
    }),
    getTrace: () => trace.slice(-100)
  };
}

function animate(now: number): void {
  if (animationDisposed) return;
  const delta = Math.min(0.08, Math.max(0, (now - previousFrame) / 1000));
  previousFrame = now;

  updateRace(delta);
  renderer.render(scene, camera);
  if (recorder?.state === "recording") drawRecordingComposite();
}

recordButton.addEventListener("click", () => {
  if (recorder?.state === "recording") {
    stopRecording();
    return;
  }
  startRecording();
});

raceAgainButton.addEventListener("click", () => {
  stopRecording();
  startCountdown();
});

cameraButton.addEventListener("click", () => {
  setCameraMode(cameraMode === "duo" ? "aerial" : "duo");
});

window.addEventListener("beforeunload", () => {
  animationDisposed = true;
  for (const timer of countdownTimers) window.clearTimeout(timer);
  stopRecording();
  renderer.setAnimationLoop(null);
  renderer.dispose();
});

function boot(): void {
  stage.dataset.trackQuality = "broadcast-track-v1";
  stage.dataset.physicsEngine = "fixed-step-track-dynamics";
  stage.dataset.raceMode = "constrained-rolling";
  stage.dataset.courseLength = runners[0]!.totalLength.toFixed(1);
  stage.dataset.raceState = "loading";

  exposeTestHooks();
  resetSimulation();
  startCountdown();
  renderer.setAnimationLoop(animate);
}

boot();
