import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/shared/ui/native-dialog.css', import.meta.url), 'utf8');
const studioCss = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const shell = ':is(.om-keys-dialog,.confirm-dialog,.jini-dialog)';
function rule(required: { selector: string }): string {
  return css.match(new RegExp(required.selector.replace(/[.[\]()]/g, '\\$&') + '\\s*\\{([^}]*)\\}'))?.[1] ?? '';
}

it('styles the confirm dialog as a centered modal with a backdrop and a danger confirm button', () => {
  expect(studioCss).toContain('@import "./shared/ui/native-dialog.css"');
  expect(rule({ selector: shell })).toMatch(/margin:\s*auto/);
  expect(rule({ selector: shell })).toMatch(/background:\s*var\(--jini-panel-bg\)/);
  expect(rule({ selector: ':is(.om-keys-dialog,.confirm-dialog,.jini-confirm-dialog)[open]' })).toMatch(/display:\s*flex/);
  expect(rule({ selector: `${shell}::backdrop` })).toMatch(/--jini-overlay-bg/);
  expect(rule({ selector: ':is(.confirm-dialog-actions,.jini-confirm-dialog-actions)' })).toMatch(/justify-content:\s*flex-end/);
  expect(rule({ selector: ':is(.confirm-dialog,.jini-confirm-dialog) :is(.btn-danger,.jini-btn-danger)' })).toMatch(/background:\s*var\(--jini-danger\)/);
});
