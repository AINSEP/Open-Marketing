/** The one list of product usage events: what people do and where they stop. Every property is a
 * small fixed set of values, so typed text, names, addresses, content and account IDs have no place
 * to go. Events not listed here are dropped before anything is saved or sent. */
import { z } from 'zod';
import { addonKindSchema } from '../addons/index.js';
import { approvalChoiceSchema, studioNavigationTargetSchema } from '../api/index.js';

const screens: readonly string[] = studioNavigationTargetSchema.options.flatMap(option => 'options' in option ? option.options : [option.value]);
const outcome = ['done', 'failed'] as const;
const connection = ['key', 'sign_in'] as const;
/** Where an assistant turn was started. `other` is a caller with no Studio screen, such as the command line. */
const surfaces = ['chat_page', 'chat_panel', 'automation', 'other'] as const;
export type AssistantRunSurface = typeof surfaces[number];

/** Event name to declared properties. `appVersion` is the only value `app_version` may take.
 * @example const rules = productEventRules({ appVersion: '1.2.3' }); */
export function productEventRules({ appVersion }: { appVersion: string }, _optional: Record<string, never> = {}) {
    const events = {
        app_started: {},
        screen_opened: { screen: screens },
        app_error: { kind: ['render_crash', 'uncaught_error'], screen: screens },
        assistant_run_started: { surface: surfaces },
        assistant_run_finished: { outcome: ['succeeded', 'failed', 'stopped'], surface: surfaces },
        approval_answered: { choice: approvalChoiceSchema.options },
        campaign_created: { outcome },
        campaign_activated: { outcome },
        post_scheduled: { outcome },
        message_sent: { outcome },
        form_published: { outcome },
        media_generated: { outcome },
        document_created: { kind: ['document', 'spreadsheet', 'slides'], outcome },
        contact_added: { outcome },
        connection_added: { kind: connection },
        connection_failed: { kind: connection },
        addon_installed: { kind: addonKindSchema.options, outcome },
    } satisfies Record<string, Record<string, readonly string[]>>;
    const app_version: readonly string[] = [appVersion];
    const declared = Object.entries<Record<string, readonly string[]>>(events).map(([name, rules]) => [name, { ...rules, app_version }] as const);
    return Object.fromEntries<Record<string, readonly string[]>>(declared) as Record<keyof typeof events, Record<string, readonly string[]>>;
}
export type ProductEventName = keyof ReturnType<typeof productEventRules>;
/** One event a caller reports. The install id and app version are added by the host. */
export type ProductUsageEvent = { name: ProductEventName; properties?: Readonly<Record<string, string>> };

/** Owner route that reads and changes the switch. */
export const usageSharingPath = '/api/workspace/usage-sharing';
/** The owner's one switch for usage events. Off stops every destination, saved or sent. */
export const productUsageSettingsSchema = z.strictObject({ enabled: z.boolean().describe('True records anonymous usage events. False stops them.') });
export type ProductUsageSettings = z.infer<typeof productUsageSettingsSchema>;
