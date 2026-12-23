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
const MARBLE_RADIUS = 0.36;
const TRACK_SEGMENTS = TEST_MODE ? 720 : 1080;
// The detailed channel and glass canopy remain smooth visual meshes. Rapier uses
// short, overlapping oriented floor/rail colliders for predictable rolling contact.
const SAMPLE_COUNT = TEST_MODE ? 1800 : 3000;

const renderer = new THREE.WebGLRenderer({
  antialias: !TEST_MODE,
  alpha: false,
  powerPreference: "high-performance",
  stencil: false,
  // Preserve only the QA canvas so automated visual review can export pixels
  // directly without waiting for a moving WebGL element to stabilise.
  preserveDrawingBuffer: TEST_MODE
});
renderer.setPixelRatio(1);
renderer.setSize(WIDTH, HEIGHT, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = !TEST_MODE;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.domElement.className = "race-canvas";
renderer.domElement.setAttribute("aria-label", "Physics-driven portrait marble race");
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
let trackColliderMeta = new Map<number, { index: number; surface: string }>();
let trackContactChecks = [0, 0];
let trackContactFrames = [0, 0];
let trackContactBins: number[][] = [Array(24).fill(0), Array(24).fill(0)];
let trackTouching = [false, false];
let raceTrace: Array<{ elapsed: number; marbles: Array<{ x: number; y: number; z: number; vx: number; vy: number; vz: number; progress: number; touchingTrack: boolean }> }> = [];
let marbleMeshes: THREE.Group[] = [];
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

const scene = new THREE.Scene();
scene.background = new THREE.Color("#111a20");
scene.fog = new THREE.FogExp2("#111a20", 0.0022);
scene.environmentIntensity = 0.8;

const camera = new THREE.PerspectiveCamera(56, WIDTH / HEIGHT, 0.1, 360);
camera.position.set(34, 70, 34);
camera.lookAt(0, 30, -44);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
pmrem.dispose();

scene.add(new THREE.HemisphereLight("#e3edf2", "#26313a", 1.05));
const keyLight = new THREE.DirectionalLight("#fff2d9", 2.7);
keyLight.position.set(-28, 66, 34);
keyLight.castShadow = !TEST_MODE;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 150;
keyLight.shadow.camera.left = -34;
keyLight.shadow.camera.right = 34;
keyLight.shadow.camera.top = 58;
keyLight.shadow.camera.bottom = -62;
keyLight.shadow.bias = -0.00015;
keyLight.shadow.normalBias = 0.035;
scene.add(keyLight);
const coolFill = new THREE.DirectionalLight("#8ab8d2", 1.05);
coolFill.position.set(28, 26, -92);
scene.add(coolFill);
const rimLight = new THREE.DirectionalLight("#d5e8f0", 0.9);
rimLight.position.set(0, 38, -126);
scene.add(rimLight);

const cyanGlow = new THREE.PointLight("#42dff0", 14, 24, 2);
const magentaGlow = new THREE.PointLight("#fa669c", 14, 24, 2);
const warmGlow = new THREE.PointLight("#d6a86e", 32, 34, 2);
scene.add(cyanGlow, magentaGlow, warmGlow);

const metal = new THREE.MeshPhysicalMaterial({
  color: "#7f8d94",
  metalness: 0.78,
  roughness: 0.29,
  clearcoat: 0.48,
  clearcoatRoughness: 0.25,
  side: THREE.DoubleSide
});
const darkSteel = new THREE.MeshStandardMaterial({
  color: "#202c34",
  metalness: 0.86,
  roughness: 0.34
});
const darkRubber = new THREE.MeshStandardMaterial({
  color: "#111a20",
  metalness: 0.16,
  roughness: 0.76
});
const edgeSteel = new THREE.MeshPhysicalMaterial({
  color: "#d1dadd",
  metalness: 0.96,
  roughness: 0.16,
  clearcoat: 0.8
});
const cyanAccent = new THREE.MeshStandardMaterial({
  color: "#7be8ef",
  metalness: 0.62,
  roughness: 0.2,
  emissive: "#146b73",
  emissiveIntensity: 0.34
});
const magentaAccent = new THREE.MeshStandardMaterial({
  color: "#f08aaa",
  metalness: 0.58,
  roughness: 0.22,
  emissive: "#70253e",
  emissiveIntensity: 0.32
});
const glass = new THREE.MeshPhysicalMaterial({
  color: "#d5e9ed",
  metalness: 0.02,
  roughness: 0.09,
  transmission: 0.48,
  thickness: 0.18,
  transparent: true,
  opacity: 0.2,
  depthWrite: false,
  side: THREE.DoubleSide
});
const floorMaterial = new THREE.MeshStandardMaterial({
  color: "#111a20",
  metalness: 0.22,
  roughness: 0.88
});

function vector(x: number, y: number, z: number): THREE.Vector3 {
  return new THREE.Vector3(x, y, z);
}

function appendSpline(target: THREE.Vector3[], coordinates: number[][], steps: number): void {
  const controls = coordinates.map(([x, y, z]) => vector(x!, y!, z!));
  const curve = new THREE.CatmullRomCurve3(controls, false, "centripetal", 0.48);
  const points = curve.getSpacedPoints(steps);
  for (let i = target.length === 0 ? 0 : 1; i < points.length; i += 1) {
    const point = points[i]!;
    if (target.length === 0 || point.distanceToSquared(target[target.length - 1]!) > 0.0004) {
      target.push(point.clone());
    }
  }
}

function appendParametric(
  target: THREE.Vector3[],
  steps: number,
  pointAt: (t: number) => THREE.Vector3
): void {
  for (let i = target.length === 0 ? 0 : 1; i <= steps; i += 1) {
    const point = pointAt(i / steps);
    if (target.length === 0 || point.distanceToSquared(target[target.length - 1]!) > 0.0004) {
      target.push(point);
    }
  }
}

/**
 * One deliberately authored course: banked launch, vertical loop, triple helix,
 * stacked switchbacks, a guarded vertical helix and a real concave finish bowl.
 * The points are joined into one arc-length-parameterised 3D path.
 */
const HELIX_RADIUS = 7;
const HELIX_CENTRE_X = 13.5;
const LAUNCH_END_Y = 33.65;
const LAUNCH_END_Z = -26.5;
const LAUNCH_GRADE = 0.7;
const LAUNCH_TRANSITION_RADIUS = 55;
const LAUNCH_TRANSITION_ANGLE = Math.atan(LAUNCH_GRADE);
const LOOP_BASE_Y = LAUNCH_END_Y
  + LAUNCH_TRANSITION_RADIUS * (Math.cos(LAUNCH_TRANSITION_ANGLE) - 1);
const LOOP_BASE_Z = LAUNCH_END_Z
  - LAUNCH_TRANSITION_RADIUS * Math.sin(LAUNCH_TRANSITION_ANGLE);
const LOOP_CENTRE_Y = LOOP_BASE_Y + 5.5;
const LOOP_CENTRE_Z = LOOP_BASE_Z;
const HELIX_CENTRE_Z = LOOP_BASE_Z - 2.5;
const HELIX_START_Y = LOOP_BASE_Y;
const HELIX_END_Y = 15;
const HELIX_ENTRY_X = HELIX_CENTRE_X - HELIX_RADIUS;

function buildCentreCurve(): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];

  // Keep the launch on one constant-grade plane. The previous multi-control
  // spline steepened into a convex drop, so both marbles briefly became
  // ballistic at speed instead of staying supported by the channel floor.
  appendParametric(points, 190, (t) => vector(
    0,
    THREE.MathUtils.lerp(62, LAUNCH_END_Y, t),
    THREE.MathUtils.lerp(14, LAUNCH_END_Z, t)
  ));

  // Match the launch-ramp tangent exactly, then flatten into the bottom of
  // the vertical loop through a broad 55-unit-radius circular transition.
  // This removes the old steep-to-flat kink that launched the marbles clear
  // of the floor immediately before the loop and dissipated their momentum.
  appendParametric(points, 240, (t) => {
    const angle = LAUNCH_TRANSITION_ANGLE * (1 - t);
    return vector(
      0,
      LAUNCH_END_Y
        + LAUNCH_TRANSITION_RADIUS
          * (Math.cos(LAUNCH_TRANSITION_ANGLE) - Math.cos(angle)),
      LAUNCH_END_Z
        + LAUNCH_TRANSITION_RADIUS
          * (Math.sin(angle) - Math.sin(LAUNCH_TRANSITION_ANGLE))
    );
  });

  // One complete 5.5-unit vertical loop. A smooth lateral ease moves its
  // exit into a separate bay while keeping entry and exit tangents aligned.
  const loopRadius = 5.5;
  const loopExitOffset = 6.5;
  appendParametric(points, 480, (t) => {
    const angle = Math.PI * 2 * t;
    const lateralEase = t * t * (3 - 2 * t);
    return vector(
      loopExitOffset * lateralEase,
      LOOP_CENTRE_Y - loopRadius * Math.cos(angle),
      LOOP_CENTRE_Z - loopRadius * Math.sin(angle)
    );
  });

  // The widened triple helix follows the loop exit in the separate bay.
  // This short, level connector preserves the loop's horizontal exit tangent.
  appendParametric(points, 70, (t) => vector(
    HELIX_ENTRY_X,
    HELIX_START_Y,
    THREE.MathUtils.lerp(LOOP_BASE_Z, HELIX_CENTRE_Z, t)
  ));

  appendParametric(points, 420, (t) => {
    const angle = Math.PI + Math.PI * 6 * t;
    return vector(
      HELIX_CENTRE_X + HELIX_RADIUS * Math.cos(angle),
      THREE.MathUtils.lerp(HELIX_START_Y, HELIX_END_Y, t),
      HELIX_CENTRE_Z + HELIX_RADIUS * Math.sin(angle)
    );
  });

  appendSpline(points, [
    [HELIX_ENTRY_X, HELIX_END_Y, HELIX_CENTRE_Z],
    [6.0, 14.2, -63],
    [3.2, 13.4, -68],
    [-1.5, 12.6, -72],
    [0, 11.6, -75],
    [7, 11, -73],
    [9, 10.4, -67],
    [9, 9.8, -61],
    [5, 9.3, -57],
    [0, 8.8, -56],
    [-5, 8.3, -58],
    [-9, 7.8, -63],
    [-9, 7.3, -70],
    [-5, 7.15, -77],
    [0, 7, -80]
  ], 250);

  appendSpline(points, [
    [0, 7, -80], [0, 6.9, -82], [-1.2, 6.8, -85],
    [-2.1, 7, -88], [-2.1, 7, -90]
  ], 70);

  appendParametric(points, 160, (t) => {
    const angle = Math.PI + Math.PI * 2 * t;
    return vector(
      2.1 * Math.cos(angle),
      7 - 3.3 * t,
      -90 + 2.1 * Math.sin(angle)
    );
  });

  appendSpline(points, [
    [-2.1, 3.7, -90], [-1.7, 3.55, -94],
    [-0.8, 3.35, -98], [0, 3.25, -102]
  ], 75);

  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.36);
}

