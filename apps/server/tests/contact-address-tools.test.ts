import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { createContactService, createMemoryContactRepo } from '@open-marketing/contacts';
import { contactDefinitions } from '../src/om-tools/contacts.js';

const context: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'address-edit', traceId: 'address-edit',
};

it('prepares exact review for removal and email replacement', async () => {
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
    expect(correct?.argumentPolicy?.({ input: { subjectId: 'fixture-contact', kind: 'phone', oldValue: '612345678', newValue: '612345679' } })).toBe('write');
    expect(await correct?.prepareReview?.({ context, input: {
        subjectId: 'fixture-contact', kind: 'email', oldValue: 'old@example.test', newValue: 'new@example.test',
    } })).toMatchObject({ ok: true, value: { reviewFacts: [
        { value: 'fixture-contact' }, { value: 'old@example.test' }, { value: 'new@example.test' },
    ] } });
    expect(remove?.effects).toEqual(['destructive']);
    expect(await remove?.prepareReview?.({ context, input: {
        subjectId: 'fixture-contact', kind: 'email', oldValue: 'old@example.test',
    } })).toEqual({ ok: true, value: {
        reviewTitle: '¿Eliminar este dato de contacto?',
        reviewFacts: [{ label: 'Dato de contacto', value: 'old@example.test' }],
    } });
});

it('removes the number shown on the card after the workspace language changes', async () => {
    const contacts = createContactService({
        repo: createMemoryContactRepo({}), ids: { next: () => crypto.randomUUID() }, clock: { now: () => 1000 },
        digest: { activeKeyVersion: 'v1', keys: { v1: new Uint8Array([1, 2, 3]) } },
        suppression: { async assess() { return { ok: true, value: { allowed: false } }; } },
    });
    let language: 'es' | 'en' = 'es';
    const remove = contactDefinitions({ contacts, language: { async read() { return { ok: true, value: language }; } } })
        .find(tool => tool.name === 'om_contacts_remove_address')!;
    const subject = await contacts.upsert({ context, identifiers: [{ kind: 'phone', raw: '+34612345678' }] });
    if (!subject.ok) throw new Error(subject.error.message);
    const input = { subjectId: subject.value.subjectId, kind: 'phone', oldValue: '612345678' };
    const card = await remove.prepareReview!({ context, input });
    if (!card.ok) throw new Error(card.error.message);

    language = 'en';
    const reviewed = { arguments: { ...card.value, ...input } } as unknown as Parameters<typeof remove.invoke>[0]['reviewed'];
    expect(await remove.invoke({ context, input, reviewed })).toMatchObject({ ok: true });
});
