import { idSchema, leadSubmissionsInputSchema, type leadSubmissionsOutputSchema, type CallContext, type CallOptions, type CapabilityOutput, type Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import { fitsToolOutput } from '../om-tool-schema.js';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';
import type { bindManualLeads } from './manual-leads.js';

export const leadFormsAccountSchema = z.strictObject({ pluginId: idSchema.describe('Ad platform plugin with lead forms.'),
    connectionId: idSchema.describe('Saved connection ID.'), accountId: idSchema.describe('Linked ad account ID.') });
export const leadFormsImportSchema = leadFormsAccountSchema.extend(leadSubmissionsInputSchema.shape);
type Account = z.infer<typeof leadFormsAccountSchema> & { context: CallContext };
type Required = { host?: Pick<ReturnType<typeof bindAgentPluginBackends>, 'invokeCapability'>; manual: Pick<ReturnType<typeof bindManualLeads>, 'importRow'> };

type Submission = z.infer<typeof leadSubmissionsOutputSchema>['submissions'][number];
// Submission IDs are only known to be unique within one ad account, so the account is part of the import key.
type Source = { manual: Required['manual']; context: CallContext; pluginId: string; accountId: string; formId: string };

function leadRow({ submission, pluginId, formId }: Pick<Source, 'pluginId' | 'formId'> & { submission: Submission }) {
    const { name, email, phone, consent } = submission;
    return { name: name?.slice(0, 160) || 'Lead form submission', source: `Lead form ${formId} (${pluginId})`.slice(0, 160), consent,
        ...(email ? { email } : {}), ...(phone ? { phone } : {}) };
}

async function saveSubmission({ manual, context, pluginId, accountId, formId, submission }: Source & { submission: Submission }, options?: CallOptions) {
    const { submissionId, submittedAt, email, phone } = submission;
    if (!email && !phone) return { count: 'withoutContact' as const };
    const saved = await manual.importRow({ context, row: leadRow({ submission, pluginId, formId }), occurredAt: submittedAt,
        sourceId: JSON.stringify(['lead-form', pluginId, accountId, submissionId]) }, options);
    if (!saved.ok) return { rejected: { submissionId, reason: saved.error.code } };
    return { count: saved.value.lead ? 'added' as const : 'skipped' as const };
}

async function saveSubmissions(required: Source & { submissions: readonly Submission[] }, options?: CallOptions) {
    const { submissions, ...source } = required;
    const counts = { added: 0, skipped: 0, withoutContact: 0 };
    const rejected: { submissionId: string; reason: string }[] = [];
    for (const submission of submissions) {
        if (options?.signal?.aborted) break;
        const result = await saveSubmission({ ...source, submission }, options);
        if (result.rejected) rejected.push(result.rejected);
        else counts[result.count]++;
    }
    return { ...counts, rejected };
}

type FormList = Outcome<CapabilityOutput<'lead.forms-list.v1'>>;

/** An account with more forms than one tool reply holds returns those that fit, marked incomplete. */
function fitForms(listed: FormList): FormList {
    if (!listed.ok || fitsToolOutput({ value: listed })) return listed;
    let forms = listed.value.forms;
    while (forms.length > 0 && !fitsToolOutput({ value: { ok: true, value: { forms, complete: false } } })) forms = forms.slice(0, Math.floor(forms.length * 0.9));
    return { ok: true, value: { forms, complete: false } };
}

/** Read lead forms through the plugin and save submissions with the existing import path, so a contact
 * who is already a lead is skipped and importing the same page again adds nothing. */
export function bindLeadForms(required: Required) {
    const unavailable = async () => localFailure<never>({ code: 'unavailable', message: 'Plugin host unavailable' });
    function list({ context, pluginId, connectionId, accountId }: Account, options?: CallOptions) {
        const listed = required.host?.invokeCapability({ context, pluginId, capabilityId: 'lead.forms-list.v1', connection: { connectionId, accountId }, input: {} }, options);
        return listed?.then(fitForms) ?? unavailable();
    }
    async function importSubmissions(input: Account & z.infer<typeof leadSubmissionsInputSchema>, options?: CallOptions) {
        const { context, pluginId, connectionId, accountId, formId, after } = input;
        if (!required.host) return unavailable();
        const page = await required.host.invokeCapability({ context, pluginId, capabilityId: 'lead.submissions-read.v1',
            connection: { connectionId, accountId }, input: { formId, ...(after ? { after } : {}) } }, options);
        if (!page.ok) return page;
        const { submissions, nextCursor } = page.value;
        const saved = await saveSubmissions({ manual: required.manual, context, pluginId, accountId, formId, submissions }, options);
        const value = { ...saved, cancelled: options?.signal?.aborted === true, ...(nextCursor ? { nextCursor } : {}) };
        return { ok: true, value } satisfies Outcome<typeof value>;
    }
    return { list, importSubmissions };
}
