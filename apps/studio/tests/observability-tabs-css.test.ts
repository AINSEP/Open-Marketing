import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/pages/observability/ui/observability.css', import.meta.url), 'utf8');
const page = readFileSync(new URL('../src/pages/observability/ui/ObservabilityPage.tsx', import.meta.url), 'utf8');

it('draws the top tabs flat on the panel surface with a thick accent underline', () => {
  expect(page).toMatch(/<section className="observability-module"/);
  expect(css).toMatch(/\.jini-obs-bar-row > \.jini-obs-tabs \{[^}]*border-radius:0; background:var\(--jini-panel-bg\)/);
  expect(css).toMatch(/\.jini-obs-bar-row > \.jini-obs-tabs > button \{ border-block-end-width:3px; border-radius:0;/);
  expect(css).toMatch(/> button\[aria-selected="true"\] \{ border-block-end-color:var\(--jini-accent-strong\)/);
});

it('draws the second tab row as one bordered track with the chosen view filled', () => {
  expect(css).toMatch(/\.observability-page \.om-tabs \.om-tabs-strip \{[^}]*border-radius:var\(--jini-radius\); background:var\(--jini-surface\)/);
  expect(css).toMatch(/\.om-tab\.om-tab--active \{[^}]*background:var\(--jini-panel-bg\)/);
});

it('keeps each row name on one line with an ellipsis', () => {
  expect(css).toMatch(/\.jini-obs-name > :first-child \{[^}]*overflow:hidden; white-space:nowrap; text-overflow:ellipsis/);
});
