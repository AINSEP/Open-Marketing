import { defineConfig } from 'vite';

const formulaModules = /\/node_modules\/(?:@univerjs\/(?:core|engine-formula|protocol|rpc|themes)|@flatten-js\/interval-tree|@wendellhu\/redi|rxjs|decimal\.js|kdbush|lodash-es|ot-json1)\//;

// Univer ships the same pattern strings with three different exception lists.
// Share only byte-identical literals. Keep each lazy module's own array and exceptions.
function sharedHyphenation() {
  const id = 'virtual:studio-norwegian-patterns';
  let patterns;
  return {
    name: 'share-norwegian-hyphenation',
    apply: 'build',
    resolveId() {
      if (arguments[0] === id) return '\0' + id;
    },
    load() {
      if (arguments[0] === '\0' + id) return 'export default [' + patterns + '];';
    },
    transform() {
      // Rollup supplies source and resolved path as positional arguments.
      const [source, path] = arguments;
      if (!/\/@univerjs\/engine-render\/lib\/es\/(?:nb|nn|no)-[\w-]+\.js$/.test(path)) return;
      const elements = this.parse(source).body[0]?.declarations?.[0]?.init?.elements;
      const [keys, trie] = elements ?? [];
      if (typeof keys?.value !== 'string' || typeof trie?.value !== 'string') return;
      const pair = source.slice(keys.start, trie.end);
      patterns ??= pair;
      if (patterns !== pair) return;
      return { code: 'import patterns from ' + JSON.stringify(id) + ';\n' +
        source.slice(0, keys.start) + '...patterns' + source.slice(trie.end), map: null };
    },
  };
}

export default defineConfig({
  plugins: [sharedHyphenation()],
  test: {
    // Vitest workers do not inherit the file filters passed to the runner.
    env: { OM_BROWSER_REQUIRED: process.argv.some(arg => /watch-mode\.browser/.test(arg)) ? 'yes' : 'no' },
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
