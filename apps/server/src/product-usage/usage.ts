/** Delivers catalog events to every bound destination, under the owner's switch. */
import { fanOutProductAnalytics, freezeProductEventCatalog, projectDeclaredProductEvent, withProductAnalyticsGuards } from '@jini-ai/analytics/product';
import type { ProductAnalyticsPort } from '@jini-ai/core/contracts/observability';
import { productEventRules, type ProductUsageEvent } from '@open-marketing/contracts';

export type TrackUsage = (event: ProductUsageEvent) => void;
export type ProductUsage = { track: TrackUsage; bind(required: { ports: readonly ProductAnalyticsPort[] }): void };

/** Nothing is delivered until `bind` supplies a destination. A failing destination is reported and
 * never reaches the caller. Add a destination (such as a local store) by adding its port to `bind`.
 * @example createProductUsage({ installationId, appVersion: '1.2.3', enabled: () => true }).track({ name: 'app_started' }); */
export function createProductUsage(required: { installationId: string; appVersion: string; enabled: () => boolean },
    optional: { onFailure?: () => void } = {}): ProductUsage {
    const catalog = freezeProductEventCatalog({ catalog: productEventRules({ appVersion: required.appVersion }) });
    const guarded = ({ ports }: { ports: readonly ProductAnalyticsPort[] }) => withProductAnalyticsGuards(
        { inner: fanOutProductAnalytics({ ports }, optional), consent: () => required.enabled() });
    let destinations = guarded({ ports: [] });
    return {
        bind({ ports }) { destinations = guarded({ ports }); },
        track({ name, properties }) {
            // A signed-in person's opaque ID replaces the install ID here once sign-in exists.
            const userId = required.installationId;
            const event = projectDeclaredProductEvent({ catalog, installationId: userId,
                event: { name, userId, properties: { ...properties, app_version: required.appVersion } } });
            if (event) void destinations.capture(event);
        },
    };
}
