import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/pages/automations/ui/automations.css', import.meta.url), 'utf8');

it('gives a schedule name its own line when the page is too narrow for one row', () => {
  expect(css).toMatch(/\.om-automations__plugin \{[^}]*container-type:\s*inline-size/);
  const narrow = css.match(/@container \(max-width: 34rem\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
  expect(narrow).toMatch(/\[data-list\] > li \{[^}]*flex-wrap:\s*wrap/);
  expect(narrow).toMatch(/\[data-list\] > li > strong \{[^}]*flex-basis:\s*100%/);
});
