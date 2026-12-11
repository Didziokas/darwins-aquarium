import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative asset URLs make the same dist work on GitHub Pages project paths
  // (https://<user>.github.io/<repo>/) and on a custom domain.
  base: './',
  build: { target: 'es2022' },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // The stage5 perf gate times step() live; parallel test workers distort the
    // measurement (8.1-8.7 ms median under contention vs 7.1 ms isolated), so
    // files run one at a time. The 8 ms gate itself is unchanged.
    fileParallelism: false,
  },
});
