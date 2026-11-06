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
  it('admits only paused deployment, status and account discovery in both declarations', () => {
    expect(declarations.admitted).toBe(true);
    expect(declarations.capabilities).toEqual(extension.capabilities);
    const envelopes = extension.capabilities.map((row: Record<string, unknown>) => capabilityEnvelopeSchema.parse({ ...row, pluginDigest }));
    expect(envelopes.filter((row: { admitted: boolean }) => row.admitted).map((row: { capabilityId: string }) => row.capabilityId)).toEqual(['campaign.create-paused.v1', 'accounts.discover.v1', 'token.access.v1', 'instagram.accounts.v1', 'campaign.status.v1']);
    const refused = envelopes.filter((row: { capabilityId: string }) => !['campaign.create-paused.v1', 'accounts.discover.v1', 'token.access.v1', 'instagram.accounts.v1', 'campaign.status.v1'].includes(row.capabilityId));
    expect(refused).toHaveLength(11);
    for (const row of refused) expect(row.admitted, row.capabilityId).toBe(false);
    expect(declarations.deployment.admitted).toBe(true);
  });
});
