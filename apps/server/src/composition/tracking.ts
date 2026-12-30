/** Tracking setup composes existing plugin tags, collector evidence and published forms. */
import { z } from 'zod';
import { campaignKeySchema, parseBoundary, trackingDestinationUrlSchema as destinationUrl, trackingTagOutputSchema } from '@open-marketing/contracts';
import type { CallContext, CallOptions, CampaignKey, Outcome, TrackingTagOutput } from '@open-marketing/contracts';
import { destinationReadinessSchema, webEventInstallSource, type WebEventService } from '@open-marketing/web-events';
import { publishedFormLimit, type FormsService } from '@open-marketing/forms';
import type { AccountBindingLookupPort } from '@open-marketing/workspaces';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';
import { omConsentBanner } from '../inbound/public.js';

/** Owner input names campaigns only; connections are resolved from current scoped bindings.
 * consentBanner (default true) renders Jini's built-in banner; false = headless for a site's own CMP. */
export const trackingSnippetInputSchema = z.strictObject({ destinationUrl: destinationUrl.max(2048).describe('Landing page URL where the consented tracking will run.'), campaignKeys: z.array(campaignKeySchema).max(2).optional().describe('Up to two campaigns for which to include URL templates.'), consentBanner: z.boolean().optional().describe('Use the built-in consent banner unless set to false for a site-managed banner.') });
export const trackingSnippetOutputSchema = z.strictObject({ source: z.string(), campaignUrlTemplates: z.array(z.strictObject({ campaignKey: campaignKeySchema, template: trackingTagOutputSchema.shape.campaignUrlTemplate })).max(2),
    consentBanner: z.strictObject({ head: z.string(), body: z.string() }) });
/** Existing heartbeat evidence, with an optional published form selection; never updates campaigns. */
const formSlug = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
// Preserve parameter ordering, repeated keys and percent encoding. No fragment or URL is accepted.
const testQuery = z.string().min(1).max(1024).regex(/^(?:[A-Za-z0-9_.~!$&()*+,;=:@/?-]|%[A-Fa-f0-9]{2})+$/);
export const trackingReadinessInputSchema = z.strictObject({ destinationUrl: destinationUrl.max(2048).describe('Landing page URL where the consented tracking will run.'), fallbackSlug: formSlug.optional().describe('Slug of an already published fallback form.'), testQuery: testQuery.optional().describe('Exact encoded query string for the read-only form test link.') });
const publishedFormSchema = z.strictObject({ slug: formSlug, publicationId: z.string().max(256), url: destinationUrl });
export const trackingReadinessOutputSchema = destinationReadinessSchema.extend({ fallbackUrl: destinationUrl.nullable(),
    publishedForms: publishedFormSchema.array().max(publishedFormLimit), testUrl: destinationUrl.nullable() });
const publicOriginSchema = destinationUrl.refine(value => {
    const url = new URL(value);
    return url.pathname === '/' && !url.search && !url.hash;
}).transform(value => new URL(value).origin);
type Dependencies = { host: Pick<ReturnType<typeof bindAgentPluginBackends>, 'invokeCapability'> | undefined;
    accounts: AccountBindingLookupPort; webEvents: Pick<WebEventService, 'destinationReadiness'>;
    forms: Pick<FormsService, 'listPublished'>; publicOrigin?: string };

/** One call per selected key, sequentially, with server-resolved connections and no retained authority.
 * Missing host/binding and invalid plugin output are explicit failures; generated source stays inert.
 * @example bindTracking({ host, accounts, webEvents, forms, publicOrigin }).snippet({ context, destinationUrl, campaignKeys })
 * @complexity O(tags + source bytes), <=2 capability calls; readiness performs one bounded publication read.
 */
