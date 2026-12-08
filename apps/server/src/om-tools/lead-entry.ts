import { manualLeadAddSchema } from '@open-marketing/contracts';
import { leadImportSchema, type bindLeadImport } from '../composition/lead-import.js';
import { localFailure } from '../composition/local-auth.js';
import type { bindManualLeads } from '../composition/manual-leads.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

export type LeadEntry = ReturnType<typeof bindManualLeads> & ReturnType<typeof bindLeadImport>;

export function leadEntryDefinitions({ leadEntry }: Pick<OmFeatureServices, 'leadEntry'>) {
    if (!leadEntry) return [];
    return [
        serviceDefinition({ name: 'om_leads_add', capability: 'Add a manual lead with a name, email or international phone, source, and declared consent',
            policy: 'write', schema: manualLeadAddSchema, invoke: ({ context, value, operationId, signal }) => operationId
                ? leadEntry.add({ context, row: value, sourceId: JSON.stringify(['lead-add', operationId]) }, { signal })
                : Promise.resolve(localFailure({ code: 'invalid_input', message: 'Lead operation ID is required.' })) }),
        serviceDefinition({ name: 'om_leads_import', capability: 'Import leads from an attached CSV or XLSX sheet without granting marketing consent',
            policy: 'write', schema: leadImportSchema, invoke: ({ context, value, signal }) => leadEntry.importFile({ context, ...value }, { signal }) }),
    ];
}
