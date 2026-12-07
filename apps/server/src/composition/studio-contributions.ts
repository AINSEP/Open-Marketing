import { createContributionRegistry } from '@jini-ai/core/contribution-registry';
import type { StudioContribution } from '@open-marketing/contracts';
import { pluginsAdminContributions } from '@open-marketing/plugins';
import { safetySettingsContribution } from '@open-marketing/safety';

/** Collect the built-in features per server instance, with no silent replacement of IDs. */
export function composeStudioContributions(): readonly StudioContribution[] {
    const registry = createContributionRegistry({ keyOf: ({ contribution }: { contribution: StudioContribution }) => contribution.id });
    const ids = new Set<StudioContribution['id']>();
    for (const contribution of [safetySettingsContribution, ...pluginsAdminContributions]) {
        if (ids.has(contribution.id)) throw new Error('Duplicate Studio contribution: ' + contribution.id);
        ids.add(contribution.id);
        registry.register({ contribution });
    }
    return registry.list({});
}
