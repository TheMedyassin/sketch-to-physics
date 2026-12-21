import { JoltPhysicsWorld } from "./physics/jolt-world";

function getRequiredElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`The physics smoke-test page is missing "${selector}".`);
  }
  return element;
}

const status = getRequiredElement<HTMLDivElement>("#status");
const output = getRequiredElement<HTMLPreElement>("#results");

// Exercise Jolt adapter behavior independently of the editor and its renderer.
async function runPhysicsSmokeTest(): Promise<void> {
  let world: JoltPhysicsWorld | null = null;

  try {
    status.textContent = "Loading Jolt…";
    world = await JoltPhysicsWorld.create();

    world.createBody({
      shape: { type: "box", halfExtents: { x: 5, y: 0.25, z: 5 } },
      position: { x: 0, y: -0.25, z: 0 },
      motionType: "static",
      friction: 0.75
    });

    const sphere = world.createBody({
      shape: { type: "sphere", radius: 0.25 },
      position: { x: -1.25, y: 2, z: 0 },
      friction: 0.7,
      restitution: 0,
      allowSleeping: false
    });

    const box = world.createBody({
      shape: { type: "box", halfExtents: { x: 0.25, y: 0.25, z: 0.25 } },
      position: { x: 0, y: 3, z: 0 },
      friction: 0.7,
      restitution: 0
    });

    const cylinder = world.createBody({
      shape: { type: "cylinder", halfHeight: 0.25, radius: 0.25 },
      position: { x: 1.25, y: 4, z: 0 },
      friction: 0.7,
      restitution: 0
    });

    const platform = world.createBody({
      shape: { type: "box", halfExtents: { x: 1, y: 0.1, z: 1 } },
      position: { x: 4, y: 1, z: 0 },
      motionType: "static",
      friction: 0.7,
      restitution: 0
    });
    const platformBall = world.createBody({
      shape: { type: "sphere", radius: 0.25 },
      position: { x: 4, y: 2, z: 0 },
      friction: 0.7,
      restitution: 0
    });
    const rampAngle = Math.PI / 10;
    const ramp = world.createBody({
      shape: { type: "box", halfExtents: { x: 1.6, y: 0.12, z: 0.55 } },
      position: { x: -4, y: 0.62, z: 0 },
      rotation: { x: 0, y: 0, z: Math.sin(rampAngle / 2), w: Math.cos(rampAngle / 2) },
      motionType: "static",
      friction: 0.7,
      restitution: 0
    });

    // Allow the dynamic bodies to settle before checking edits and static surfaces.
    status.textContent = "Simulating three shape types…";
    for (let step = 0; step < 240; step += 1) {
      world.step();
    }

    status.textContent = "Checking static platforms, ramps and platform contact…";
    if (world.readMotionType(platform) !== "static" || world.readMotionType(ramp) !== "static") {
      throw new Error("Platforms and ramps must be native static Jolt bodies.");
    }
    const platformTransform = world.readTransform(platform);
    const rampTransform = world.readTransform(ramp);
    const platformBallTransform = world.readTransform(platformBall);
    if (Math.abs(platformTransform.position.y - 1) > 0.001
      || Math.abs(rampTransform.position.y - 0.62) > 0.001) {
      throw new Error("A static platform or ramp moved during simulation.");
    }
    if (platformBallTransform.position.y < 1.32 || platformBallTransform.position.y > 1.39) {
      throw new Error(`A dynamic body did not rest on the platform (y=${platformBallTransform.position.y.toFixed(3)}).`);
    }

    // Scaling a static surface must replace its collider without activating it.
    world.setScale(platform, { x: 1.1, y: 1, z: 1 });
    world.step();
    if (world.readMotionType(platform) !== "static"
      || Math.abs(world.readTransform(platform).position.y - 1) > 0.001) {
      throw new Error("Scaling a platform should preserve its static body state.");
    }

    status.textContent = "Applying a rigid-body transform…";
    world.setTransform(box, {
      position: { x: 0.5, y: 0.25, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 }
    });

    status.textContent = "Checking invalid scale rejection…";
    let nonUniformSphereScaleRejected = false;
    try {
      world.setScale(sphere, { x: 1.25, y: 1.3, z: 1.25 });
    } catch {
      nonUniformSphereScaleRejected = true;
    }
    if (!nonUniformSphereScaleRejected) {
      throw new Error("Sphere colliders should reject non-uniform scaling.");
    }

    let undersizedScaleRejected = false;
    try {
      world.setScale(box, { x: 0.05, y: 0.05, z: 0.05 });
    } catch {
      undersizedScaleRejected = true;
    }
    if (!undersizedScaleRejected) {
      throw new Error("Physics colliders should reject scales below the supported minimum.");
    }

    status.textContent = "Updating rigid-body scales…";
    world.setScale(sphere, { x: 1.25, y: 1.25, z: 1.25 });
    // Reapplying a scale must replace the collider from its original dimensions,
    // rather than multiplying the previous scale a second time.
    world.setScale(box, { x: 1.2, y: 0.9, z: 1.1 });
    world.setScale(box, { x: 1.1, y: 0.8, z: 1.2 });
    world.setScale(box, { x: 1.2, y: 0.9, z: 1.1 });
    world.setScale(cylinder, { x: 1.4, y: 1.2, z: 1.4 });
    world.step();

    status.textContent = "Reading sphere transform…";
    const sphereTransform = world.readTransform(sphere);
    status.textContent = "Reading box transform…";
    const boxTransform = world.readTransform(box);
    if (Math.abs(boxTransform.position.x - 0.5) > 0.01) {
      throw new Error("The box transform did not apply the requested position.");
    }
    status.textContent = "Reading cylinder transform…";
    const cylinderTransform = world.readTransform(cylinder);
    const transforms = {
      sphere: sphereTransform,
      box: boxTransform,
      cylinder: cylinderTransform
    };

    for (const [shape, transform] of Object.entries(transforms)) {
      const position = transform.position;
      if (![position.x, position.y, position.z].every(Number.isFinite)) {
        throw new Error(`${shape} produced a non-finite position.`);
      }
      if (position.y < 0.18 || position.y > 0.38) {
        throw new Error(`${shape} did not settle on the floor (y=${position.y.toFixed(3)}).`);
      }
    }

    status.textContent = "Removing one test body…";
    world.removeBody(platformBall);
    world.removeBody(platform);
    world.removeBody(ramp);
    world.removeBody(cylinder);
    let removedBodyRejected = false;
    try {
      world.readTransform(cylinder);
    } catch {
      removedBodyRejected = true;
    }
    if (!removedBodyRejected) {
      throw new Error("Removed bodies should no longer be readable.");
    }

    output.textContent = JSON.stringify({
      sphereY: Number(transforms.sphere.position.y.toFixed(3)),
      boxY: Number(transforms.box.position.y.toFixed(3)),
      cylinderY: Number(transforms.cylinder.position.y.toFixed(3)),
      transformUpdate: "PASS",
      physicsScaling: "PASS",
      staticPlatformAndRamp: "PASS",
      dynamicPlatformContact: "PASS",
      invalidScaleRejected: nonUniformSphereScaleRejected && undersizedScaleRejected,
      removedBodyRejected
    }, null, 2);
    status.textContent = "PASS — Jolt created, simulated, transformed and removed dynamic bodies, static platforms and ramps.";
    document.documentElement.dataset.testStatus = "pass";
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    status.textContent = `FAIL — ${detail}`;
    output.textContent = detail;
    document.documentElement.dataset.testStatus = "fail";
    console.error("Jolt adapter smoke test failed:", error);
  } finally {
    // Always release the native world, even when an assertion above fails.
    world?.dispose();
  }
}

void runPhysicsSmokeTest();
