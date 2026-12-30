import { expect, it, vi } from 'vitest';
import { bindLeadForms } from '../src/composition/lead-forms.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' }, correlationId: 'c', traceId: 't', runId: 'r' };
const account = { context, pluginId: 'fixture-ads', connectionId: 'connection', accountId: 'account' };

it('saves submissions once, keeps their time and consent, and counts the ones it cannot save', async () => {
    const submissions = [
        { submissionId: '1', submittedAt: 5, consent: 'reported_granted', name: 'Ada', email: 'ada@example.test' },
        { submissionId: '2', submittedAt: 6, consent: 'unknown', phone: '+15555550100' },
        { submissionId: '3', submittedAt: 7, consent: 'unknown', name: 'No contact' },
    ];
    const importRow = vi.fn()
        .mockResolvedValueOnce({ ok: true, value: { lead: { leadId: 'lead-1' } } })
        .mockResolvedValueOnce({ ok: true, value: { lead: null } });
    const forms = bindLeadForms({ manual: { importRow }, host: { invokeCapability: vi.fn().mockResolvedValue({ ok: true, value: { submissions, nextCursor: 'more' } }) } });
    expect(await forms.importSubmissions({ ...account, formId: '900' }))
        .toEqual({ ok: true, value: { added: 1, skipped: 1, withoutContact: 1, rejected: [], cancelled: false, nextCursor: 'more' } });
    expect(importRow.mock.calls[0][0]).toMatchObject({ occurredAt: 5, sourceId: JSON.stringify(['lead-form', 'fixture-ads', 'account', '1']),
        row: { name: 'Ada', email: 'ada@example.test', consent: 'reported_granted', source: 'Lead form 900 (fixture-ads)' } });
    expect(importRow.mock.calls[1][0].row).toMatchObject({ name: 'Lead form submission', phone: '+15555550100' });
});

it('saves nothing when the platform read fails', async () => {
    const failure = { ok: false, error: { code: 'forbidden', message: 'No lead access', retryable: false } };
    const importRow = vi.fn();
    const forms = bindLeadForms({ manual: { importRow }, host: { invokeCapability: vi.fn().mockResolvedValue(failure) } });
    expect(await forms.importSubmissions({ ...account, formId: '900' })).toEqual(failure);
    expect(importRow).not.toHaveBeenCalled();
});

it('returns the forms that fit one tool reply and marks the list incomplete', async () => {
    const forms = Array.from({ length: 2000 }, (_, index) => ({ formId: String(index + 1), formName: 'Sign-up '.repeat(8), pageId: 'page', pageName: 'Fixture Shop' }));
    const leads = bindLeadForms({ manual: { importRow: vi.fn() }, host: { invokeCapability: vi.fn().mockResolvedValue({ ok: true, value: { forms, complete: true } }) } });
    const listed = await leads.list(account);
    if (!listed.ok) throw new Error(listed.error.code);
    expect(listed.value).toMatchObject({ complete: false });
    expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThanOrEqual(64512);
});
