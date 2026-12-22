import * as THREE from "three";
import WebGL from "three/addons/capabilities/WebGL.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import type { JoltPhysicsWorld, PhysicsBodyHandle, PhysicsShape } from "./physics/jolt-world";
import {
  createExperimentId,
  MAX_SAVED_EXPERIMENTS,
  readSavedExperiments,
  writeSavedExperiments,
  type ExperimentBodySnapshot,
  type ExperimentMotionType,
  type ExperimentObjectType,
  type ExperimentSceneSnapshot,
  type SavedExperiment
} from "./experiments";
import "./style.css";

function getRequiredElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`The required workspace element "${selector}" could not be found.`);
  }
  return element;
}

const viewport = getRequiredElement<HTMLDivElement>("#viewport");
const message = getRequiredElement<HTMLDivElement>("#viewport-message");
const engineStatus = getRequiredElement<HTMLSpanElement>("#engine-status");
const sceneStatus = getRequiredElement<HTMLSpanElement>("#scene-status");
const simulationStatus = getRequiredElement<HTMLSpanElement>("#simulation-status");
const bodyCountLabel = getRequiredElement<HTMLSpanElement>("#body-count");
const experimentTitle = getRequiredElement<HTMLSpanElement>("#experiment-title");
const experimentsCountLabel = getRequiredElement<HTMLSpanElement>("#experiments-count");
const experimentNameInput = getRequiredElement<HTMLInputElement>("#experiment-name");
const experimentSelect = getRequiredElement<HTMLSelectElement>("#experiment-select");
const experimentStatus = getRequiredElement<HTMLParagraphElement>("#experiment-status");

const addBoxButton = getRequiredElement<HTMLButtonElement>("#add-box");
const addSphereButton = getRequiredElement<HTMLButtonElement>("#add-sphere");
const addCylinderButton = getRequiredElement<HTMLButtonElement>("#add-cylinder");
const addPlatformButton = getRequiredElement<HTMLButtonElement>("#add-platform");
const addRampButton = getRequiredElement<HTMLButtonElement>("#add-ramp");
const runButton = getRequiredElement<HTMLButtonElement>("#run-simulation");
const pauseButton = getRequiredElement<HTMLButtonElement>("#pause-simulation");
const clearButton = getRequiredElement<HTMLButtonElement>("#clear-scene");
const moveButton = getRequiredElement<HTMLButtonElement>("#move-tool");
const rotateButton = getRequiredElement<HTMLButtonElement>("#rotate-tool");
const scaleButton = getRequiredElement<HTMLButtonElement>("#scale-tool");
const deleteButton = getRequiredElement<HTMLButtonElement>("#delete-object");
const undoButton = getRequiredElement<HTMLButtonElement>("#undo-action");
const redoButton = getRequiredElement<HTMLButtonElement>("#redo-action");
const saveExperimentButton = getRequiredElement<HTMLButtonElement>("#save-experiment");
const loadExperimentButton = getRequiredElement<HTMLButtonElement>("#load-experiment");
const deleteExperimentButton = getRequiredElement<HTMLButtonElement>("#delete-experiment");
const graphicsQualitySelect = getRequiredElement<HTMLSelectElement>("#graphics-quality");
const inspectorEmpty = getRequiredElement<HTMLDivElement>("#inspector-empty");
const inspectorContent = getRequiredElement<HTMLDivElement>("#inspector-content");
const inspectorObjectType = getRequiredElement<HTMLSpanElement>("#inspector-object-type");
const inspectorObjectName = getRequiredElement<HTMLSpanElement>("#inspector-object-name");
const inspectorObjectId = getRequiredElement<HTMLSpanElement>("#inspector-object-id");
const inspectorFriction = getRequiredElement<HTMLInputElement>("#physics-friction");
const inspectorRestitution = getRequiredElement<HTMLInputElement>("#physics-restitution");

type InspectorFieldGroup = "position" | "rotation" | "scale";
type InspectorAxis = "x" | "y" | "z";
const inspectorFields: Record<InspectorFieldGroup, Record<InspectorAxis, HTMLInputElement>> = {
  position: {
    x: getRequiredElement<HTMLInputElement>("#position-x"),
    y: getRequiredElement<HTMLInputElement>("#position-y"),
    z: getRequiredElement<HTMLInputElement>("#position-z")
  },
  rotation: {
    x: getRequiredElement<HTMLInputElement>("#rotation-x"),
    y: getRequiredElement<HTMLInputElement>("#rotation-y"),
    z: getRequiredElement<HTMLInputElement>("#rotation-z")
  },
  scale: {
    x: getRequiredElement<HTMLInputElement>("#scale-x"),
    y: getRequiredElement<HTMLInputElement>("#scale-y"),
    z: getRequiredElement<HTMLInputElement>("#scale-z")
  }
};
const inspectorInputs = [
  inspectorFields.position.x, inspectorFields.position.y, inspectorFields.position.z,
  inspectorFields.rotation.x, inspectorFields.rotation.y, inspectorFields.rotation.z,
  inspectorFields.scale.x, inspectorFields.scale.y, inspectorFields.scale.z,
  inspectorFriction,
  inspectorRestitution
];

const addButtons = [addBoxButton, addSphereButton, addCylinderButton, addPlatformButton, addRampButton];
const transformButtons = [moveButton, rotateButton, scaleButton];
const allToolbarButtons = [
  ...addButtons,
  ...transformButtons,
  runButton,
  pauseButton,
  clearButton,
  deleteButton,
  undoButton,
  redoButton,
  saveExperimentButton,
  loadExperimentButton,
  deleteExperimentButton,
  graphicsQualitySelect
];

// A fixed physics step keeps simulation independent from browser render timing.
const FIXED_STEP = 1 / 60;
const MAX_FRAME_DELTA = 0.1;
const MAX_SUBSTEPS_PER_FRAME = 5;
const RAMP_SLOPE_ANGLE = THREE.MathUtils.degToRad(18);

type ObjectType = ExperimentObjectType;
type BodyMotionType = ExperimentMotionType;
type TransformMode = "translate" | "rotate" | "scale";

type VisibleBody = {
  handle: PhysicsBodyHandle;
  mesh: THREE.Mesh;
  type: ObjectType;
  motionType: BodyMotionType;
  /** Last scale successfully installed in the physics collider. */
  physicsScale: THREE.Vector3;
  /** Material values mirrored from the native Jolt body. */
  friction: number;
  restitution: number;
};

type BodySnapshot = ExperimentBodySnapshot;
type SceneSnapshot = ExperimentSceneSnapshot;

let physicsWorld: JoltPhysicsWorld | null = null;
let workspaceCanvas: HTMLCanvasElement | null = null;
let transformControls: TransformControls | null = null;
let placementType: ObjectType | null = null;
let placementPreview: THREE.Mesh | null = null;
let selectedBody: VisibleBody | null = null;
let currentTransformMode: TransformMode = "translate";
let running = false;
let disposed = false;
let accumulator = 0;
let previousFrameTime = 0;
let animationFrame = 0;

// User-created objects live here; floor and editor guides are scene infrastructure.
const visibleBodies: VisibleBody[] = [];
const undoHistory: SceneSnapshot[] = [];
const redoHistory: SceneSnapshot[] = [];
const MAX_HISTORY_STEPS = 50;
const savedExperiments: SavedExperiment[] = [];
let activeExperimentId: string | null = null;
let activeExperimentName: string | null = null;
let transformDragSnapshot: SceneSnapshot | null = null;
let activeScene: THREE.Scene | null = null;

function setEngineStatus(value: string): void {
  engineStatus.textContent = value;
}

function setSceneStatus(value: string): void {
  sceneStatus.textContent = value;
}

function setExperimentStatus(value: string): void {
  experimentStatus.textContent = value;
}

function updateExperimentControls(): void {
  const ready = physicsWorld !== null;
  const selectedId = experimentSelect.value;
  const hasSelectedExperiment = savedExperiments.some((experiment) => experiment.id === selectedId);

  experimentNameInput.disabled = !ready;
  saveExperimentButton.disabled = !ready;
  loadExperimentButton.disabled = !ready || !hasSelectedExperiment;
  deleteExperimentButton.disabled = !ready || !hasSelectedExperiment;
}

