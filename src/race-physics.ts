import initJolt from "jolt-physics/wasm-compat";

export type RaceVector3 = { x: number; y: number; z: number };
export type RaceQuaternion = { x: number; y: number; z: number; w: number };
export type RaceBodyHandle = number;
export type RaceTransform = { position: RaceVector3; rotation: RaceQuaternion };

const MAX_BODIES = 128;
const MAX_BODY_PAIRS = 1024;
const MAX_CONTACT_CONSTRAINTS = 256;

/**
 * Small race-only Jolt world. The render mesh and the collision mesh are
 * generated from the same TubeGeometry, so visible track and physical track
 * cannot drift out of alignment.
 */
export class RacePhysicsWorld {
  private readonly Jolt: any;
  private readonly physics: any;
  private readonly bodyInterface: any;
  private readonly assertionHandler: any;
  private readonly bodies = new Map<RaceBodyHandle, any>();
  private readonly shapes = new Map<RaceBodyHandle, any>();
  private nextHandle = 1;
  private disposed = false;

  private constructor(Jolt: any, physics: any, assertionHandler: any) {
    this.Jolt = Jolt;
    this.physics = physics;
    this.bodyInterface = physics.GetPhysicsSystem().GetBodyInterface();
    this.assertionHandler = assertionHandler;
  }

  static async create(
    positions: Float32Array,
    indices: Uint16Array | Uint32Array
  ): Promise<RacePhysicsWorld> {
    const Jolt = await initJolt();
    const settings = new Jolt.JoltSettings();
    const assertionHandler = new Jolt.AssertFailedHandlerJS();
    let physics: any = null;
    let settingsOwned = true;

    try {
      settings.mMaxWorkerThreads = 0;
      settings.mMaxBodies = MAX_BODIES;
      settings.mMaxBodyPairs = MAX_BODY_PAIRS;
      settings.mMaxContactConstraints = MAX_CONTACT_CONSTRAINTS;
      assertionHandler.OnAssertFailed = (
        expression: number,
        message: number,
        file: number,
        line: number
      ) => {
        // Avoid relying on non-public WASM helper typings in this diagnostic path.
        console.error("Jolt race assertion failed at native source line " + line, {
          expressionPointer: expression,
          messagePointer: message,
          filePointer: file
        });
      };
      settings.mAssertFailedHandler = assertionHandler;

      const pairFilter = new Jolt.ObjectLayerPairFilterTable(2);
      pairFilter.EnableCollision(0, 1);
      pairFilter.EnableCollision(1, 1);

      const broadStatic = new Jolt.BroadPhaseLayer(0);
      const broadMoving = new Jolt.BroadPhaseLayer(1);
      const broadPhase = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
      try {
        broadPhase.MapObjectToBroadPhaseLayer(0, broadStatic);
        broadPhase.MapObjectToBroadPhaseLayer(1, broadMoving);
      } finally {
        Jolt.destroy(broadStatic);
        Jolt.destroy(broadMoving);
      }

      settings.mObjectLayerPairFilter = pairFilter;
      settings.mBroadPhaseLayerInterface = broadPhase;
      settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(
        settings.mBroadPhaseLayerInterface,
        2,
        settings.mObjectLayerPairFilter,
        2
      );

      physics = new Jolt.JoltInterface(settings);
      Jolt.destroy(settings);
      settingsOwned = false;

      const world = new RacePhysicsWorld(Jolt, physics, assertionHandler);
      world.createStaticTrack(positions, indices);
      return world;
    } catch (error) {
      if (physics) Jolt.destroy(physics);
      if (settingsOwned) Jolt.destroy(settings);
      Jolt.destroy(assertionHandler);
      throw error;
    }
  }

