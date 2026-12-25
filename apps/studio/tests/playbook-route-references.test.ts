import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { ROUTES } from '../src/shared/navigation/index.js';

const references = new URL('../../../content/agent-plugins/om-playbook/skills/om-playbook/references/', import.meta.url);

function referenceFor({ route }: { route: string }) {
  return new URL(route.replace(/^\//, '') + '.json', references);
}

// Root: nothing tied the playbook to the Studio route list, so new pages shipped unexplained (bug 905).
it('has a playbook reference for every Studio page', () => {
  const missing = Object.keys(ROUTES).filter(route => !existsSync(fileURLToPath(referenceFor({ route }))));
  expect(missing).toEqual([]);
});

it('distinguishes a reachable page from a planned feature in the playbook', () => {
  const outdated = Object.keys(ROUTES).filter(route => {
    const reference = JSON.parse(readFileSync(referenceFor({ route }), 'utf8')) as { status?: string };
    return /planned|not built/i.test(reference.status ?? '');
  });
  expect(outdated).toEqual([]);
});
