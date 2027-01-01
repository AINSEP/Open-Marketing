import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const standard = readFileSync(new URL('../src/ui-standard.css', import.meta.url), 'utf8');
const rule = (required: { selector: string }) =>
  css.match(new RegExp('^' + required.selector.replace(/[.[\]()>]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'm'))?.[1] ?? '';

it('paints the review dialog once, with the card inside it plain', () => {
  expect(rule({ selector: '.operation-review' })).toMatch(/padding:\s*var\(--jini-space-6\)/);
  // The panel material paints the frame, so the browser Stop button sits on the surface.
  expect(css).toMatch(/^\.canvas-card,\.settings-card,\.approval-card,\.operation-review \{[^}]*background-color:var\(--jini-panel-bg\)/m);
  const card = rule({ selector: '.operation-review>.approval-card' });
  expect(card).toMatch(/margin:\s*0/);
  expect(card).toMatch(/border:\s*0/);
  expect(card).toMatch(/background:\s*transparent/);
  expect(card).toMatch(/box-shadow:\s*none/);
  expect(rule({ selector: '.operation-review>.om-browser-stop' })).toMatch(/margin-top:/);
});

it('keeps the later shared card rule from framing the card inside the dialog', () => {
  // ui-standard.css gives every approval card a border with the same strength and loads after styles.css.
  const override = standard.match(/^:root \.operation-review > \.approval-card \{([^}]*)\}/m)?.[1] ?? '';
  expect(override).toMatch(/border:\s*0/);
  expect(override).toMatch(/background:\s*transparent/);
  expect(override).toMatch(/box-shadow:\s*none/);
});

it('paints the button row like the card, with Cancel before the action on the right', () => {
  const row = rule({ selector: '.operation-review>.approval-card fieldset' });
  expect(row).toMatch(/background:\s*var\(--jini-card-bg, var\(--jini-panel-bg\)\)/);
  expect(row).toMatch(/flex-direction:\s*row-reverse/);
});