  private createStaticTrack(positions: Float32Array, indices: Uint16Array | Uint32Array): void {
    this.assertUsable();
    if (positions.length < 9 || positions.length % 3 !== 0 || indices.length < 3 || indices.length % 3 !== 0) {
      throw new Error("The race collision mesh must contain valid triangle geometry.");
    }

    const triangles = new this.Jolt.TriangleList();
    const materials = new this.Jolt.PhysicsMaterialList();
    let meshSettings: any = null;
    let shapeResult: any = null;
    let shape: any = null;
    let bodySettings: any = null;
    let body: any = null;
    let bodyAdded = false;

    try {
      const triangleCount = indices.length / 3;
      triangles.resize(triangleCount);

      // Jolt's static triangle collision is single-sided. Reverse the outward
      // TubeGeometry winding so contacts face the inside of the transparent pipe.
      for (let i = 0; i < triangleCount; i += 1) {
        const triangle = triangles.at(i);
        const source = [indices[i * 3]!, indices[i * 3 + 2]!, indices[i * 3 + 1]!];
        for (let corner = 0; corner < 3; corner += 1) {
          const vertexIndex = source[corner]! * 3;
          const vertex = triangle.get_mV(corner);
          vertex.x = positions[vertexIndex]!;
          vertex.y = positions[vertexIndex + 1]!;
          vertex.z = positions[vertexIndex + 2]!;
        }
      }

      meshSettings = new this.Jolt.MeshShapeSettings(triangles, materials);
      meshSettings.mActiveEdgeCosThresholdAngle = 0.97;
      shapeResult = meshSettings.Create();
      if (!shapeResult.IsValid()) {
        const detail = shapeResult.GetError()?.c_str?.() ?? "unknown mesh cooking error";
        throw new Error("Jolt could not cook the marble track collision mesh: " + detail);
      }

      shape = shapeResult.Get();
      shape.AddRef();

      const position = new this.Jolt.RVec3(0, 0, 0);
      const rotation = new this.Jolt.Quat(0, 0, 0, 1);
      try {
        bodySettings = new this.Jolt.BodyCreationSettings(
          shape,
          position,
          rotation,
          this.Jolt.EMotionType_Static,
          0
        );
        bodySettings.mFriction = 0.09;
        bodySettings.mRestitution = 0.015;
        bodySettings.mEnhancedInternalEdgeRemoval = true;
        body = this.bodyInterface.CreateBody(bodySettings);
        if (!body) throw new Error("Jolt could not create the static marble track body.");
        this.bodyInterface.AddBody(body.GetID(), this.Jolt.EActivation_DontActivate);
        bodyAdded = true;
      } finally {
        this.Jolt.destroy(position);
        this.Jolt.destroy(rotation);
      }

      const handle = this.nextHandle++;
      this.bodies.set(handle, body);
      this.shapes.set(handle, shape);
      shape = null;
      body = null;
    } catch (error) {
      if (body) {
        if (bodyAdded) this.bodyInterface.RemoveBody(body.GetID());
        this.bodyInterface.DestroyBody(body.GetID());
      }
      if (shape) shape.Release();
      throw error;
    } finally {
      if (bodySettings) this.Jolt.destroy(bodySettings);
      if (shapeResult) this.Jolt.destroy(shapeResult);
      if (meshSettings) this.Jolt.destroy(meshSettings);
      this.Jolt.destroy(materials);
      this.Jolt.destroy(triangles);
    }
  }

  createMarble(position: RaceVector3, radius: number, gravityFactor = 1): RaceBodyHandle {
    this.assertUsable();
    if (![position.x, position.y, position.z, radius, gravityFactor].every(Number.isFinite) ||
      radius <= 0 || gravityFactor <= 0) {
      throw new RangeError("Marble position, radius and gravity factor must be finite and positive.");
    }

    const shape = new this.Jolt.SphereShape(radius, null);
    shape.AddRef();
    const bodyPosition = new this.Jolt.RVec3(position.x, position.y, position.z);
    const bodyRotation = new this.Jolt.Quat(0, 0, 0, 1);
    let bodySettings: any = null;
    let body: any = null;
    let added = false;

    try {
      bodySettings = new this.Jolt.BodyCreationSettings(
        shape,
        bodyPosition,
        bodyRotation,
        this.Jolt.EMotionType_Dynamic,
        1
      );
      bodySettings.mFriction = 0.09;
      bodySettings.mRestitution = 0.035;
      bodySettings.mLinearDamping = 0.002;
      bodySettings.mAngularDamping = 0.002;
      bodySettings.mAllowSleeping = false;
      bodySettings.mMotionQuality = this.Jolt.EMotionQuality_LinearCast;
      bodySettings.mEnhancedInternalEdgeRemoval = true;
      bodySettings.mGravityFactor = gravityFactor;
      bodySettings.mMaxLinearVelocity = 90;
      body = this.bodyInterface.CreateBody(bodySettings);
      if (!body) throw new Error("Jolt could not create a marble body.");
      this.bodyInterface.AddBody(body.GetID(), this.Jolt.EActivation_Activate);
      added = true;

      const handle = this.nextHandle++;
      this.bodies.set(handle, body);
      this.shapes.set(handle, shape);
      return handle;
    } catch (error) {
      if (body) {
        if (added) this.bodyInterface.RemoveBody(body.GetID());
        this.bodyInterface.DestroyBody(body.GetID());
      }
      shape.Release();
      throw error;
    } finally {
      if (bodySettings) this.Jolt.destroy(bodySettings);
      this.Jolt.destroy(bodyPosition);
      this.Jolt.destroy(bodyRotation);
    }
  }

