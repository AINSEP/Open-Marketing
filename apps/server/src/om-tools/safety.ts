import { generationAllowanceSettingsSchema, idSchema, moneySchema, pageQuerySchema, type CallContext } from '@open-marketing/contracts';
import { resourceId } from '../om-tool-schema.js';
import { z } from 'zod';
import { paidSendingAllowanceSchema } from '@open-marketing/safety';
import { readCard } from '../cli/approval.js';
import { readApprovals, resumeInput, type OwnerServices } from '../inbound/owner.js';
import { routes } from '../cli/http.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmFeatureServices } from './feature-services.js';
import { scopedReadContext, serviceDefinition } from './service-definition.js';

const accountNameWaitMs = 5000;
// Every limit is spelled out, so the approval card always shows what is kept and what goes.
const adSpendCapInput = z.strictObject({ daily: moneySchema.nullable().describe('Daily limit, or null together with weekly and monthly to remove the cap.'),
    weekly: moneySchema.nullable().describe('Weekly limit, or null for no weekly limit.'),
    monthly: moneySchema.nullable().describe('Monthly limit, or null together with daily and weekly to remove the cap.'),
    revision: z.number().int().min(0).describe('Revision from om_ad_spend_cap_get, or 0 when no cap exists.') }).refine(value => (value.daily === null) === (value.monthly === null) && (value.daily !== null || value.weekly === null),
    { message: 'Give daily and monthly amounts, or null for daily, weekly and monthly to remove the cap' });

function adSpendCapSettings({ daily, weekly, monthly, revision }: z.infer<typeof adSpendCapInput>) {
    if (!daily || !monthly) return { remove: true as const, expectedRevision: revision };
    return { daily, ...(weekly ? { weekly } : {}), monthly, expectedRevision: revision };
}

/** The workspace's own ad-spend cap. It is separate from any limit set on the ad platform. */
function adSpendCapDefinitions({ services, exactApproval }: { services: OwnerServices; exactApproval?: true }) {
    return [
        { ...serviceDefinition({ name: 'om_ad_spend_cap_get', capability: `Read the workspace's daily, weekly and monthly ad-spend cap.
Use when: You want the current ad-spend limits, what is reserved against them or the revision before an edit.
Don't use when: You mean the creative generation budget — use om_allowance_get instead.
Arguments: This reads the active workspace's cap.
Returns: An object with cap, which is null when no cap is set. Otherwise it has the limits, amounts used and revision.
Side effects: None; read-only.
Fails when: Reserved ad spend uses a different currency from the cap (unavailable) or the read is interrupted (cancelled)`, policy: 'read', schema: z.strictObject({}),
            invoke: async ({ context, signal }) => {
                const found = await services.safety.getAdSpendCap({ context }, { signal });
                return found.ok ? { ok: true, value: { cap: found.value } } : found;
            } }),
            search: { keywords: ['current ad spend caps', 'workspace advertising limit', 'monthly spending cap'],
                queries: ['What is my current monthly ad spending cap?'] } },
        { ...serviceDefinition({ name: 'om_ad_spend_cap_set', capability: `Change or remove the workspace's daily, weekly and monthly ad-spend cap.
Use when: The owner wants Open Marketing to limit how much ad spend it can start per day, week or month.
Don't use when: You want to change a campaign's budget or the spending limit in the ad platform itself.
Arguments: Always give daily, weekly and monthly: amounts in minor units, weekly null for no weekly limit, or all three null to remove the cap. Pass the revision from om_ad_spend_cap_get (0 when no cap exists).
Returns: The saved cap with its new revision, or cap null once removed.
Side effects: Changes the local cap only. It does not change any campaign or ad account.
Fails when: The revision is stale (conflict), amounts are not positive, mix currencies or daily exceeds weekly or monthly (invalid_input), or the caller is not the scoped owner (forbidden)`, schema: adSpendCapInput, policy: 'write', ownerOnly: true,
            invoke: async ({ context, value, signal }) => {
                const saved = await services.safety.setAdSpendCap({ context, settings: adSpendCapSettings(value) }, { signal });
                return saved.ok && saved.value === null ? { ok: true, value: { cap: null } } : saved;
            } }),
            search: { keywords: ['set ad spend cap', 'change workspace advertising limit', 'weekly ad spend ceiling'],
                queries: ['Set a weekly spending cap across my ads.'] }, exactApproval },
    ];
}

