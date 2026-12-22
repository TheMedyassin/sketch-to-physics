import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import "./race.css";

function getRequiredElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`The Marble Grand Prix element "${selector}" is missing.`);
  return element;
}

const stage = getRequiredElement<HTMLDivElement>("#race-stage");
const recordButton = getRequiredElement<HTMLButtonElement>("#record-race");
const raceAgainButton = getRequiredElement<HTMLButtonElement>("#race-again");
const recordStatus = getRequiredElement<HTMLSpanElement>("#record-status");
const progressFill = getRequiredElement<HTMLSpanElement>("#race-progress-fill");
const phaseLabel = getRequiredElement<HTMLDivElement>("#race-phase");
const countdown = getRequiredElement<HTMLDivElement>("#race-countdown");
const finishPanel = getRequiredElement<HTMLDivElement>("#race-finish");
const winnerLabel = getRequiredElement<HTMLElement>("#race-winner");

const OUTPUT_WIDTH = 720;
const OUTPUT_HEIGHT = 1280;
const RECORD_FPS = 30;
const RACE_SECONDS = new URLSearchParams(window.location.search).get("test") === "1" ? 3.5 : 25.5;
const TAU = Math.PI * 2;

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
renderer.setPixelRatio(1);
renderer.setSize(OUTPUT_WIDTH, OUTPUT_HEIGHT, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;
renderer.domElement.className = "race-canvas";
renderer.domElement.setAttribute("aria-label", "Portrait 3D marble race camera");
stage.prepend(renderer.domElement);

const recordingCanvas = document.createElement("canvas");
recordingCanvas.width = OUTPUT_WIDTH;
recordingCanvas.height = OUTPUT_HEIGHT;
const recordingContext = recordingCanvas.getContext("2d");
if (!recordingContext) throw new Error("The Reel recording compositor could not be created.");

function drawRecordingComposite(): void {
  const ctx = recordingContext!;
  ctx.drawImage(renderer.domElement, 0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);

  // Reproduce the viewport HUD in the recording so the exported Reel matches
  // the complete visible race composition, not just the underlying WebGL layer.
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.75)";
  ctx.shadowBlur = 12;
  ctx.fillStyle = "#f4f7ff";
  ctx.font = "800 25px Manrope, sans-serif";
  ctx.fillText("MGP", 34, 52);
  ctx.fillStyle = "#64e7ff";
  ctx.font = "800 18px Manrope, sans-serif";
  ctx.fillText("01", 91, 52);
  ctx.fillStyle = "rgba(255,255,255,0.22)";
  ctx.fillRect(145, 37, 385, 5);
  const progress = Math.max(0, Math.min(1, Number.parseFloat(progressFill!.style.width) / 100 || 0));
  const gradient = ctx.createLinearGradient(145, 0, 530, 0);
  gradient.addColorStop(0, "#45e7ff");
  gradient.addColorStop(1, "#ff65a4");
  ctx.fillStyle = gradient;
  ctx.fillRect(145, 37, 385 * progress, 5);
  ctx.fillStyle = "#dce8ff";
  ctx.font = "800 14px 'DM Sans', sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(phaseLabel!.textContent ?? "", 686, 52);

  if (countdown!.classList.contains("is-visible")) {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "800 170px Manrope, sans-serif";
    ctx.shadowColor = "#55dfff";
    ctx.shadowBlur = 45;
    ctx.fillStyle = "rgba(255,255,255,0.96)";
    ctx.fillText(countdown!.textContent ?? "", OUTPUT_WIDTH / 2, OUTPUT_HEIGHT / 2);
  }

  if (!finishPanel!.hidden) {
    ctx.shadowBlur = 30;
    ctx.fillStyle = "rgba(8,17,38,0.9)";
    ctx.fillRect(72, 535, 576, 190);
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.lineWidth = 2;
    ctx.strokeRect(72, 535, 576, 190);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#9fb0d1";
    ctx.font = "800 17px 'DM Sans', sans-serif";
    ctx.fillText("THE WINNER", 360, 582);
    ctx.fillStyle = raceWinner === 0 ? "#53e9ff" : "#ff6ca8";
    ctx.font = "800 58px Manrope, sans-serif";
    ctx.fillText(raceWinner === 0 ? "CYAN" : "MAGENTA", 360, 652);
    ctx.fillStyle = "#dce8ff";
    ctx.font = "800 13px 'DM Sans', sans-serif";
    ctx.fillText("UNTIL THE VERY LAST DROP.", 360, 689);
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
scene.background = new THREE.Color("#0b1118");
scene.fog = new THREE.FogExp2("#0b1118", 0.0062);
scene.environmentIntensity = 0.82;

const camera = new THREE.PerspectiveCamera(37, OUTPUT_WIDTH / OUTPUT_HEIGHT, 0.1, 520);
camera.position.set(0, 13, 22);

const pmremGenerator = new THREE.PMREMGenerator(renderer);
scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
pmremGenerator.dispose();

scene.add(new THREE.HemisphereLight("#dce8ee", "#202a35", 1.05));
const keyLight = new THREE.DirectionalLight("#fff2dc", 3.25);
keyLight.position.set(-34, 72, 42);
keyLight.target.position.set(0, 0, -104);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 430;
keyLight.shadow.camera.left = -62;
keyLight.shadow.camera.right = 62;
keyLight.shadow.camera.top = 46;
keyLight.shadow.camera.bottom = -256;
keyLight.shadow.bias = -0.00012;
keyLight.shadow.normalBias = 0.035;
keyLight.shadow.radius = 4;
scene.add(keyLight, keyLight.target);

const fillLight = new THREE.DirectionalLight("#83b6d0", 1.05);
fillLight.position.set(25, 20, -90);
scene.add(fillLight);

const cyanLight = new THREE.PointLight("#40d6e8", 24, 30, 2);
const pinkLight = new THREE.PointLight("#ed5c91", 22, 30, 2);
const ambientGlow = new THREE.PointLight("#d3a875", 28, 78, 2);
scene.add(cyanLight, pinkLight, ambientGlow);

const basePoints = [
  new THREE.Vector3(0, 1.5, 2),
  new THREE.Vector3(0, 2.1, -12),
  new THREE.Vector3(-5.5, 3.4, -27),
  new THREE.Vector3(-9, 7.2, -43),
  new THREE.Vector3(-3.5, 10.5, -58),
  new THREE.Vector3(6.5, 12.2, -73),
  new THREE.Vector3(10, 8.8, -88),
  new THREE.Vector3(4, 5.2, -103),
  new THREE.Vector3(-6.5, 4.2, -119),
  new THREE.Vector3(-9, 8.2, -135),
  new THREE.Vector3(-1.5, 12.8, -151),
  new THREE.Vector3(8.5, 10.8, -166),
  new THREE.Vector3(9, 7.1, -181),
  new THREE.Vector3(2.5, 4.4, -195),
  new THREE.Vector3(0, 3.4, -210)
];
const centerCurve = new THREE.CatmullRomCurve3(basePoints, false, "centripetal", 0.45);
const laneKeyframes: Array<[number, number]> = [
  [0, 2.05], [0.12, 2.05], [0.22, 0.92], [0.31, 0.92],
  [0.40, 2.2], [0.60, 2.2], [0.70, 0.88], [0.79, 0.88],
  [0.88, 2.0], [0.94, 0.28], [0.965, 0.08], [1, 0]
];

function laneOffset(progress: number): number {
  for (let i = 1; i < laneKeyframes.length; i += 1) {
    const next = laneKeyframes[i]!;
    const previous = laneKeyframes[i - 1]!;
    if (progress <= next[0]) {
      const t = THREE.MathUtils.smoothstep(progress, previous[0], next[0]);
      return THREE.MathUtils.lerp(previous[1], next[1], t);
    }
  }
  return 0;
}

function sideVector(tangent: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
}

function frameAt(progress: number): { point: THREE.Vector3; tangent: THREE.Vector3; side: THREE.Vector3; up: THREE.Vector3 } {
  const t = THREE.MathUtils.clamp(progress, 0, 1);
  const point = centerCurve.getPointAt(t);
  const tangent = centerCurve.getTangentAt(t).normalize();
  let side = sideVector(tangent);
  let up = side.clone().cross(tangent).normalize();
  const before = centerCurve.getTangentAt(Math.max(0, t - 0.006));
  const after = centerCurve.getTangentAt(Math.min(1, t + 0.006));
  const turn = before.x * after.z - before.z * after.x;
  const bank = THREE.MathUtils.clamp(turn * 8.5, -0.24, 0.24);
  const bankRotation = new THREE.Quaternion().setFromAxisAngle(tangent, bank);
  side = side.applyQuaternion(bankRotation).normalize();
  up = up.applyQuaternion(bankRotation).normalize();
  return { point, tangent, side, up };
}

function createOffsetCurve(offset: number, height = 0): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 300; i += 1) {
    const frame = frameAt(i / 300);
    points.push(frame.point.clone().addScaledVector(frame.side, offset).addScaledVector(frame.up, height));
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.3);
}