const centreCurve = buildCentreCurve();
const centreLength = centreCurve.getLength();

type TransportedFrames = {
  tangents: THREE.Vector3[];
  sides: THREE.Vector3[];
  ups: THREE.Vector3[];
};

/**
 * Rotation-minimising track frames. The lateral axis is seeded by world-up
 * projected against the launch tangent, then parallel-transported along the
 * full 3D course. This keeps lane spacing lateral through vertical loops and
 * corkscrews instead of accidentally using a vertical Frenet binormal.
 */
function computeTransportedFrames(
  curve: THREE.CatmullRomCurve3,
  segments: number
): TransportedFrames {
  const tangents: THREE.Vector3[] = [];
  const sides: THREE.Vector3[] = [];
  const ups: THREE.Vector3[] = [];
  const worldUp = vector(0, 1, 0);
  const previousTangent = curve.getTangentAt(0).normalize();
  const side = new THREE.Vector3().crossVectors(previousTangent, worldUp);

  if (side.lengthSq() < 1e-8) {
    side.set(1, 0, 0).addScaledVector(previousTangent, -previousTangent.x).normalize();
  } else {
    side.normalize();
  }

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const tangent = curve.getTangentAt(t).normalize();
    if (i > 0) {
      const transport = new THREE.Quaternion().setFromUnitVectors(previousTangent, tangent);
      side.applyQuaternion(transport);
      side.addScaledVector(tangent, -side.dot(tangent));
      if (side.lengthSq() < 1e-8) {
        side.copy(new THREE.Vector3().crossVectors(tangent, worldUp));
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

// Bank the triple helix toward its centre. The unbanked RMF keeps the channels
// geometrically stable through vertical loops, but a fast descending helix also
// needs an inward-tilted rolling surface to resist centrifugal load.
function findCentreProgress(target: THREE.Vector3): number {
  let nearestIndex = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= SAMPLE_COUNT; i += 1) {
    const point = centreCurve.getPointAt(i / SAMPLE_COUNT);
    const distance = point.distanceToSquared(target);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestIndex = i;
    }
  }
  return nearestIndex / SAMPLE_COUNT;
}
function smoothStep01(value: number): number {
  const clamped = THREE.MathUtils.clamp(value, 0, 1);
  return clamped * clamped * (3 - 2 * clamped);
}
const helixStartProgress = findCentreProgress(vector(HELIX_ENTRY_X, HELIX_START_Y, HELIX_CENTRE_Z));
const helixEndProgress = findCentreProgress(vector(HELIX_ENTRY_X, HELIX_END_Y, HELIX_CENTRE_Z));
const helixBankAngle = THREE.MathUtils.degToRad(55);
for (let i = 0; i <= SAMPLE_COUNT; i += 1) {
  const progress = i / SAMPLE_COUNT;
  const bankIn = smoothStep01((progress - (helixStartProgress - 0.035)) / 0.07);
  const bankOut = 1 - smoothStep01((progress - (helixEndProgress - 0.035)) / 0.07);
  const angle = helixBankAngle * bankIn * bankOut;
  if (angle <= 1e-5) continue;
  const side = centreFrames.sides[i]!;
  const up = centreFrames.ups[i]!;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  centreFrames.sides[i] = side.clone().multiplyScalar(cosine).addScaledVector(up, -sine);
  centreFrames.ups[i] = up.clone().multiplyScalar(cosine).addScaledVector(side, sine);
}

const laneSigns = [-1, 1];
const START_SAMPLE_INDEX = Math.max(1, Math.floor(SAMPLE_COUNT * 0.012));

function buildRollingSamples(sign: number): THREE.Vector3[] {
  const samples: THREE.Vector3[] = [];
  for (let i = 0; i <= SAMPLE_COUNT; i += 1) {
    const point = centreCurve.getPointAt(i / SAMPLE_COUNT);
    point
      .addScaledVector(centreFrames.sides[i]!, sign * 1.25)
      .addScaledVector(centreFrames.ups[i]!, 0.12 + MARBLE_RADIUS - 0.006);
    samples.push(point);
  }
  return samples;
}

type ChannelBuild = {
  geometry: THREE.BufferGeometry;
  coverGeometry: THREE.BufferGeometry;
  samples: THREE.Vector3[];
};

function buildChannel(sign: number): ChannelBuild {
  const segments = TRACK_SEGMENTS;
  // Use the same frame field as the marble rolling samples. Independently
  // transporting frames at a different tessellation count can twist/offset
  // the collision mesh from the physical sphere path at tight vertical bends.
  const frames = centreFrames;
  // Wide polished floor with substantial side walls. The 1.22-unit floor
  // gives each 0.72-unit marble clearance, while 1.26-unit walls retain
  // high-speed racers through the loop and steep bank transitions.
  const profile: Array<[number, number]> = [
    [-0.94, -0.25], [-1.02, 0.65], [-0.86, 1.30], [-0.67, 1.38],
    [-0.61, 0.12], [0.61, 0.12], [0.67, 1.38], [0.86, 1.30],
    [1.02, 0.65], [0.94, -0.25], [0.70, -0.36], [0.61, -0.08],
    [-0.61, -0.08], [-0.70, -0.36]
  ];
  const positions: number[] = [];
  const indices: number[] = [];
  const samples: THREE.Vector3[] = [];
  const count = profile.length;

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const centrePoint = centreCurve.getPointAt(t);
    const frameIndex = Math.round(t * SAMPLE_COUNT);
    const normal = frames.ups[frameIndex]!;
    const side = frames.sides[frameIndex]!;
    const point = centrePoint.clone().addScaledVector(side, sign * 1.25);
    samples.push(point.clone().addScaledVector(normal, 0.12 + MARBLE_RADIUS - 0.006));
    for (const [sideOffset, normalOffset] of profile) {
      const vertex = point.clone()
        .addScaledVector(side, sideOffset)
        .addScaledVector(normal, normalOffset);
      positions.push(vertex.x, vertex.y, vertex.z);
    }
  }

  for (let i = 0; i < segments; i += 1) {
    for (let j = 0; j < count; j += 1) {
      const next = (j + 1) % count;
      const a = i * count + j;
      const b = (i + 1) * count + j;
      const c = i * count + next;
      const d = (i + 1) * count + next;
      // Reverse the longitudinal/profile winding so the channel's inner
      // rolling face is front-facing for Rapier's one-sided triangle mesh.
      indices.push(a, c, b, c, d, b);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  // A transparent domed roof completes the open gutter into a contained race
  // tube. Its triangles face inward/downward so the Rapier one-sided trimesh
  // catches a marble that rises against the glass without relying on teleporting
  // or a scripted path.
  const coverProfile: Array<[number, number]> = [
    [-0.67, 1.38], [-0.58, 1.56], [-0.40, 1.70], [-0.20, 1.78],
    [0, 1.82], [0.20, 1.78], [0.40, 1.70], [0.58, 1.56], [0.67, 1.38]
  ];
  const coverPositions: number[] = [];
  const coverIndices: number[] = [];
  const coverCount = coverProfile.length;
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const centrePoint = centreCurve.getPointAt(t);
    const frameIndex = Math.round(t * SAMPLE_COUNT);
    const normal = frames.ups[frameIndex]!;
    const side = frames.sides[frameIndex]!;
    const point = centrePoint.clone().addScaledVector(side, sign * 1.25);
    for (const [sideOffset, normalOffset] of coverProfile) {
      const vertex = point.clone()
        .addScaledVector(side, sideOffset)
        .addScaledVector(normal, normalOffset);
      coverPositions.push(vertex.x, vertex.y, vertex.z);
    }
  }
  for (let i = 0; i < segments; i += 1) {
    for (let j = 0; j < coverCount - 1; j += 1) {
      const a = i * coverCount + j;
      const b = (i + 1) * coverCount + j;
      const c = a + 1;
      const d = b + 1;
      // tangent × side points inward/downward from the roof surface.
      coverIndices.push(a, b, c, b, d, c);
    }
  }
  const coverGeometry = new THREE.BufferGeometry();
  coverGeometry.setAttribute("position", new THREE.Float32BufferAttribute(coverPositions, 3));
  coverGeometry.setIndex(coverIndices);
  coverGeometry.computeVertexNormals();
  coverGeometry.computeBoundingSphere();

  return { geometry, coverGeometry, samples };
}

const trackGroup = new THREE.Group();
trackGroup.name = "Marble Grand Prix · engineered multi-stage course";
scene.add(trackGroup);

const channelBuilds = laneSigns.map((sign) => buildChannel(sign));
laneSamples = laneSigns.map((sign) => buildRollingSamples(sign));

const laneMaterials = [cyanAccent, magentaAccent];
channelBuilds.forEach((build, index) => {
  const surface = new THREE.Mesh(build.geometry, metal);
  surface.castShadow = true;
  surface.receiveShadow = true;
  surface.name = index === 0 ? "Cyan machined race channel" : "Magenta machined race channel";
  trackGroup.add(surface);

  const cover = new THREE.Mesh(build.coverGeometry, glass);
  cover.name = index === 0 ? "Cyan transparent safety canopy" : "Magenta transparent safety canopy";
  cover.castShadow = false;
  cover.receiveShadow = false;
  trackGroup.add(cover);
});

function makeEdgeCurve(laneSign: number, edgeSign: number): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 420; i += 1) {
    const t = i / 420;
    const frameIndex = Math.round(t * SAMPLE_COUNT);
    const point = centreCurve.getPointAt(t)
      .addScaledVector(centreFrames.sides[frameIndex]!, laneSign * 1.25)
      .addScaledVector(centreFrames.ups[frameIndex]!, 0.45)
      .addScaledVector(centreFrames.sides[frameIndex]!, edgeSign * 0.60);
    points.push(point);
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.35);
}

