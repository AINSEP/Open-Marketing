import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (required: { path: string }) => readFileSync(new URL(required.path, import.meta.url), 'utf8');

it('draws no accent outline on the selected campaign and no divider lines between its facts', () => {
  const overview = read({ path: '../src/widgets/workspace-canvas/ui/overview.css' });
  const studio = read({ path: '../src/styles.css' });
  expect(overview).not.toContain('data-selected-campaign');
  expect(studio.match(/\.domain-facts>div\s*\{([^}]*)\}/)?.[1]).not.toMatch(/border/);
});
