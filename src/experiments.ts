export type ExperimentObjectType = "box" | "sphere" | "cylinder" | "platform" | "ramp";
export type ExperimentMotionType = "static" | "dynamic";

export type ExperimentBodySnapshot = {
  type: ExperimentObjectType;
  motionType: ExperimentMotionType;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
  friction: number;
  restitution: number;
};

export type ExperimentSceneSnapshot = {
  bodies: ExperimentBodySnapshot[];
  selectedIndex: number | null;
};

export type SavedExperiment = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  scene: ExperimentSceneSnapshot;
};

export const MAX_SAVED_EXPERIMENTS = 20;
const STORAGE_KEY = "drawn-to-motion:experiments:v1";
const MAX_SAVED_BODIES = 2_000;

function isFiniteTuple(value: unknown, length: number): value is number[] {
  return Array.isArray(value)
    && value.length === length
    && value.every((entry) => typeof entry === "number" && Number.isFinite(entry));
}

function isExperimentBody(value: unknown): value is ExperimentBodySnapshot {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  const validType = body.type === "box" || body.type === "sphere" || body.type === "cylinder"
    || body.type === "platform" || body.type === "ramp";
  if (!validType) return false;

  const expectedMotion = body.type === "platform" || body.type === "ramp" ? "static" : "dynamic";
  if (body.motionType !== expectedMotion) return false;
  if (!isFiniteTuple(body.position, 3)
    || !isFiniteTuple(body.quaternion, 4)
    || !isFiniteTuple(body.scale, 3)) return false;

  const quaternionLength = Math.hypot(...body.quaternion);
  if (quaternionLength < 0.0001 || Math.abs(quaternionLength - 1) > 0.02) return false;
  if (body.scale.some((scale) => scale < 0.1 || scale > 5)) return false;
  if (body.type === "sphere"
    && (Math.abs(body.scale[0]! - body.scale[1]!) > 0.0001
      || Math.abs(body.scale[1]! - body.scale[2]!) > 0.0001)) return false;
  if (body.type === "cylinder" && Math.abs(body.scale[0]! - body.scale[2]!) > 0.0001) return false;

  return typeof body.friction === "number" && Number.isFinite(body.friction)
    && body.friction >= 0 && body.friction <= 1
    && typeof body.restitution === "number" && Number.isFinite(body.restitution)
    && body.restitution >= 0 && body.restitution <= 1;
}

function isExperimentScene(value: unknown): value is ExperimentSceneSnapshot {
  if (!value || typeof value !== "object") return false;
  const scene = value as Record<string, unknown>;
  if (!Array.isArray(scene.bodies) || scene.bodies.length > MAX_SAVED_BODIES
    || !scene.bodies.every(isExperimentBody)) return false;

  return scene.selectedIndex === null
    || (Number.isInteger(scene.selectedIndex)
      && (scene.selectedIndex as number) >= 0
      && (scene.selectedIndex as number) < scene.bodies.length);
}

function isSavedExperiment(value: unknown): value is SavedExperiment {
  if (!value || typeof value !== "object") return false;
  const saved = value as Record<string, unknown>;
  return typeof saved.id === "string" && saved.id.length > 0 && saved.id.length <= 80
    && typeof saved.name === "string" && saved.name.trim().length > 0 && saved.name.length <= 40
    && typeof saved.createdAt === "number" && Number.isFinite(saved.createdAt) && saved.createdAt > 0
    && typeof saved.updatedAt === "number" && Number.isFinite(saved.updatedAt) && saved.updatedAt > 0
    && isExperimentScene(saved.scene);
}

/** Read and validate browser-local experiments. Storage errors are surfaced to the caller. */
export function readSavedExperiments(): SavedExperiment[] {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return [];

  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isSavedExperiment).slice(0, MAX_SAVED_EXPERIMENTS);
}

/** Replace the browser-local library after validating every record. */
export function writeSavedExperiments(experiments: SavedExperiment[]): void {
  if (experiments.length > MAX_SAVED_EXPERIMENTS || !experiments.every(isSavedExperiment)) {
    throw new Error("The saved experiment data is invalid or exceeds the local save limit.");
  }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(experiments));
}

export function createExperimentId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `experiment-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
