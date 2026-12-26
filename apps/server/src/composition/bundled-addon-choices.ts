import type { ReadAddonChoices } from '../storage/bundled-addon-choice-store.js';
import type { CallContext } from '@open-marketing/contracts';
import { digestArguments } from '@open-marketing/safety';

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

/** Recover explicit disables; an unavailable audit must not silently undo one. */
export async function legacyDisabledAddons({ context, pluginIds, readChoices }: { context: CallContext;
    pluginIds: readonly string[]; readChoices?: ReadAddonChoices }): Promise<ReadonlySet<string> | undefined> {
    if (!pluginIds.length) return new Set();
    if (!readChoices) return undefined;
    const choices = choiceDigests({ pluginIds });
    const history = await readChoices({ context, digests: [...choices.keys()] }).catch(() => { /* Unavailable history stays distinct from a history with no disables. */ return undefined; });
    if (!history) return undefined;
    const disabled = new Set<string>();
    for (const digest of history) {
        const choice = choices.get(digest);
        if (!choice) continue;
        if (choice.enabled) disabled.delete(choice.pluginId);
        else disabled.add(choice.pluginId);
    }
    return disabled;
}