laneSigns.forEach((laneSign, laneIndex) => {
  for (const edgeSign of [-1, 1]) {
    const accent = new THREE.Mesh(
      new THREE.TubeGeometry(makeEdgeCurve(laneSign, edgeSign), 840, 0.045, 8, false),
      laneMaterials[laneIndex]!
    );
    accent.castShadow = true;
    trackGroup.add(accent);
  }
});

function makeFunnelGeometry(): THREE.BufferGeometry {
  const radialSegments = 96;
  const rings = 36;
  const outerRadius = 4.2;
  const innerRadius = 0.72;
  const vertices: number[] = [];
  const indices: number[] = [];
  const centre = vector(0, 0.5, -106);
  for (let ring = 0; ring <= rings; ring += 1) {
    const radius = THREE.MathUtils.lerp(innerRadius, outerRadius, ring / rings);
    const y = centre.y + Math.pow(radius / outerRadius, 2) * 2.9;
    for (let i = 0; i <= radialSegments; i += 1) {
      const angle = (i / radialSegments) * Math.PI * 2;
      vertices.push(
        centre.x + radius * Math.cos(angle),
        y,
        centre.z + radius * Math.sin(angle)
      );
    }
  }
  for (let ring = 0; ring < rings; ring += 1) {
    for (let i = 0; i < radialSegments; i += 1) {
      const a = ring * (radialSegments + 1) + i;
      const b = a + radialSegments + 1;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

const funnelGeometry = makeFunnelGeometry();
const funnelMaterial = new THREE.MeshPhysicalMaterial({
  color: "#5b6871",
  metalness: 0.86,
  roughness: 0.2,
  clearcoat: 0.7,
  side: THREE.DoubleSide
});
const funnel = new THREE.Mesh(funnelGeometry, funnelMaterial);
funnel.receiveShadow = true;
funnel.castShadow = true;
funnel.name = "Concave metal winner funnel";
scene.add(funnel);

const funnelOuterRim = new THREE.Mesh(
  new THREE.TorusGeometry(4.2, 0.14, 16, 128),
  edgeSteel
);
funnelOuterRim.rotation.x = Math.PI / 2;
funnelOuterRim.position.set(0, 3.4, -106);
funnelOuterRim.castShadow = true;
scene.add(funnelOuterRim);
const funnelInnerRim = new THREE.Mesh(
  new THREE.TorusGeometry(0.72, 0.09, 14, 96),
  cyanAccent
);
funnelInnerRim.rotation.x = Math.PI / 2;
funnelInnerRim.position.set(0, 0.5, -106);
scene.add(funnelInnerRim);
const funnelHalo = new THREE.Mesh(
  new THREE.TorusGeometry(2.55, 0.035, 8, 128),
  edgeSteel
);
funnelHalo.rotation.x = Math.PI / 2;
funnelHalo.position.set(0, 2.0, -106);
scene.add(funnelHalo);

/* The vertical spiral has a real protective transparent tube around it. */
const dropAxis = new THREE.LineCurve3(vector(0, 7.2, -90), vector(0, 3.55, -90));
const dropGlass = new THREE.Mesh(
  new THREE.TubeGeometry(dropAxis, 72, 3.05, 32, false),
  glass
);
dropGlass.castShadow = true;
dropGlass.receiveShadow = true;
scene.add(dropGlass);

const loopBrace = new THREE.Mesh(
  new THREE.TorusGeometry(5.8, 0.085, 12, 240),
  darkSteel
);
loopBrace.rotation.y = Math.PI / 2;
loopBrace.position.set(3.25, LOOP_CENTRE_Y, LOOP_CENTRE_Z);
loopBrace.castShadow = true;
scene.add(loopBrace);

const helixCore = new THREE.Mesh(
  new THREE.CylinderGeometry(0.52, 0.64, 14, 32),
  darkSteel
);
helixCore.position.set(HELIX_CENTRE_X, 20, HELIX_CENTRE_Z);
helixCore.castShadow = true;
helixCore.receiveShadow = true;
scene.add(helixCore);
for (let i = 0; i < 8; i += 1) {
  const collar = new THREE.Mesh(
    new THREE.TorusGeometry(0.72, 0.055, 10, 48),
    edgeSteel
  );
  collar.rotation.x = Math.PI / 2;
  collar.position.set(HELIX_CENTRE_X, 14.5 + i * 1.5, HELIX_CENTRE_Z);
  scene.add(collar);
}

/* Large structural frames establish a coherent machine rather than floating track. */
const structure = new THREE.Group();
scene.add(structure);
const supportPositions = [-14, -43, -72, -99];
for (const z of supportPositions) {
  for (const x of [-13, 13]) {
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.3, 47, 16),
      darkSteel
    );
    post.position.set(x, 19.25, z);
    post.castShadow = true;
    post.receiveShadow = true;
    structure.add(post);

    const foot = new THREE.Mesh(
      new THREE.BoxGeometry(1.4, 0.26, 1.4),
      darkSteel
    );
    foot.position.set(x, -4.25, z);
    structure.add(foot);

    const anchor = new THREE.Mesh(
      new THREE.BoxGeometry(0.72, 0.12, 0.72),
      edgeSteel
    );
    anchor.position.set(x, -4.08, z);
    structure.add(anchor);
  }
  const beam = new THREE.Mesh(
    new THREE.BoxGeometry(26.4, 0.34, 0.44),
    darkSteel
  );
  beam.position.set(0, 42.5, z);
  beam.castShadow = true;
  structure.add(beam);

  for (const side of [-1, 1]) {
    const brace = new THREE.Mesh(
      new THREE.CylinderGeometry(0.075, 0.075, 1, 10),
      edgeSteel
    );
    const from = vector(side * 13, 8, z);
    const to = vector(side * 4, 42.4, z);
    brace.position.copy(from).add(to).multiplyScalar(0.5);
    brace.scale.y = from.distanceTo(to);
    brace.quaternion.setFromUnitVectors(vector(0, 1, 0), to.sub(from).normalize());
    brace.castShadow = true;
    structure.add(brace);
  }
}
// The opening ramp gets its own load-bearing frames rather than appearing to
// hang from the distant hall columns. Each crossbeam follows the changing ramp
// elevation and carries both parallel race channels.
const launchSupports = new THREE.Group();
scene.add(launchSupports);
const launchSupportFrames = [
  { z: 10, beamY: 60.5 },
  { z: 0, beamY: 52.5 },
  { z: -10, beamY: 44.5 }
];
for (const frame of launchSupportFrames) {
  const postTop = frame.beamY;
  const postBottom = -4.45;
  const postHeight = postTop - postBottom;
  for (const x of [-3.8, 3.8]) {
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.19, 0.26, postHeight, 16),
      darkSteel
    );
    post.position.set(x, (postTop + postBottom) * 0.5, frame.z);
    post.castShadow = true;
    post.receiveShadow = true;
    launchSupports.add(post);

    const foot = new THREE.Mesh(
      new THREE.BoxGeometry(1.0, 0.18, 1.0),
      darkSteel
    );
    foot.position.set(x, postBottom, frame.z);
    launchSupports.add(foot);

    const anchor = new THREE.Mesh(
      new THREE.BoxGeometry(0.62, 0.12, 0.62),
      edgeSteel
    );
    anchor.position.set(x, postBottom + 0.15, frame.z);
    launchSupports.add(anchor);
  }

  const beam = new THREE.Mesh(
    new THREE.BoxGeometry(8.2, 0.32, 0.52),
    darkSteel
  );
  beam.position.set(0, frame.beamY, frame.z);
  beam.castShadow = true;
  beam.receiveShadow = true;
  launchSupports.add(beam);

  const saddle = new THREE.Mesh(
    new THREE.BoxGeometry(4.8, 0.16, 0.9),
    edgeSteel
  );
  saddle.position.set(0, frame.beamY + 0.22, frame.z);
  launchSupports.add(saddle);
}

