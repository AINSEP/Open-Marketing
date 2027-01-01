import { expect, it } from 'vitest';
import { callContextSchema, campaignDeploymentReceiptSchema, capabilityEnvelopeSchema, type Outcome } from '@open-marketing/contracts';
import type { ConversionDeliveryOutcome } from '@open-marketing/measure';
import { assistantCapability, capabilityToolName, conversionJobState, conversionOutcome, egressKey, inboundWebhookUrl,
    installSettings, jobCompletion, latestDeploymentReceipt, mailOutcome, nativeCapabilityMatches, reconciliationObservation,
    savedDeploymentReferences, zeroHandoffCampaignHalt } from '../src/composition/agent-plugin-backends.js';

it.each(['not_configured', 'invalid_sender'])('maps pre-egress mail %s to the same setup refusal', errorCode => {
    expect(mailOutcome({ attempt: { egressed: false, refused: false },
        result: { ok: false, retryable: true, errorCode, message: 'provider detail', unknown: true } })).toStrictEqual({
        ok: false, retryable: false, errorCode: 'not_configured', message: 'Mail provider setup is missing or invalid',
    });
});

it('preserves post-egress mail uncertainty and back-pressure without exposing provider errors', () => {
    expect(mailOutcome({ attempt: { egressed: true, refused: false },
        result: { ok: false, retryable: true, errorCode: 'private', message: 'provider detail', unknown: true, retryAfterMs: 2000 } })).toStrictEqual({
        ok: false, retryable: true, errorCode: 'unavailable', message: 'Mail delivery failed', unknown: true, retryAfterMs: 2000,
    });
});

const delivered = { ok: true, value: { status: 'delivered', receiptId: 'remote-receipt' } };
const preEgress = { egressed: false, refused: false };

it('accepts delivered readback without a delivery handoff during reconciliation', () => {
    expect(conversionOutcome({ result: delivered, attempt: preEgress, action: 'reconcile' }))
        .toStrictEqual({ ok: true, value: { status: 'delivered', receiptId: 'remote-receipt', diagnostics: undefined } });
});

it('keeps a malformed conversion response uncertain after egress', () => {
    expect(conversionOutcome({ result: { ok: true, value: { status: 'delivered', receiptId: 42 } },
        attempt: { egressed: true, refused: false }, action: 'deliver' })).toStrictEqual({ ok: true, value: { status: 'unknown' } });
});

it('gives a guarded conversion refusal precedence over a provider success claim', () => {
    expect(conversionOutcome({ result: delivered, attempt: { egressed: false, refused: true }, action: 'deliver' }))
        .toStrictEqual({ ok: true, value: { status: 'not_sent', reason: 'forbidden' } });
});

it.each([
    { label: 'claimed delivery', result: delivered, reason: 'protocol_mismatch' },
    { label: 'claimed uncertainty', result: { ok: true, value: { status: 'unknown' } }, reason: 'unavailable' },
    { label: 'provider failure', result: { ok: false, error: { code: 'conflict', message: 'private' } }, reason: 'conflict' },
])('classifies $label without egress as not sent ($reason)', ({ result, reason }) => {
    expect(conversionOutcome({ result, attempt: preEgress, action: 'deliver' })).toStrictEqual({ ok: true, value: { status: 'not_sent', reason } });
});

const forbidden = { ok: false, error: { code: 'forbidden', message: 'Refused', retryable: false } } as const;
const conversionStates: { label: string; leased: boolean; result: Outcome<ConversionDeliveryOutcome>; state: string }[] = [
    { label: 'leased forbidden failure', leased: true, result: forbidden, state: 'denied' },
    { label: 'unleased forbidden failure', leased: false, result: forbidden, state: 'reconcile' },
    { label: 'leased unavailable failure', leased: true, result: { ok: false, error: { code: 'unavailable', message: 'Unavailable', retryable: false } }, state: 'reconcile' },
    { label: 'verified delivery', leased: true, result: { ok: true, value: { status: 'delivered', receiptId: 'receipt' } }, state: 'succeeded' },
    { label: 'explicitly forbidden send', leased: true, result: { ok: true, value: { status: 'not_sent', reason: 'forbidden' } }, state: 'denied' },
    { label: 'protocol mismatch before send', leased: true, result: { ok: true, value: { status: 'not_sent', reason: 'protocol_mismatch' } }, state: 'failed' },
    { label: 'uncertain send', leased: true, result: { ok: true, value: { status: 'unknown' } }, state: 'reconcile' },
];
it.each(conversionStates)('completes conversion work as $state for $label', ({ result, leased, state }) => {
    expect(conversionJobState({ result, leased })).toBe(state);
});

