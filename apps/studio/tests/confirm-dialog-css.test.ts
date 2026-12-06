import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/shared/ui/native-dialog.css', import.meta.url), 'utf8');
const studioCss = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const modalShell = ':is(.om-keys-dialog,.confirm-dialog)';
function rule(required: { selector: string }): string {
  return css.match(new RegExp(required.selector.replace(/[.[\]()]/g, '\\$&') + '\\s*\\{([^}]*)\\}'))?.[1] ?? '';
}

it('styles the confirm dialog as a centered modal with a backdrop and a danger confirm button', () => {
  expect(studioCss).toContain('@import "./shared/ui/native-dialog.css"');
  expect(rule({ selector: modalShell })).toMatch(/margin:\s*auto/);
  expect(rule({ selector: modalShell })).toMatch(/background:\s*var\(--jini-panel-bg\)/);
  expect(rule({ selector: `${modalShell}[open]` })).toMatch(/display:\s*flex/);
  expect(rule({ selector: `${modalShell}::backdrop` })).toMatch(/--jini-overlay-bg/);
  expect(rule({ selector: '.confirm-dialog-actions' })).toMatch(/justify-content:\s*flex-end/);
  expect(rule({ selector: '.confirm-dialog .btn-danger' })).toMatch(/background:\s*var\(--jini-danger\)/);
});