export function safetyReadDefinitions({ services }: { services: OwnerServices }) {
    const empty = z.strictObject({});
    const id = z.strictObject({ id: resourceId.describe('Approval card ID from the approvals list.') });
    return [
        { ...serviceDefinition({ name: 'om_approvals_list', capability: `List pending approval cards in the workspace.
Use when: You want to see which exact actions need attention.
Don't use when: You already have a card ID and need its details — use om_approvals_get instead.
Arguments: Pass the returned cursor to continue through the queue.
Returns: A page of cards in items. Use cardId to open the detailed request.
Side effects: None; read-only.
Fails when: The page arguments or a returned card fail validation (invalid_input)`, schema: pageQuerySchema, policy: 'read', ownerRoute: 'approvals', outputSchema: routes.approvals.schema,
            invoke: ({ context, value: query, signal }) => readApprovals({ context, services, query }, { signal }) }),
            search: { keywords: ['pending approvals', 'approval queue', 'waiting for review'],
                queries: ['Which requests are waiting for my approval?'] } },
        { ...serviceDefinition({ name: 'om_approvals_get', capability: `Read the details of one exact approval card.
Use when: You want to see what a particular approval request covers before deciding.
Don't use when: You need to find pending requests or their IDs — use om_approvals_list instead.
Arguments: Use the cardId from the approvals list as id.
Returns: The scoped card with the proposed action and reviewed details.
Side effects: None; read-only.
Fails when: The card is absent or outside this workspace (forbidden)`, schema: id, policy: 'read', ownerRoute: 'approval', outputSchema: routes.approval.schema,
            invoke: async ({ context, value, signal }) => {
                const found = await services.confirmations.get({ context, cardId: value.id }, { signal });
                if (!found.ok) return found;
                return found.value ? readCard({ input: found.value }) : localFailure({ code: 'forbidden', message: 'Card unavailable in scope' });
            } }),
            search: { keywords: ['approval card details', 'review a request', 'exact proposed action'],
                queries: ['Show me the details of this approval card.'] } },
        { ...serviceDefinition({ name: 'om_allowance_view', capability: `Show how much of the daily creative generation allowance is left.
Use when: You need to see the daily allowance and remaining funds for image generation.
Don't use when: You need the saved setting revision for an edit — use om_allowance_get instead.
Arguments: The active workspace and allowance day determine the balance.
Returns: An object with daily, remaining and timezone. Read remaining for the amount still available.
Side effects: None; read-only.
Fails when: The allowance balance lookup was cancelled (cancelled) or its workspace context is invalid (invalid_input)`, schema: empty, policy: 'read', ownerRoute: 'allowance', outputSchema: routes.allowance.schema,
            invoke: ({ context, signal }) => services.safety.getGenerationAllowanceView({ context }, { signal }) }),
            search: { keywords: ['remaining image funds', 'generation balance today', 'creative allowance left'],
                queries: ['How much of today’s image generation budget is left?'] } },
    ];
}

/** Repository-owned safety operations are available in the existing boot. Halt records local
 * authority first, then the composed halt pauses each bound backend's deployed campaigns and
 * reports the readback (stopped, partial or unknown). With no bound backend or deployed campaign
 * it reports remote pending; it never fabricates an unbound backend stop.
 */