function createLaneCurve(sign: number): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 320; i += 1) {
    const t = i / 320;
    const frame = frameAt(t);
    points.push(frame.point.clone().addScaledVector(frame.side, laneOffset(t) * sign));
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.3);
}

const laneCurves = [createLaneCurve(-1), createLaneCurve(1)];
const laneTrimCurves = [-1, 1].map((sign) => {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 320; i += 1) {
    const t = i / 320;
    const frame = frameAt(t);
    points.push(
      frame.point.clone()
        .addScaledVector(frame.side, laneOffset(t) * sign)
        .addScaledVector(frame.up, 0.335)
    );
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.3);
});

function createBrushedMetalTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create the track's brushed-metal surface texture.");
  context.fillStyle = "#92999f";
  context.fillRect(0, 0, 512, 512);
  let seed = 18273;
  const random = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 9200; i += 1) {
    const y = random() * 512;
    const alpha = 0.012 + random() * 0.045;
    context.strokeStyle = random() > 0.52
      ? "rgba(255,255,255," + alpha.toFixed(3) + ")"
      : "rgba(12,20,27," + alpha.toFixed(3) + ")";
    context.lineWidth = 0.35 + random() * 0.8;
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(512, y + (random() - 0.5) * 1.4);
    context.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 34);
  texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const brushedMetal = createBrushedMetalTexture();
