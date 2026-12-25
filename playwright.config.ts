import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  workers: 1,
  timeout: 360_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:4179",
    headless: true,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  projects: [
    {
      name: "chromium-1920x1080",
      use: { browserName: "chromium", viewport: { width: 1920, height: 1080 } },
    },
    {
      name: "chromium-1440x900",
      use: { browserName: "chromium", viewport: { width: 1440, height: 900 } },
    },
    {
      name: "firefox-1920x1080",
      testMatch: /aed_net\.e2e\.spec\.ts$/,
      use: { browserName: "firefox", viewport: { width: 1920, height: 1080 } },
    },
    {
      name: "webkit-1920x1080",
      testMatch: /aed_net\.e2e\.spec\.ts$/,
      use: { browserName: "webkit", viewport: { width: 1920, height: 1080 } },
    },
  ],
  webServer: {
    command: "npx vite --host 127.0.0.1 --port 4179 --strictPort --bypass-lock",
    url: "http://127.0.0.1:4179",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