const ground = new THREE.Mesh(new THREE.PlaneGeometry(180, 165), floorMaterial);
ground.rotation.x = -Math.PI / 2;
ground.position.set(0, -4.55, -48);
ground.receiveShadow = true;
scene.add(ground);
const grid = new THREE.GridHelper(160, 64, "#35434c", "#202b32");
grid.position.set(0, -4.5, -48);
if (Array.isArray(grid.material)) {
  grid.material.forEach((material) => {
    material.transparent = true;
    material.opacity = 0.18;
  });
} else {
  grid.material.transparent = true;
  grid.material.opacity = 0.18;
}
scene.add(grid);

for (let i = 0; i < 7; i += 1) {
  const z = -i * 19 - 8;
  for (const x of [-18, 18]) {
    const column = new THREE.Mesh(
      new THREE.BoxGeometry(0.52, 52, 0.52),
      darkSteel
    );
    column.position.set(x, 21, z);
    column.castShadow = true;
    structure.add(column);
    const lightBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.075, 23, 0.08),
      i % 2 === 0 ? cyanAccent : magentaAccent
    );
    lightBar.position.set(x < 0 ? x + 0.31 : x - 0.31, 23, z);
    structure.add(lightBar);
  }
}

function addGantry(progress: number, label: string): void {
  const frame = centreCurve.getPointAt(progress);
  const tangent = centreCurve.getTangentAt(progress).normalize();
  const portal = new THREE.Group();
  portal.position.copy(frame);
  portal.quaternion.setFromUnitVectors(vector(0, 0, 1), tangent);
  const legGeometry = new THREE.BoxGeometry(0.24, 3.3, 0.28);
  const beamGeometry = new THREE.BoxGeometry(6.7, 0.24, 0.3);
  const left = new THREE.Mesh(legGeometry, darkSteel);
  const right = new THREE.Mesh(legGeometry, darkSteel);
  const top = new THREE.Mesh(beamGeometry, darkSteel);
  left.position.set(-3.2, 1.25, 0);
  right.position.set(3.2, 1.25, 0);
  top.position.set(0, 2.8, 0);
  portal.add(left, right, top);
  const marker = new THREE.Mesh(
    new THREE.BoxGeometry(1.4, 0.08, 0.12),
    label === "START" ? edgeSteel : cyanAccent
  );
  marker.position.set(0, 3.02, 0.2);
  portal.add(marker);
  trackGroup.add(portal);
}
addGantry(0.018, "START");
addGantry(0.18, "LOOP");
addGantry(0.53, "HELIX");
addGantry(0.78, "DROP");