const bedMaterial = new THREE.MeshPhysicalMaterial({
  color: "#8a969f", map: brushedMetal, metalness: 0.88, roughness: 0.29,
  clearcoat: 0.28, clearcoatRoughness: 0.22, side: THREE.DoubleSide
});
const deckMaterial = new THREE.MeshPhysicalMaterial({
  color: "#394957", metalness: 0.78, roughness: 0.34, clearcoat: 0.34,
  clearcoatRoughness: 0.25, side: THREE.DoubleSide
});
const edgeMaterial = new THREE.MeshPhysicalMaterial({
  color: "#b9c5ca", metalness: 0.96, roughness: 0.17, clearcoat: 0.65
});
const frameMaterial = new THREE.MeshStandardMaterial({
  color: "#202b34", metalness: 0.84, roughness: 0.38
});
const gasketMaterial = new THREE.MeshStandardMaterial({
  color: "#111a20", metalness: 0.16, roughness: 0.76
});
const hardwareMaterial = new THREE.MeshStandardMaterial({
  color: "#9ca7aa", metalness: 0.94, roughness: 0.2
});
const cyanMaterial = new THREE.MeshStandardMaterial({
  color: "#61e4ed", metalness: 0.68, roughness: 0.24,
  emissive: "#167d88", emissiveIntensity: 0.55
});
const pinkMaterial = new THREE.MeshStandardMaterial({
  color: "#f17c9e", metalness: 0.68, roughness: 0.24,
  emissive: "#7b294b", emissiveIntensity: 0.5
});
const dividerMaterial = new THREE.MeshStandardMaterial({
  color: "#697982", metalness: 0.9, roughness: 0.25
});
const goldMaterial = new THREE.MeshStandardMaterial({
  color: "#c6a16b", metalness: 0.86, roughness: 0.2,
  emissive: "#4a2f13", emissiveIntensity: 0.24
});
const guardMaterial = new THREE.MeshPhysicalMaterial({
  color: "#c5dbe0", metalness: 0.02, roughness: 0.1,
  transmission: 0.24, thickness: 0.12, transparent: true,
  opacity: 0.28, side: THREE.DoubleSide, depthWrite: false
});

