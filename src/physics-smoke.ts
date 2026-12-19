import { JoltPhysicsWorld } from "./physics/jolt-world";

const status = document.querySelector<HTMLDivElement>("#status")!;
const output = document.querySelector<HTMLPreElement>("#results")!;

async function runPhysicsSmokeTest(): Promise<void> {
  let world: JoltPhysicsWorld | null = null;

  try {
    status.textContent = "Loading Jolt…";
    console.info("[adapter-smoke] requesting world creation");
    world = await JoltPhysicsWorld.create();
    console.info("[adapter-smoke] world created");

    console.info("[adapter-smoke] creating static floor");
    world.createBody({
      shape: { type: "box", halfExtents: { x: 5, y: 0.25, z: 5 } },
      position: { x: 0, y: -0.25, z: 0 },
      motionType: "static",
      friction: 0.75
    });

    console.info("[adapter-smoke] creating sphere");
    const sphere = world.createBody({
      shape: { type: "sphere", radius: 0.25 },
      position: { x: -1.25, y: 2, z: 0 },
      friction: 0.7,
      restitution: 0,
      allowSleeping: false
    });

    console.info("[adapter-smoke] creating box");
    const box = world.createBody({
      shape: { type: "box", halfExtents: { x: 0.25, y: 0.25, z: 0.25 } },
      position: { x: 0, y: 3, z: 0 },
      friction: 0.7,
      restitution: 0
    });

    console.info("[adapter-smoke] creating cylinder");
    const cylinder = world.createBody({
      shape: { type: "cylinder", halfHeight: 0.25, radius: 0.25 },
      position: { x: 1.25, y: 4, z: 0 },
      friction: 0.7,
      restitution: 0
    });

    console.info("[adapter-smoke] all bodies created");
    status.textContent = "Simulating three shape types…";
    for (let step = 0; step < 240; step += 1) {
      world.step();
      if ((step + 1) % 30 === 0) {
        console.info(`[adapter-smoke] completed physics step ${step + 1}/240`);
      }
    }
    console.info("[adapter-smoke] simulation finished");

    status.textContent = "Reading sphere transform…";
    console.info("[adapter-smoke] reading sphere transform");
    const sphereTransform = world.readTransform(sphere);
    console.info("[adapter-smoke] sphere transform read");
    status.textContent = "Reading box transform…";
    const boxTransform = world.readTransform(box);
    console.info("[adapter-smoke] box transform read");
    status.textContent = "Reading cylinder transform…";
    const cylinderTransform = world.readTransform(cylinder);
    console.info("[adapter-smoke] cylinder transform read");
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
    console.info("[adapter-smoke] removing cylinder body");
    world.removeBody(cylinder);
    console.info("[adapter-smoke] cylinder body removed");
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
      removedBodyRejected
    }, null, 2);
    status.textContent = "PASS — Jolt adapter created, simulated, read, and removed bodies.";
    document.documentElement.dataset.testStatus = "pass";
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    status.textContent = `FAIL — ${detail}`;
    output.textContent = detail;
    document.documentElement.dataset.testStatus = "fail";
    console.error("Jolt adapter smoke test failed:", error);
  } finally {
    console.info("[adapter-smoke] disposing test world");
    world?.dispose();
    console.info("[adapter-smoke] test world disposed");
  }
}

void runPhysicsSmokeTest();
