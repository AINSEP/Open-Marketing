import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/pages/observability/ui/observability.css', import.meta.url), 'utf8');
const page = readFileSync(new URL('../src/pages/observability/ui/ObservabilityPage.tsx', import.meta.url), 'utf8');

it('draws the top tabs flat on the page with a thick accent underline', () => {
  expect(page).toMatch(/<section className="observability-module"/);
  expect(css).toMatch(/\.jini-obs-bar-row > \.jini-obs-tabs \{[^}]*border-radius:0; background:none \}/);
  expect(css).toMatch(/\.jini-obs-bar-row > \.jini-obs-tabs > button \{ border-block-end-width:3px; border-radius:0;/);
  expect(css).toMatch(/> button\[aria-selected="true"\] \{ border-block-end-color:var\(--jini-accent-strong\)/);
});

it('draws the second tab row as one grey bordered track with the chosen view raised', () => {
  // All of Jini's classes must be named: with fewer, its page-coloured track wins and the choice cannot be seen.
  expect(css).toMatch(/\.observability-module \.jini-obs \.jini-obs-tabs\.jini-obs-tabs--second,\s*\.observability-page \.om-tabs \.om-tabs-strip \{[^}]*border-radius:var\(--jini-radius\); background:color-mix\(in srgb, var\(--jini-text\) 8%, var\(--jini-bg\)\) \}/);
  expect(css).toMatch(/\.jini-obs-tabs--second > button\[aria-selected="true"\],\s*\.observability-page \.om-tabs \.om-tabs-strip \.om-tab\.om-tab--active \{[^}]*background:light-dark\(var\(--jini-bg\), color-mix\(in srgb, var\(--jini-text\) 22%, var\(--jini-bg\)\)\); box-shadow:var\(--jini-card-shadow, var\(--jini-panel-shadow\)\)/);
});

it('keeps each row name on one line with an ellipsis', () => {
  expect(css).toMatch(/\.jini-obs-name > :first-child \{[^}]*overflow:hidden; white-space:nowrap; text-overflow:ellipsis/);
});

it('leaves no focus on a pointer-clicked tab, so a later key press cannot box it', () => {
  expect(page).toMatch(/onClickCapture=\{releasePointerFocus\}/);
  expect(page).toMatch(/event\.detail > 0\) \(event\.target as Element\)\.closest<HTMLElement>\('\[role="tab"\]'\)\?\.blur\(\)/);
});

it('stacks each filter label over a short field drawn like other fields', () => {
  expect(css).toMatch(/\.jini-obs \{ --jini-observability-radius:var\(--jini-radius-sm\) \}/);
  expect(css).toMatch(/\.jini-obs-field input\) \{[^}]*background-color:var\(--jini-app-bg\)/);
  expect(css).toMatch(/\.jini-obs-filters label \{[^}]*flex-direction:column/);
});