const finishLight = new THREE.PointLight("#e8b66f", 36, 16, 2);
finishLight.position.set(0, 3.6, -106);
scene.add(finishLight);

const floorCatch = new THREE.Mesh(
  new THREE.CircleGeometry(0.48, 48),
  new THREE.MeshStandardMaterial({ color: "#05080b", roughness: 1 })
);
floorCatch.rotation.x = -Math.PI / 2;
floorCatch.position.set(0, -4.5, -106);
scene.add(floorCatch);

function createMarble(color: "CYAN" | "MAGENTA"): THREE.Group {
  const group = new THREE.Group();
  const baseColor = color === "CYAN" ? "#42cddd" : "#e96791";
  const bodyMaterial = new THREE.MeshPhysicalMaterial({
    color: baseColor,
    metalness: 0.12,
    roughness: 0.045,
    clearcoat: 1,
    clearcoatRoughness: 0.018,
    iridescence: 0.24,
    iridescenceIOR: 1.34,
    envMapIntensity: 1.5
  });
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(MARBLE_RADIUS, 56, 44),
    bodyMaterial
  );
  sphere.castShadow = true;
  sphere.receiveShadow = true;
  group.add(sphere);

  const band = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 1.005, 0.018, 10, 80),
    color === "CYAN" ? cyanAccent : magentaAccent
  );
  band.rotation.x = Math.PI / 2.3;
  group.add(band);

  const fineBand = new THREE.Mesh(
    new THREE.TorusGeometry(MARBLE_RADIUS * 1.008, 0.008, 8, 80),
    edgeSteel
  );
  fineBand.rotation.x = -Math.PI / 2.7;
  group.add(fineBand);

  const highlight = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 16, 12),
    new THREE.MeshBasicMaterial({ color: "#ffffff" })
  );
  highlight.position.set(-0.13, 0.18, 0.25);
  group.add(highlight);
  scene.add(group);
  return group;
}

