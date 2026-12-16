import {defineConfig, devices} from '@playwright/test';

const platformHost = process.env.E2E_PLATFORM_HOST ?? 'platform.localtest.me';

export default defineConfig({
  testDir: './tests',
  // one shared network: scenarios change its state, so they run one after another
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // a scenario is a few clicks and one small import: a slow one is a failure, not a reason to wait
  timeout: 3 * 60_000,
  expect: {timeout: 30_000},
  // in GitHub Actions failures also become annotations of the run
  reporter: process.env.CI
    ? [['github'], ['list'], ['html', {open: 'never'}]]
    : [['list'], ['html', {open: 'never'}]],
  use: {
    ...devices['Desktop Chrome'],
    // the platform certificate comes from the test CA in .stack/certs
    ignoreHTTPSErrors: true,
    // fail fast on a missing element; long waits (runs, connections) set their own timeout
    actionTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    launchOptions: {
      // the platform host name only exists for the test: resolve it to this machine without /etc/hosts
      args: [`--host-resolver-rules=MAP ${platformHost} 127.0.0.1`],
    },
  },
});
