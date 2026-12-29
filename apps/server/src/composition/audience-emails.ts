import type { AudienceEmails, CallContext, CallOptions, Outcome } from '@open-marketing/contracts';
import type { readSqlContactEmails } from '@open-marketing/contacts';
import { localFailure } from './local-auth.js';

type ReadEmails = (required: { context: CallContext; subjectIds: string[] }, options?: CallOptions) => Promise<Outcome<AudienceEmails>>;

/** Check the preference before loading raw addresses and again before returning them. */
export function bindAudienceEmails(required: {
    visible(input: { context: CallContext }): Promise<Outcome<boolean>>;
    read: (input: { context: CallContext; subjectIds: string[] }, options?: CallOptions) => ReturnType<typeof readSqlContactEmails>;
}): ReadEmails {
    return async (input, options) => {
        if (input.context.principal.kind !== 'owner') return localFailure({ code: 'forbidden', message: 'Contact email addresses require owner access' });
        const enabled = await required.visible(input);
        if (!enabled.ok) return enabled;
        if (!enabled.value) return { ok: true, value: { enabled: false } };
        const items = await required.read(input, options);
        if (!items.ok) return items;
        const stillEnabled = await required.visible(input);
        if (!stillEnabled.ok) return stillEnabled;
        return { ok: true, value: stillEnabled.value ? { enabled: true, items: items.value } : { enabled: false } };
    };
}