  readTransform(handle: RaceBodyHandle): RaceTransform {
    const body = this.getBody(handle);
    const p = body.GetPosition();
    const q = body.GetRotation();
    return {
      position: { x: p.GetX(), y: p.GetY(), z: p.GetZ() },
      rotation: { x: q.GetX(), y: q.GetY(), z: q.GetZ(), w: q.GetW() }
    };
  }

  readLinearVelocity(handle: RaceBodyHandle): RaceVector3 {
    const velocity = this.getBody(handle).GetLinearVelocity();
    return { x: velocity.GetX(), y: velocity.GetY(), z: velocity.GetZ() };
  }

  /** Apply the physical start-gate impulse along the launch ramp tangent. */
  setLinearVelocity(handle: RaceBodyHandle, velocityValue: RaceVector3): void {
    const body = this.getBody(handle);
    if (![velocityValue.x, velocityValue.y, velocityValue.z].every(Number.isFinite)) {
      throw new TypeError("Marble launch velocity must be finite.");
    }
    const velocity = new this.Jolt.Vec3(velocityValue.x, velocityValue.y, velocityValue.z);
    try {
      // BodyInterface.SetLinearVelocity activates the body; ResetMotion here
      // would erase the velocity we just applied.
      this.bodyInterface.SetLinearVelocity(body.GetID(), velocity);
    } finally {
      this.Jolt.destroy(velocity);
    }
  }

  setTransform(handle: RaceBodyHandle, positionValue: RaceVector3): void {
    const body = this.getBody(handle);
    const position = new this.Jolt.RVec3(positionValue.x, positionValue.y, positionValue.z);
    const rotation = new this.Jolt.Quat(0, 0, 0, 1);
    const linear = new this.Jolt.Vec3(0, 0, 0);
    const angular = new this.Jolt.Vec3(0, 0, 0);
    try {
      this.bodyInterface.SetPositionRotationAndVelocity(
        body.GetID(), position, rotation, linear, angular
      );
      body.ResetMotion();
    } finally {
      this.Jolt.destroy(position);
      this.Jolt.destroy(rotation);
      this.Jolt.destroy(linear);
      this.Jolt.destroy(angular);
    }
  }

  step(fixedDeltaSeconds: number): void {
    this.assertUsable();
    if (!Number.isFinite(fixedDeltaSeconds) || fixedDeltaSeconds <= 0 || fixedDeltaSeconds > 0.025) {
      throw new RangeError("Race physics requires a positive fixed step no larger than 25 ms.");
    }
    this.physics.Step(fixedDeltaSeconds, 1);
  }

  removeBody(handle: RaceBodyHandle): void {
    const body = this.bodies.get(handle);
    if (!body) return;
    this.bodyInterface.RemoveBody(body.GetID());
    this.bodyInterface.DestroyBody(body.GetID());
    this.bodies.delete(handle);
    const shape = this.shapes.get(handle);
    if (shape) shape.Release();
    this.shapes.delete(handle);
  }

  dispose(): void {
    if (this.disposed) return;
    for (const body of this.bodies.values()) {
      this.bodyInterface.RemoveBody(body.GetID());
      this.bodyInterface.DestroyBody(body.GetID());
    }
    this.bodies.clear();
    for (const shape of this.shapes.values()) shape.Release();
    this.shapes.clear();
    this.Jolt.destroy(this.physics);
    this.Jolt.destroy(this.assertionHandler);
    this.disposed = true;
  }

  private getBody(handle: RaceBodyHandle): any {
    this.assertUsable();
    const body = this.bodies.get(handle);
    if (!body) throw new Error("Unknown marble race body handle: " + handle);
    return body;
  }

  private assertUsable(): void {
    if (this.disposed) throw new Error("The marble race physics world has been disposed.");
  }
}
