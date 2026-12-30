import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import type { FormsService } from '@open-marketing/forms';
import { formSettingsDefinitions, type FormSettings } from '../src/om-tools/form-settings.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'correlation', traceId: 'trace', runId: 'run' };
const forms = {
    async listPublished() { return { ok: true, value: [{ slug: 'spring', publicationId: 'one', fieldCount: 2, title: 'Spring sign-up' }] }; },
    async countSubmissions() { return { ok: true, value: 3 }; },
} as unknown as FormsService;

async function list(required: { publicOrigin?: string }) {
    const settings = { ...required, forms, publications: {}, clock: {}, ids: {} } as unknown as FormSettings;
    const tool = formSettingsDefinitions({ formSettings: settings }).find(item => item.name === 'om_forms_list')!;
    return tool.invoke({ context, input: {} } as Parameters<typeof tool.invoke>[0]);
}

it('lists each form with its title and public address', async () => {
    expect(await list({ publicOrigin: 'https://forms.example.test' })).toEqual({ ok: true, value: [{ slug: 'spring', publicationId: 'one',
        fieldCount: 2, title: 'Spring sign-up', responseCount: 3, url: 'https://forms.example.test/f/spring' }] });
});

it('reports no public address when the workspace has none', async () => {
    expect(await list({})).toEqual({ ok: true, value: [{ slug: 'spring', publicationId: 'one', fieldCount: 2, title: 'Spring sign-up', responseCount: 3 }] });
});
