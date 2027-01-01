import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = ({ path }: { path: string }) => readFileSync(new URL(path, import.meta.url), 'utf8');
const office = read({ path: '../src/pages/office/ui/office-lists.css' });
const problem = read({ path: '../src/shared/ui/plugin-problem.css' });
const shared = read({ path: '../src/ui-standard.css' });

it('lets a narrow file list put the name on its own line, and keeps the import row inside the page', () => {
  expect(office).toMatch(/\.jini-office-files \{ container-type: inline-size \}/);
  expect(office).toMatch(/\.om-office__import button \{ flex: none; white-space: nowrap \}/);
});

it('makes turning the plugin on the main action when a page is closed because it is off', () => {
  expect(problem).toMatch(/\.jini-load-failure-retry \{ order:1 \}/);
  expect(problem).toMatch(/\.plugin-problem > a \{[^}]*background:var\(--om-action-fill\)/);
});

it('starts the saved list under the search box when the two do not fit on one row', () => {
  expect(shared).toMatch(/@container audience \(max-width:47\.5rem\) \{[^\n]*button \+ label \{ margin-inline-start:0;/);
});