function makeChannelGeometry(segments = 620): THREE.BufferGeometry {
  const section: Array<[number, number]> = [
    [-3.72, 0.14], [-3.55, 0.09], [-3.40, 0.13],
    [-3.26, 1.10], [-3.08, 1.23], [-2.92, 1.12], [-2.78, 0.30],
    [2.78, 0.30], [2.92, 1.12], [3.08, 1.23],
    [3.26, 1.10], [3.40, 0.13], [3.55, 0.09], [3.72, 0.14]
  ];
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segments; i += 1) {
    const frame = frameAt(i / segments);
    for (const [x, y] of section) {
      const vertex = frame.point.clone()
        .addScaledVector(frame.side, x)
        .addScaledVector(frame.up, y);
      positions.push(vertex.x, vertex.y, vertex.z);
    }
  }
  const count = section.length;
  for (let i = 0; i < segments; i += 1) {
    for (let j = 0; j < count - 1; j += 1) {
      const a = i * count + j;
      const b = a + count;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function makeRibbon(curve: THREE.Curve<THREE.Vector3>, width: number, height = 0.34, segments = 520): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const frame = frameAt(t);
    const point = curve.getPointAt(t);
    const left = point.clone().addScaledVector(frame.side, -width / 2).addScaledVector(frame.up, height);
    const right = point.clone().addScaledVector(frame.side, width / 2).addScaledVector(frame.up, height);
    positions.push(left.x, left.y, left.z, right.x, right.y, right.z);
    if (i < segments) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function makeGuardPanel(sign: number, segments = 460): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segments; i += 1) {
    const frame = frameAt(i / segments);
    const rail = frame.point.clone().addScaledVector(frame.side, sign * 3.08);
    const lower = rail.clone().addScaledVector(frame.up, 1.08);
    const upper = rail.clone().addScaledVector(frame.up, 2.02);
    positions.push(lower.x, lower.y, lower.z, upper.x, upper.y, upper.z);
    if (i < segments) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

const track = new THREE.Group();
track.name = "CNC formed stainless-steel race channel";
scene.add(track);
const channel = new THREE.Mesh(makeChannelGeometry(), bedMaterial);
channel.castShadow = true;
channel.receiveShadow = true;
track.add(channel);

const deckOverlay = new THREE.Mesh(makeRibbon(centerCurve, 5.55, 0.325), deckMaterial);
deckOverlay.receiveShadow = true;
track.add(deckOverlay);

for (const sign of [-1, 1]) {
  const panel = new THREE.Mesh(makeGuardPanel(sign), guardMaterial);
  panel.receiveShadow = true;
  track.add(panel);

  const cap = new THREE.Mesh(
    new THREE.TubeGeometry(createOffsetCurve(sign * 3.08, 2.02), 560, 0.105, 12, false),
    edgeMaterial
  );
  cap.castShadow = true;
  cap.receiveShadow = true;
  track.add(cap);

  const lowerRail = new THREE.Mesh(
    new THREE.TubeGeometry(createOffsetCurve(sign * 3.51, 0.16), 560, 0.12, 12, false),
    edgeMaterial
  );
  lowerRail.castShadow = true;
  lowerRail.receiveShadow = true;
  track.add(lowerRail);
}

track.add(
  new THREE.Mesh(new THREE.TubeGeometry(laneTrimCurves[0]!, 540, 0.032, 8, false), cyanMaterial),
  new THREE.Mesh(new THREE.TubeGeometry(laneTrimCurves[1]!, 540, 0.032, 8, false), pinkMaterial)
);

function addDividerSegment(start: number, end: number): void {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 56; i += 1) {
    const frame = frameAt(THREE.MathUtils.lerp(start, end, i / 56));
    points.push(frame.point.clone().addScaledVector(frame.up, 0.36));
  }
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal", 0.3);
  const divider = new THREE.Mesh(new THREE.TubeGeometry(curve, 100, 0.12, 12, false), dividerMaterial);
  divider.castShadow = true;
  track.add(divider);
}
addDividerSegment(0.015, 0.17);
addDividerSegment(0.385, 0.625);
addDividerSegment(0.81, 0.925);

const seamCount = 46;
const seamMesh = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 0.025, 0.055), gasketMaterial, seamCount
);
const seamMatrix = new THREE.Matrix4();
const seamQuaternion = new THREE.Quaternion();
const seamPosition = new THREE.Vector3();
const seamScale = new THREE.Vector3();
const xAxis = new THREE.Vector3(1, 0, 0);
for (let i = 0; i < seamCount; i += 1) {
  const frame = frameAt(0.035 + i * 0.0202);
  seamPosition.copy(frame.point).addScaledVector(frame.up, 0.345);
  seamQuaternion.setFromUnitVectors(xAxis, frame.side);
  seamScale.set(5.65, 1, 1);
  seamMatrix.compose(seamPosition, seamQuaternion, seamScale);
  seamMesh.setMatrixAt(i, seamMatrix);
}
seamMesh.instanceMatrix.needsUpdate = true;
track.add(seamMesh);

const supportFrames = 29;
const verticalPosts = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.105, 0.17, 1, 12), frameMaterial, supportFrames * 2
);
const transverseBeams = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 0.22, 0.34), frameMaterial, supportFrames
);
const crossBraces = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.055, 0.055, 1, 8), hardwareMaterial, supportFrames * 2
);
const footPlates = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 0.18, 1.0), frameMaterial, supportFrames * 2
);
const supportMatrix = new THREE.Matrix4();
const supportQuaternion = new THREE.Quaternion();
const supportScale = new THREE.Vector3();
const supportPosition = new THREE.Vector3();
const worldUp = new THREE.Vector3(0, 1, 0);

function setMemberBetween(mesh: THREE.InstancedMesh, index: number, start: THREE.Vector3, end: THREE.Vector3): void {
  const direction = end.clone().sub(start);
  const midpoint = start.clone().add(end).multiplyScalar(0.5);
  supportQuaternion.setFromUnitVectors(worldUp, direction.clone().normalize());
  supportScale.set(1, direction.length(), 1);
  supportMatrix.compose(midpoint, supportQuaternion, supportScale);
  mesh.setMatrixAt(index, supportMatrix);
}

