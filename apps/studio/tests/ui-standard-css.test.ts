import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = ({ path }: { path: string }) => readFileSync(new URL(path, import.meta.url), 'utf8');
const shared = read({ path: '../src/ui-standard.css' });
const global = read({ path: '../src/styles.css' });

it('loads the shared standard after the global styles', () => {
  expect(read({ path: '../src/main.ts' })).toMatch(/import "\.\/styles\.css";\nimport "\.\/ui-standard\.css";/);
});

it('draws no grey bar or curved underline on any tab row', () => {
  expect(global).toMatch(/\[role=tablist\] \{ display:flex; flex-wrap:wrap; gap:4px \}/);
  expect(global).toMatch(/\[role=tab\] \{ border-radius:0; box-shadow:none \}/);
});

it('ranks buttons with white text only on a fill deep enough to read', () => {
  expect(shared).toMatch(/--om-action-fill:var\(--jini-accent-strong\)/);
  expect(shared).toMatch(/\[data-color-scheme="dark"\] \{ --om-action-fill:var\(--jini-accent\) \}/);
  expect(shared).toMatch(/button\.om-minor-action[^{]*\{[^}]*text-decoration:underline/);
});

it('caps form cards and fields', () => {
  expect(shared).toMatch(/\.settings-card:where\([^{]*\{ max-width:40rem \}/);
  expect(shared).toMatch(/select, \.jini-secret\) \{ max-width:min\(100%, 26\.25rem\) \}/);
  expect(shared).toMatch(/textarea \{ max-width:min\(100%, 40rem\) \}/);
});