it('denies only the canonical zero-handoff halt and reconciles an identical-looking failure', () => {
    expect(jobCompletion({ result: zeroHandoffCampaignHalt })).toStrictEqual({ state: 'denied' });
    expect(jobCompletion({ result: structuredClone(zeroHandoffCampaignHalt) })).toStrictEqual({ state: 'reconcile' });
});

it.each([
    ['unknown', 'reconcile'], ['failed', 'failed'], ['acknowledged', 'succeeded'],
])('completes a campaign receipt with status %s as %s', (status, state) => {
    expect(jobCompletion({ result: { ok: true, value: { status } } })).toStrictEqual({ state });
});

it.each([
    { capabilityId: 'organic.publish.v1', effects: ['publish'], exposed: true },
    { capabilityId: 'campaign.create-paused.v1', effects: ['write'], exposed: false },
    { capabilityId: 'campaign.status.v1', effects: ['read'], exposed: true },
    { capabilityId: 'campaign.status.v1', effects: ['read', 'write'], exposed: false },
    { capabilityId: 'campaign.activation-evidence.v1', effects: ['read'], exposed: false },
    { capabilityId: 'campaign.limit-readback.v1', effects: ['read'], exposed: false },
])('selects assistant exposure for $capabilityId with $effects as $exposed', ({ capabilityId, effects, exposed }) => {
    expect(assistantCapability({ capabilityId, effects })).toBe(exposed);
});

it('normalizes plugin hyphens and capability dots in tool names', () => {
    expect(capabilityToolName({ pluginId: 'first-test-plugin', capabilityId: 'organic.publish.v1' }))
        .toBe('vendor_first_test_plugin_organic_publish_v1');
});

const messageTarget = { publicOrigin: 'https://example.test:8443/', pluginId: 'fixture-2', connectionId: 'A_1.~', accountId: 'a..' };

it('builds the webhook from the origin and preserves raw-path-safe IDs', () => {
    expect(inboundWebhookUrl(messageTarget)).toBe('https://example.test:8443/hooks/agent-plugins/fixture-2/A_1.~/a..');
});

it.each([
    { label: 'missing public origin', input: { publicOrigin: undefined } },
    { label: 'empty connection ID', input: { connectionId: '' } },
    { label: 'dot path segment', input: { accountId: '.' } },
    { label: 'dot-dot path segment', input: { connectionId: '..' } },
    { label: 'uppercase plugin ID', input: { pluginId: 'Fixture-2' } },
    { label: 'trailing plugin hyphen', input: { pluginId: 'fixture-' } },
    { label: 'slash inside account ID', input: { accountId: 'account/one' } },
])('withholds a webhook URL for $label', ({ input }) => {
    expect(inboundWebhookUrl({ ...messageTarget, ...input })).toBeNull();
});

it('scopes egress by owner, workspace, plugin and account with a connection-only fallback', () => {
    const context = callContextSchema.parse({ scope: { ownerId: 'owner', workspaceId: 'workspace' },
        correlationId: 'correlation', traceId: 'trace', principal: { kind: 'owner', ownerId: 'owner' } });
    const shared = { context, pluginId: 'fixture-plugin' };
    const input = { operationId: 'operation', connectionId: 'connection', arguments: {} };
    expect(egressKey({ ...shared, input: { ...input, accountId: 'account' } })).toBe('["owner","workspace","fixture-plugin","account"]');
    expect(egressKey({ ...shared, input: { ...input, accountId: null } })).toBe('["owner","workspace","fixture-plugin","connection"]');
});

it('passes through install options while omitting every host-owned key', () => {
    const settings = { installOption: 'kept', nested: { secretName: 'alias' } };
    const host = Object.fromEntries(['admitted', 'enabled', 'version', 'capabilities', 'credentialCards', 'credentialAssets',
        'servers', 'provides', 'campaignFixture', 'mailAdapters', 'modelProvider', 'browserDrivers'].map(key => [key, 'host-only']));
    expect(installSettings({ state: { enabled: true, admitted: true, bundled: false, revision: 'a'.repeat(64),
        metadata: { ...host, ...settings } } })).toStrictEqual(settings);
});

