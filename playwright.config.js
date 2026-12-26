import { defineConfig } from "@playwright/test";

const remoteBaseURL = process.env.USAA_E2E_BASE_URL?.trim();

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: remoteBaseURL || "http://127.0.0.1:4173",
    browserName: "chromium",
  },
  webServer: remoteBaseURL ? undefined : {
    command: "node serve.mjs",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
