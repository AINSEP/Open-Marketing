import { expect, it } from 'vitest';
import { pluginLogoSource, pluginMonogram } from '../src/shared/ui/plugin-logo.rules.js';

const asset = { pluginId: 'fixture-plugin', icon: 'io.github.ainsep.openmarketing/assets/logo.png', iconDigest: 'a'.repeat(64) };

it('derives distinct, deterministic two-letter monograms from plugin names', () => {
  const names = ['North Studio', 'North Works', 'Alpine', 'Élan', '日本語'];
  const monograms = names.map(name => pluginMonogram({ name }));
  expect(monograms).toEqual(['NS', 'NW', 'AL', 'ÉL', '日本']);
  expect(new Set(monograms).size).toBe(names.length);
  expect(names.map(name => pluginMonogram({ name }))).toEqual(monograms);
});

it('uses the OM path with encoded identity and digest, without using the asset path as a URL', () => {
  const origin = 'https://om.example';
  const src = pluginLogoSource({ ...asset, pluginId: 'fixture?other=/external' });
  if (!src) throw new Error('Missing asset URL');
  const url = new URL(src, origin);
  expect(url.origin).toBe(origin);
  expect(url.pathname).toBe('/api/addons/v1/integrations/credential-asset');
  expect([...url.searchParams.entries()]).toEqual([['pluginId', 'fixture?other=/external'], ['digest', asset.iconDigest]]);
});

it.each([
  { icon: 'https://vendor.example/logo.png' }, { icon: '//vendor.example/logo.png' },
  { icon: '../logo.png' }, { icon: 'io.github.ainsep.openmarketing/assets/logo.svg' },
  { icon: undefined }, { iconDigest: 'wrong' }, { iconDigest: undefined },
])('supplies no image source for incomplete or invalid metadata %j', overrides => {
  expect(pluginLogoSource({ ...asset, ...overrides })).toBeNull();
});