const packageRevision = 'a'.repeat(64);
const envelope = capabilityEnvelopeSchema.parse({ capabilityId: 'campaign.status.v1', version: 1, pluginId: 'fixture-plugin',
    pluginDigest: packageRevision, schemaFingerprint: 'b'.repeat(64), admitted: true, effects: ['write'] });

it.each([
    { label: 'catalog floor plus declared effect', effects: ['read', 'write'], revision: packageRevision, matches: true },
    { label: 'missing catalog floor', effects: ['write'], revision: packageRevision, matches: false },
    { label: 'different effect of equal cardinality', effects: ['read', 'destructive'], revision: packageRevision, matches: false },
    { label: 'stale package digest', effects: ['read', 'write'], revision: 'c'.repeat(64), matches: false },
])('checks the native capability mapping with $label', ({ effects, revision, matches }) => {
    expect(nativeCapabilityMatches({ envelope, packageRevision: revision, effects })).toBe(matches);
});

it('matches an extension capability only against its declared effects', () => {
    const extension = capabilityEnvelopeSchema.parse({ ...envelope, capabilityId: 'custom.status.v1' });
    expect(nativeCapabilityMatches({ envelope: extension, packageRevision, effects: ['write'] })).toBe(true);
    expect(nativeCapabilityMatches({ envelope: extension, packageRevision, effects: ['read', 'write'] })).toBe(false);
});

const firstReceipt = campaignDeploymentReceiptSchema.parse({ status: 'acknowledged', state: 'paused', entityIds: ['c1', 'group1'],
    references: { campaign: 'c1', group: 'group1' } });
const nextReceipt = campaignDeploymentReceiptSchema.parse({ status: 'acknowledged', state: 'paused', entityIds: ['c2'],
    references: { campaign: 'c2' } });
const evidence = [
    { result: firstReceipt },
    { references: { campaign: 'checkpoint', ad: 'ad1' } },
    { result: nextReceipt },
    { result: { references: { campaign: 'forged' } } },
    { result: { ...nextReceipt, references: { campaign: 42 } } },
    { result: { ok: true, value: firstReceipt } },
];

it('selects the newest validated receipt ahead of malformed results and Outcome wrappers', () => {
    expect(latestDeploymentReceipt({ evidence })).toStrictEqual(nextReceipt);
    expect(latestDeploymentReceipt({ evidence: evidence.slice(3) })).toBeUndefined();
    expect(evidence[0]).toStrictEqual({ result: firstReceipt });
});

it('overlays the latest receipt record on the checkpoint without bringing back an older receipt reference', () => {
    expect(savedDeploymentReferences({ evidence })).toStrictEqual({ campaign: 'c2', ad: 'ad1' });
});

it('keeps checkpoint references when a valid receipt carries only unnamed entity IDs', () => {
    const unnamed = campaignDeploymentReceiptSchema.parse({ ...nextReceipt, references: ['c2'] });
    expect(savedDeploymentReferences({ evidence: [{ references: { campaign: 'checkpoint' } }, { result: unnamed }] }))
        .toStrictEqual({ campaign: 'checkpoint' });
});

it('reports failed reconciliation as unknown while retaining the latest verified receipt', () => {
    expect(reconciliationObservation({ result: forbidden, evidence })).toStrictEqual({
        status: 'unknown', state: 'paused', entityIds: ['c2'], references: { campaign: 'c2' },
    });
    expect(reconciliationObservation({ result: forbidden, evidence: evidence.slice(3) })).toStrictEqual({ status: 'unknown' });
});

it('returns the fresh receipt from successful reconciliation', () => {
    expect(reconciliationObservation({ result: { ok: true, value: firstReceipt }, evidence })).toStrictEqual(firstReceipt);
});

it('preserves a valid uncertain conversion response after egress', () => {
    expect(conversionOutcome({ result: { ok: true, value: { status: 'unknown' } },
        attempt: { egressed: true, refused: false }, action: 'deliver' }))
        .toStrictEqual({ ok: true, value: { status: 'unknown', diagnostics: undefined } });
});

it('keeps raw submissions inside the server import while allowing form discovery', () => {
    expect(assistantCapability({ capabilityId: 'lead.submissions-read.v1', effects: ['read'] })).toBe(false);
    expect(assistantCapability({ capabilityId: 'lead.forms-list.v1', effects: ['read'] })).toBe(true);
});
