import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/pages/audience/ui/audience.css', import.meta.url), 'utf8');
const page = readFileSync(new URL('../src/pages/audience/ui/AudiencePage.tsx', import.meta.url), 'utf8');

it('shortens a long name in the People table and keeps the full name reachable', () => {
  const rule = css.match(/\.measure-table tbody th \.link-button\s*\{([^}]*)\}/)?.[1] ?? '';
  expect(rule).toMatch(/max-inline-size:/);
  expect(rule).toMatch(/overflow:\s*hidden/);
  expect(rule).toMatch(/text-overflow:\s*ellipsis/);
  expect(page).toContain('title={name}');
});