for (let i = 0; i < supportFrames; i += 1) {
  const frame = frameAt(0.035 + i * 0.033);
  const leftTop = frame.point.clone().addScaledVector(frame.side, -3.22).addScaledVector(frame.up, -0.26);
  const rightTop = frame.point.clone().addScaledVector(frame.side, 3.22).addScaledVector(frame.up, -0.26);
  const leftFoot = leftTop.clone();
  const rightFoot = rightTop.clone();
  leftFoot.y = -7.35;
  rightFoot.y = -7.35;
  setMemberBetween(verticalPosts, i * 2, leftFoot, leftTop);
  setMemberBetween(verticalPosts, i * 2 + 1, rightFoot, rightTop);

  supportQuaternion.setFromUnitVectors(xAxis, frame.side);
  supportScale.set(7.05, 1, 1);
  supportPosition.copy(frame.point).addScaledVector(frame.up, -0.42);
  supportMatrix.compose(supportPosition, supportQuaternion, supportScale);
  transverseBeams.setMatrixAt(i, supportMatrix);

  const braceLeft = leftTop.clone().addScaledVector(frame.up, -3.0);
  const braceRight = rightTop.clone().addScaledVector(frame.up, -3.0);
  setMemberBetween(crossBraces, i * 2, braceLeft, rightTop);
  setMemberBetween(crossBraces, i * 2 + 1, braceRight, leftTop);

  const plateQuaternion = new THREE.Quaternion().setFromUnitVectors(xAxis, frame.side);
  for (const [sideIndex, foot] of [[0, leftFoot], [1, rightFoot]] as const) {
    const platePosition = foot.clone().add(new THREE.Vector3(0, -0.08, 0));
    supportMatrix.compose(platePosition, plateQuaternion, new THREE.Vector3(1, 1, 1));
    footPlates.setMatrixAt(i * 2 + sideIndex, supportMatrix);
  }
}
for (const instance of [verticalPosts, transverseBeams, crossBraces, footPlates]) {
  instance.instanceMatrix.needsUpdate = true;
  instance.castShadow = true;
  instance.receiveShadow = true;
}
track.add(verticalPosts, transverseBeams, crossBraces, footPlates);

for (const sign of [-1, 1]) {
  const stringer = new THREE.Mesh(
    new THREE.TubeGeometry(createOffsetCurve(sign * 3.22, -0.48), 560, 0.16, 12, false),
    frameMaterial
  );
  stringer.castShadow = true;
  track.add(stringer);
}

const clampRows = 27;
const clampMesh = new THREE.InstancedMesh(
  new THREE.TorusGeometry(0.145, 0.038, 8, 16), hardwareMaterial, clampRows * 2
);
const boltMesh = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.065, 0.065, 0.045, 12), goldMaterial, clampRows * 2
);
for (let i = 0; i < clampRows; i += 1) {
  const frame = frameAt(0.035 + i * 0.0346);
  for (let sideIndex = 0; sideIndex < 2; sideIndex += 1) {
    const sign = sideIndex === 0 ? -1 : 1;
    const index = i * 2 + sideIndex;
    const clampPosition = frame.point.clone()
      .addScaledVector(frame.side, sign * 3.08)
      .addScaledVector(frame.up, 1.86);
    const tangentQuaternion = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 0, 1), frame.tangent
    );
    const matrix = new THREE.Matrix4().compose(
      clampPosition, tangentQuaternion, new THREE.Vector3(1, 1, 1)
    );
    clampMesh.setMatrixAt(index, matrix);

    const boltPosition = frame.point.clone()
      .addScaledVector(frame.side, sign * 3.48)
      .addScaledVector(frame.up, 0.19);
    const boltQuaternion = new THREE.Quaternion().setFromUnitVectors(worldUp, frame.up);
    matrix.compose(boltPosition, boltQuaternion, new THREE.Vector3(1, 1, 1));
    boltMesh.setMatrixAt(index, matrix);
  }
}
clampMesh.instanceMatrix.needsUpdate = true;
boltMesh.instanceMatrix.needsUpdate = true;
track.add(clampMesh, boltMesh);

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(260, 330),
  new THREE.MeshStandardMaterial({ color: "#10171d", metalness: 0.22, roughness: 0.9 })
);
floor.rotation.x = -Math.PI / 2;
floor.position.set(0, -7.68, -103);
floor.receiveShadow = true;
scene.add(floor);

const hallColumnMaterial = new THREE.MeshStandardMaterial({
  color: "#283640", metalness: 0.78, roughness: 0.46
});
const hallLightMaterial = new THREE.MeshStandardMaterial({
  color: "#b5e2e7", emissive: "#438c9a", emissiveIntensity: 0.7,
  metalness: 0.25, roughness: 0.35
});
for (let i = 0; i < 8; i += 1) {
  const z = 8 - i * 30;
  for (const x of [-18, 18]) {
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(0.46, 0.62, 31, 16),
      hallColumnMaterial
    );
    column.position.set(x, 7.2, z);
    column.castShadow = true;
    column.receiveShadow = true;
    scene.add(column);

    const lightStrip = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 19, 0.07),
      hallLightMaterial
    );
    lightStrip.position.set(x < 0 ? x + 0.47 : x - 0.47, 7.5, z);
    scene.add(lightStrip);
  }
}

