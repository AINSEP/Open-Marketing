import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { devDependencies: Record<string, string> };
const notice = readFileSync(new URL('0.1.0/NOTICE', root), 'utf8');

it('ships a bundle built from the pinned Jini release, not an older schema', () => {
  expect(/Provider targets the published @jini-ai\/ui@(\S+)/.exec(notice)?.[1]).toBe(manifest.devDependencies['@jini-ai/ui']);
  for (const [, name, version] of notice.matchAll(/^(@jini-ai\/[^ ]+) (\S+) \(/gm)) {
    if (manifest.devDependencies[name]) expect(version).toBe(manifest.devDependencies[name]);
  }
});