function renderSavedExperiments(preferredId = experimentSelect.value): void {
  const items = [...savedExperiments].sort((left, right) => right.updatedAt - left.updatedAt);
  experimentSelect.replaceChildren();

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = items.length > 0 ? "Choose a saved experiment" : "No saved experiments";
  experimentSelect.append(placeholder);

  for (const experiment of items) {
    const option = document.createElement("option");
    option.value = experiment.id;
    option.textContent = `${experiment.name} · ${new Date(experiment.updatedAt).toLocaleString()}`;
    experimentSelect.append(option);
  }

  experimentsCountLabel.textContent = `${savedExperiments.length} / ${MAX_SAVED_EXPERIMENTS} saved`;
  experimentSelect.value = items.some((experiment) => experiment.id === preferredId) ? preferredId : "";
  updateExperimentControls();
}

function initialiseSavedExperiments(): void {
  try {
    savedExperiments.splice(0, savedExperiments.length, ...readSavedExperiments());
    renderSavedExperiments();
    setExperimentStatus(savedExperiments.length > 0
      ? `${savedExperiments.length} saved experiment${savedExperiments.length === 1 ? "" : "s"} available on this device.`
      : "Your experiments stay on this device.");
  } catch (error) {
    console.warn("Unable to read browser-local experiments:", error);
    renderSavedExperiments();
    setExperimentStatus("Browser storage is unavailable. Your experiments cannot be loaded here.");
  }
}

function captureSceneSnapshot(): SceneSnapshot {
  return {
    bodies: visibleBodies.map((body) => ({
      type: body.type,
      motionType: body.motionType,
      position: body.mesh.position.toArray() as [number, number, number],
      quaternion: body.mesh.quaternion.toArray() as [number, number, number, number],
      scale: body.mesh.scale.toArray() as [number, number, number],
      friction: body.friction,
      restitution: body.restitution
    })),
    selectedIndex: selectedBody ? visibleBodies.indexOf(selectedBody) : null
  };
}

function sceneSnapshotsEqual(left: SceneSnapshot, right: SceneSnapshot): boolean {
  if (left.selectedIndex !== right.selectedIndex || left.bodies.length !== right.bodies.length) return false;
  const near = (a: number, b: number) => Math.abs(a - b) < 0.00001;

  return left.bodies.every((body, index) => {
    const other = right.bodies[index];
    if (!other || body.type !== other.type || body.motionType !== other.motionType) return false;
    return near(body.friction, other.friction)
      && near(body.restitution, other.restitution)
      && body.position.every((value, axis) => near(value, other.position[axis]!))
      && body.quaternion.every((value, axis) => near(value, other.quaternion[axis]!))
      && body.scale.every((value, axis) => near(value, other.scale[axis]!));
  });
}

function recordHistory(previous: SceneSnapshot): void {
  if (sceneSnapshotsEqual(previous, captureSceneSnapshot())) return;
  undoHistory.push(previous);
  if (undoHistory.length > MAX_HISTORY_STEPS) undoHistory.shift();
  redoHistory.length = 0;
  updateToolbar();
}

// Keep the inspector as a view of the selected mesh, not a second source of truth.
function updateInspector(force = false): void {
  const body = selectedBody;
  const hasSelection = body !== null;
  inspectorEmpty.hidden = hasSelection;
  inspectorContent.hidden = !hasSelection;
  inspectorInputs.forEach((input) => { input.disabled = !hasSelection || physicsWorld === null; });
  inspectorObjectType.textContent = body ? body.type.toUpperCase() : "NO SELECTION";

  if (!body) {
    inspectorObjectName.textContent = "No object selected";
    inspectorObjectId.textContent = "Select an object in the workspace";
    inspectorInputs.forEach((input) => { input.value = ""; });
    return;
  }

  const activeElement = document.activeElement;
  if (!force && activeElement instanceof HTMLInputElement && inspectorInputs.includes(activeElement)) {
    return;
  }

  const formatValue = (value: number): string => String(Number(value.toFixed(3)));
  const rotation = new THREE.Euler().setFromQuaternion(body.mesh.quaternion, "XYZ");

  inspectorObjectName.textContent = `${body.type[0]!.toUpperCase()}${body.type.slice(1)} · #${body.handle}`;
  inspectorObjectId.textContent = `OBJECT ID ${body.handle}`;

  inspectorFields.position.x.value = formatValue(body.mesh.position.x);
  inspectorFields.position.y.value = formatValue(body.mesh.position.y);
  inspectorFields.position.z.value = formatValue(body.mesh.position.z);

  inspectorFields.rotation.x.value = formatValue(THREE.MathUtils.radToDeg(rotation.x));
  inspectorFields.rotation.y.value = formatValue(THREE.MathUtils.radToDeg(rotation.y));
  inspectorFields.rotation.z.value = formatValue(THREE.MathUtils.radToDeg(rotation.z));

  inspectorFields.scale.x.value = formatValue(body.mesh.scale.x);
  inspectorFields.scale.y.value = formatValue(body.mesh.scale.y);
  inspectorFields.scale.z.value = formatValue(body.mesh.scale.z);
  inspectorFriction.value = formatValue(body.friction);
  inspectorRestitution.value = formatValue(body.restitution);
}

// Apply a numeric edit to both the render mesh and its native Jolt body.
function commitInspectorField(group: InspectorFieldGroup, axis: InspectorAxis, value: number): void {
  const body = selectedBody;
  if (!body || !physicsWorld) return;

  if (!Number.isFinite(value)) {
    updateInspector(true);
    setSceneStatus("Enter a valid numeric value");
    return;
  }

  pauseSimulation();
  const previousScene = captureSceneSnapshot();
  const axisIndex = axis === "x" ? 0 : axis === "y" ? 1 : 2;

  if (group === "scale") {
    const scaledValue = THREE.MathUtils.clamp(value, 0.1, 5);
    const nextScale = body.mesh.scale.clone();

    if (body.type === "sphere") {
      nextScale.setScalar(scaledValue);
    } else if (body.type === "cylinder") {
      if (axis === "y") {
        nextScale.y = scaledValue;
      } else {
        nextScale.x = scaledValue;
        nextScale.z = scaledValue;
      }
    } else {
      nextScale.setComponent(axisIndex, scaledValue);
    }

    try {
      physicsWorld.setScale(body.handle, {
        x: nextScale.x,
        y: nextScale.y,
        z: nextScale.z
      });
      body.mesh.scale.copy(nextScale);
      body.physicsScale.copy(nextScale);
    } catch (error) {
      console.error("Unable to update the selected object's scale:", error);
      setSceneStatus("Scale was not applied; the previous size was restored");
      updateInspector(true);
      return;
    }
  } else {
    const previousPosition = body.mesh.position.clone();
    const previousQuaternion = body.mesh.quaternion.clone();

    if (group === "position") {
      body.mesh.position.setComponent(axisIndex, value);
    } else {
      const euler = new THREE.Euler().setFromQuaternion(body.mesh.quaternion, "XYZ");
      const radians = THREE.MathUtils.degToRad(value);
      if (axis === "x") euler.x = radians;
      else if (axis === "y") euler.y = radians;
      else euler.z = radians;
      body.mesh.quaternion.setFromEuler(euler);
    }

    try {
      physicsWorld.setTransform(body.handle, {
        position: { x: body.mesh.position.x, y: body.mesh.position.y, z: body.mesh.position.z },
        rotation: {
          x: body.mesh.quaternion.x,
          y: body.mesh.quaternion.y,
          z: body.mesh.quaternion.z,
          w: body.mesh.quaternion.w
        }
      });
    } catch (error) {
      body.mesh.position.copy(previousPosition);
      body.mesh.quaternion.copy(previousQuaternion);
      console.error("Unable to update the selected object's transform:", error);
      setSceneStatus("That value was rejected; the previous transform was restored");
      updateInspector(true);
      return;
    }
  }

  recordHistory(previousScene);
  updateInspector(true);
  setSceneStatus(`${group[0]!.toUpperCase()}${group.slice(1)} ${axis.toUpperCase()} updated`);
}