function addPortal(progress: number, label: string): void {
  const frame = frameAt(progress);
  const portal = new THREE.Group();
  portal.position.copy(frame.point);
  portal.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), frame.tangent);
  const pillarGeometry = new THREE.BoxGeometry(0.28, 3.55, 0.36);
  const crossbarGeometry = new THREE.BoxGeometry(9.5, 0.28, 0.42);
  const left = new THREE.Mesh(pillarGeometry, frameMaterial);
  const right = new THREE.Mesh(pillarGeometry, frameMaterial);
  const top = new THREE.Mesh(crossbarGeometry, frameMaterial);
  left.position.set(-4.48, 1.45, 0);
  right.position.set(4.48, 1.45, 0);
  top.position.set(0, 3.2, 0);
  for (const part of [left, right, top]) {
    part.castShadow = true;
    part.receiveShadow = true;
    portal.add(part);
  }
  const signal = new THREE.Mesh(
    new THREE.BoxGeometry(1.05, 0.1, 0.12),
    label === "START" ? goldMaterial : hardwareMaterial
  );
  signal.position.set(0, 3.43, 0.25);
  portal.add(signal);
  const leftBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), cyanMaterial);
  const rightBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), pinkMaterial);
  leftBeacon.position.set(-4.48, 2.7, 0.23);
  rightBeacon.position.set(4.48, 2.7, 0.23);
  portal.add(leftBeacon, rightBeacon);
  track.add(portal);
}
addPortal(0.035, "START");
addPortal(0.44, "SPLIT");
addPortal(0.73, "MERGE");
addPortal(0.955, "FINAL");

const finishPoint = centerCurve.getPointAt(1);
const funnelMaterial = new THREE.MeshPhysicalMaterial({
  color: "#35424b", metalness: 0.82, roughness: 0.28, clearcoat: 0.45,
  side: THREE.DoubleSide
});
const finishFunnel = new THREE.Mesh(
  new THREE.CylinderGeometry(1.62, 0.46, 1.42, 72, 1, true),
  funnelMaterial
);
finishFunnel.position.set(finishPoint.x, finishPoint.y - 0.55, finishPoint.z);
finishFunnel.castShadow = true;
track.add(finishFunnel);

const holeBase = new THREE.Mesh(
  new THREE.CircleGeometry(0.48, 64),
  new THREE.MeshStandardMaterial({ color: "#020508", metalness: 0.05, roughness: 1, side: THREE.DoubleSide })
);
holeBase.rotation.x = -Math.PI / 2;
holeBase.position.set(finishPoint.x, finishPoint.y - 1.24, finishPoint.z);
track.add(holeBase);

const holeRim = new THREE.Mesh(new THREE.TorusGeometry(1.62, 0.16, 18, 96), goldMaterial);
holeRim.rotation.x = Math.PI / 2;
holeRim.position.set(finishPoint.x, finishPoint.y + 0.17, finishPoint.z);
holeRim.castShadow = true;
track.add(holeRim);

const innerRim = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.045, 10, 80), edgeMaterial);
innerRim.rotation.x = Math.PI / 2;
innerRim.position.set(finishPoint.x, finishPoint.y + 0.16, finishPoint.z);
track.add(innerRim);

const holeGlow = new THREE.PointLight("#d6a66e", 16, 10, 2);
holeGlow.position.set(finishPoint.x, finishPoint.y + 1.4, finishPoint.z);
scene.add(holeGlow);

renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMappingExposure = 1.02;
stage.dataset.trackQuality = "cinematic-industrial-v2";

type Marble = { group: THREE.Group; sphere: THREE.Mesh; curve: THREE.CatmullRomCurve3; previousProgress: number; color: "CYAN" | "MAGENTA"; };
function createMarble(color: "CYAN" | "MAGENTA"): Marble {
  const group = new THREE.Group();
  const primary = color === "CYAN" ? "#45cbdc" : "#e85b83";
  const material = new THREE.MeshPhysicalMaterial({
    color: primary, metalness: 0.28, roughness: 0.075,
    clearcoat: 1, clearcoatRoughness: 0.025,
    iridescence: 0.16, iridescenceIOR: 1.32,
    envMapIntensity: 1.45,
    emissive: color === "CYAN" ? "#031b20" : "#250711",
    emissiveIntensity: 0.18
  });
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.72, 72, 56), material);
  sphere.castShadow = true;
  sphere.receiveShadow = true;
  group.add(sphere);

  const identificationBand = new THREE.Mesh(
    new THREE.TorusGeometry(0.724, 0.026, 10, 96),
    color === "CYAN" ? cyanMaterial : pinkMaterial
  );
  identificationBand.rotation.x = Math.PI / 2.4;
  group.add(identificationBand);

  const secondaryBand = new THREE.Mesh(
    new THREE.TorusGeometry(0.724, 0.012, 8, 96),
    hardwareMaterial
  );
  secondaryBand.rotation.x = -Math.PI / 2.4;
  group.add(secondaryBand);

  const highlight = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 20, 16),
    new THREE.MeshBasicMaterial({ color: "#ffffff" })
  );
  highlight.position.set(-0.26, 0.33, 0.47);
  group.add(highlight);
  scene.add(group);
  return { group, sphere, curve: color === "CYAN" ? laneCurves[0] : laneCurves[1], previousProgress: 0, color };
}
const marbles = [createMarble("CYAN"), createMarble("MAGENTA")];
const marbleLights = [cyanLight, pinkLight];

let raceStart = performance.now();
let raceElapsed = 0;
let raceFinished = false;
let raceWinner = Math.random() < 0.5 ? 0 : 1;
let nextWinner = 1 - raceWinner;
let raceNumber = 0;
let winnerDropStart: number | null = null;
let loserDropStart: number | null = null;
let countdownTimeout: number | null = null;
let previousFrame = performance.now();

