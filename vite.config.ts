import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('.', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * Relative base so the build works on GitHub Pages project sites (/<repo>/) and on any host.
 *
 * Two HTML entries share the same bundle:
 *   index.html       the app
 *   kids/index.html  the kids area, a real sub-directory so it can be tagged as child-directed in Search Console.
 * Runtime URLs to app files (grade.json, icons, privacidade.html…) are built with appUrl() from src/app/paths.ts,
 * which resolves against the app root from either entry.
 *
 * After `vite build`, scripts/build-pages.ts adds the per-channel share pages (/c/<n>/), guide.xml (XMLTV), 404.html
 * and stamps the service worker version.
 */
export default defineConfig({
  base: './',
  define: {
    // Shown in the footer and the settings sheet.
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    cssCodeSplit: false,
    rolldownOptions: {
      input: {
        main: `${root}index.html`,
        kids: `${root}kids/index.html`,
      },
    },
  },
  server: { port: 5173 },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts', 'worker/**/*.test.ts'],
  },
});
