import { defineConfig } from 'vitest/config';

// Relative base so the build works on GitHub Pages project sites (/<repo>/) and on any host.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: true,
    cssCodeSplit: false,
  },
  server: { port: 5173 },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts', 'worker/**/*.test.ts'],
  },
});