function startRace(): void {
  stage.dataset.raceState = "racing";
  raceNumber += 1;
  raceWinner = nextWinner;
  nextWinner = 1 - nextWinner;
  raceStart = performance.now();
  raceElapsed = 0;
  raceFinished = false;
  winnerDropStart = null;
  loserDropStart = null;
  finishPanel.hidden = true;
  countdown.classList.remove("is-visible");
  countdown.textContent = "3";
  if (countdownTimeout !== null) window.clearTimeout(countdownTimeout);
  countdown.classList.add("is-visible");
  countdownTimeout = window.setTimeout(() => {
    countdown.textContent = "2";
    countdown.classList.remove("is-visible");
    void countdown.offsetWidth;
    countdown.classList.add("is-visible");
    countdownTimeout = window.setTimeout(() => {
      countdown.textContent = "1";
      countdown.classList.remove("is-visible");
      void countdown.offsetWidth;
      countdown.classList.add("is-visible");
      countdownTimeout = window.setTimeout(() => countdown.classList.remove("is-visible"), 700);
    }, 700);
  }, 700);
  for (const marble of marbles) {
    marble.group.visible = true;
    marble.group.scale.setScalar(1);
    marble.previousProgress = 0;
  }
  phaseLabel.textContent = "GRID · SET";
  progressFill.style.width = "0%";
  recordStatus.textContent = "Race restarted · record the canvas whenever you're ready";
}

function marbleProgress(index: number, elapsed: number): number {
  const base = THREE.MathUtils.clamp(elapsed / RACE_SECONDS, 0, 1);
  const wobble = Math.sin(elapsed * 1.05 + index * 1.8) * 0.0017
    + Math.sin(elapsed * 0.43 + index * 2.2) * 0.0011;
  const closeRace = Math.min(base, 0.94) + wobble;
  if (base < 0.94) return THREE.MathUtils.clamp(closeRace, 0, 0.94);
  const finishBlend = THREE.MathUtils.smoothstep(base, 0.94, 0.995);
  const signedAdvantage = index === raceWinner ? 0.014 : -0.014;
  return THREE.MathUtils.clamp(base + wobble * (1 - finishBlend) + signedAdvantage * finishBlend, 0, 1);
}

function updateMarble(marble: Marble, index: number, progress: number, delta: number, elapsed: number): void {
  const isWinner = index === raceWinner;
  let actualProgress = progress;
  let dropping = false;
  if (winnerDropStart !== null) {
    if (!isWinner) {
      if (loserDropStart === null && elapsed - winnerDropStart >= 0.72) loserDropStart = elapsed;
      if (loserDropStart === null) actualProgress = Math.min(progress, 0.987);
      else {
        const follow = THREE.MathUtils.smoothstep(elapsed - loserDropStart, 0, 0.62);
        actualProgress = THREE.MathUtils.lerp(0.987, 1, follow);
        dropping = follow >= 0.98;
      }
    } else {
      const fall = THREE.MathUtils.clamp((elapsed - winnerDropStart) / 0.7, 0, 1);
      dropping = true;
      marble.group.position.copy(finishPoint).add(new THREE.Vector3(0, -fall * 4.5, 0));
      marble.group.scale.setScalar(Math.max(0.02, 1 - fall * 0.98));
      if (fall >= 1) marble.group.visible = false;
      return;
    }
  }
  const position = marble.curve.getPointAt(THREE.MathUtils.clamp(actualProgress, 0, 1));
  if (dropping) {
    const fall = THREE.MathUtils.clamp((elapsed - (loserDropStart ?? elapsed)) / 0.7, 0, 1);
    marble.group.position.copy(finishPoint).add(new THREE.Vector3(0, -fall * 4.5, 0));
    marble.group.scale.setScalar(Math.max(0.02, 1 - fall * 0.98));
    if (fall >= 1) marble.group.visible = false;
  } else {
    marble.group.position.copy(position);
    marble.group.position.y += 0.77;
    const travelled = (actualProgress - marble.previousProgress) * centerCurve.getLength();
    marble.group.rotateOnWorldAxis(new THREE.Vector3(1, 0, 0), travelled / 0.72);
    marble.group.rotateOnWorldAxis(new THREE.Vector3(0, 0, 1), delta * 0.7);
    marble.group.scale.setScalar(1);
  }
  marble.previousProgress = actualProgress;
  const light = marbleLights[index]!;
  light.position.copy(marble.group.position).add(new THREE.Vector3(0, 1.2, 0));
}

