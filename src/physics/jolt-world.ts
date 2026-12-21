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

export type PhysicsMaterial = {
  friction: number;
  restitution: number;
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


/** Copy caller-owned shape data so later mutations cannot change our scale basis. */
function cloneShape(shape: PhysicsShape): PhysicsShape {
  switch ((shape as { type: string }).type) {
    case "box":
      return { type: "box", halfExtents: { ...(shape as Extract<PhysicsShape, { type: "box" }>).halfExtents } };
    case "sphere":
      return { type: "sphere", radius: (shape as Extract<PhysicsShape, { type: "sphere" }>).radius };
    case "cylinder": {
      const cylinder = shape as Extract<PhysicsShape, { type: "cylinder" }>;
      return { type: "cylinder", halfHeight: cylinder.halfHeight, radius: cylinder.radius };
    }
    default:
      throw new TypeError(`Unsupported physics shape type: ${String((shape as { type?: unknown }).type)}`);
  }
}

/** Validate material values before passing them into native physics settings. */
function validateMaterial(friction: number, restitution: number): void {
  if (!Number.isFinite(friction) || friction < 0) {
    throw new RangeError("Friction must be a finite number greater than or equal to zero.");
  }
  if (!Number.isFinite(restitution) || restitution < 0 || restitution > 1) {
    throw new RangeError("Restitution must be a finite number between zero and one.");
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
  private readonly bodyShapeOptions = new Map<PhysicsBodyHandle, PhysicsShape>();
  private readonly bodyMotionTypes = new Map<PhysicsBodyHandle, "static" | "dynamic" | "kinematic">();
  private nextHandle = 1;
  private disposed = false;

  private constructor(Jolt: any, physics: any, assertionHandler: any) {
    this.Jolt = Jolt;
    this.physics = physics;
    this.bodyInterface = physics.GetPhysicsSystem().GetBodyInterface();
    this.assertionHandler = assertionHandler;
  }

  /**
   * Build the single-threaded Jolt world used by the browser editor.
   * JoltSettings owns the collision-filter interfaces after assignment;
   * JoltInterface takes over those settings when constructed.
   */
  static async create(): Promise<JoltPhysicsWorld> {
    const Jolt = await initJolt();
    const settings = new Jolt.JoltSettings();
    const assertionHandler = new Jolt.AssertFailedHandlerJS();
    let settingsOwned = true;
    let physics: any = null;

    try {
      // Avoid SharedArrayBuffer requirements; the editor runs physics on the main thread.
      settings.mMaxWorkerThreads = 0;
      settings.mMaxBodies = MAX_BODY_COUNT;
      settings.mMaxBodyPairs = MAX_BODY_PAIRS;
      settings.mMaxContactConstraints = MAX_CONTACT_CONSTRAINTS;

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

      // Static bodies use layer 0; dynamic and kinematic bodies use layer 1.
      const objectLayerFilter = new Jolt.ObjectLayerPairFilterTable(2);
      objectLayerFilter.EnableCollision(0, 1);
      objectLayerFilter.EnableCollision(1, 1);

      const broadStatic = new Jolt.BroadPhaseLayer(0);
      const broadMoving = new Jolt.BroadPhaseLayer(1);
      const broadPhaseInterface = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
      try {
        broadPhaseInterface.MapObjectToBroadPhaseLayer(0, broadStatic);
        broadPhaseInterface.MapObjectToBroadPhaseLayer(1, broadMoving);
      } finally {
        Jolt.destroy(broadStatic);
        Jolt.destroy(broadMoving);
      }

      settings.mObjectLayerPairFilter = objectLayerFilter;
      settings.mBroadPhaseLayerInterface = broadPhaseInterface;
      settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(
        settings.mBroadPhaseLayerInterface,
        2,
        settings.mObjectLayerPairFilter,
        2
      );

      physics = new Jolt.JoltInterface(settings);
      Jolt.destroy(settings);
      settingsOwned = false;

      return new JoltPhysicsWorld(Jolt, physics, assertionHandler);
    } catch (error) {
      // Avoid double-destroying settings if their ownership has already moved.
      if (physics) Jolt.destroy(physics);
      if (settingsOwned) Jolt.destroy(settings);
      Jolt.destroy(assertionHandler);
      throw error;
    }
  }

  /**
   * Create one rigid body and register its native resources with this world.
   * The caller-owned shape reference remains alive until body destruction.
   */
  createBody(options: PhysicsBodyOptions): PhysicsBodyHandle {
    this.assertUsable();
    assertFiniteVector(options.position, "Body position");

    const rotation = options.rotation ?? { x: 0, y: 0, z: 0, w: 1 };
    const rotationLength = Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w);
    if (!Number.isFinite(rotationLength) || rotationLength < 1e-8) {
      throw new TypeError("Body rotation must be a finite, non-zero quaternion.");
    }
    const normalisedRotation = {
      x: rotation.x / rotationLength,
      y: rotation.y / rotationLength,
      z: rotation.z / rotationLength,
      w: rotation.w / rotationLength
    };

    const friction = options.friction ?? 0.65;
    const restitution = options.restitution ?? 0.05;
    const allowSleeping = options.allowSleeping ?? true;
    validateMaterial(friction, restitution);
    if (typeof allowSleeping !== "boolean") {
      throw new TypeError("allowSleeping must be a boolean.");
    }

    const motionType = options.motionType ?? "dynamic";
    if (motionType !== "static" && motionType !== "dynamic" && motionType !== "kinematic") {
      throw new TypeError(`Unsupported body motion type: ${String(motionType)}`);
    }

    const shapeOptions = cloneShape(options.shape);
    const shape = this.createShape(shapeOptions);
    const joltMotionType = motionType === "static"
      ? this.Jolt.EMotionType_Static
      : motionType === "kinematic"
        ? this.Jolt.EMotionType_Kinematic
        : this.Jolt.EMotionType_Dynamic;
    const objectLayer = motionType === "static" ? 0 : 1;

    let bodyPosition: any = null;
    let bodyRotation: any = null;
    let settings: any = null;
    let body: any = null;
    let bodyAdded = false;

    try {
      bodyPosition = new this.Jolt.RVec3(options.position.x, options.position.y, options.position.z);
      bodyRotation = new this.Jolt.Quat(
        normalisedRotation.x,
        normalisedRotation.y,
        normalisedRotation.z,
        normalisedRotation.w
      );
      settings = new this.Jolt.BodyCreationSettings(
        shape, bodyPosition, bodyRotation, joltMotionType, objectLayer
      );
      settings.mFriction = friction;
      settings.mRestitution = restitution;
      settings.mAllowSleeping = allowSleeping;

      body = this.bodyInterface.CreateBody(settings);
      if (!body) throw new Error("Jolt could not create the requested rigid body.");

      const activation = motionType === "static"
        ? this.Jolt.EActivation_DontActivate
        : this.Jolt.EActivation_Activate;
      this.bodyInterface.AddBody(body.GetID(), activation);
      bodyAdded = true;

      const handle = this.nextHandle++;
      this.bodies.set(handle, body);
      this.bodyShapes.set(handle, shape);
      this.bodyShapeOptions.set(handle, shapeOptions);
      this.bodyMotionTypes.set(handle, motionType);
      return handle;
    } catch (error) {
      // A body can exist before AddBody succeeds. Remove it only if it entered
      // the simulation, but always destroy the native body and retained shape.
      if (body) {
        const id = body.GetID();
        if (bodyAdded) this.bodyInterface.RemoveBody(id);
        this.bodyInterface.DestroyBody(id);
      }
      shape.Release();
      throw error;
    } finally {
      if (settings) this.Jolt.destroy(settings);
      if (bodyPosition) this.Jolt.destroy(bodyPosition);
      if (bodyRotation) this.Jolt.destroy(bodyRotation);
    }
  }

  /** Return plain JavaScript transform values, never borrowed WASM wrappers. */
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

  /**
   * Apply an editor transform. Dynamic bodies have their previous velocity
   * cleared so manually moving an object does not restore stale momentum.
   */
  setTransform(handle: PhysicsBodyHandle, transform: PhysicsTransform): void {
    this.assertUsable();
    const body = this.bodies.get(handle);
    const motionType = this.bodyMotionTypes.get(handle);
    if (!body || !motionType) throw new Error(`Unknown physics body handle: ${handle}`);

    assertFiniteVector(transform.position, "Body position");
    const rotation = transform.rotation;
    const rotationLength = Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w);
    if (!Number.isFinite(rotationLength) || rotationLength < 1e-8) {
      throw new TypeError("Body rotation must be a finite, non-zero quaternion.");
    }

    let position: any = null;
    let orientation: any = null;
    let zeroLinearVelocity: any = null;
    let zeroAngularVelocity: any = null;
    try {
      position = new this.Jolt.RVec3(
        transform.position.x, transform.position.y, transform.position.z
      );
      orientation = new this.Jolt.Quat(
        rotation.x / rotationLength,
        rotation.y / rotationLength,
        rotation.z / rotationLength,
        rotation.w / rotationLength
      );

      if (motionType === "dynamic") {
        zeroLinearVelocity = new this.Jolt.Vec3(0, 0, 0);
        zeroAngularVelocity = new this.Jolt.Vec3(0, 0, 0);
        this.bodyInterface.SetPositionRotationAndVelocity(
          body.GetID(), position, orientation, zeroLinearVelocity, zeroAngularVelocity
        );
      } else {
        const activation = motionType === "static"
          ? this.Jolt.EActivation_DontActivate
          : this.Jolt.EActivation_Activate;
        this.bodyInterface.SetPositionAndRotation(body.GetID(), position, orientation, activation);
      }
    } finally {
      if (position) this.Jolt.destroy(position);
      if (orientation) this.Jolt.destroy(orientation);
      if (zeroLinearVelocity) this.Jolt.destroy(zeroLinearVelocity);
      if (zeroAngularVelocity) this.Jolt.destroy(zeroAngularVelocity);
    }
  }

  /** Replace the primitive collision shape using the mesh's absolute scale. */
  setScale(handle: PhysicsBodyHandle, scale: Vector3Like): void {
    this.assertUsable();
    const body = this.bodies.get(handle);
    const baseOptions = this.bodyShapeOptions.get(handle);
    const motionType = this.bodyMotionTypes.get(handle);
    if (!body || !baseOptions || !motionType) throw new Error(`Unknown physics body handle: ${handle}`);

    assertFiniteVector(scale, "Body scale");
    const scaleValues = [scale.x, scale.y, scale.z];
    if (scaleValues.some((value) => !Number.isFinite(value) || value < 0.1 || value > 5)) {
      throw new RangeError("Body scale must be between 0.1 and 5 on every axis.");
    }

    let scaledOptions: PhysicsShape;
    if (baseOptions.type === "box") {
      scaledOptions = {
        type: "box",
        halfExtents: {
          x: baseOptions.halfExtents.x * scale.x,
          y: baseOptions.halfExtents.y * scale.y,
          z: baseOptions.halfExtents.z * scale.z
        }
      };
    } else if (baseOptions.type === "sphere") {
      if (Math.abs(scale.x - scale.y) > 0.001 || Math.abs(scale.x - scale.z) > 0.001) {
        throw new RangeError("Sphere bodies must be scaled uniformly.");
      }
      scaledOptions = { type: "sphere", radius: baseOptions.radius * scale.x };
    } else {
      if (Math.abs(scale.x - scale.z) > 0.001) {
        throw new RangeError("Cylinder bodies must keep the same scale on the X and Z axes.");
      }
      scaledOptions = {
        type: "cylinder",
        halfHeight: baseOptions.halfHeight * scale.y,
        radius: baseOptions.radius * scale.x
      };
    }

    const scaledShape = this.createShape(scaledOptions);
    try {
      this.bodyInterface.SetShape(
        body.GetID(),
        scaledShape,
        true,
        motionType === "static" ? this.Jolt.EActivation_DontActivate : this.Jolt.EActivation_Activate
      );
    } catch (error) {
      scaledShape.Release();
      throw error;
    }

    const previousShape = this.bodyShapes.get(handle);
    this.bodyShapes.set(handle, scaledShape);
    previousShape?.Release();
  }

  /** Update the body's friction and restitution without replacing its collider. */
  setMaterial(handle: PhysicsBodyHandle, material: PhysicsMaterial): void {
    this.assertUsable();
    const body = this.bodies.get(handle);
    if (!body) throw new Error(`Unknown physics body handle: ${handle}`);

    validateMaterial(material.friction, material.restitution);
    const bodyId = body.GetID();
    this.bodyInterface.SetFriction(bodyId, material.friction);
    this.bodyInterface.SetRestitution(bodyId, material.restitution);
  }

  /** Read the material values currently stored by the native Jolt body. */
  readMaterial(handle: PhysicsBodyHandle): PhysicsMaterial {
    this.assertUsable();
    const body = this.bodies.get(handle);
    if (!body) throw new Error(`Unknown physics body handle: ${handle}`);

    const bodyId = body.GetID();
    return {
      friction: this.bodyInterface.GetFriction(bodyId),
      restitution: this.bodyInterface.GetRestitution(bodyId)
    };
  }

  /** Read the configured Jolt motion type for a live body. */
  readMotionType(handle: PhysicsBodyHandle): "static" | "dynamic" | "kinematic" {
    this.assertUsable();
    const motionType = this.bodyMotionTypes.get(handle);
    if (!motionType) throw new Error(`Unknown physics body handle: ${handle}`);
    return motionType;
  }

  /** Advance the native world by one bounded fixed timestep. */
  step(fixedDeltaSeconds = DEFAULT_FIXED_STEP): void {
    this.assertUsable();
    if (!Number.isFinite(fixedDeltaSeconds) || fixedDeltaSeconds <= 0 || fixedDeltaSeconds > 0.1) {
      throw new RangeError("Physics step must be greater than zero and no longer than 0.1 seconds.");
    }
    this.physics.Step(fixedDeltaSeconds, 1);
  }

  /** Remove the native body before releasing its retained collision shape. */
  removeBody(handle: PhysicsBodyHandle): void {
    this.assertUsable();
    const body = this.bodies.get(handle);
    if (!body) return;

    const id = body.GetID();
    this.bodyInterface.RemoveBody(id);
    this.bodyInterface.DestroyBody(id);
    this.bodies.delete(handle);
    const shape = this.bodyShapes.get(handle);
    shape?.Release();
    this.bodyShapes.delete(handle);
    this.bodyShapeOptions.delete(handle);
    this.bodyMotionTypes.delete(handle);
  }

  /** Destroy bodies first, then shape references, then the Jolt physics system. */
  dispose(): void {
    if (this.disposed) return;

    for (const body of this.bodies.values()) {
      const id = body.GetID();
      this.bodyInterface.RemoveBody(id);
      this.bodyInterface.DestroyBody(id);
    }
    this.bodies.clear();

    // Release current shapes only after every dependent body has been destroyed.
    for (const shape of this.bodyShapes.values()) shape.Release();
    this.bodyShapes.clear();
    this.bodyShapeOptions.clear();
    this.bodyMotionTypes.clear();

    this.Jolt.destroy(this.physics);
    this.Jolt.destroy(this.assertionHandler);
    this.disposed = true;
  }

  /** Construct a native shape and keep one caller-owned reference. */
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
    } else if (shapeOptions.type === "cylinder") {
      assertPositive(shapeOptions.halfHeight, "Cylinder half-height");
      assertPositive(shapeOptions.radius, "Cylinder radius");
      shape = new this.Jolt.CylinderShape(
        shapeOptions.halfHeight,
        shapeOptions.radius,
        0.05,
        null
      );
    } else {
      throw new TypeError(`Unsupported physics shape type: ${String((shapeOptions as { type?: unknown }).type)}`);
    }

    shape.AddRef();
    return shape;
  }

  private assertUsable(): void {
    if (this.disposed) throw new Error("The physics world has already been disposed.");
  }
}
