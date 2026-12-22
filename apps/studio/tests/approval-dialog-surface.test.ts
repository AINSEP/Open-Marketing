import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const rule = (required: { selector: string }) =>
  css.match(new RegExp('^' + required.selector.replace(/[.[\]()>]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'm'))?.[1] ?? '';

it('leaves the approval card as the only painted surface inside its review dialog', () => {
  const frame = rule({ selector: '.operation-review' });
  expect(frame).toMatch(/padding:\s*0/);
  expect(frame).toMatch(/border:\s*0/);
  expect(frame).toMatch(/background:\s*transparent/);
  expect(rule({ selector: '.operation-review>.approval-card' })).toMatch(/margin:\s*0/);
  // The browser Stop button shares the dialog, so it keeps its own gap below the card.
  expect(rule({ selector: '.operation-review>.om-browser-stop' })).toMatch(/margin-top:/);
});