// Commit a single material edit to Jolt and keep the selected-object cache in sync.
function commitMaterialField(field: "friction" | "restitution", value: number): void {
  const body = selectedBody;
  if (!body || !physicsWorld) return;

  if (!Number.isFinite(value)) {
    updateInspector(true);
    setSceneStatus("Enter a valid material value");
    return;
  }

  pauseSimulation();
  const previousScene = captureSceneSnapshot();
  const nextMaterial = {
    friction: body.friction,
    restitution: body.restitution
  };
  nextMaterial[field] = THREE.MathUtils.clamp(value, 0, 1);

  try {
    physicsWorld.setMaterial(body.handle, nextMaterial);
    body.friction = nextMaterial.friction;
    body.restitution = nextMaterial.restitution;
  } catch (error) {
    console.error("Unable to update the selected object's physics material:", error);
    setSceneStatus("Material was not applied; the previous values were restored");
    updateInspector(true);
    return;
  }

  recordHistory(previousScene);
  updateInspector(true);
  setSceneStatus(`${field === "friction" ? "Friction" : "Restitution"} updated`);
}

function showViewportError(content: HTMLElement | string): void {
  message.replaceChildren();
  if (typeof content === "string") {
    message.textContent = content;
  } else {
    message.append(content);
  }
  message.classList.add("is-error");
  setEngineStatus("Workspace unavailable");
  setSceneStatus("Unable to start the workspace");
  allToolbarButtons.forEach((button) => { button.disabled = true; });
  inspectorInputs.forEach((input) => { input.disabled = true; });
}

// Keep object count and run/pause labels synchronised after every edit.
function updateBodyCount(): void {
  const count = visibleBodies.length;
  bodyCountLabel.textContent = `${count} ${count === 1 ? "object" : "objects"}`;
  simulationStatus.textContent = `${running ? "Running" : "Paused"} · ${count} ${count === 1 ? "object" : "objects"}`;
  if (workspaceCanvas) workspaceCanvas.dataset.objectCount = String(count);
}

// Button state is derived from readiness, selection and placement state.
function updateToolbar(): void {
  const ready = physicsWorld !== null;
  addButtons.forEach((button) => { button.disabled = !ready; });
  transformButtons.forEach((button) => { button.disabled = !ready || selectedBody === null; });
  runButton.disabled = !ready || running || visibleBodies.length === 0 || placementType !== null;
  pauseButton.disabled = !ready || !running;
  clearButton.disabled = !ready || visibleBodies.length === 0;
  deleteButton.disabled = !ready || selectedBody === null;
  undoButton.disabled = !ready || undoHistory.length === 0;
  redoButton.disabled = !ready || redoHistory.length === 0;
  updateExperimentControls();
}