function updateRace(now: number, delta: number): void {
  raceElapsed = Math.max(0, (now - raceStart) / 1000 - 2.1);
  const activeElapsed = Math.min(raceElapsed, RACE_SECONDS + 3.0);
  const base = THREE.MathUtils.clamp(activeElapsed / RACE_SECONDS, 0, 1);

  // Run the final shared-hole sequence as an explicit timeline. This keeps the
  // winner's lead visible, then releases the trailing marble into the same hole
  // without relying on accumulated per-frame thresholds.
  if (winnerDropStart !== null && loserDropStart === null
    && activeElapsed - winnerDropStart >= 0.72) {
    loserDropStart = winnerDropStart + 0.72;
  }

  const p0 = marbleProgress(0, activeElapsed);
  const p1 = marbleProgress(1, activeElapsed);
  updateMarble(marbles[0]!, 0, p0, delta, activeElapsed);
  updateMarble(marbles[1]!, 1, p1, delta, activeElapsed);

  if (winnerDropStart === null && Math.max(p0, p1) >= 0.996) winnerDropStart = activeElapsed;
  if (winnerDropStart !== null && loserDropStart !== null && activeElapsed - loserDropStart >= 0.82) {
    raceFinished = true;
    stage.dataset.raceState = "finished";
    marbles[0]!.group.visible = false;
    marbles[1]!.group.visible = false;
    finishPanel.hidden = false;
    winnerLabel.textContent = raceWinner === 0 ? "CYAN" : "MAGENTA";
    winnerLabel.style.color = raceWinner === 0 ? "#53e9ff" : "#ff6ca8";
    phaseLabel.textContent = "FINISH · PHOTO";
  } else if (winnerDropStart !== null) {
    phaseLabel.textContent = "FINAL DROP";
  } else if (base > 0.78) {
    phaseLabel.textContent = "THE LAST RUN";
  } else if (base > 0.46) {
    phaseLabel.textContent = "SPLIT SECTION";
  } else if (base > 0.22) {
    phaseLabel.textContent = "SHARED SECTION";
  } else if (base > 0.06) {
    phaseLabel.textContent = "THE DESCENT";
  } else {
    phaseLabel.textContent = "GRID · SET";
  }
  progressFill.style.width = Math.min(100, base * 100).toFixed(1) + "%";

  const a = marbles[0]!.group.position;
  const b = marbles[1]!.group.position;
  const midpoint = a.clone().add(b).multiplyScalar(0.5);
  if (!marbles[0]!.group.visible && marbles[1]!.group.visible) midpoint.copy(b);
  if (!marbles[1]!.group.visible && marbles[0]!.group.visible) midpoint.copy(a);
  const tangent = centerCurve.getTangentAt(Math.min(0.995, Math.max(0.02, (p0 + p1) * 0.5)));
  const desiredCamera = midpoint.clone().addScaledVector(tangent, -15.8).add(new THREE.Vector3(0, 9.2, 0));
  const lookTarget = midpoint.clone().addScaledVector(tangent, 6.2).add(new THREE.Vector3(0, 0.7, 0));
  camera.position.lerp(desiredCamera, 1 - Math.pow(0.001, delta));
  camera.lookAt(lookTarget);
  ambientGlow.position.copy(midpoint).add(new THREE.Vector3(0, 9, -5));
  cyanLight.intensity = 82 + Math.sin(now * 0.003) * 12;
  pinkLight.intensity = 76 + Math.cos(now * 0.0032) * 12;
}

let animationFrame = 0;
function animate(now: number): void {
  animationFrame = window.requestAnimationFrame(animate);
  const delta = Math.min(0.05, (now - previousFrame) / 1000);
  previousFrame = now;
  if (!raceFinished) updateRace(now, delta);
  else {
    camera.position.lerp(new THREE.Vector3(finishPoint.x, finishPoint.y + 9, finishPoint.z + 15), 0.025);
    camera.lookAt(finishPoint);
  }
  renderer.render(scene, camera);
  drawRecordingComposite();
}
startRace();
animationFrame = window.requestAnimationFrame(animate);

let recorder: MediaRecorder | null = null;
let recordingStream: MediaStream | null = null;
let recordedChunks: BlobPart[] = [];

function stopRecording(): void {
  if (recorder && recorder.state !== "inactive") recorder.stop();
}
recordButton.addEventListener("click", () => {
  if (recorder && recorder.state === "recording") {
    stopRecording();
    return;
  }
  if (!("MediaRecorder" in window) || typeof renderer.domElement.captureStream !== "function") {
    recordStatus.textContent = "This browser does not support canvas recording.";
    return;
  }
  try {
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
    recorder = new MediaRecorder(recordingStream, { mimeType, videoBitsPerSecond: 8_000_000 });
    recorder.addEventListener("dataavailable", (event: BlobEvent) => {
      if (event.data.size > 0) recordedChunks.push(event.data);
    });
    recorder.addEventListener("stop", () => {
      const blob = new Blob(recordedChunks, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "drawn-to-motion-marble-grand-prix-" + new Date().toISOString().replace(/[:.]/g, "-") + ".webm";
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
    recordStatus.textContent = "Recording the exact 720 × 1280 camera view · 30 FPS";
  } catch (error) {
    console.error("Unable to start the canvas recorder:", error);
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
  renderer.dispose();
});
