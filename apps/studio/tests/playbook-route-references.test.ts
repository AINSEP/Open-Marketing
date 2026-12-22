import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { ROUTES } from '../src/shared/navigation/index.js';

// Root: nothing tied the playbook to the Studio route list, so new pages shipped unexplained (bug 905).
it('has a playbook reference for every Studio page', () => {
  const references = new URL('../../../content/agent-plugins/om-playbook/skills/om-playbook/references/', import.meta.url);
  const missing = Object.keys(ROUTES).filter(route => !existsSync(fileURLToPath(new URL(route.replace(/^\//, '') + '.json', references))));
  expect(missing).toEqual([]);
});
