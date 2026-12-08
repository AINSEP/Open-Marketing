import { createRequire } from 'node:module';

const studioRequire = createRequire(new URL('../../apps/studio/package.json', import.meta.url));
const { agentHandleSegment } = studioRequire('@jini-ai/core/agent-handles');

export async function runtimeMenuOption({ page, label, choice, timeout }) {
  await page.getByRole('button', { name: new RegExp('^' + label + ':') }).click({ timeout });
  const menu = page.getByRole('menu', { name: label, exact: true });
  const handle = 'chat-runtime-' + label.toLowerCase() + '-option-' + agentHandleSegment({ value: choice });
  return menu.getByRole('menuitemradio').and(menu.locator('[data-agent-element=' + JSON.stringify(handle) + ']'));
}
