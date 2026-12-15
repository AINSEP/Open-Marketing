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
        serviceDefinition({ name: 'om_leads_add', capability: 'Add a manual lead with a name, email or international phone, source, and declared consent',
            policy: 'write', schema: manualLeadAddSchema, invoke: ({ context, value, operationId, signal }) => operationId
                ? leadEntry.add({ context, row: value, sourceId: JSON.stringify(['lead-add', operationId]) }, { signal })
                : Promise.resolve(localFailure({ code: 'invalid_input', message: 'Lead operation ID is required.' })) }),
        serviceDefinition({ name: 'om_leads_import', capability: 'Import leads from an attached CSV or XLSX sheet without granting marketing consent. Pass attachmentName (the file name the owner uploaded in chat) or attachmentId',
            policy: 'write', schema: leadImportSchema, invoke: ({ context, value, signal }) => leadEntry.importFile({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_leads_import_preview', capability: 'Preview up to 100 observed browser rows in one batch. Supply exact name, source and email or international phone per row plus a separate tag. Missing identity fails. Consent is always unknown. No writes',
            policy: 'read', preservePrincipal: true, schema: leadRowsSchema, invoke: ({ context, value, signal }) => leadEntry.previewRows({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_leads_import_commit', capability: 'Import only the eligible browser rows from om_leads_import_preview. Pass the identical rows and tag with the previewToken. Existing leads are not changed; no sending or sharing',
            policy: 'write', sideEffects: 'local-record', schema: leadRowsCommitSchema, async invoke({ context, value, operationId, signal }) {
                if (!operationId) return localFailure<never>({ code: 'invalid_input', message: 'Lead operation ID is required.' });
                const result = await leadEntry.commitRows({ context, ...value, operationId }, { signal });
                return result.ok ? { ok: true, value: { ...result.value, href: leadInboxHref({ tag: value.tag }) } } : result;
            } }),
    ];
}
