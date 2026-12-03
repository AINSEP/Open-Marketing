import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { capabilityEnvelopeSchema } from '@open-marketing/contracts';
import { pluginDigest } from './fixtures.js';

const root = new URL('../../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('plugin.json', root), 'utf8'));
const extension = manifest.extensions['io.github.ainsep.openmarketing'];
const declarations = JSON.parse(readFileSync(new URL('io.github.ainsep.openmarketing/capabilities.json', root), 'utf8'));

describe('Meta first-token connection card', () => {
  it('offers a server-saved API key card for a pasted user token and keeps the OAuth cards', () => {
    expect(extension.enabled).toBe(false);
    expect(extension.admitted).toBe(true);
    expect(extension.credentialCards.map((card: { saveKind: string }) => card.saveKind)).toEqual(['oauth', 'oauth-client', 'api-key']);
    expect(extension.credentialCards[2]).toMatchObject({ target: 'meta-ads-token', saveTarget: 'meta-ads', saveKind: 'api-key',
      secretFields: [{ name: 'token', label: 'User access token', required: true }] });
  });
  it('admits the same eleven capabilities in both declarations', () => {
    expect(declarations.admitted).toBe(true);
    expect(declarations.capabilities).toEqual(extension.capabilities);
    const expected = ['campaign.create-paused.v1', 'campaign.activate-exact.v1', 'campaign.cut.v1', 'campaign.stop-only.v1',
      'campaign.activation-evidence.v1', 'accounts.discover.v1', 'token.access.v1', 'instagram.accounts.v1',
      'report.metrics.v1', 'campaign.status.v1', 'setup.check.v1'];
    const envelopes: ReturnType<typeof capabilityEnvelopeSchema.parse>[] = extension.capabilities.map((row: Record<string, unknown>) => capabilityEnvelopeSchema.parse({ ...row, pluginDigest }));
    expect(envelopes.filter(row => row.admitted).map(row => row.capabilityId)).toEqual(expected);
    const refused = envelopes.filter(row => !expected.includes(row.capabilityId));
    expect(refused).toHaveLength(7);
    for (const row of refused) expect(row.admitted, row.capabilityId).toBe(false);
    expect(declarations.deployment.admitted).toBe(true);
  });
});
