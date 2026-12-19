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
  private readonly bodyShapes = new Map<PhysicsBodyHandle, any>();
  private readonly baseBodyShapes = new Map<PhysicsBodyHandle, any>();
  private readonly bodyShapeOptions = new Map<PhysicsBodyHandle, PhysicsShape>();
  private nextHandle = 1;
  private disposed = false;

  private constructor(Jolt: any, physics: any, assertionHandler: any) {
    this.Jolt = Jolt;
    this.physics = physics;
    this.bodyInterface = physics.GetPhysicsSystem().GetBodyInterface();
    this.assertionHandler = assertionHandler;
  }

  static async create(): Promise<JoltPhysicsWorld> {
    const Jolt = await initJolt();
    const settings = new Jolt.JoltSettings();

    // The editor currently uses a single-threaded WASM build. This avoids a
    // SharedArrayBuffer requirement and keeps the same execution model as the
    // browser benchmark.
    settings.mMaxWorkerThreads = 0;
    settings.mMaxBodies = MAX_BODY_COUNT;
    settings.mMaxBodyPairs = MAX_BODY_PAIRS;
    settings.mMaxContactConstraints = MAX_CONTACT_CONSTRAINTS;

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

    try {
      const physics = new Jolt.JoltInterface(settings);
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

    const shape = this.createShape(options.shape);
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

      body = this.bodyInterface.CreateBody(settings);
    } catch (error) {
      shape.Release();
      throw error;
    } finally {
      this.Jolt.destroy(bodyPosition);
      this.Jolt.destroy(bodyRotation);
      if (settings) this.Jolt.destroy(settings);
    }

    if (!body) {
      shape.Release();
      throw new Error("Jolt could not create the requested rigid body.");
    }

    const handle = this.nextHandle++;
    // Keep separate references to the unscaled base shape and the current
    // shape installed on the body. Transform edits can then replace the scaled
    // wrapper without accumulating nested scale wrappers.
    shape.AddRef();
    this.bodies.set(handle, body);
    this.bodyShapes.set(handle, shape);
    this.baseBodyShapes.set(handle, shape);
    this.bodyShapeOptions.set(handle, options.shape);
    const activation = motionType === "static"
      ? this.Jolt.EActivation_DontActivate
      : this.Jolt.EActivation_Activate;
    this.bodyInterface.AddBody(body.GetID(), activation);
    return handle;
  }

  readTransform(handle: PhysicsBodyHandle): PhysicsTransform {
    this.assertUsable();
    const body = this.bodies.get(handle);
    if (!body) throw new Error(`Unknown physics body handle: ${handle}`);

    // Body getters expose borrowed views into Jolt's WASM memory. Copy the
    // components immediately; do not destroy these views or keep them across
    // another Body getter call.
    const positionView = body.GetPosition();
    const position = {
      x: positionView.GetX(),
      y: positionView.GetY(),
      z: positionView.GetZ()
    };
    const rotationView = body.GetRotation();
    const rotation = {
      x: rotationView.GetX(),
      y: rotationView.GetY(),
      z: rotationView.GetZ(),
      w: rotationView.GetW()
    };

    return { position, rotation };
  }

  setTransform(handle: PhysicsBodyHandle, transform: PhysicsTransform): void {
    this.assertUsable();
    const body = this.bodies.get(handle);
    if (!body) throw new Error(`Unknown physics body handle: ${handle}`);

    assertFiniteVector(transform.position, "Body position");
    const rotation = transform.rotation;
    if (![rotation.x, rotation.y, rotation.z, rotation.w].every(Number.isFinite)) {
      throw new TypeError("Body rotation must contain finite x, y, z, and w values.");
    }

    const position = new this.Jolt.RVec3(
      transform.position.x,
      transform.position.y,
      transform.position.z
    );
    const orientation = new this.Jolt.Quat(
      rotation.x,
      rotation.y,
      rotation.z,
      rotation.w
    );
    try {
      this.bodyInterface.SetPositionAndRotation(
        body.GetID(),
        position,
        orientation,
        this.Jolt.EActivation_Activate
      );
    } finally {
      this.Jolt.destroy(position);
      this.Jolt.destroy(orientation);
    }
  }

  setScale(handle: PhysicsBodyHandle, scale: Vector3Like): void {
    this.assertUsable();
    const body = this.bodies.get(handle);
    const baseShape = this.baseBodyShapes.get(handle);
    if (!body || !baseShape) throw new Error(`Unknown physics body handle: ${handle}`);

    assertFiniteVector(scale, "Body scale");
    assertPositive(scale.x, "Body scale x");
    assertPositive(scale.y, "Body scale y");
    assertPositive(scale.z, "Body scale z");
    if (Math.max(scale.x, scale.y, scale.z) > 5) {
      throw new RangeError("Body scale cannot exceed 5 on any axis.");
    }

    const baseOptions = this.bodyShapeOptions.get(handle);
    if (baseOptions?.type === "sphere"
      && (Math.abs(scale.x - scale.y) > 0.001 || Math.abs(scale.x - scale.z) > 0.001)) {
      throw new RangeError("Sphere bodies must be scaled uniformly.");
    }
    if (baseOptions?.type === "cylinder" && Math.abs(scale.x - scale.z) > 0.001) {
      throw new RangeError("Cylinder bodies must keep the same scale on the X and Z axes.");
    }

    const scaleVector = new this.Jolt.Vec3(scale.x, scale.y, scale.z);
    let scaledShape: any;
    try {
      scaledShape = new this.Jolt.ScaledShape(baseShape, scaleVector);
      scaledShape.AddRef();
      this.bodyInterface.SetShape(
        body.GetID(),
        scaledShape,
        true,
        this.Jolt.EActivation_Activate
      );
    } catch (error) {
      if (scaledShape) scaledShape.Release();
      throw error;
    } finally {
      this.Jolt.destroy(scaleVector);
    }

    const previousShape = this.bodyShapes.get(handle);
    this.bodyShapes.set(handle, scaledShape);
    previousShape?.Release();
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
    this.bodyInterface.RemoveBody(id);
    this.bodyInterface.DestroyBody(id);
    this.bodies.delete(handle);
    const shape = this.bodyShapes.get(handle);
    const baseShape = this.baseBodyShapes.get(handle);
    shape?.Release();
    baseShape?.Release();
    this.bodyShapes.delete(handle);
    this.baseBodyShapes.delete(handle);
    this.bodyShapeOptions.delete(handle);
  }

  dispose(): void {
    if (this.disposed) return;

    for (const body of this.bodies.values()) {
      const id = body.GetID();
      this.bodyInterface.RemoveBody(id);
      this.bodyInterface.DestroyBody(id);
    }
    this.bodies.clear();

    // Release both current scaled shapes and the retained primitive base
    // shapes only after every dependent body has been destroyed.
    for (const shape of this.bodyShapes.values()) shape.Release();
    this.bodyShapes.clear();
    for (const shape of this.baseBodyShapes.values()) shape.Release();
    this.baseBodyShapes.clear();
    this.bodyShapeOptions.clear();

    this.Jolt.destroy(this.physics);
    this.Jolt.destroy(this.assertionHandler);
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
    return shape;
  }

  private assertUsable(): void {
    if (this.disposed) throw new Error("The physics world has already been disposed.");
  }
}
