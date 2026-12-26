/** A browser posts exactly what the hosted page renders: choices and authored values must arrive. */
import { request as nodeRequest } from 'node:http';
import { randomUUID } from 'node:crypto';
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from '@jini-ai/cms/forms';
import { createNodeListener } from '@jini-ai/http-kit/node-listener';
import { describe, expect, it } from 'vitest';
import { createFormsService, createMemoryFormsStorage, type FormPublication } from '@open-marketing/forms';
import { createNodeHttpListener } from '../src/inbound/http.js';
import { handlePublicRequest } from '../src/inbound/public.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' }, correlationId: 'c', traceId: 't' };
const publicOrigin = 'https://public.example';
const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }];

async function submit(required: { fields: FormPublication['fields']; answers: [string, string][] }) {
    const submissions = new InMemoryFormSubmissionRepo();
    const storage = createMemoryFormsStorage({ submissions });
    const definitions = new InMemoryFormDefinitionRepo();
    const forms = createFormsService({ definitions, submissions, ...storage, clock: { now: () => 1_792_000_000_123 }, ids: { next: () => randomUUID() }, crypto: globalThis.crypto,
        acceptance: { accept: async () => ({ ok: true, value: { subjectId: 'subject' } }) }, jobs: { enqueue: async () => ({ ok: true, value: { jobId: randomUUID() } }) } });
    const published = await forms.publish({ context, publication: { scope: context.scope, publicationId: 'pub', formDefinitionId: 'definition', slug: 'lead', version: 1, fields: required.fields, consent: [], publishedAt: 1 } });
    expect(published).toMatchObject({ ok: true });
    const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, publicOrigin, ids: { next: () => 'request' }, observer: { observe() {} }, effects: { createNodeListener, schedule: () => () => {} } });
    await listener.start({ handle: request => handlePublicRequest({ request, context, forms: { forms, publications: storage.publications }, clock: { now: () => 1_792_000_000_123 }, publicOrigin, consent: { ids: () => 'nonce' } } as never) });
    try {
        const data = new URLSearchParams([['om_publication', 'pub'], ['_attempt', 'attempt-1'], ...required.answers, ['_hp', '']]).toString();
        const status = await new Promise<number | undefined>((resolve, reject) => {
            const request = nodeRequest(listener.origin({}) + '/f/lead', { method: 'POST', agent: false, headers: { host: 'public.example', origin: publicOrigin, 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(data) } },
                response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
            request.on('error', reject);
            request.end(data);
        });
        const page = await submissions.listByDefinition({ workspaceId: 'workspace', formDefinitionId: 'definition', limit: 10 });
        return { status, saved: page.items[0]?.data };
    } finally { await listener.stop({}); }
}

describe('hosted form answers as a browser sends them', () => {
    it.each(['checkbox-group', 'multi-select'] as const)('keeps every choice of a %s', async type => {
        const result = await submit({ fields: [{ id: 'interests', label: 'Interests', type, required: true, options }], answers: [['interests', 'a'], ['interests', 'b']] });
        expect(result).toMatchObject({ status: 202, saved: { interests: ['a', 'b'] } });
    });
    it('accepts a switched-on toggle', async () => {
        const result = await submit({ fields: [{ id: 'callback', label: 'Call me', type: 'toggle', required: false }], answers: [['callback', 'on']] });
        expect(result).toMatchObject({ status: 202, saved: { callback: true } });
    });
    it('accepts a checkbox with an authored value', async () => {
        const result = await submit({ fields: [{ id: 'terms', label: 'Terms', type: 'checkbox', required: true, checkboxValue: 'yes' }], answers: [['terms', 'yes']] });
        expect(result).toMatchObject({ status: 202, saved: { terms: 'yes' } });
    });
    it('keeps a choice list longer than the field limit', async () => {
        const many = Array.from({ length: 30 }, (_, index) => ({ value: 'v' + index, label: 'V' + index }));
        const result = await submit({ fields: [{ id: 'interests', label: 'Interests', type: 'checkbox-group', required: true, options: many }], answers: many.map(option => ['interests', option.value]) });
        expect(result.status).toBe(202);
    });
    it('still refuses a repeated single-answer field', async () => {
        const result = await submit({ fields: [{ id: 'email', label: 'Email', type: 'email', required: true }], answers: [['email', 'a@example.test'], ['email', 'b@example.test']] });
        expect(result).toMatchObject({ status: 400, saved: undefined });
    });
});
