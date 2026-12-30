import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  // fullyParallel: false only serializes tests within one file; separate spec
  // files still run in parallel workers (default: half the CPU count). Two
  // Chromium instances loading the WebGL landing page at once is enough for
  // the sign-in dialog to miss its 5s expect window, which is what made
  // font-size.spec.ts and the landing test flaky. One worker keeps the suite
  // deterministic; it costs ~1.5 minutes.
  fullyParallel: false,
  workers: 1,
  timeout: 40_000,
  use: {
    baseURL: "http://localhost:3000",
    viewport: { width: 1440, height: 1000 },
    headless: true,
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
    },
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm start --port 3000",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