export function bindTracking(required: Dependencies) {
    return {
        async snippet(input: { context: CallContext } & z.infer<typeof trackingSnippetInputSchema>, options?: CallOptions): Promise<Outcome<z.infer<typeof trackingSnippetOutputSchema>>> {
            const { context, ...request } = input;
            const parsed = parseBoundary({ schema: trackingSnippetInputSchema, input: request });
            if (!parsed.ok) return parsed;
            if (!required.host && parsed.value.campaignKeys?.length) return localFailure({ code: 'unavailable', message: 'Tracking host unavailable' });
            const tags: TrackingTagOutput[] = [];
            const campaignUrlTemplates: z.infer<typeof trackingSnippetOutputSchema>['campaignUrlTemplates'] = [];
            for (const campaignKey of parsed.value.campaignKeys ?? []) {
                const tag = await campaignTag({ ...required, context, campaignKey, destinationUrl: parsed.value.destinationUrl }, options);
                if (!tag.ok) return tag;
                tags.push(tag.value);
                campaignUrlTemplates.push({ campaignKey, template: tag.value.campaignUrlTemplate });
            }
            const source = webEventInstallSource({ collectionPath: '/c', tags });
            const consentBanner = omConsentBanner({ mode: parsed.value.consentBanner === false ? 'headless' : 'jini' });
            return source.ok ? { ok: true, value: { source: source.value, campaignUrlTemplates, consentBanner } } : source;
        },
        async readiness(input: { context: CallContext } & z.infer<typeof trackingReadinessInputSchema>, options?: CallOptions): Promise<Outcome<z.infer<typeof trackingReadinessOutputSchema>>> {
            const { context, ...request } = input;
            const parsed = parseBoundary({ schema: trackingReadinessInputSchema, input: request });
            if (!parsed.ok) return parsed;
            const readiness = await required.webEvents.destinationReadiness({ context, destinationUrl: parsed.value.destinationUrl }, options);
            if (!readiness.ok) return readiness;
            const fallback = await publishedFallback({ ...parsed.value, context, forms: required.forms, publicOrigin: required.publicOrigin }, options);
            return fallback.ok ? { ok: true, value: { ...readiness.value, ...fallback.value } } : fallback;
        },
    };
}

async function publishedFallback(input: Pick<Dependencies, 'forms' | 'publicOrigin'> & { context: CallContext; fallbackSlug?: string; testQuery?: string }, options?: CallOptions) {
    const origin = publicOriginSchema.safeParse(input.publicOrigin);
    if (!origin.success) return { ok: true as const, value: { publishedForms: [], fallbackUrl: null, testUrl: null } };
    const published = await input.forms.listPublished({ context: input.context, preferredSlug: input.fallbackSlug }, options);
    if (!published.ok) return published;
    const publishedForms = published.value.filter(form => formSlug.safeParse(form.slug).success)
        .map(({ slug, publicationId }) => ({ slug, publicationId, url: origin.data + '/f/' + slug }));
    const selected = input.fallbackSlug ? publishedForms.find(form => form.slug === input.fallbackSlug)
        : publishedForms.length === 1 ? publishedForms[0] : undefined;
    const fallbackUrl = selected?.url ?? null;
    const testUrl = fallbackUrl && input.testQuery ? fallbackUrl + '?' + input.testQuery : null;
    return { ok: true as const, value: { publishedForms, fallbackUrl, testUrl } };
}

/** Scoped binding supplies the sole connection reference; the existing host owns plugin admission. */
async function campaignTag(required: Dependencies & { context: CallContext; campaignKey: CampaignKey; destinationUrl: string }, options?: CallOptions): Promise<Outcome<TrackingTagOutput>> {
    const found = await required.accounts.find({ context: required.context, pluginId: required.campaignKey.pluginId, externalAccountId: required.campaignKey.accountId }, options);
    if (!found.ok) return found;
    const binding = found.value;
    if (!binding || binding.externalAccountId !== required.campaignKey.accountId || binding.scope.ownerId !== required.context.scope.ownerId
        || binding.scope.workspaceId !== required.context.scope.workspaceId) return localFailure({ code: 'forbidden', message: 'Tracking account unavailable in scope' });
    const result = await required.host!.invokeCapability({ context: required.context, pluginId: required.campaignKey.pluginId, capabilityId: 'tracking.tag.v1',
        connection: { connectionId: binding.connectionId, accountId: binding.externalAccountId }, input: { campaignKey: required.campaignKey, destinationUrl: required.destinationUrl } }, options);
    return result.ok ? parseBoundary({ schema: trackingTagOutputSchema, input: result.value }) : result;
}