marbleMeshes = [createMarble("CYAN"), createMarble("MAGENTA")];

async function createPhysics(): Promise<void> {
  await RAPIER.init();
  physicsWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physicsWorld.timestep = FIXED_STEP;
  physicsWorld.numSolverIterations = 8;
  physicsWorld.numInternalPgsIterations = 2;

  const fixedTrackBody = physicsWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  trackColliders = [];

  // Use overlapping, frame-aligned solid colliders for the channel floor and
  // rails. A single long, open trimesh is visually ideal but proved unreliable
  // at the fast vertical-loop transition: the marbles could become trapped on
  // triangle contacts even while remaining inside the rendered channel.
  // Each short box follows the same rotation-minimising frame as the mesh, so
  // the physical rolling surface stays aligned through loops and helixes.
  trackColliderMeta = new Map();
  // The opening ramp is genuinely straight, so it receives one continuous
  // floor/rail set instead of dozens of artificial seams. Curved portions use
  // longer adaptive segments (1.2 m) to reduce collider count while keeping
  // the contact surface close to the transported visual channel.
  const rampEndT = findCentreProgress(vector(0, 28.5, -26.5));
  const curvedSegments = Math.max(1, Math.ceil((1 - rampEndT) * centreLength / 1.2));
  const collisionIntervals: Array<[number, number]> = [[0, rampEndT]];
  for (let segment = 0; segment < curvedSegments; segment += 1) {
    collisionIntervals.push([
      rampEndT + (1 - rampEndT) * segment / curvedSegments,
      rampEndT + (1 - rampEndT) * (segment + 1) / curvedSegments
    ]);
  }
  const floorHalfWidth = 0.61;
  const floorHalfThickness = 0.12;
  const railHalfWidth = 0.11;
  const railHalfHeight = 0.63;
  const collisionOverlap = 0.1;

  channelBuilds.forEach((_build, laneIndex) => {
    const laneSign = laneSigns[laneIndex]!;
    for (let segment = 0; segment < collisionIntervals.length; segment += 1) {
      const [startT, endT] = collisionIntervals[segment]!;
      const middleT = (startT + endT) * 0.5;
      const frameIndex = Math.round(middleT * SAMPLE_COUNT);
      const side = centreFrames.sides[frameIndex]!;
      const up = centreFrames.ups[frameIndex]!;
      const tangent = centreFrames.tangents[frameIndex]!;
      const laneStart = centreCurve.getPointAt(startT)
        .addScaledVector(centreFrames.sides[Math.round(startT * SAMPLE_COUNT)]!, laneSign * 1.25);
      const laneEnd = centreCurve.getPointAt(endT)
        .addScaledVector(centreFrames.sides[Math.round(endT * SAMPLE_COUNT)]!, laneSign * 1.25);
      const segmentLength = laneStart.distanceTo(laneEnd);
      const halfLength = segmentLength * 0.5 + collisionOverlap;
      const pathCentre = centreCurve.getPointAt(middleT)
        .addScaledVector(side, laneSign * 1.25);
      // local X = lateral, local Y = track-up, local Z = opposite travel.
      // The symmetric boxes make the sign of the longitudinal axis immaterial.
      const basis = new THREE.Matrix4().makeBasis(
        side,
        up,
        tangent.clone().negate()
      );
      const rotation = new THREE.Quaternion().setFromRotationMatrix(basis);
      const rapierRotation = {
        x: rotation.x,
        y: rotation.y,
        z: rotation.z,
        w: rotation.w
      };

      const floor = RAPIER.ColliderDesc.cuboid(
        floorHalfWidth,
        floorHalfThickness,
        halfLength
      )
        .setTranslation(
          pathCentre.x,
          pathCentre.y,
          pathCentre.z
        )
        .setRotation(rapierRotation)
        .setFriction(0.12)
        .setRestitution(0.008);
      const floorCollider = physicsWorld.createCollider(floor, fixedTrackBody);
      const floorIndex = trackColliders.push(floorCollider) - 1;
      trackColliderMeta.set(floorCollider.handle, { index: floorIndex, surface: "channel-floor" });

      for (const railSign of [-1, 1]) {
        const railCentre = pathCentre.clone()
          .addScaledVector(side, railSign * 0.72)
          .addScaledVector(up, floorHalfThickness + railHalfHeight);
        const rail = RAPIER.ColliderDesc.cuboid(
          railHalfWidth,
          railHalfHeight,
          halfLength
        )
          .setTranslation(railCentre.x, railCentre.y, railCentre.z)
          .setRotation(rapierRotation)
          .setFriction(0.12)
          .setRestitution(0.008);
        const railCollider = physicsWorld.createCollider(rail, fixedTrackBody);
        const railIndex = trackColliders.push(railCollider) - 1;
        trackColliderMeta.set(railCollider.handle, { index: railIndex, surface: "channel-rail" });
      }
    }

    // Keep the glass canopy physical as well as visible. It is a separate
    // collider from the floor/rails, preventing roof triangles from defining
    // the rolling contact normals at the bottom of the channel.
    const coverPositions = channelBuilds[laneIndex]!.coverGeometry
      .getAttribute("position").array as Float32Array;
    const coverIndices = channelBuilds[laneIndex]!.coverGeometry.index?.array;
    if (!coverIndices) throw new Error("The race tube canopy has no triangle indices.");
    const coverColliderDesc = RAPIER.ColliderDesc.trimesh(
      new Float32Array(coverPositions),
      new Uint32Array(Array.from(coverIndices)),
      RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED
    )
      .setFriction(0.045)
      .setRestitution(0.008);
    const coverCollider = physicsWorld.createCollider(coverColliderDesc, fixedTrackBody);
    const coverIndex = trackColliders.push(coverCollider) - 1;
    trackColliderMeta.set(coverCollider.handle, { index: coverIndex, surface: "glass-canopy" });
  });

  const bowlPositions = funnelGeometry.getAttribute("position").array as Float32Array;
  const bowlIndices = funnelGeometry.index?.array;
  if (!bowlIndices) throw new Error("The finish bowl collision mesh has no triangle indices.");
  const bowlCollider = RAPIER.ColliderDesc.trimesh(
    new Float32Array(bowlPositions),
    new Uint32Array(Array.from(bowlIndices)),
    RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES
  ).setFriction(0.64).setRestitution(0.025);
  const finishCollider = physicsWorld.createCollider(bowlCollider, fixedTrackBody);
  const finishIndex = trackColliders.push(finishCollider) - 1;
  trackColliderMeta.set(finishCollider.handle, { index: finishIndex, surface: "finish-bowl" });

  marbleBodies = [];
  marbleColliders = [];
  laneSamples.forEach((samples, index) => {
    const startPoint = samples[START_SAMPLE_INDEX]!.clone();

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(startPoint.x, startPoint.y, startPoint.z)
      .setCanSleep(false)
      .setCcdEnabled(true)
      .setLinearDamping(0.006)
      .setAngularDamping(0.005);
    const body = physicsWorld.createRigidBody(bodyDesc);
    const collider = physicsWorld.createCollider(
      RAPIER.ColliderDesc.ball(MARBLE_RADIUS)
        .setFriction(0.2)
        .setRestitution(0.035),
      body
    );
    marbleBodies.push(body);
    marbleColliders.push(collider);
    marbleMeshes[index]!.position.copy(startPoint);
    marbleMeshes[index]!.visible = true;
  });
}

