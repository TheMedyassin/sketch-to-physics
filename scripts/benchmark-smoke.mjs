import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const port = 4173;
// Launch Vite directly so terminating this child also terminates the preview
// server. Spawning through "npm run" can leave the Vite child orphaned.
const server = spawn(process.execPath, [
  "node_modules/vite/bin/vite.js",
  "preview",
  "--host",
  "127.0.0.1",
  "--port",
  String(port),
  "--strictPort"
], {
  stdio: ["ignore", "pipe", "pipe"]
});

let serverOutput = "";
server.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
server.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

let browser;
let browserServer;
const browserMessages = [];
const pageErrors = [];
let stage = "starting preview server";

try {
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Preview server exited early.\n${serverOutput}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/sketch-to-physics/benchmark.html`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // The preview server is still starting.
    }
    await delay(500);
  }
  if (!ready) throw new Error(`Preview server did not become ready.\n${serverOutput}`);

  stage = "launching Chromium";
  console.log("[smoke] Launching Chromium.");
  browserServer = await chromium.launchServer({ headless: true, args: ["--no-sandbox"] });
  browser = await chromium.connect(browserServer.wsEndpoint());
  stage = "creating browser page";
  const page = await browser.newPage();
  console.log("[smoke] Browser page created.");
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    const entry = `[${message.type()}] ${message.text()}`;
    browserMessages.push(entry);
    console.log(`[browser] ${entry}`);
    if (message.type() === "error") pageErrors.push(message.text());
  });

  stage = "loading benchmark page";
  await page.goto(`http://127.0.0.1:${port}/sketch-to-physics/benchmark.html`, { waitUntil: "networkidle" });
  console.log("[smoke] Benchmark page loaded.");
  await page.locator("#body-count").selectOption("100");
  stage = "starting physics comparison";
  await page.locator("#run").click();
  console.log("[smoke] Comparison button clicked.");
  stage = "waiting for physics comparison";

  await page.waitForFunction(
    () => {
      const status = document.querySelector("#progress")?.textContent ?? "";
      return status.includes("Comparison complete") || status.startsWith("Benchmark failed:");
    },
    null,
    { timeout: 120000 }
  );

  const progress = await page.locator("#progress").textContent();
  const log = await page.locator("#log").textContent();
  if (!progress?.includes("Comparison complete")) {
    throw new Error(`Benchmark did not complete.\nStatus: ${progress}\nBenchmark log: ${log}\nBrowser messages: ${browserMessages.slice(-40).join("\n")}\nBrowser errors: ${pageErrors.join("\n")}`);
  }

  const engines = await page.locator("#results tr td:first-child").allTextContents();
  if (engines.length !== 2 || !engines.includes("Rapier") || !engines.includes("Jolt")) {
    throw new Error(`Expected Rapier and Jolt result rows, received: ${engines.join(", ")}\nBenchmark log: ${log}`);
  }
  if (pageErrors.length > 0) {
    throw new Error(`Browser reported errors:\n${pageErrors.join("\n")}`);
  }

  console.log("Benchmark browser smoke test passed.");
  console.log("Both engines initialised and completed a 100-body simulation.");
  console.log(`Final benchmark status: ${progress}`);
} finally {
  // The connected Browser is only a client. Kill the BrowserServer to terminate
  // the Chromium process itself, rather than waiting on the client close handshake.
  if (browserServer) {
    console.log("[smoke] Stopping Chromium.");
    await browserServer.kill();
    console.log("[smoke] Chromium stopped.");
  }

  if (server.exitCode === null) {
    console.log("[smoke] Stopping Vite preview.");
    server.kill();
    await Promise.race([
      new Promise((resolve) => server.once("exit", resolve)),
      delay(5000)
    ]);
  }
  console.log("[smoke] Cleanup complete.");
}
