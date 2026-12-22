// The only clicks the photo run can make. Every other control is refused, so nothing is sent,
// posted, spent or deleted even when a button has no confirm step.
const handle = name => ({ page }) => page.locator('[data-agent-element="' + name + '"]');
const chatButton = name => ({ page }) => page.locator('#om-chat').getByRole('button', { name, exact: true });

const allowed = {
  'topbar-settings': handle('topbar-settings'),
  'chat-settings': chatButton('Chat settings'),
  'api-keys': chatButton('API keys'),
  'more-settings': ({ page }) => page.getByRole('menuitem', { name: 'More settings…', exact: true }),
};
const families = {
  tab: ({ page, value }) => page.locator('[role="tab"][data-tab-id="' + value + '"]'),
  theme: ({ page, value }) => handle('appearance-theme-' + value)({ page }),
};

export function control({ page, key }) {
  const [family, value] = key.split(':');
  const make = value === undefined ? allowed[key] : families[family];
  if (!make || (value !== undefined && !/^[a-z0-9-]+$/i.test(value))) throw new Error('Click refused, not on the allow list: ' + key);
  return make({ page, value });
}

export async function press({ page, key }) {
  const target = control({ page, key }).first();
  await target.click({ timeout: 8_000 });
  return target;
}
