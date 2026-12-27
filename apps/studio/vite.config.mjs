import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        // The spreadsheet editor is lazy. Keep its formula engine and dependencies in a
        // separate lazy chunk so neither script exceeds the server's asset response limit.
        manualChunks(id) {
          if (id.includes('/node_modules/@univerjs/engine-formula/')) return 'sheet-formulas';
        },
      },
    },
  },
});
