import { JoltPhysicsWorld } from "./physics/jolt-world";

const status = document.querySelector<HTMLDivElement>("#status")!;
const output = document.querySelector<HTMLPreElement>("#results")!;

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

    status.textContent = "Simulating three shape types…";
    for (let step = 0; step < 240; step += 1) {
      world.step();
      if ((step + 1) % 30 === 0) {
      }
    }

    status.textContent = "Updating rigid-body scales…";
    world.setScale(sphere, { x: 1.25, y: 1.25, z: 1.25 });
    world.setScale(box, { x: 1.2, y: 0.9, z: 1.1 });
    world.setScale(cylinder, { x: 1.4, y: 1.6, z: 1.4 });
    world.step();

    status.textContent = "Reading sphere transform…";
    const sphereTransform = world.readTransform(sphere);
    status.textContent = "Reading box transform…";
    const boxTransform = world.readTransform(box);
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
      physicsScaling: "PASS",
      removedBodyRejected
    }, null, 2);
    status.textContent = "PASS — Jolt adapter created, simulated, transformed, scaled, read, and removed bodies.";
    document.documentElement.dataset.testStatus = "pass";
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    status.textContent = `FAIL — ${detail}`;
    output.textContent = detail;
    document.documentElement.dataset.testStatus = "fail";
    console.error("Jolt adapter smoke test failed:", error);
  } finally {
    world?.dispose();
  }
}

void runPhysicsSmokeTest();
