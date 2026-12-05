import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/widgets/om-chat/chat.css', import.meta.url), 'utf8');
const rule = (selector: string) => css.match(new RegExp(selector.replace(/[.[\]()]/g, '\\$&') + '\\s*\\{([^}]*)\\}'))?.[1] ?? '';

it('styles the confirm dialog as a centered modal with a backdrop and a danger confirm button', () => {
  expect(rule('.confirm-dialog')).toMatch(/margin:\s*auto/);
  expect(rule('.confirm-dialog')).toMatch(/background:\s*var\(--jini-panel-bg\)/);
  expect(rule('.confirm-dialog[open]')).toMatch(/display:\s*flex/);
  expect(rule('.confirm-dialog::backdrop')).toMatch(/--jini-overlay-bg/);
  expect(rule('.confirm-dialog-actions')).toMatch(/justify-content:\s*flex-end/);
  expect(rule('.confirm-dialog .btn-danger')).toMatch(/background:\s*var\(--jini-danger\)/);
});
