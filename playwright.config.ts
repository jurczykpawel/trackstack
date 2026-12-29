import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './test', testMatch: '**/*.spec.ts', workers: 1, fullyParallel: false,
  timeout: 30000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:44327', headless: true,
    launchOptions: process.platform === 'darwin' ? { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' } : {},
  },
});
