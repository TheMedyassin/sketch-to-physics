import * as THREE from "three";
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
scene.background = new THREE.Color("#070b18");
scene.fog = new THREE.FogExp2("#070b18", 0.0065);

const camera = new THREE.PerspectiveCamera(39, OUTPUT_WIDTH / OUTPUT_HEIGHT, 0.1, 500);
camera.position.set(0, 12, 20);

scene.add(new THREE.HemisphereLight("#c4e7ff", "#10172d", 1.65));
const keyLight = new THREE.DirectionalLight("#e7f5ff", 2.3);
keyLight.position.set(-12, 24, 18);
scene.add(keyLight);
const cyanLight = new THREE.PointLight("#21dfff", 95, 48, 2);
const pinkLight = new THREE.PointLight("#ff4f9b", 85, 44, 2);
scene.add(cyanLight, pinkLight);
const ambientGlow = new THREE.PointLight("#645cff", 75, 100, 2);
scene.add(ambientGlow);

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

function createOffsetCurve(offset: number): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 240; i += 1) {
    const t = i / 240;
    const point = centerCurve.getPointAt(t);
    const side = sideVector(centerCurve.getTangentAt(t));
    point.addScaledVector(side, offset);
    points.push(point);
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.35);
}

function createLaneCurve(sign: number): THREE.CatmullRomCurve3 {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 260; i += 1) {
    const t = i / 260;
    const point = centerCurve.getPointAt(t);
    point.addScaledVector(sideVector(centerCurve.getTangentAt(t)), laneOffset(t) * sign);
    points.push(point);
  }
  return new THREE.CatmullRomCurve3(points, false, "centripetal", 0.3);
}

const laneCurves = [createLaneCurve(-1), createLaneCurve(1)];
const bedMaterial = new THREE.MeshPhysicalMaterial({
  color: "#111d34", metalness: 0.82, roughness: 0.27, clearcoat: 0.7, clearcoatRoughness: 0.2,
  side: THREE.DoubleSide
});
const edgeMaterial = new THREE.MeshStandardMaterial({ color: "#a9c5dc", metalness: 0.9, roughness: 0.19, emissive: "#142b48", emissiveIntensity: 0.7 });
const cyanMaterial = new THREE.MeshStandardMaterial({ color: "#62eaff", metalness: 0.48, roughness: 0.2, emissive: "#10bfe9", emissiveIntensity: 2.5 });
const pinkMaterial = new THREE.MeshStandardMaterial({ color: "#ff6ca8", metalness: 0.5, roughness: 0.2, emissive: "#f02d80", emissiveIntensity: 2.25 });
const dividerMaterial = new THREE.MeshStandardMaterial({ color: "#9b8cff", metalness: 0.65, roughness: 0.25, emissive: "#594aff", emissiveIntensity: 1.5 });
const goldMaterial = new THREE.MeshStandardMaterial({ color: "#f8c76b", metalness: 0.78, roughness: 0.22, emissive: "#b97824", emissiveIntensity: 0.7 });

// Custom animated lane shaders add travelling energy pulses to the track surface.
function createEnergyShader(color: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(color) } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float pulse = 0.5 + 0.5 * sin(vUv.y * 110.0 - uTime * 5.0);
        float dash = smoothstep(0.15, 0.48, sin(vUv.y * 24.0 - uTime * 2.0) * 0.5 + 0.5);
        float glow = 0.5 + pulse * 0.55 + dash * 0.35;
        gl_FragColor = vec4(uColor * glow, 0.88);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });
}
const cyanEnergy = createEnergyShader("#39dfff");
const pinkEnergy = createEnergyShader("#ff4b9b");


function makeRibbon(curve: THREE.Curve<THREE.Vector3>, width: number, segments = 420): THREE.Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const point = curve.getPointAt(t);
    const tangent = curve.getTangentAt(t);
    const side = sideVector(tangent);
    const left = point.clone().addScaledVector(side, -width / 2);
    const right = point.clone().addScaledVector(side, width / 2);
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
  return new THREE.Mesh(geometry, bedMaterial);
}

const track = new THREE.Group();
scene.add(track);
track.add(makeRibbon(centerCurve, 7.35));
const outerLeft = createOffsetCurve(-3.62);
const outerRight = createOffsetCurve(3.62);
track.add(new THREE.Mesh(new THREE.TubeGeometry(outerLeft, 480, 0.19, 12, false), edgeMaterial));
track.add(new THREE.Mesh(new THREE.TubeGeometry(outerRight, 480, 0.19, 12, false), edgeMaterial));
track.add(new THREE.Mesh(new THREE.TubeGeometry(createOffsetCurve(-3.35), 480, 0.07, 8, false), cyanEnergy));
track.add(new THREE.Mesh(new THREE.TubeGeometry(createOffsetCurve(3.35), 480, 0.07, 8, false), pinkEnergy));
track.add(new THREE.Mesh(new THREE.TubeGeometry(laneCurves[0], 520, 0.06, 8, false), cyanEnergy));
track.add(new THREE.Mesh(new THREE.TubeGeometry(laneCurves[1], 520, 0.06, 8, false), pinkEnergy));

function addDividerSegment(start: number, end: number): void {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 48; i += 1) points.push(centerCurve.getPointAt(THREE.MathUtils.lerp(start, end, i / 48)));
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal", 0.3);
  track.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 80, 0.095, 10, false), dividerMaterial));
}
addDividerSegment(0.015, 0.17);
addDividerSegment(0.385, 0.625);
addDividerSegment(0.81, 0.925);