function resetRace(): void {
  if (physicsWorld === null || marbleBodies.length !== 2) return;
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
  trackContactBins = [Array(24).fill(0), Array(24).fill(0)];
  trackTouching = [false, false];
  raceTrace = [];
  finishPanel.hidden = true;
  countdown.classList.remove("is-visible");
  countdown.textContent = TEST_MODE ? "GO" : "3";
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
  recordStatus.textContent = "Ready to capture · 9:16 physics race";

  // Leave a deterministic inspection window after Rapier and the full track
  // have initialised; CI can verify both marbles before the launch releases.
  // Keep the inspection state available long enough for slower software-
  // rendered CI browsers to capture the spawn diagnostics and QA frame.
  // This is test-only; production countdown remains 2.3 seconds.
  const releaseDelay = TEST_MODE ? 10000 : 2300;
  if (TEST_MODE) {
    countdown.classList.add("is-visible");
    countdownTimers.push(window.setTimeout(() => countdown.classList.remove("is-visible"), 230));
  } else {
    countdown.classList.add("is-visible");
    countdownTimers.push(window.setTimeout(() => {
      countdown.textContent = "2";
      countdown.classList.remove("is-visible");
      void countdown.offsetWidth;
      countdown.classList.add("is-visible");
    }, 760));
    countdownTimers.push(window.setTimeout(() => {
      countdown.textContent = "1";
      countdown.classList.remove("is-visible");
      void countdown.offsetWidth;
      countdown.classList.add("is-visible");
    }, 1520));
    countdownTimers.push(window.setTimeout(() => countdown.classList.remove("is-visible"), 2220));
  }

  countdownTimers.push(window.setTimeout(() => {
    raceRunning = true;
    raceElapsed = 0;
    physicsAccumulator = 0;
    stage.dataset.raceState = "racing";
    phaseLabel.textContent = "THE DESCENT";
    recordStatus.textContent = "Physical race running · record the 9:16 canvas";
    // Release from rest. The launch ramp's slope and gravity provide all
    // acceleration; do not inject a scripted starting velocity.
  }, releaseDelay));
}

