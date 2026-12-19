import * as THREE from "three";
import { WebGL } from "three/addons/capabilities/WebGL.js";
import "./style.css";

const viewport = document.querySelector<HTMLDivElement>("#viewport");
const message = document.querySelector<HTMLDivElement>("#viewport-message");

if (!viewport || !message) {
  throw new Error("The workspace viewport could not be found.");
}

function showViewportError(content: HTMLElement | string): void {
  message.replaceChildren();
  if (typeof content === "string") {
    message.textContent = content;
  } else {
    message.append(content);
  }
  message.classList.add("is-error");
}

if (!WebGL.isWebGL2Available()) {
  showViewportError(WebGL.getWebGL2ErrorMessage());
} else {
  try {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#e9edf4");

    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 250);
    camera.position.set(8, 7, 10);
    camera.lookAt(0, 0, 0);

    // Low is the intentional default: no antialiasing, shadows, or
    // device-pixel-ratio scaling beyond 1. Higher quality will be opt-in.
    const renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: false,
      powerPreference: "high-performance"
    });
    renderer.setPixelRatio(1);
    renderer.setSize(viewport.clientWidth, viewport.clientHeight, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = false;
    renderer.domElement.className = "viewport-canvas";
    renderer.domElement.setAttribute("aria-label", "Empty 3D physics workspace");

    scene.add(new THREE.GridHelper(20, 20, 0x9ba9bf, 0xcbd3df));

    const axisLength = 2.2;
    const axes = new THREE.AxesHelper(axisLength);
    axes.position.y = 0.015;
    scene.add(axes);

    viewport.replaceChildren(renderer.domElement);

    const resizeObserver = new ResizeObserver(() => {
      const width = Math.max(1, viewport.clientWidth);
      const height = Math.max(1, viewport.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      render();
    });

    resizeObserver.observe(viewport);

    function render(): void {
      renderer.render(scene, camera);
    }

    render();
    message.remove();

    window.addEventListener("pagehide", () => {
      resizeObserver.disconnect();
      renderer.dispose();
    }, { once: true });
  } catch (error) {
    console.error("Unable to initialise the 3D workspace:", error);
    showViewportError("Your browser couldn't start the 3D workspace. Try updating your browser or enabling hardware acceleration.");
  }
}