export function safetyDefinitions({ services, context }: { services: OwnerServices; context: CallContext }) {
    const empty = z.strictObject({});
    const account = z.strictObject({ accountId: idSchema.describe('External ad account ID for the scoped safety check or halt.') });
    // A chat request needs an exact one-time owner answer. Direct owner controls retain
    // their existing behavior, and the safety service still checks the caller's identity.
    const exactApproval = context.principal.kind === 'agent' ? true as const : undefined;
    return [
        { ...serviceDefinition({ name: 'om_safety_status', capability: `Read local dispatch safety status for an ad account.
Use when: You need to know whether the account is halted or see the local reservation totals.
Don't use when: You need to stop the account's dispatch now — use om_halt_account instead.
Arguments: Use the ad account ID from its campaign target or saved binding.
Returns: A snapshot with halted and local accounting fields. Read halted to check the dispatch block.
Side effects: None; read-only.
Fails when: The account's stored reservation currencies or total cannot be compared (forbidden)`, schema: account, policy: 'read',
            invoke: ({ context, value, signal }) => services.safety.snapshot({ context, ...value }, { signal }) }),
            search: { keywords: ['ad account halted', 'check ads blocked', 'dispatch safety status'],
                queries: ['Is this ad account still blocked after the emergency stop?'] } },
        { ...serviceDefinition({ name: 'om_allowance_get', capability: `Read the saved daily creative generation allowance.
Use when: You want the configured generation cap, its time zone or the revision before an edit.
Don't use when: You need to see how much of today's allowance remains — use om_allowance_view instead.
Arguments: This reads the active workspace's setting.
Returns: An object with amount, dayTimezone and revision. Use revision to prepare an edit.
Side effects: None; read-only.
Fails when: The generation settings cannot be read in the current context (invalid_input)`, schema: empty, policy: 'read',
            invoke: ({ context, signal }) => services.safety.getGenerationAllowance({ context }, { signal }) }),
            search: { keywords: ['saved image budget', 'configured generation allowance', 'daily image spending limit'],
                queries: ['What daily budget did I set for generating images?'] } },
        { ...serviceDefinition({ name: 'om_allowance_set', capability: `Change the daily allowance for paid creative generation.
Use when: You are the owner and want to adjust how much generation can spend per day.
Don't use when: You mean the text message spending cap — use om_paid_sending_allowance_set instead.
Arguments: Read the current revision with om_allowance_get and use USD cents. In Studio chat, open Settings → Allowance and stage the revision-checked proposal using page.fill.
Returns: The saved allowance with its new revision. Read amount to confirm the cap.
Side effects: Changes the local generation allowance. It does not change the ad account budget or pay for generation.
Fails when: The revision is stale (conflict), the currency or timezone is invalid (invalid_input), or the caller is not the scoped owner (forbidden)`, schema: generationAllowanceSettingsSchema, policy: 'write', ownerOnly: true,
            invoke: ({ context, value: settings, signal }) => services.safety.setGenerationAllowance({ context, settings }, { signal }) }),
            search: { keywords: ['change daily image budget', 'set generation cap', 'raise creative allowance'],
                queries: ['Raise the daily spending limit for generating images.'] }, exactApproval },
        ...adSpendCapDefinitions({ services, exactApproval }),
        { ...serviceDefinition({ name: 'om_halt_account', sideEffects: 'local', capability: `Halt local dispatch for one ad account and attempt to pause deployed campaigns.
Use when: You need an emergency stop for a specific bound ad account.
Don't use when: You want to pause one campaign while leaving the account enabled — use om_campaign_pause instead.
Arguments: Use the exact external ad account ID. An assistant needs the owner's exact approval.
Returns: A halt receipt with haltId and remoteStatus. Verify remoteStatus before relying on the platform stop.
Side effects: Commits the local halt first and attempts supported remote stops. A pending or uncertain remote status does not establish that the platform stopped.
Fails when: The requested halt or remote stop target lacks account authority (forbidden), or the stop target list is invalid (invalid_input)`, schema: account, policy: 'write', ownerOnly: true, ownerRoute: 'halt',
            prepareReview: exactApproval && (async ({ context, value, signal }) => {
                // An emergency stop never waits on the ad platform for a name; the account ID identifies it too.
                const lookup = AbortSignal.timeout(accountNameWaitMs);
                const label = await services.accountLabel?.({ context: scopedReadContext({ context }), accountId: value.accountId },
                    { signal: signal ? AbortSignal.any([signal, lookup]) : lookup });
                const name = label?.ok ? label.value : value.accountId;
                return accountReview({ accountId: value.accountId, title: `Pause all ads on ${name.slice(0, 250)}. Nothing new starts on this account until you resume it.` });
            }),
            invoke: ({ context, value, signal }) => services.safety.halt({ context, adAccountId: value.accountId }, { signal }) }), search: { keywords: ['halt all ads', 'stop all ads', 'pause all ads', 'emergency stop', 'kill switch', 'stop spending'],
            queries: ['Stop every ad on this account now.', 'Halt all ads.'] }, exactApproval },
        resumeDefinition({ services, exactApproval }),
    ];
}

