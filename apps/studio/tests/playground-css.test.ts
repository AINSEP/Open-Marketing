import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/pages/playground/playground.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = ({ selector }: { selector: string }) => css.match(new RegExp(selector.replace(/[.[\]]/g, '\\$&') + '\\s*\\{([^}]*)\\}'))?.[1] ?? '';

it('lets the Playground canvas be the page, without an outer frame', () => {
  const canvas = rule({ selector: '.playground-canvas' });
  expect(canvas).not.toMatch(/border|background|padding/);
});

it('shows the remove control as an icon in the card corner, not a boxed button above it', () => {
  const dismiss = rule({ selector: '.playground-drawn-surface-dismiss' });
  expect(dismiss).toMatch(/position:\s*absolute/);
  expect(dismiss).toMatch(/font-size:\s*0/);
  expect(dismiss).not.toMatch(/border:\s*var/);
  expect(rule({ selector: '.playground-drawn-surface' })).toMatch(/position:\s*relative/);
});
