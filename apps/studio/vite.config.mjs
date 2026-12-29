import { defineConfig } from 'vite';

const formulaModules = /\/node_modules\/(?:@univerjs\/(?:core|engine-formula|protocol|rpc|themes)|@flatten-js\/interval-tree|@wendellhu\/redi|rxjs|decimal\.js|kdbush|lodash-es|ot-json1)\//;

export default defineConfig({
  test: {
    // Theme tests read the sheets from disk, so no import links them to a CSS change. Without this,
    // a pull request's changed-only run skips them. The first two entries are Vitest's defaults.
    forceRerunTriggers: ['**/package.json/**', '**/{vitest,vite}.config.*/**', '**/src/**/*.css'],
  },
  build: {
    rollupOptions: {
      output: {
        // Keep shared dependencies in their original chunks so Studio does not
        // preload the formula engine before someone opens a spreadsheet.
        onlyExplicitManualChunks: true,
        manualChunks() {
          // Rollup passes the resolved module ID as its first argument.
          const id = arguments[0];
          if (typeof id === 'string' && formulaModules.test(id)) return 'sheet-formulas';
        },
      },
    },
  },
});