function closestSample(position: THREE.Vector3, samples: THREE.Vector3[], previousIndex: number): number {
  let bestIndex = previousIndex;
  let bestDistance = Number.POSITIVE_INFINITY;
  const start = Math.max(0, previousIndex - 90);
  const end = Math.min(samples.length - 1, previousIndex + 150);
  for (let i = start; i <= end; i += 1) {
    const distance = position.distanceToSquared(samples[i]!);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
}

function getTrackContactDetails(index: number): Array<{ colliderIndex: number; surface: string; contacts: number }> {
  if (!physicsWorld || !marbleColliders[index]) return [];
  const contacts: Array<{ colliderIndex: number; surface: string; contacts: number }> = [];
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
        contacts: count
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

    const horizontalDistance = Math.hypot(position.x, position.z + 106);
    if (finishTimes[i] === null && horizontalDistance < 0.88 && position.y < 1.25) {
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

function updateRace(now: number, delta: number): void {
  if (raceRunning && !raceFinished && physicsWorld) {
    // CI runs Chromium with SwiftShader, so render FPS can be low. Preserve
    // the accelerated test clock by allowing enough fixed physics substeps;
    // production remains capped at 12 steps per rendered frame.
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
          touchingTrack: trackTouching[index]!,
          touchingTrackSurfaces: getTrackContactDetails(index)
        };
      })
    });
    if (raceTrace.length > 90) raceTrace.shift();
  }
  const averageProgress = (progress[0]! + progress[1]!) * 0.5;
  progressFill.style.width = (averageProgress * 100).toFixed(1) + "%";

  if (averageProgress < 0.19) phaseLabel.textContent = "THE DESCENT";
  else if (averageProgress < 0.36) phaseLabel.textContent = "VERTICAL LOOP";
  else if (averageProgress < 0.67) phaseLabel.textContent = "TRIPLE HELIX";
  else if (averageProgress < 0.85) phaseLabel.textContent = "SWITCHBACK ARENA";
  else if (averageProgress < 0.96) phaseLabel.textContent = "GLASS DROP";
  else phaseLabel.textContent = "FINAL FUNNEL";

  if (firstFinishAt !== null && !raceFinished
    && ((finishTimes[0] !== null && finishTimes[1] !== null) || raceElapsed - firstFinishAt > 4.5)) {
    raceFinished = true;
    raceRunning = false;
    stage.dataset.raceState = "finished";
    finishPanel.hidden = false;
    winnerLabel.textContent = winnerName || "FINISH";
    winnerLabel.style.color = raceWinner === 0 ? "#53e9ff" : "#ff6ca8";
    phaseLabel.textContent = "FINISH · PHOTO";
    recordStatus.textContent = winnerName + " reached the finish first · race complete";
  }

  const a = marbleMeshes[0]!.position;
  const b = marbleMeshes[1]!.position;
  const midpoint = a.clone().add(b).multiplyScalar(0.5);
  if (!raceRunning && !raceFinished) {
    // Give viewers a readable establishing view of the complete machine before
    // the countdown releases the marbles into the course.
    // Tight enough to make the complete machine legible in a portrait frame,
    // while retaining the full launch ramp and first major stunt.
    camera.position.lerp(
      vector(34, 70, 34),
      1 - Math.pow(0.012, Math.max(delta, 0.001))
    );
    camera.lookAt(0, 30, -44);
  } else {
    const frameIndex = Math.round(THREE.MathUtils.clamp(averageProgress, 0.015, 0.985) * SAMPLE_COUNT);
    const tangent = centreFrames.tangents[frameIndex]!;
    const side = centreFrames.sides[frameIndex]!;
    const up = centreFrames.ups[frameIndex]!;
    // Track the racers from a stable, outside-the-channel three-quarter angle.
    // A tangent-only chase moved the camera through the vertical loop and filled
    // the portrait frame with metal; the lateral frame offset keeps the stunt readable.
    const desiredCamera = midpoint.clone()
      .addScaledVector(side, 34)
      .addScaledVector(up, 6)
      .addScaledVector(tangent, -18);
    const lookTarget = midpoint.clone().addScaledVector(tangent, 10).addScaledVector(up, 1.4);
    camera.position.lerp(desiredCamera, 1 - Math.pow(0.0007, Math.max(delta, 0.001)));
    camera.lookAt(lookTarget);
  }

  cyanGlow.position.copy(a).add(vector(0, 0.8, 0));
  magentaGlow.position.copy(b).add(vector(0, 0.8, 0));
  warmGlow.position.copy(midpoint).add(vector(0, 5, -3));

  if (raceFinished) {
    const finishTarget = vector(0, 5.8, -112);
    camera.position.lerp(vector(7, 7.2, -119), 0.018);
    camera.lookAt(finishTarget);
  }

  if (TEST_MODE) {
    stage.dataset.marble0Y = marbleMeshes[0]!.position.y.toFixed(3);
    stage.dataset.marble1Y = marbleMeshes[1]!.position.y.toFixed(3);
    stage.dataset.physicsSteps = String(totalPhysicsSteps);
  }

  void now;
}

function drawRecordingComposite(): void {
  const context = recordingContext!;
  context.drawImage(renderer.domElement, 0, 0, WIDTH, HEIGHT);
  context.save();
  context.shadowColor = "rgba(0,0,0,0.78)";
  context.shadowBlur = 12;
  context.fillStyle = "#f1f6fa";
  context.font = "800 25px Manrope, sans-serif";
  context.fillText("MGP", 34, 52);
  context.fillStyle = "#72e9f2";
  context.font = "800 18px Manrope, sans-serif";
  context.fillText("01", 91, 52);
  context.fillStyle = "rgba(255,255,255,0.2)";
  context.fillRect(145, 37, 385, 5);
  const progress = Math.max(0, Math.min(1, Number.parseFloat(progressFill.style.width) / 100 || 0));
  const gradient = context.createLinearGradient(145, 0, 530, 0);
  gradient.addColorStop(0, "#49e8ef");
  gradient.addColorStop(1, "#ed6d9b");
  context.fillStyle = gradient;
  context.fillRect(145, 37, 385 * progress, 5);
  context.fillStyle = "#e3edf2";
  context.font = "800 14px 'DM Sans', sans-serif";
  context.textAlign = "right";
  context.fillText(phaseLabel.textContent ?? "", 686, 52);

  if (countdown.classList.contains("is-visible")) {
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = "800 170px Manrope, sans-serif";
    context.shadowColor = "#55dfff";
    context.shadowBlur = 42;
    context.fillStyle = "rgba(255,255,255,0.96)";
    context.fillText(countdown.textContent ?? "", WIDTH / 2, HEIGHT / 2);
  }

  if (!finishPanel.hidden) {
    context.shadowBlur = 28;
    context.fillStyle = "rgba(8,17,25,0.91)";
    context.fillRect(72, 535, 576, 190);
    context.strokeStyle = "rgba(255,255,255,0.56)";
    context.lineWidth = 2;
    context.strokeRect(72, 535, 576, 190);
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
    context.shadowBlur = 0;
    context.fillStyle = "#adbdc5";
    context.font = "800 17px 'DM Sans', sans-serif";
    context.fillText("THE WINNER", 360, 582);
    context.fillStyle = raceWinner === 0 ? "#53e9ff" : "#ff6ca8";
    context.font = "800 58px Manrope, sans-serif";
    context.fillText(winnerName, 360, 652);
    context.fillStyle = "#dce8ef";
    context.font = "800 13px 'DM Sans', sans-serif";
    context.fillText("FIRST TO THE FINAL DROP", 360, 689);
  }

  context.shadowBlur = 10;
  context.textAlign = "center";
  context.textBaseline = "alphabetic";
  context.fillStyle = "rgba(231,240,245,0.78)";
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
  stage.dataset.trackQuality = "full-physics-v3";
  stage.dataset.physicsEngine = "rapier3d";
  stage.dataset.raceMode = "rigid-body";
  stage.dataset.courseLength = centreLength.toFixed(1);
  stage.dataset.raceState = "loading";
  await createPhysics();

  // A test-only readout keeps browser validation tied to the actual rigid bodies.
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
        trackContactBins: trackContactBins.map((bins) => [...bins])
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
  renderer.setAnimationLoop(animate);
}

function animate(now: number): void {
  if (animationDisposed) return;
  const delta = Math.min(0.08, Math.max(0, (now - previousFrame) / 1000));
  previousFrame = now;
  updateRace(now, delta);
  renderer.render(scene, camera);
  updatePerformance(now, delta);
  // The extra full-resolution canvas is only composited while an export is active.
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
  pmrem.dispose();
});

boot().catch((error: unknown) => {
  console.error("Marble Grand Prix failed to initialise:", error);
  stage.dataset.raceState = "error";
  recordStatus.textContent = "The physics race could not initialise. Reload the page to retry.";
});
