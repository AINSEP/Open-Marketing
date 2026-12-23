import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { createContactService, createMemoryContactRepo } from '@open-marketing/contacts';
import { contactDefinitions } from '../src/om-tools/contacts.js';

const context: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'address-edit', traceId: 'address-edit',
};

it('prepares a localized exact review only for removal', async () => {
    const contacts = createContactService({
        repo: createMemoryContactRepo({}), ids: { next: () => 'fixture' }, clock: { now: () => 1000 },
        digest: { activeKeyVersion: 'v1', keys: { v1: new Uint8Array([1, 2, 3]) } },
        suppression: { async assess() { return { ok: true, value: { allowed: false } }; } },
    });
    const definitions = contactDefinitions({
        contacts, language: { async read() { return { ok: true, value: 'es' }; } },
    });
    const correct = definitions.find(tool => tool.name === 'om_contacts_correct_address');
    const remove = definitions.find(tool => tool.name === 'om_contacts_remove_address');
    expect(correct?.effects).toEqual(['write']);
    expect(correct?.prepareReview).toBeUndefined();
    expect(remove?.effects).toEqual(['destructive']);
    expect(await remove?.prepareReview?.({ context, input: {
        subjectId: 'fixture-contact', kind: 'email', oldValue: 'old@example.test',
    } })).toEqual({ ok: true, value: {
        reviewTitle: '¿Eliminar este dato de contacto?',
        reviewFacts: [{ label: 'Dato de contacto', value: 'old@example.test' }],
    } });
});
