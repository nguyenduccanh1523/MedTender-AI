import { defineConfig, devices } from '@playwright/test'

const baseURL = process.env.PILOT_E2E_ORIGIN
const target = baseURL ? new URL(baseURL) : null
if (!target || target.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(target.hostname) ||
    !target.port || target.port === '3000') {
  throw new Error('Set PILOT_E2E_ORIGIN to the isolated staging frontend on a separate loopback port.')
}
if (!process.env.PILOT_E2E_PASSWORD) throw new Error('A synthetic staging account password is required.')

export default defineConfig({
  testDir: 'e2e',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