// Structural ribs and illuminated gates make the course feel engineered at scale.
for (let i = 0; i <= 17; i += 1) {
  const t = 0.025 + i * 0.054;
  const point = centerCurve.getPointAt(t);
  const support = new THREE.Mesh(
    new THREE.CylinderGeometry(0.11, 0.2, 2.8, 8),
    new THREE.MeshStandardMaterial({ color: "#26334d", metalness: 0.85, roughness: 0.34 })
  );
  support.position.set(point.x, point.y - 1.55, point.z);
  support.rotation.z = Math.sin(t * TAU * 3) * 0.08;
  track.add(support);

  if (i % 2 === 0 && t < 0.91) {
    const gate = new THREE.Mesh(
      new THREE.TorusGeometry(5.0, 0.075, 8, 64),
      i % 4 === 0 ? cyanMaterial : goldMaterial
    );
    gate.position.copy(point);
    gate.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), centerCurve.getTangentAt(t).normalize());
    track.add(gate);
  }
}

// A short sequence of translucent-looking metallic fins catches the moving light.
for (let i = 0; i < 30; i += 1) {
  const t = 0.04 + i * 0.029;
  const point = centerCurve.getPointAt(t);
  const tangent = centerCurve.getTangentAt(t);
  const fin = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, 1.25, 0.42),
    i % 2 === 0 ? cyanMaterial : pinkMaterial
  );
  fin.position.copy(point).add(new THREE.Vector3(0, 0.92, 0));
  fin.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), tangent);
  track.add(fin);
}

// Finish funnel: a dark throat, illuminated rim and converging lane markings.
const finishPoint = centerCurve.getPointAt(1);
const holeBase = new THREE.Mesh(
  new THREE.CylinderGeometry(1.55, 1.12, 0.38, 64),
  new THREE.MeshStandardMaterial({ color: "#02040a", metalness: 0.15, roughness: 0.96 })
);
holeBase.position.set(finishPoint.x, finishPoint.y - 0.16, finishPoint.z);
track.add(holeBase);
const holeRim = new THREE.Mesh(new THREE.TorusGeometry(1.62, 0.22, 18, 80), goldMaterial);
holeRim.rotation.x = Math.PI / 2;
holeRim.position.set(finishPoint.x, finishPoint.y + 0.12, finishPoint.z);
track.add(holeRim);
const holeGlow = new THREE.PointLight("#ffbd66", 18, 10, 2);
holeGlow.position.set(finishPoint.x, finishPoint.y + 1.4, finishPoint.z);
scene.add(holeGlow);

// Floating stars and distant architectural beacons create depth without image assets.
const starPositions = new Float32Array(900 * 3);
let starSeed = 92741;
function seededRandom(): number {
  starSeed = (starSeed * 1664525 + 1013904223) >>> 0;
  return starSeed / 4294967296;
}
for (let i = 0; i < 900; i += 1) {
  starPositions[i * 3] = (seededRandom() - 0.5) * 100;
  starPositions[i * 3 + 1] = (seededRandom() - 0.5) * 75 + 7;
  starPositions[i * 3 + 2] = 12 - seededRandom() * 235;
}
const starGeometry = new THREE.BufferGeometry();
starGeometry.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
scene.add(new THREE.Points(starGeometry, new THREE.PointsMaterial({ color: "#9abaff", size: 0.11, sizeAttenuation: true, transparent: true, opacity: 0.7 })));

for (let i = 0; i < 24; i += 1) {
  const t = 0.06 + i * 0.037;
  const point = centerCurve.getPointAt(t);
  const beacon = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.45 + (i % 3) * 0.12, 0),
    i % 2 === 0 ? cyanMaterial : pinkMaterial
  );
  beacon.position.set(point.x + (i % 2 === 0 ? -7.5 : 7.5), point.y + 2.8, point.z);
  scene.add(beacon);
}

type Marble = { group: THREE.Group; sphere: THREE.Mesh; curve: THREE.CatmullRomCurve3; previousProgress: number; color: "CYAN" | "MAGENTA"; };
function createMarble(color: "CYAN" | "MAGENTA"): Marble {
  const group = new THREE.Group();
  const primary = color === "CYAN" ? "#43e6ff" : "#ff579c";
  const material = new THREE.MeshPhysicalMaterial({
    color: primary, metalness: 0.22, roughness: 0.13, clearcoat: 1, clearcoatRoughness: 0.06,
    emissive: color === "CYAN" ? "#063c52" : "#4b0d2b", emissiveIntensity: 0.55
  });
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.72, 48, 32), material);
  group.add(sphere);
  const band = new THREE.Mesh(
    new THREE.TorusGeometry(0.724, 0.055, 10, 64),
    color === "CYAN" ? cyanMaterial : pinkMaterial
  );
  band.rotation.x = Math.PI / 2.4;
  group.add(band);
  const highlight = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 16, 12),
    new THREE.MeshBasicMaterial({ color: "#ffffff" })
  );
  highlight.position.set(-0.24, 0.31, 0.48);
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
  cyanEnergy.uniforms.uTime.value = now * 0.001;
  pinkEnergy.uniforms.uTime.value = now * 0.001;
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
