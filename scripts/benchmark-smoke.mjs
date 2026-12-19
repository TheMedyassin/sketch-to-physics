import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const port = 4173;
const server = spawn("npm", ["run", "preview", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  stdio: ["ignore", "pipe", "pipe"],
  shell: process.platform === "win32"
});

let serverOutput = "";
server.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
server.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

let browser;
let watchdog;
const browserMessages = [];
const pageErrors = [];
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

  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    const entry = `[${message.type()}] ${message.text()}`;
    browserMessages.push(entry);
    if (message.type() === "error") pageErrors.push(message.text());
  });

  // A renderer blocked inside synchronous WASM cannot service Playwright's page-side timeout.
  // Keep a Node-side watchdog so CI always terminates and reports the last visible milestone.
  watchdog = setTimeout(() => {
    console.error("Browser benchmark exceeded the 90-second hard timeout.");
    console.error("Last browser messages:\n" + browserMessages.slice(-40).join("\n"));
    server.kill("SIGKILL");
    if (browser) {
      void browser.close().catch(() => undefined).finally(() => process.exit(1));
      setTimeout(() => process.exit(1), 5000).unref();
    } else {
      process.exit(1);
    }
  }, 90000);

  await page.goto(`http://127.0.0.1:${port}/sketch-to-physics/benchmark.html`, { waitUntil: "networkidle" });
  await page.locator("#body-count").selectOption("100");
  await page.locator("#run").click();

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
  if (watchdog) clearTimeout(watchdog);
  if (browser) await browser.close();
  server.kill();
}
