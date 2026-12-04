import type { AuditService } from '@open-marketing/audit';
import type { CallContext } from '@open-marketing/contracts';
import { digestArguments } from '@open-marketing/safety';
import { readBoundedPages } from '../addon-tools.js';

export const addonOperatorPrefix = 'operator:';

function choiceDigests(required: { pluginIds: readonly string[] }) {
    const choices = new Map<string, { pluginId: string; enabled: boolean }>();
    for (const pluginId of required.pluginIds) {
        for (const enabled of [true, false]) {
            const operation = enabled ? 'enable.requested' : 'disable.requested';
            const digest = digestArguments({ arguments: { operation, pluginId } });
            if (digest.ok) choices.set(digest.value, { pluginId, enabled });
        }
    }
    return choices;
}

/** Old restores wrote the same actor as owner toggles. Consult the existing scoped intent audit
 * for ambiguous disabled rows. An incomplete history cannot establish the latest choice.
 */
export async function legacyDisabledAddons(required: { context: CallContext; pluginIds: readonly string[];
    audit?: Pick<AuditService, 'list'> }): Promise<ReadonlySet<string>> {
    if (!required.audit || !required.pluginIds.length) return new Set();
    const audit = required.audit;
    const history = await readBoundedPages({ readPage: ({ query }) => audit.list({ context: required.context, query }) });
    if (!history.ok) return new Set();
    const choices = choiceDigests(required);
    const disabled = new Set<string>();
    for (const entry of history.value) {
        const choice = entry.kind === 'intent' && choices.get(entry.argumentsDigest);
        if (!choice) continue;
        if (choice.enabled) disabled.delete(choice.pluginId);
        else disabled.add(choice.pluginId);
    }
    return disabled;
}