function accountReview({ accountId, title }: { accountId: string; title: string }) {
    return { ok: true as const, value: { reviewTitle: title, reviewFacts: [{ label: 'Account ID', value: accountId }] } };
}

function resumeDefinition({ services, exactApproval }: { services: OwnerServices; exactApproval?: true }) {
    return { ...serviceDefinition({ name: 'om_resume_account', schema: resumeInput, ownerRoute: 'resume',
        outputSchema: routes.resume.schema, policy: 'write', sideEffects: 'local', ownerOnly: true,
        capability: `End the current local halt for an ad account.
Use when: The owner wants to resume account dispatch after a halt.
Don't use when: A paused campaign needs activation; that requires separate approval.
Arguments: Read the ad account's current halt epoch with om_safety_status. An assistant needs the owner's exact approval.
Returns: The account ID and resumed status.
Side effects: Ends only the reviewed local halt. Paused campaigns stay paused.
Fails when: The reviewed halt epoch is no longer current (conflict).`,
        prepareReview: exactApproval && (async ({ context, value, signal }) => {
            const label = await services.accountLabel?.({ context: scopedReadContext({ context }), accountId: value.accountId }, { signal });
            if (label && !label.ok) return label;
            const name = (label?.value ?? value.accountId).slice(0, 250);
            return accountReview({ accountId: value.accountId, title: `Resume ads on ${name}. Paused campaigns stay paused until you turn them on.` });
        }),
        invoke: ({ context, value, signal }) => services.safety.resume({ context, adAccountId: value.accountId, haltEpoch: value.haltEpoch }, { signal }),
    }),
        search: { keywords: ['lift ad account halt', 'resume advertising account', 'remove emergency stop'],
            queries: ['Lift the emergency stop on this ad account.'] }, exactApproval };
}

export function paidSendingDefinitions({ services }: { services: Pick<OmFeatureServices, 'paidSending'> }) {
    if (!services.paidSending) return [];
    return [
        { ...serviceDefinition({ name: "om_paid_sending_allowance_get", capability: `Read the workspace's daily allowance for paid messages.
Use when: You want the saved text messaging limit or the revision for an edit.
Don't use when: You mean the creative generation budget — use om_allowance_get instead.
Arguments: The current workspace determines the paid sending settings.
Returns: A settings object with dailyLimit, timezone and revision. Use revision for a future edit.
Side effects: None; read-only.
Fails when: The message allowance read is interrupted (cancelled) or the accounting caller is unauthorized (forbidden)`, policy: "read", schema: z.strictObject({}),
            invoke: ({ context, signal }) => services.paidSending!.get({ context }, { signal }) }),
            search: { keywords: ['saved SMS limit', 'daily texting budget', 'paid message allowance'],
                queries: ['What is my current daily text messaging limit?'] } },
        { ...serviceDefinition({ name: "om_paid_sending_allowance_set", capability: `Change the daily spending limit for paid messages.
Use when: You want to raise or lower the daily cap used for paid sends such as SMS.
Don't use when: You only need to check the current cap — use om_paid_sending_allowance_get instead.
Arguments: Use the latest revision from om_paid_sending_allowance_get, set the dailyLimit in USD cents and specify the time zone.
Returns: Saved paid-sending settings with the new revision. Read dailyLimit to confirm the change.
Side effects: Updates the message allowance; time zone changes apply at the next boundary. Nothing is sent.
Fails when: The paid-sending setting changed (conflict), or the currency or time zone is invalid (invalid_input)`, policy: "write", delegatedOwnerApproval: true, schema: paidSendingAllowanceSchema,
            invoke: ({ context, value: settings, signal }) => services.paidSending!.set({ context, settings }, { signal }) }),
            search: { keywords: ['set SMS budget', 'change paid message cap', 'lower texting limit'],
                queries: ['Lower the daily spending cap for paid text messages.'] } },
    ];
}
