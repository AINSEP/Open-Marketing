import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const shared = readFileSync(new URL('../src/ui-standard.css', import.meta.url), 'utf8');

it('lays out a labelled switch as a centred row with a gap, wherever it is', () => {
  expect(shared).toMatch(/^label:where\(\.jini-checkbox-field\) \{ display:flex; align-items:center; gap:var\(--jini-space-3\) \}$/m);
});
