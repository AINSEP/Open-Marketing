// The only clicks the photo run can make. Every other control is refused, so nothing is sent,
// posted, spent or deleted even when a button has no confirm step.
import { transcriptTitles } from '../seed/chat-turns.mjs';

const handle = ({ name }) => ({ page }) => page.locator('[data-agent-element="' + name + '"]');
const chatButton = ({ name }) => ({ page }) => page.locator('#om-chat').getByRole('button', { name, exact: true });

const chatNamed = ({ name }) => ({ page }) => page.locator('#om-chat').getByRole('button', { name });
const mainNamed = ({ name }) => ({ page }) => page.locator('main').getByRole('button', { name });
// Openers only. A name that no longer matches leaves that surface "not seen".
const openers = {
  'chat-history': chatNamed({ name: /^(Chat history|History)$/ }),
  'add-context': chatNamed({ name: /^Add context$/ }),
  'ai-runtime': chatNamed({ name: /^Choose AI runtime/ }),
  'rename-chat': chatNamed({ name: /^Rename chat$/ }),
  'delete-chat': chatNamed({ name: /^Delete conversation$/ }),
  'memory-readout': ({ page }) => page.getByRole('button', { name: /^Memory/ }),
  'more-actions': mainNamed({ name: /^More actions$/ }),
  'share-media': mainNamed({ name: /^Share$/ }),
  'present': mainNamed({ name: /^Present$/ }),
  'package-files': mainNamed({ name: /^Inspect package files/ }),
};

const allowed = {
  ...openers,
  'topbar-settings': handle({ name: 'topbar-settings' }),
  'chat-settings': chatButton({ name: 'Chat settings' }),
  'api-keys': chatButton({ name: 'API keys' }),
  'more-settings': ({ page }) => page.getByRole('menuitem', { name: 'More settings…', exact: true }),
};
const families = {
  tab: ({ page, value }) => page.locator('[role="tab"][data-tab-id="' + value + '"]'),
  theme: ({ page, value }) => handle({ name: 'appearance-theme-' + value })({ page }),
  // A row of the chat history, by the fixed title the seed gave that conversation.
  transcript: ({ page, value }) => page.locator('#om-chat').getByText(transcriptTitles[Number(value)], { exact: true }),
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