function setPlacementButtonState(type: ObjectType | null): void {
  const entries: Array<[HTMLButtonElement, ObjectType]> = [
    [addBoxButton, "box"],
    [addSphereButton, "sphere"],
    [addCylinderButton, "cylinder"],
    [addPlatformButton, "platform"],
    [addRampButton, "ramp"]
  ];
  for (const [button, buttonType] of entries) {
    const active = type === buttonType;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
}

function setTransformButtonState(mode: TransformMode): void {
  const entries: Array<[HTMLButtonElement, TransformMode]> = [
    [moveButton, "translate"],
    [rotateButton, "rotate"],
    [scaleButton, "scale"]
  ];
  for (const [button, buttonMode] of entries) {
    const active = mode === buttonMode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
}

function setTransformMode(mode: TransformMode): void {
  currentTransformMode = mode;
  transformControls?.setMode(mode);
  if (workspaceCanvas) workspaceCanvas.dataset.transformMode = mode;
  setTransformButtonState(mode);
  if (selectedBody) {
    setSceneStatus(`${selectedBody.type[0]!.toUpperCase()}${selectedBody.type.slice(1)} selected · ${mode}`);
  }
}

// Detach the gizmo and remove the selection highlight from the previous mesh.
function clearSelection(): void {
  if (selectedBody) {
    const material = selectedBody.mesh.material;
    const materials = Array.isArray(material) ? material : [material];
    for (const item of materials) {
      if (item instanceof THREE.MeshStandardMaterial) {
        item.emissive.setHex(0x000000);
        item.emissiveIntensity = 0;
      }
    }
  }

  transformControls?.detach();
  selectedBody = null;
  if (workspaceCanvas) delete workspaceCanvas.dataset.selectedBody;
  updateToolbar();
  updateInspector(true);
}

// The same mesh is used for raycast selection and the transform gizmo.
function selectBody(body: VisibleBody | null): void {
  if (selectedBody === body) return;
  clearSelection();
  if (!body) return;

  selectedBody = body;
  const material = body.mesh.material;
  const materials = Array.isArray(material) ? material : [material];
  for (const item of materials) {
    if (item instanceof THREE.MeshStandardMaterial) {
      item.emissive.setHex(0x245bff);
      item.emissiveIntensity = 0.18;
    }
  }

  transformControls?.attach(body.mesh);
  if (workspaceCanvas) workspaceCanvas.dataset.selectedBody = String(body.handle);
  updateToolbar();
  updateInspector(true);
  setSceneStatus(`${body.type[0]!.toUpperCase()}${body.type.slice(1)} selected · ${currentTransformMode}`);
}

// Release geometry/material buffers whenever an object or preview leaves the scene.
function disposeMesh(mesh: THREE.Mesh): void {
  mesh.geometry.dispose();
  const material = mesh.material;
  if (Array.isArray(material)) {
    material.forEach((item) => item.dispose());
  } else {
    material.dispose();
  }
}

// The preview is visual-only; cancelling it must never create a physics body.
function cancelPlacementMode(): void {
  placementType = null;
  setPlacementButtonState(null);
  if (placementPreview && activeScene) {
    activeScene.remove(placementPreview);
    disposeMesh(placementPreview);
  }
  placementPreview = null;
  if (workspaceCanvas) workspaceCanvas.dataset.placementMode = "none";
  updateToolbar();
}

// Delete the visible mesh and native collider as one editor operation.
function deleteSelectedBody(): void {
  if (!physicsWorld || !activeScene || !selectedBody) return;
  pauseSimulation();
  const previousScene = captureSceneSnapshot();
  const body = selectedBody;
  clearSelection();
  physicsWorld.removeBody(body.handle);
  activeScene.remove(body.mesh);
  disposeMesh(body.mesh);
  const index = visibleBodies.indexOf(body);
  if (index >= 0) visibleBodies.splice(index, 1);
  updateBodyCount();
  updateToolbar();
  recordHistory(previousScene);
  setSceneStatus("Object deleted");
}

// Editing pauses physics and discards any incomplete fixed-step remainder.
function pauseSimulation(): void {
  if (!running) return;
  running = false;
  accumulator = 0;
  updateBodyCount();
  updateToolbar();
}

// Start with an empty accumulator so paused time is not caught up later.
function startSimulation(): void {
  if (!physicsWorld || visibleBodies.length === 0) return;
  running = true;
  accumulator = 0;
  previousFrameTime = performance.now();
  updateBodyCount();
  updateToolbar();
}

function getObjectCenterHeight(type: ObjectType): number {
  switch (type) {
    case "box": return 0.3;
    case "sphere":
    case "cylinder": return 0.32;
    case "platform": return 0.15;
    case "ramp": return 0.62;
  }
}

// Keep each primitive's visual geometry and physical dimensions together.
function makeShapeDefinition(type: ObjectType): {
  shape: PhysicsShape;
  geometry: THREE.BufferGeometry;
  color: number;
  centerHeight: number;
} {
  if (type === "box") {
    return {
      shape: { type: "box", halfExtents: { x: 0.3, y: 0.3, z: 0.3 } },
      geometry: new THREE.BoxGeometry(0.6, 0.6, 0.6),
      color: 0x245bff,
      centerHeight: 0.3
    };
  }
  if (type === "sphere") {
    return {
      shape: { type: "sphere", radius: 0.32 },
      geometry: new THREE.SphereGeometry(0.32, 20, 16),
      color: 0x25272d,
      centerHeight: 0.32
    };
  }
  if (type === "platform") {
    return {
      shape: { type: "box", halfExtents: { x: 1.8, y: 0.15, z: 1.2 } },
      geometry: new THREE.BoxGeometry(3.6, 0.3, 2.4),
      color: 0x657b96,
      centerHeight: 0.15
    };
  }
  if (type === "ramp") {
    return {
      shape: { type: "box", halfExtents: { x: 1.6, y: 0.12, z: 0.55 } },
      geometry: new THREE.BoxGeometry(3.2, 0.24, 1.1),
      color: 0xd99a54,
      centerHeight: 0.62
    };
  }
  return {
    shape: { type: "cylinder", halfHeight: 0.32, radius: 0.29 },
    geometry: new THREE.CylinderGeometry(0.29, 0.29, 0.64, 20),
    color: 0xffffff,
    centerHeight: 0.32
  };
}

// Create the render mesh and Jolt body at the same world-space transform.
function addShape(type: ObjectType, position: THREE.Vector3, recordUndo = true): VisibleBody | null {
  if (!physicsWorld || !activeScene) return null;

  // Any edit pauses the simulation before changing the physics world.
  pauseSimulation();
  const previousScene = recordUndo ? captureSceneSnapshot() : null;

  const definition = makeShapeDefinition(type);
  const material = new THREE.MeshStandardMaterial({
    color: definition.color,
    roughness: 0.82,
    metalness: 0
  });
  const mesh = new THREE.Mesh(definition.geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.position.copy(position);
  if (type === "ramp") mesh.rotation.z = RAMP_SLOPE_ANGLE;
  const motionType: BodyMotionType = type === "platform" || type === "ramp" ? "static" : "dynamic";

  try {
    const friction = 0.68;
    const restitution = 0.02;
    const handle = physicsWorld.createBody({
      shape: definition.shape,
      position: { x: position.x, y: position.y, z: position.z },
      rotation: {
        x: mesh.quaternion.x,
        y: mesh.quaternion.y,
        z: mesh.quaternion.z,
        w: mesh.quaternion.w
      },
      motionType,
      friction,
      restitution
    });
    const body: VisibleBody = {
      handle,
      mesh,
      type,
      motionType,
      physicsScale: new THREE.Vector3(1, 1, 1),
      friction,
      restitution
    };
    activeScene.add(mesh);
    visibleBodies.push(body);
    updateBodyCount();
    updateToolbar();
    if (previousScene) recordHistory(previousScene);
    setSceneStatus(`${type[0]!.toUpperCase()}${type.slice(1)} placed · click to select`);
    return body;
  } catch (error) {
    disposeMesh(mesh);
    console.error("Unable to add a physics object:", error);
    setSceneStatus("Could not create that object");
    return null;
  }
}

// Remove all editor-created bodies while preserving the shared ground and guides.
function removeAllVisibleBodies(): void {
  if (!physicsWorld || !activeScene) return;
  for (const body of [...visibleBodies]) {
    physicsWorld.removeBody(body.handle);
    activeScene.remove(body.mesh);
    disposeMesh(body.mesh);
  }
  visibleBodies.length = 0;
  updateBodyCount();
  updateToolbar();
}

function rebuildScene(snapshot: SceneSnapshot): boolean {
  if (!physicsWorld || !activeScene) return false;
  pauseSimulation();
  cancelPlacementMode();
  clearSelection();
  removeAllVisibleBodies();

  try {
    for (const saved of snapshot.bodies) {
      const body = addShape(saved.type, new THREE.Vector3(...saved.position), false);
      if (!body) throw new Error(`Could not recreate the ${saved.type} object.`);
      if (body.motionType !== saved.motionType) {
        throw new Error(`The ${saved.type} object's physics motion type changed.`);
      }

      body.mesh.quaternion.fromArray(saved.quaternion);
      body.mesh.scale.fromArray(saved.scale);
      physicsWorld.setTransform(body.handle, {
        position: { x: saved.position[0], y: saved.position[1], z: saved.position[2] },
        rotation: {
          x: saved.quaternion[0],
          y: saved.quaternion[1],
          z: saved.quaternion[2],
          w: saved.quaternion[3]
        }
      });
      physicsWorld.setScale(body.handle, {
        x: saved.scale[0],
        y: saved.scale[1],
        z: saved.scale[2]
      });
      physicsWorld.setMaterial(body.handle, {
        friction: saved.friction,
        restitution: saved.restitution
      });
      body.physicsScale.copy(body.mesh.scale);
      body.friction = saved.friction;
      body.restitution = saved.restitution;
    }

    if (snapshot.selectedIndex !== null) {
      selectBody(visibleBodies[snapshot.selectedIndex] ?? null);
    }
    updateInspector(true);
    updateBodyCount();
    updateToolbar();
    return true;
  } catch (error) {
    console.error("Unable to rebuild the editor scene from history:", error);
    removeAllVisibleBodies();
    clearSelection();
    setSceneStatus("Undo/Redo could not restore the scene");
    updateInspector(true);
    return false;
  }
}

function applyHistorySnapshot(target: SceneSnapshot, fallback: SceneSnapshot): boolean {
  if (rebuildScene(target)) return true;
  // If rebuilding a history entry fails, try to recover the scene that was visible
  // immediately before the undo/redo request rather than leaving a partial scene.
  if (!rebuildScene(fallback)) {
    setSceneStatus("History restore failed; the workspace was reset");
  }
  return false;
}

function undoEdit(): void {
  if (undoHistory.length === 0 || !physicsWorld) return;
  pauseSimulation();
  const current = captureSceneSnapshot();
  const previous = undoHistory[undoHistory.length - 1]!;
  if (!applyHistorySnapshot(previous, current)) return;
  undoHistory.pop();
  redoHistory.push(current);
  updateToolbar();
  setSceneStatus("Undo applied");
}

function redoEdit(): void {
  if (redoHistory.length === 0 || !physicsWorld) return;
  pauseSimulation();
  const current = captureSceneSnapshot();
  const next = redoHistory[redoHistory.length - 1]!;
  if (!applyHistorySnapshot(next, current)) return;
  redoHistory.pop();
  undoHistory.push(current);
  if (undoHistory.length > MAX_HISTORY_STEPS) undoHistory.shift();
  updateToolbar();
  setSceneStatus("Redo applied");
}

function saveExperiment(): void {
  if (!physicsWorld) return;
  pauseSimulation();

  const name = experimentNameInput.value.trim();
  if (name.length === 0) {
    setExperimentStatus("Enter a name before saving your experiment.");
    experimentNameInput.focus();
    return;
  }
  if (name.length > 40) {
    setExperimentStatus("Experiment names must be 40 characters or fewer.");
    return;
  }

  const now = Date.now();
  const existingIndex = savedExperiments.findIndex((experiment) => experiment.id === activeExperimentId);
  if (existingIndex < 0 && savedExperiments.length >= MAX_SAVED_EXPERIMENTS) {
    setExperimentStatus(`You have reached the ${MAX_SAVED_EXPERIMENTS}-experiment limit. Delete a saved experiment before adding another.`);
    return;
  }

  const previous = existingIndex >= 0 ? savedExperiments[existingIndex]! : null;
  const saved: SavedExperiment = {
    id: previous?.id ?? createExperimentId(),
    name,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    scene: captureSceneSnapshot()
  };
  const next = [...savedExperiments];
  if (existingIndex >= 0) next[existingIndex] = saved;
  else next.push(saved);

  try {
    writeSavedExperiments(next);
    savedExperiments.splice(0, savedExperiments.length, ...next);
    activeExperimentId = saved.id;
    activeExperimentName = saved.name;
    experimentTitle.textContent = saved.name;
    experimentNameInput.value = saved.name;
    renderSavedExperiments(saved.id);
    setExperimentStatus(`Saved “${saved.name}” on this device.`);
  } catch (error) {
    console.error("Unable to save this experiment:", error);
    setExperimentStatus("Could not save this experiment. Check available browser storage and try again.");
  }
}

function loadExperiment(): void {
  if (!physicsWorld) return;
  const saved = savedExperiments.find((experiment) => experiment.id === experimentSelect.value);
  if (!saved) {
    setExperimentStatus("Choose a saved experiment to load.");
    return;
  }

  pauseSimulation();
  const previousScene = captureSceneSnapshot();
  if (!applyHistorySnapshot(saved.scene, previousScene)) {
    setExperimentStatus("This saved experiment could not be loaded; the previous scene was restored.");
    return;
  }

  recordHistory(previousScene);
  activeExperimentId = saved.id;
  activeExperimentName = saved.name;
  experimentTitle.textContent = saved.name;
  experimentNameInput.value = saved.name;
  setExperimentStatus(`Loaded “${saved.name}”. You can undo this load with Undo or Ctrl+Z.`);
  updateToolbar();
}

function deleteExperiment(): void {
  const selectedId = experimentSelect.value;
  if (!selectedId) return;
  const saved = savedExperiments.find((experiment) => experiment.id === selectedId);
  if (!saved) return;

  const next = savedExperiments.filter((experiment) => experiment.id !== selectedId);
  try {
    writeSavedExperiments(next);
    savedExperiments.splice(0, savedExperiments.length, ...next);
    if (activeExperimentId === selectedId) activeExperimentId = null;
    renderSavedExperiments();
    setExperimentStatus(`Deleted saved record “${saved.name}”. The open scene was not changed.`);
  } catch (error) {
    console.error("Unable to delete this saved experiment:", error);
    setExperimentStatus("Could not delete the saved experiment. Browser storage may be unavailable.");
  }
}

function clearScene(): void {
  if (!physicsWorld || !activeScene) return;
  pauseSimulation();
  const previousScene = captureSceneSnapshot();
  cancelPlacementMode();
  clearSelection();
  removeAllVisibleBodies();
  recordHistory(previousScene);
  setSceneStatus("Scene cleared");
}

// Physics owns motion; copy its transforms into Three.js immediately before drawing.
function syncVisibleBodies(): void {
  if (!physicsWorld) return;

  for (const body of visibleBodies) {
    const transform = physicsWorld.readTransform(body.handle);
    body.mesh.position.set(
      transform.position.x,
      transform.position.y,
      transform.position.z
    );
    body.mesh.quaternion.set(
      transform.rotation.x,
      transform.rotation.y,
      transform.rotation.z,
      transform.rotation.w
    );
    if (selectedBody === body) updateInspector();
  }
}

// The renderer requires WebGL2; report the browser's own compatibility message.
if (!WebGL.isWebGL2Available()) {
  showViewportError(WebGL.getWebGL2ErrorMessage());
} else {
  try {
    const scene = new THREE.Scene();
    activeScene = scene;
    scene.background = new THREE.Color("#e9edf4");

    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 250);
    camera.position.set(8, 7, 10);
    const cameraTarget = new THREE.Vector3(0, 0.5, 0);
    camera.lookAt(cameraTarget);

    // Low is the intentional default: no antialiasing, shadows, or extra
    // pixel density. Higher quality remains opt-in.
    const renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: false,
      powerPreference: "high-performance"
    });
    renderer.setPixelRatio(1);
    renderer.setSize(Math.max(1, viewport.clientWidth), Math.max(1, viewport.clientHeight), false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = false;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.className = "viewport-canvas";
    renderer.domElement.setAttribute("aria-label", "3D physics workspace");

    type GraphicsQuality = "low" | "medium" | "high";

    // Higher presets are opt-in and trade pixel density/shadow cost for detail.
    function applyGraphicsQuality(quality: GraphicsQuality): void {
      // Low is always the startup profile. Higher profiles only apply after
      // the user explicitly changes this selector.
      const devicePixelRatio = window.devicePixelRatio || 1;
      const pixelRatio = quality === "low"
        ? 1
        : quality === "medium"
          ? Math.min(devicePixelRatio, 1.5)
          : Math.min(devicePixelRatio, 2);

      const shadowsEnabled = quality !== "low";
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(
        Math.max(1, viewport.clientWidth),
        Math.max(1, viewport.clientHeight),
        false
      );
      renderer.shadowMap.enabled = shadowsEnabled;
      keyLight.castShadow = shadowsEnabled;
      if (keyLight.shadow.map) {
        keyLight.shadow.map.dispose();
        keyLight.shadow.map = null;
      }
      const shadowMapSize = quality === "high" ? 2048 : 1024;
      keyLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
      keyLight.shadow.needsUpdate = true;
      keyLight.shadow.camera.near = 0.5;
      keyLight.shadow.camera.far = 40;
      keyLight.shadow.camera.left = -14;
      keyLight.shadow.camera.right = 14;
      keyLight.shadow.camera.top = 14;
      keyLight.shadow.camera.bottom = -14;
      keyLight.shadow.bias = -0.0002;
      keyLight.shadow.normalBias = 0.02;
      keyLight.shadow.radius = quality === "high" ? 3 : 2;
      keyLight.shadow.camera.updateProjectionMatrix();

      renderer.domElement.dataset.graphicsQuality = quality;
      renderer.domElement.dataset.shadowMap = String(shadowsEnabled);
      renderer.domElement.dataset.shadowMapSize = String(shadowsEnabled ? shadowMapSize : 0);
      renderer.domElement.dataset.renderPixelRatio = String(pixelRatio);
      graphicsQualitySelect.value = quality;
      graphicsQualitySelect.closest<HTMLElement>(".quality-control")?.setAttribute("data-quality", quality);
    }

    scene.add(new THREE.AmbientLight(0xffffff, 1.15));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
    keyLight.position.set(5, 9, 6);
    keyLight.castShadow = true;
    scene.add(keyLight);

    const initialQuality: GraphicsQuality = "low";
    applyGraphicsQuality(initialQuality);
    graphicsQualitySelect.addEventListener("change", () => {
      const selected = graphicsQualitySelect.value as GraphicsQuality;
      applyGraphicsQuality(selected);
      setSceneStatus(`Ready · ${selected} graphics · ${running ? "simulation running" : "simulation paused"}`);
    });

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 20),
      new THREE.MeshStandardMaterial({
        color: 0xe9edf4,
        roughness: 1,
        metalness: 0
      })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.008;
    ground.receiveShadow = true;
    scene.add(ground);

    const grid = new THREE.GridHelper(20, 20, 0x9ba9bf, 0xcbd3df);
    grid.position.y = 0.002;
    scene.add(grid);

    const axes = new THREE.AxesHelper(2.2);
    axes.position.y = 0.015;
    scene.add(axes);

    viewport.replaceChildren(renderer.domElement);

    // Navigation stays on the viewport: right-drag orbits, middle-drag pans,
    // and the wheel zooms. Left-click remains available for drawing and selection.
    const canvas = renderer.domElement;
    workspaceCanvas = canvas;
    canvas.dataset.objectCount = "0";
    canvas.dataset.placementMode = "none";
    canvas.dataset.transformMode = currentTransformMode;

    type ActivePointer = { id: number; button: number; x: number; y: number };
    let activePointer: ActivePointer | null = null;
    let suppressCanvasClick = false;
    let transformIsDragging = false;

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const placementPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const placementIntersection = new THREE.Vector3();

    transformControls = new TransformControls(camera, canvas);
    transformControls.setMode(currentTransformMode);
    transformControls.setSize(0.85);
    scene.add(transformControls.getHelper());
    // TransformControls emits mouseDown/mouseUp around an actual handle drag.
    // Capture the pre-drag scene before the first objectChange, then commit one
    // history item when the drag ends (including the native collider scale update).
    const finishTransformEdit = () => {
      // mouseUp and dragging-changed both report the end of a completed drag.
      // Only the first event commits the stored snapshot and native collider.
      if (!transformDragSnapshot) {
        updateInspector();
        return;
      }

      if (currentTransformMode === "scale" && selectedBody && physicsWorld) {
        const scale = selectedBody.mesh.scale;
        try {
          physicsWorld.setScale(selectedBody.handle, { x: scale.x, y: scale.y, z: scale.z });
          selectedBody.physicsScale.copy(scale);
          setSceneStatus(`${selectedBody.type[0]!.toUpperCase()}${selectedBody.type.slice(1)} scale updated`);
        } catch (error) {
          // Keep the render mesh and physics collider aligned when a shape is rejected.
          selectedBody.mesh.scale.copy(selectedBody.physicsScale);
          console.error("Unable to update the object's physics scale:", error);
          setSceneStatus("Scale was not applied; the previous size was restored");
        }
      }

      if (transformDragSnapshot) {
        recordHistory(transformDragSnapshot);
        transformDragSnapshot = null;
      }
      updateInspector();
    };

    transformControls.addEventListener("mouseDown", () => {
      if (selectedBody && physicsWorld) {
        transformDragSnapshot = captureSceneSnapshot();
      }
    });
    transformControls.addEventListener("mouseUp", finishTransformEdit);
    transformControls.addEventListener("dragging-changed", (event) => {
      transformIsDragging = Boolean(event.value);
      if (transformIsDragging) {
        suppressCanvasClick = true;
        pauseSimulation();
        // Keep this as a fallback for controls versions that report dragging
        // state without emitting their documented mouseDown event.
        if (!transformDragSnapshot && selectedBody && physicsWorld) {
          transformDragSnapshot = captureSceneSnapshot();
        }
      } else {
        // Also finish from dragging-changed for lost/missed mouseUp events.
        // finishTransformEdit is safe to call twice because it clears the snapshot.
        finishTransformEdit();
      }
    });
    transformControls.addEventListener("objectChange", () => {
      if (!physicsWorld || !selectedBody) return;
      const mesh = selectedBody.mesh;
      if (currentTransformMode === "scale") {
        const clampScale = (value: number) => THREE.MathUtils.clamp(value, 0.1, 5);
        if (selectedBody.type === "sphere") {
          const uniformScale = clampScale(Math.max(mesh.scale.x, mesh.scale.y, mesh.scale.z));
          mesh.scale.setScalar(uniformScale);
        } else if (selectedBody.type === "cylinder") {
          const radialScale = clampScale(Math.max(mesh.scale.x, mesh.scale.z));
          mesh.scale.set(radialScale, clampScale(mesh.scale.y), radialScale);
        } else {
          mesh.scale.set(
            clampScale(mesh.scale.x),
            clampScale(mesh.scale.y),
            clampScale(mesh.scale.z)
          );
        }
      }
      try {
        physicsWorld.setTransform(selectedBody.handle, {
          position: { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z },
          rotation: {
            x: mesh.quaternion.x,
            y: mesh.quaternion.y,
            z: mesh.quaternion.z,
            w: mesh.quaternion.w
          }
        });
      } catch (error) {
        console.error("Unable to update the selected physics body:", error);
        // Restore the last transform accepted by Jolt rather than leaving a
        // render-only edit that would snap back on the next simulation step.
        try {
          const accepted = physicsWorld.readTransform(selectedBody.handle);
          mesh.position.set(accepted.position.x, accepted.position.y, accepted.position.z);
          mesh.quaternion.set(
            accepted.rotation.x,
            accepted.rotation.y,
            accepted.rotation.z,
            accepted.rotation.w
          );
          mesh.scale.copy(selectedBody.physicsScale);
        } catch (restoreError) {
          console.error("Unable to restore the selected object's last valid transform:", restoreError);
        }
        setSceneStatus("That transform was rejected; the last valid state was restored");
      }
      updateInspector();
    });

    // Expose a small, query-gated helper for real pointer-driven gizmo tests.
    // It is absent from normal visits and does not change editor behaviour.
    type TestTransformMode = "translate" | "rotate" | "scale";
    type TestTransformAxis = "X" | "Y" | "Z";
    type TestTransformPoint = { x: number; y: number; worldPoint: [number, number, number] };
    type TestTransformSnapshot = {
      position: [number, number, number];
      quaternion: [number, number, number, number];
      scale: [number, number, number];
    };
    type DrawnToMotionTestApi = {
      findHandlePoint(mode: TestTransformMode, axis: TestTransformAxis): TestTransformPoint | null;
      getTransform(): TestTransformSnapshot | null;
      getActiveAxis(): string | null;
      getMaterial(): { friction: number; restitution: number } | null;
      getMotionType(): "static" | "dynamic" | "kinematic" | null;
      getHistoryState(): { undo: number; redo: number };
      getBodies(): Array<{
        type: ObjectType;
        motionType: "static" | "dynamic" | "kinematic";
        position: [number, number, number];
        quaternion: [number, number, number, number];
        scale: [number, number, number];
        friction: number;
        restitution: number;
      }>;
      getDragDelta(
        mode: TestTransformMode,
        axis: TestTransformAxis,
        worldPoint: [number, number, number]
      ): { x: number; y: number } | null;
    };

    if (new URLSearchParams(window.location.search).get("test") === "1") {
      const testWindow = window as Window & { __DRAWN_TO_MOTION_TEST__?: DrawnToMotionTestApi };
      testWindow.__DRAWN_TO_MOTION_TEST__ = {
        findHandlePoint(mode, axis) {
          if (!selectedBody || !transformControls || transformControls.getMode() !== mode) return null;

          const gizmo = transformControls.getHelper().children.find(
            (child) => child.type === "TransformControlsGizmo"
          ) as (THREE.Object3D & { picker: Record<TestTransformMode, THREE.Object3D> }) | undefined;
          if (!gizmo) return null;

          const picker = gizmo.picker[mode];
          const bounds = canvas.getBoundingClientRect();
          if (bounds.width <= 0 || bounds.height <= 0) return null;

          gizmo.updateMatrixWorld(true);
          camera.updateMatrixWorld(true);
          const worldCenter = selectedBody.mesh.getWorldPosition(new THREE.Vector3());
          const projectedCenter = worldCenter.clone().project(camera);
          const centerX = bounds.left + ((projectedCenter.x + 1) / 2) * bounds.width;
          const centerY = bounds.top + ((1 - projectedCenter.y) / 2) * bounds.height;
          const raycaster = transformControls.getRaycaster();

          // Search outward from the gizmo centre until TransformControls itself
          // identifies the requested picker axis at a real screen coordinate.
          for (let radius = 0; radius <= 100; radius += 3) {
            const samples = radius === 0 ? 1 : Math.max(12, Math.ceil((Math.PI * 2 * radius) / 6));
            for (let sample = 0; sample < samples; sample += 1) {
              const angle = (sample / samples) * Math.PI * 2;
              const x = centerX + Math.cos(angle) * radius;
              const y = centerY + Math.sin(angle) * radius;
              if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;

              const ndc = new THREE.Vector2(
                ((x - bounds.left) / bounds.width) * 2 - 1,
                -(((y - bounds.top) / bounds.height) * 2 - 1)
              );
              // Three.js runtime expects an NDC Vector2 here; the published
              // declaration incorrectly types this internal helper as PointerEvent.
              const controlsWithNdcHover = transformControls as unknown as {
                pointerHover(pointer: THREE.Vector2): void;
              };
              controlsWithNdcHover.pointerHover(ndc);
              if (transformControls.axis !== axis) continue;

              const hit = raycaster.intersectObject(picker, true)
                .find((intersection) => intersection.object.name === axis);
              if (hit) {
                return { x, y, worldPoint: hit.point.toArray() as [number, number, number] };
              }
            }
          }
          return null;
        },
        getTransform() {
          if (!selectedBody) return null;
          return {
            position: selectedBody.mesh.position.toArray() as [number, number, number],
            quaternion: selectedBody.mesh.quaternion.toArray() as [number, number, number, number],
            scale: selectedBody.mesh.scale.toArray() as [number, number, number]
          };
        },
        getActiveAxis() {
          return transformControls?.axis ?? null;
        },
        getMaterial() {
          if (!selectedBody || !physicsWorld) return null;
          return physicsWorld.readMaterial(selectedBody.handle);
        },
        getMotionType() {
          if (!selectedBody || !physicsWorld) return null;
          return physicsWorld.readMotionType(selectedBody.handle);
        },
        getHistoryState() {
          return { undo: undoHistory.length, redo: redoHistory.length };
        },
        getBodies() {
          return visibleBodies.map((body) => {
            const nativeTransform = physicsWorld?.readTransform(body.handle);
            const nativeMaterial = physicsWorld?.readMaterial(body.handle);
            return {
              type: body.type,
              motionType: physicsWorld?.readMotionType(body.handle) ?? body.motionType,
              position: nativeTransform
                ? [nativeTransform.position.x, nativeTransform.position.y, nativeTransform.position.z] as [number, number, number]
                : body.mesh.position.toArray() as [number, number, number],
              quaternion: nativeTransform
                ? [nativeTransform.rotation.x, nativeTransform.rotation.y, nativeTransform.rotation.z, nativeTransform.rotation.w] as [number, number, number, number]
                : body.mesh.quaternion.toArray() as [number, number, number, number],
              scale: body.mesh.scale.toArray() as [number, number, number],
              friction: nativeMaterial?.friction ?? body.friction,
              restitution: nativeMaterial?.restitution ?? body.restitution
            };
          });
        },
        getDragDelta(mode, axis, worldPoint) {
          if (!selectedBody || !transformControls) return null;
          const bounds = canvas.getBoundingClientRect();
          const center = selectedBody.mesh.getWorldPosition(new THREE.Vector3());
          const axisVector = new THREE.Vector3(
            axis === "X" ? 1 : 0,
            axis === "Y" ? 1 : 0,
            axis === "Z" ? 1 : 0
          );

          if (mode === "scale") {
            axisVector.applyQuaternion(selectedBody.mesh.quaternion).normalize();
          }

          const start = new THREE.Vector3(...worldPoint);
          let end: THREE.Vector3;
          if (mode === "rotate") {
            const radial = start.clone().sub(center);
            const rotation = new THREE.Quaternion().setFromAxisAngle(axisVector, 0.35);
            end = center.clone().add(radial.applyQuaternion(rotation));
          } else {
            end = start.clone().add(axisVector.multiplyScalar(0.65));
          }

          const startScreen = start.project(camera);
          const endScreen = end.project(camera);
          return {
            x: (endScreen.x - startScreen.x) * bounds.width / 2,
            y: -(endScreen.y - startScreen.y) * bounds.height / 2
          };
        }
      };
    }

    function updatePointerRay(event: MouseEvent | PointerEvent): boolean {
      const bounds = canvas.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return false;
      pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
      pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1;
      camera.updateMatrixWorld();
      raycaster.setFromCamera(pointer, camera);
      return true;
    }

    function getPlacementPosition(event: MouseEvent | PointerEvent, type: ObjectType): THREE.Vector3 | null {
      if (!updatePointerRay(event)) return null;
      if (!raycaster.ray.intersectPlane(placementPlane, placementIntersection)) return null;
      if (Math.abs(placementIntersection.x) > 9.6 || Math.abs(placementIntersection.z) > 9.6) {
        return null;
      }
      const centerHeight = getObjectCenterHeight(type);
      return new THREE.Vector3(placementIntersection.x, centerHeight, placementIntersection.z);
    }

    function updatePlacementPreview(event: PointerEvent): void {
      if (!placementType || !placementPreview) return;
      const position = getPlacementPosition(event, placementType);
      placementPreview.visible = position !== null;
      if (position) placementPreview.position.copy(position);
    }

    function setPlacementMode(type: ObjectType): void {
      if (placementType === type) {
        cancelPlacementMode();
        setSceneStatus("Placement cancelled");
        return;
      }

      cancelPlacementMode();
      clearSelection();
      pauseSimulation();
      placementType = type;

      const definition = makeShapeDefinition(type);
      const material = new THREE.MeshStandardMaterial({
        color: definition.color,
        roughness: 0.82,
        metalness: 0,
        transparent: true,
        opacity: 0.36,
        depthWrite: false
      });
      placementPreview = new THREE.Mesh(definition.geometry, material);
      placementPreview.castShadow = false;
      placementPreview.receiveShadow = false;
      placementPreview.renderOrder = 2;
      placementPreview.position.set(0, definition.centerHeight, 0);
      if (type === "ramp") placementPreview.rotation.z = RAMP_SLOPE_ANGLE;
      placementPreview.visible = false;
      activeScene?.add(placementPreview);

      canvas.dataset.placementMode = type;
      setPlacementButtonState(type);
      updateToolbar();
      setSceneStatus(`Placing ${type} · move the pointer and click to place · Esc to cancel`);
    }

    function handleCanvasClick(event: MouseEvent): void {
      if (event.button !== 0) return;
      if (suppressCanvasClick) {
        suppressCanvasClick = false;
        return;
      }
      if (transformIsDragging) return;

      if (placementType) {
        const type = placementType;
        const position = getPlacementPosition(event, type);
        if (!position) {
          setSceneStatus("Choose a position inside the workspace floor");
          return;
        }

        const body = addShape(type, position);
        cancelPlacementMode();
        if (body) selectBody(body);
        return;
      }

      if (!updatePointerRay(event)) return;
      const hits = raycaster.intersectObjects(visibleBodies.map((body) => body.mesh), false);
      if (hits.length > 0) {
        const hitMesh = hits[0]!.object;
        const body = visibleBodies.find((item) => item.mesh === hitMesh);
        selectBody(body ?? null);
      } else {
        clearSelection();
        setSceneStatus("No object selected");
      }
    }

    function lookAtCameraTarget(): void {
      camera.lookAt(cameraTarget);
      camera.updateMatrixWorld();
    }

    function handlePointerDown(event: PointerEvent): void {
      // Reset a stale suppression flag if a browser omits click after a gizmo drag.
      if (event.button === 0 && !transformIsDragging) suppressCanvasClick = false;
      if (event.button !== 1 && event.button !== 2) return;
      event.preventDefault();
      activePointer = {
        id: event.pointerId,
        button: event.button,
        x: event.clientX,
        y: event.clientY
      };
      canvas.setPointerCapture(event.pointerId);
    }

    function handlePointerMove(event: PointerEvent): void {
      if (placementType && !activePointer) {
        updatePlacementPreview(event);
      }
      if (!activePointer || activePointer.id !== event.pointerId) return;

      const deltaX = event.clientX - activePointer.x;
      const deltaY = event.clientY - activePointer.y;

      if (activePointer.button === 2) {
        const offset = camera.position.clone().sub(cameraTarget);
        const spherical = new THREE.Spherical().setFromVector3(offset);
        spherical.theta -= deltaX * 0.006;
        spherical.phi = THREE.MathUtils.clamp(
          spherical.phi - deltaY * 0.006,
          0.08,
          Math.PI - 0.08
        );
        camera.position.copy(cameraTarget).add(
          new THREE.Vector3().setFromSpherical(spherical)
        );
        lookAtCameraTarget();
      } else if (activePointer.button === 1) {
        const distance = camera.position.distanceTo(cameraTarget);
        const viewportHeight = Math.max(1, viewport.clientHeight);
        const worldUnitsPerPixel =
          (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / viewportHeight;
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
        const pan = right
          .multiplyScalar(-deltaX * worldUnitsPerPixel)
          .add(up.multiplyScalar(deltaY * worldUnitsPerPixel));

        camera.position.add(pan);
        cameraTarget.add(pan);
        lookAtCameraTarget();
      }

      activePointer.x = event.clientX;
      activePointer.y = event.clientY;
    }

    function handlePointerEnd(event: PointerEvent): void {
      if (!activePointer || activePointer.id !== event.pointerId) return;
      if (event.type !== "lostpointercapture" && canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      activePointer = null;
    }

    function handleWheel(event: WheelEvent): void {
      event.preventDefault();
      const offset = camera.position.clone().sub(cameraTarget);
      const currentDistance = offset.length();
      const nextDistance = THREE.MathUtils.clamp(
        currentDistance * Math.exp(event.deltaY * 0.001),
        2.5,
        70
      );
      offset.setLength(nextDistance);
      camera.position.copy(cameraTarget).add(offset);
      lookAtCameraTarget();
    }

    function preventViewportContextMenu(event: MouseEvent): void {
      event.preventDefault();
    }

    function handleKeyboardShortcuts(event: KeyboardEvent): void {
      const target = event.target;
      const editingText = target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable);

      if ((event.ctrlKey || event.metaKey) && !editingText) {
        const key = event.key.toLowerCase();
        if (key === "z") {
          event.preventDefault();
          if (event.shiftKey) redoEdit();
          else undoEdit();
          return;
        }
        if (key === "y") {
          event.preventDefault();
          redoEdit();
          return;
        }
      }

      if (event.key !== "Escape") return;
      if (placementType) {
        cancelPlacementMode();
        setSceneStatus("Placement cancelled");
      } else if (selectedBody) {
        clearSelection();
        setSceneStatus("Selection cleared");
      }
    }

    canvas.addEventListener("pointerdown", handlePointerDown);
    canvas.addEventListener("pointermove", handlePointerMove);
    canvas.addEventListener("pointerup", handlePointerEnd);
    canvas.addEventListener("pointercancel", handlePointerEnd);
    canvas.addEventListener("lostpointercapture", handlePointerEnd);
    canvas.addEventListener("click", handleCanvasClick);
    canvas.addEventListener("contextmenu", preventViewportContextMenu);
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    window.addEventListener("keydown", handleKeyboardShortcuts);

    // Keep camera projection and drawing-buffer dimensions aligned on resize.
    const resizeObserver = new ResizeObserver(() => {
      const width = Math.max(1, viewport.clientWidth);
      const height = Math.max(1, viewport.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    });
    resizeObserver.observe(viewport);

    // Render continuously, but advance Jolt only while the simulation is running.
    function animate(now: number): void {
      if (disposed) return;
      animationFrame = window.requestAnimationFrame(animate);

      if (running && physicsWorld) {
        const elapsed = Math.min(
          Math.max(0, (now - previousFrameTime) / 1000),
          MAX_FRAME_DELTA
        );
        previousFrameTime = now;
        accumulator += elapsed;

        let substeps = 0;
        while (accumulator >= FIXED_STEP && substeps < MAX_SUBSTEPS_PER_FRAME) {
          physicsWorld.step(FIXED_STEP);
          accumulator -= FIXED_STEP;
          substeps += 1;
        }

        // Avoid an unbounded catch-up loop after a slow frame or background tab.
        if (substeps === MAX_SUBSTEPS_PER_FRAME && accumulator > FIXED_STEP) {
          accumulator = FIXED_STEP;
        }
        syncVisibleBodies();
      } else {
        previousFrameTime = now;
      }

      renderer.render(scene, camera);
    }

    addBoxButton.addEventListener("click", () => setPlacementMode("box"));
    addSphereButton.addEventListener("click", () => setPlacementMode("sphere"));
    addCylinderButton.addEventListener("click", () => setPlacementMode("cylinder"));
    addPlatformButton.addEventListener("click", () => setPlacementMode("platform"));
    addRampButton.addEventListener("click", () => setPlacementMode("ramp"));
    moveButton.addEventListener("click", () => setTransformMode("translate"));
    rotateButton.addEventListener("click", () => setTransformMode("rotate"));
    scaleButton.addEventListener("click", () => setTransformMode("scale"));
    deleteButton.addEventListener("click", deleteSelectedBody);
    undoButton.addEventListener("click", undoEdit);
    redoButton.addEventListener("click", redoEdit);
    saveExperimentButton.addEventListener("click", saveExperiment);
    loadExperimentButton.addEventListener("click", loadExperiment);
    deleteExperimentButton.addEventListener("click", deleteExperiment);
    experimentSelect.addEventListener("change", updateExperimentControls);
    experimentNameInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        saveExperiment();
      }
    });
    runButton.addEventListener("click", startSimulation);
    pauseButton.addEventListener("click", pauseSimulation);
    clearButton.addEventListener("click", clearScene);

    const inspectorGroups: Array<[InspectorFieldGroup, Record<InspectorAxis, HTMLInputElement>]> = [
      ["position", inspectorFields.position],
      ["rotation", inspectorFields.rotation],
      ["scale", inspectorFields.scale]
    ];
    for (const [group, fields] of inspectorGroups) {
      for (const axis of ["x", "y", "z"] as const) {
        const input = fields[axis];
        input.addEventListener("change", () => {
          commitInspectorField(group, axis, input.valueAsNumber);
        });
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            input.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            updateInspector(true);
            input.blur();
          }
        });
      }
    }

    for (const [input, field] of [
      [inspectorFriction, "friction"],
      [inspectorRestitution, "restitution"]
    ] as const) {
      input.addEventListener("change", () => {
        commitMaterialField(field, input.valueAsNumber);
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          input.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          updateInspector(true);
          input.blur();
        }
      });
    }

    updateInspector(true);
    initialiseSavedExperiments();
    updateToolbar();
    updateBodyCount();
    setEngineStatus("Loading Jolt physics…");
    setSceneStatus("Preparing physics floor");
    animationFrame = window.requestAnimationFrame(animate);

    // Load the physics adapter only after the renderer is ready. This keeps
    // the initial editor bundle smaller and lets the workspace show its loading state.
    void import("./physics/jolt-world")
      .then(({ JoltPhysicsWorld }) => JoltPhysicsWorld.create())
      .then((world) => {
        // The page may have started unloading while Jolt was being initialised.
        if (disposed) {
          world.dispose();
          return;
        }
        physicsWorld = world;
        try {
          // The grid is the visible floor; this static body supplies its collision surface.
          world.createBody({
            shape: { type: "box", halfExtents: { x: 10, y: 0.25, z: 10 } },
            position: { x: 0, y: -0.25, z: 0 },
            motionType: "static",
            friction: 0.78,
            restitution: 0
          });
        } catch (error) {
          world.dispose();
          physicsWorld = null;
          throw error;
        }

        message.remove();
        setEngineStatus("Jolt physics ready");
        setSceneStatus("Ready · simulation paused");
        updateInspector(true);
        updateToolbar();
        updateBodyCount();
      })
      .catch((error: unknown) => {
        if (disposed) return;
        console.error("Unable to initialise the physics workspace:", error);
        const detail = error instanceof Error ? error.message : String(error);
        showViewportError(`Your physics workspace could not start. ${detail}`);
      });

    // Dispose listeners, native bodies and GPU resources when this page exits.
    window.addEventListener("pagehide", () => {
      disposed = true;
      window.cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerup", handlePointerEnd);
      canvas.removeEventListener("pointercancel", handlePointerEnd);
      canvas.removeEventListener("lostpointercapture", handlePointerEnd);
      canvas.removeEventListener("click", handleCanvasClick);
      canvas.removeEventListener("contextmenu", preventViewportContextMenu);
      canvas.removeEventListener("wheel", handleWheel);
      window.removeEventListener("keydown", handleKeyboardShortcuts);
      cancelPlacementMode();
      clearSelection();
      transformControls?.dispose();
      transformControls = null;
      workspaceCanvas = null;

      if (physicsWorld) {
        physicsWorld.dispose();
        physicsWorld = null;
      }

      for (const body of visibleBodies) {
        body.mesh.geometry.dispose();
        const material = body.mesh.material;
        if (Array.isArray(material)) {
          material.forEach((item) => item.dispose());
        } else {
          material.dispose();
        }
      }
      visibleBodies.length = 0;
      activeScene = null;
      renderer.dispose();
    }, { once: true });
  } catch (error) {
    console.error("Unable to initialise the 3D workspace:", error);
    showViewportError("Your browser couldn't start the 3D workspace. Try updating your browser or enabling hardware acceleration.");
  }
}
