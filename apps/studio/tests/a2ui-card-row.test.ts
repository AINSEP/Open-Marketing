import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/widgets/om-chat/A2uiSurface.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// Jini's chat renderer emits a bare `div.a2ui-row` with no layout, so wrap rules alone leave the cards stacked.
it('makes a Row of option cards a wrapping flex row in chat', () => {
  const body = css.match(/\.a2ui-surface-card \.a2ui-row:has\(> \[class\*="rounded-xl"\]\)\s*\{([^}]*)\}/)?.[1] ?? '';
  expect(body).toMatch(/display:\s*flex/);
  expect(body).toMatch(/flex-wrap:\s*wrap/);
});

it('keeps a gap between captions that share a row, so a total does not run into its source', () => {
  const body = css.match(/\.a2ui-surface-card \.a2ui-row:has\(> \.a2ui-text \+ \.a2ui-text\)\s*\{([^}]*)\}/)?.[1] ?? '';
  expect(body).toMatch(/display:\s*flex/);
  expect(body).toMatch(/column-gap:\s*var\(--jini-space-2\)/);
});
