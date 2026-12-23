import { manualLeadAddSchema } from '@open-marketing/contracts';
import { leadImportSchema, type bindLeadImport } from '../composition/lead-import.js';
import { leadRowsSchema, leadRowsCommitSchema } from '../composition/browser-lead-import.js';
import { leadInboxHref } from './lead-links.js';
import { localFailure } from '../composition/local-auth.js';
import type { bindManualLeads } from '../composition/manual-leads.js';
import { serviceDefinition } from './service-definition.js';

export type LeadEntry = ReturnType<typeof bindManualLeads> & ReturnType<typeof bindLeadImport>;

export function leadEntryDefinitions({ leadEntry }: { leadEntry?: LeadEntry }) {
    if (!leadEntry) return [];
    return [
        { ...serviceDefinition({ name: 'om_leads_add', capability: `Add one person to the lead inbox by hand.
Use when: You have the person's name and email or phone number to record as a new enquiry, phone call or booking.
Don't use when: You have an attached spreadsheet of leads — use om_leads_import instead.
Arguments: Enter the original source and declared consent. Use unknown unless the contact's consent is known. For a phone call or booking
set kind, and set enquiredAt with its time zone unless it happened just now. Such a lead is linked to a campaign only when the same
email or phone belongs to someone who clicked an ad through to a tracked page in the 30 days before that time. A caller who never
visited a tracked page can't be linked to a campaign, so don't promise it.
Returns: The new lead with leadId and revision. Use leadId to read it, change its stage or add tags. The lead has no tags until you call om_leads_tag_add once for each tag.
Side effects: Stores a lead and its identity locally. Declared consent conveys no authority to send or share.
Fails when: The contact already has a lead (conflict), processing is blocked (forbidden), the enquiry time is in the future (invalid_input), or identity is invalid (invalid_input)`,
            policy: 'write', schema: manualLeadAddSchema, invoke: ({ context, value, operationId, signal }) => operationId
                ? leadEntry.add({ context, row: value, sourceId: JSON.stringify(['lead-add', operationId]) }, { signal })
                : Promise.resolve(localFailure({ code: 'invalid_input', message: 'Lead operation ID is required.' })) }),
            search: { keywords: ['new enquiry', 'add prospect', 'manual lead', 'phone call', 'booking'],
                queries: ['Put this new enquiry in the lead inbox.', 'Can you add this person as a lead?'] } },
        { ...serviceDefinition({ name: 'om_leads_import', capability: `Import leads from a workspace CSV, TSV or XLSX spreadsheet.
Use when: You have lead rows or a workspace file with name, source and email or phone columns.
Don't use when: You are reviewing rows collected from a website — use om_leads_import_preview instead.
Arguments: Supply rows, a local path, attachmentName from the uploaded file, or its attachmentId. Excel sheet numbering starts at 0.
Pass the next sheet and cursor when supplied.
Returns: A result with added, rejected and cancelled. Check rejected for row numbers and reasons.
Side effects: Adds valid file rows locally. Importing a spreadsheet grants no marketing consent.
Fails when: The attachment is inaccessible (forbidden), the columns are invalid (invalid_input), or the input exceeds limits (limit_exceeded)`,
            policy: 'write', schema: leadImportSchema, async invoke({ context, value: { rows, path, ...attachment }, operationId, signal }) {
                if (!rows && !path) return leadEntry.importFile({ context, ...attachment }, { signal });
                if (!operationId) return localFailure({ code: 'invalid_input', message: 'Lead operation ID is required.' });
                return rows ? leadEntry.importRows({ context, rows, operationId }, { signal })
                    : leadEntry.importPath({ context, ...attachment, path: path!, operationId }, { signal });
            } }),
            search: { keywords: ['add from spreadsheet', 'import prospects', 'bulk upload CSV', 'XLSX'],
                queries: ['Add everyone from my spreadsheet to the lead inbox.', 'Import my Excel list of prospects.'] } },
        { ...serviceDefinition({ name: 'om_leads_import_preview', capability: `Preview which browser-sourced leads can be saved to the inbox.
Use when: You have names and contact details from a website and want new and existing counts before saving.
Don't use when: You have completed the preview and want to save those rows — use om_leads_import_commit instead.
Arguments: Use the exact observed contact details with one tag for the batch. The preview token expires after 15 minutes.
Returns: Counts for rows, new and existing plus previewToken. Use the token with the same rows and tag to import.
Side effects: None; read-only.
Fails when: A row lacks required identity or has malformed contact details (invalid_input)`,
            policy: 'read', preservePrincipal: true, schema: leadRowsSchema, invoke: ({ context, value, signal }) => leadEntry.previewRows({ context, ...value }, { signal }) }),
            search: { keywords: ['preview browser rows', 'check prospects', 'before import'],
                queries: ['Which of these leads from the website can I import?', 'Can you check the browser list before saving it?'] } },
        { ...serviceDefinition({ name: 'om_leads_import_commit', capability: `Save the eligible leads from an approved browser import preview.
Use when: You reviewed the preview and want to save the eligible rows with the selected tag.
Don't use when: You need to review eligibility or changed the rows — use om_leads_import_preview instead.
Arguments: Supply the unmodified rows and tag alongside the previewToken returned by preview.
Returns: Counts for added and skipped, rejected rows and an inbox href. Check cancelled to detect an interrupted batch.
Side effects: Adds newly eligible leads locally. Existing leads stay as they were and nothing is sent or shared.
Fails when: The preview expired or the rows changed (forbidden), or the operation ID is missing (invalid_input)`,
            policy: 'write', sideEffects: 'local-record', schema: leadRowsCommitSchema, async invoke({ context, value, operationId, signal }) {
                if (!operationId) return localFailure<never>({ code: 'invalid_input', message: 'Lead operation ID is required.' });
                const result = await leadEntry.commitRows({ context, ...value, operationId }, { signal });
                return result.ok ? { ok: true, value: { ...result.value, href: leadInboxHref({ tag: value.tag }) } } : result;
            } }),
            search: { keywords: ['finish browser import', 'save previewed leads', 'commit lead import'],
                queries: ['Can you finish the lead import we just previewed?', 'Save the eligible people from that browser list.'] } },
    ];
}
