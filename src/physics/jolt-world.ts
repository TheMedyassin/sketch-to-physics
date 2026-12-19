import initJolt from "jolt-physics/wasm-compat";

export type Vector3Like = {
  x: number;
  y: number;
  z: number;
};

export type QuaternionLike = {
  x: number;
  y: number;
  z: number;
  w: number;
};

export type PhysicsShape =
  | { type: "box"; halfExtents: Vector3Like }
  | { type: "sphere"; radius: number }
  | { type: "cylinder"; halfHeight: number; radius: number };

export type PhysicsBodyOptions = {
  shape: PhysicsShape;
  position: Vector3Like;
  rotation?: QuaternionLike;
  motionType?: "static" | "dynamic" | "kinematic";
  friction?: number;
  restitution?: number;
  allowSleeping?: boolean;
};

export type PhysicsTransform = {
  position: Vector3Like;
  rotation: QuaternionLike;
};

export type PhysicsBodyHandle = number;

const DEFAULT_FIXED_STEP = 1 / 60;
const MAX_BODY_COUNT = 4096;
const MAX_BODY_PAIRS = 32768;
const MAX_CONTACT_CONSTRAINTS = 8192;

function assertFiniteVector(value: Vector3Like, label: string): void {
  if (![value.x, value.y, value.z].every(Number.isFinite)) {
    throw new TypeError(`${label} must contain finite x, y, and z values.`);
  }
}

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a finite number greater than zero.`);
  }
}

/**
 * Owns a Jolt physics system and the native objects created through it.
 * Rendering objects stay outside this class; callers synchronise their
 * Three.js transforms from readTransform().
 */
export class JoltPhysicsWorld {
  private readonly Jolt: any;
  private readonly physics: any;
  private readonly bodyInterface: any;
  private readonly assertionHandler: any;
  private readonly bodies = new Map<PhysicsBodyHandle, any>();
  private readonly shapes: any[] = [];
  private nextHandle = 1;
  private disposed = false;

  private constructor(Jolt: any, physics: any, assertionHandler: any) {
    this.Jolt = Jolt;
    this.physics = physics;
    this.bodyInterface = physics.GetPhysicsSystem().GetBodyInterface();
    this.assertionHandler = assertionHandler;
  }

  static async create(): Promise<JoltPhysicsWorld> {
    console.info("[jolt-adapter] loading WASM module");
    const Jolt = await initJolt();
    console.info("[jolt-adapter] WASM module ready");
    const settings = new Jolt.JoltSettings();

    // The editor currently uses a single-threaded WASM build. This avoids a
    // SharedArrayBuffer requirement and keeps the same execution model as the
    // browser benchmark.
    settings.mMaxWorkerThreads = 0;
    settings.mMaxBodies = MAX_BODY_COUNT;
    settings.mMaxBodyPairs = MAX_BODY_PAIRS;
    settings.mMaxContactConstraints = MAX_CONTACT_CONSTRAINTS;
    console.info("[jolt-adapter] settings created");

    const assertionHandler = new Jolt.AssertFailedHandlerJS();
    assertionHandler.OnAssertFailed = (
      expression: number,
      message: number,
      file: number,
      line: number
    ) => {
      console.error(
        `Jolt assertion failed: (${(Jolt as any).UTF8ToString(expression)}) ${(Jolt as any).UTF8ToString(message)} at ${(Jolt as any).UTF8ToString(file)}:${line}`
      );
    };
    settings.mAssertFailedHandler = assertionHandler;

    const objectLayerFilter = new Jolt.ObjectLayerPairFilterTable(2);
    objectLayerFilter.EnableCollision(0, 1);
    objectLayerFilter.EnableCollision(1, 1);

    const broadStatic = new Jolt.BroadPhaseLayer(0);
    const broadMoving = new Jolt.BroadPhaseLayer(1);
    const broadPhaseInterface = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
    broadPhaseInterface.MapObjectToBroadPhaseLayer(0, broadStatic);
    broadPhaseInterface.MapObjectToBroadPhaseLayer(1, broadMoving);
    Jolt.destroy(broadStatic);
    Jolt.destroy(broadMoving);

    settings.mObjectLayerPairFilter = objectLayerFilter;
    settings.mBroadPhaseLayerInterface = broadPhaseInterface;
    const objectVsBroadPhaseFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(
      settings.mBroadPhaseLayerInterface,
      2,
      settings.mObjectLayerPairFilter,
      2
    );
    settings.mObjectVsBroadPhaseLayerFilter = objectVsBroadPhaseFilter;
    console.info("[jolt-adapter] collision filters configured");

    try {
      console.info("[jolt-adapter] constructing physics interface");
      const physics = new Jolt.JoltInterface(settings);
      console.info("[jolt-adapter] physics interface ready");
      Jolt.destroy(settings);
      return new JoltPhysicsWorld(Jolt, physics, assertionHandler);
    } catch (error) {
      Jolt.destroy(settings);
      Jolt.destroy(assertionHandler);
      throw error;
    }
  }

  createBody(options: PhysicsBodyOptions): PhysicsBodyHandle {
    this.assertUsable();
    assertFiniteVector(options.position, "Body position");

    const rotation = options.rotation ?? { x: 0, y: 0, z: 0, w: 1 };
    if (![rotation.x, rotation.y, rotation.z, rotation.w].every(Number.isFinite)) {
      throw new TypeError("Body rotation must contain finite x, y, z, and w values.");
    }

    console.info("[jolt-adapter] creating body shape");
    const shape = this.createShape(options.shape);
    console.info("[jolt-adapter] body shape ready");
    const motionType = options.motionType ?? "dynamic";
    const joltMotionType = motionType === "static"
      ? this.Jolt.EMotionType_Static
      : motionType === "kinematic"
        ? this.Jolt.EMotionType_Kinematic
        : this.Jolt.EMotionType_Dynamic;
    const objectLayer = motionType === "static" ? 0 : 1;

    const bodyPosition = new this.Jolt.RVec3(
      options.position.x,
      options.position.y,
      options.position.z
    );
    const bodyRotation = new this.Jolt.Quat(
      rotation.x,
      rotation.y,
      rotation.z,
      rotation.w
    );

    let settings: any;
    let body: any;
    try {
      settings = new this.Jolt.BodyCreationSettings(
        shape,
        bodyPosition,
        bodyRotation,
        joltMotionType,
        objectLayer
      );
      settings.mFriction = options.friction ?? 0.65;
      settings.mRestitution = options.restitution ?? 0.05;
      settings.mAllowSleeping = options.allowSleeping ?? true;

      console.info("[jolt-adapter] calling CreateBody");
      body = this.bodyInterface.CreateBody(settings);
      console.info("[jolt-adapter] CreateBody returned");
    } finally {
      this.Jolt.destroy(bodyPosition);
      this.Jolt.destroy(bodyRotation);
      if (settings) this.Jolt.destroy(settings);
    }

    if (!body) {
      throw new Error("Jolt could not create the requested rigid body.");
    }

    const handle = this.nextHandle++;
    this.bodies.set(handle, body);
    const activation = motionType === "static"
      ? this.Jolt.EActivation_DontActivate
      : this.Jolt.EActivation_Activate;
    console.info("[jolt-adapter] adding body to world");
    this.bodyInterface.AddBody(body.GetID(), activation);
    console.info("[jolt-adapter] body added");
    return handle;
  }

  readTransform(handle: PhysicsBodyHandle): PhysicsTransform {
    this.assertUsable();
    const body = this.bodies.get(handle);
    if (!body) throw new Error(`Unknown physics body handle: ${handle}`);

    console.info("[jolt-adapter] reading body position");
    const position = body.GetPosition();
    console.info("[jolt-adapter] reading body rotation");
    const rotation = body.GetRotation();
    console.info("[jolt-adapter] transform wrappers acquired");
    try {
      return {
        position: {
          x: position.GetX(),
          y: position.GetY(),
          z: position.GetZ()
        },
        rotation: {
          x: rotation.GetX(),
          y: rotation.GetY(),
          z: rotation.GetZ(),
          w: rotation.GetW()
        }
      };
    } finally {
      console.info("[jolt-adapter] releasing transform wrappers");
      this.Jolt.destroy(position);
      this.Jolt.destroy(rotation);
      console.info("[jolt-adapter] transform wrappers released");
    }
  }

  step(fixedDeltaSeconds = DEFAULT_FIXED_STEP): void {
    this.assertUsable();
    if (!Number.isFinite(fixedDeltaSeconds) || fixedDeltaSeconds <= 0 || fixedDeltaSeconds > 0.1) {
      throw new RangeError("Physics step must be greater than zero and no longer than 0.1 seconds.");
    }
    this.physics.Step(fixedDeltaSeconds, 1);
  }

  removeBody(handle: PhysicsBodyHandle): void {
    this.assertUsable();
    const body = this.bodies.get(handle);
    if (!body) return;

    const id = body.GetID();
    console.info("[jolt-adapter] removing body");
    this.bodyInterface.RemoveBody(id);
    console.info("[jolt-adapter] destroying body");
    this.bodyInterface.DestroyBody(id);
    this.bodies.delete(handle);
    console.info("[jolt-adapter] body removed");
  }

  dispose(): void {
    if (this.disposed) return;

    for (const body of this.bodies.values()) {
      const id = body.GetID();
      this.bodyInterface.RemoveBody(id);
      this.bodyInterface.DestroyBody(id);
    }
    this.bodies.clear();

    console.info("[jolt-adapter] bodies destroyed; releasing shapes");
    // Shapes retain their own references until every dependent body has
    // been removed and destroyed.
    for (const shape of this.shapes) shape.Release();
    this.shapes.length = 0;

    console.info("[jolt-adapter] destroying physics interface");
    this.Jolt.destroy(this.physics);
    console.info("[jolt-adapter] destroying assertion handler");
    this.Jolt.destroy(this.assertionHandler);
    console.info("[jolt-adapter] world disposed");
    this.disposed = true;
  }

  private createShape(shapeOptions: PhysicsShape): any {
    let shape: any;

    if (shapeOptions.type === "box") {
      assertFiniteVector(shapeOptions.halfExtents, "Box half-extents");
      assertPositive(shapeOptions.halfExtents.x, "Box half-extent x");
      assertPositive(shapeOptions.halfExtents.y, "Box half-extent y");
      assertPositive(shapeOptions.halfExtents.z, "Box half-extent z");
      const extents = new this.Jolt.Vec3(
        shapeOptions.halfExtents.x,
        shapeOptions.halfExtents.y,
        shapeOptions.halfExtents.z
      );
      try {
        shape = new this.Jolt.BoxShape(extents, 0.05, null);
      } finally {
        this.Jolt.destroy(extents);
      }
    } else if (shapeOptions.type === "sphere") {
      assertPositive(shapeOptions.radius, "Sphere radius");
      shape = new this.Jolt.SphereShape(shapeOptions.radius, null);
    } else {
      assertPositive(shapeOptions.halfHeight, "Cylinder half-height");
      assertPositive(shapeOptions.radius, "Cylinder radius");
      shape = new this.Jolt.CylinderShape(
        shapeOptions.halfHeight,
        shapeOptions.radius,
        0.05,
        null
      );
    }

    shape.AddRef();
    this.shapes.push(shape);
    return shape;
  }

  private assertUsable(): void {
    if (this.disposed) throw new Error("The physics world has already been disposed.");
  }
}
