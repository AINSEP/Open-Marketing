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
        { ...serviceDefinition({ name: 'om_leads_add', capability: 'Add a lead by hand. Supply a name, email or international phone, source and declared consent',
            policy: 'write', schema: manualLeadAddSchema, invoke: ({ context, value, operationId, signal }) => operationId
                ? leadEntry.add({ context, row: value, sourceId: JSON.stringify(['lead-add', operationId]) }, { signal })
                : Promise.resolve(localFailure({ code: 'invalid_input', message: 'Lead operation ID is required.' })) }),
            search: { keywords: ['new enquiry', 'add prospect', 'manual lead'],
                queries: ['Put this new enquiry in the lead inbox.', 'Can you add this person as a lead?'] } },
        { ...serviceDefinition({ name: 'om_leads_import', capability: 'Import a page of leads from a workspace CSV, TSV or XLSX file without granting marketing consent. Pass attachmentName or attachmentId. If the response includes next, call again with its sheet and cursor',
            policy: 'write', schema: leadImportSchema, invoke: ({ context, value, signal }) => leadEntry.importFile({ context, ...value }, { signal }) }),
            search: { keywords: ['add from spreadsheet', 'import prospects', 'bulk upload CSV', 'XLSX'],
                queries: ['Add everyone from my spreadsheet to the lead inbox.', 'Import my Excel list of prospects.'] } },
        { ...serviceDefinition({ name: 'om_leads_import_preview', capability: 'Preview which leads can be imported from the browser. Supply up to 100 rows with exact name, source and email or international phone, plus a separate tag. Missing identity fails. Consent is always unknown. No writes',
            policy: 'read', preservePrincipal: true, schema: leadRowsSchema, invoke: ({ context, value, signal }) => leadEntry.previewRows({ context, ...value }, { signal }) }),
            search: { keywords: ['preview browser rows', 'check prospects', 'before import'],
                queries: ['Which of these leads from the website can I import?', 'Can you check the browser list before saving it?'] } },
        { ...serviceDefinition({ name: 'om_leads_import_commit', capability: 'Save the eligible leads from an approved import preview. Pass identical rows and tag with the previewToken. Existing leads are not changed. No sending or sharing',
            policy: 'write', sideEffects: 'local-record', schema: leadRowsCommitSchema, async invoke({ context, value, operationId, signal }) {
                if (!operationId) return localFailure<never>({ code: 'invalid_input', message: 'Lead operation ID is required.' });
                const result = await leadEntry.commitRows({ context, ...value, operationId }, { signal });
                return result.ok ? { ok: true, value: { ...result.value, href: leadInboxHref({ tag: value.tag }) } } : result;
            } }),
            search: { keywords: ['finish browser import', 'save previewed leads'],
                queries: ['Can you finish the lead import we just previewed?', 'Save the eligible people from that browser list.'] } },
    ];
}
