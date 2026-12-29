import { bindLeadForms, leadFormsAccountSchema, leadFormsImportSchema } from '../composition/lead-forms.js';
import { serviceDefinition } from './service-definition.js';

export function leadFormDefinitions({ leadForms }: { leadForms?: ReturnType<typeof bindLeadForms> }) {
    if (!leadForms) return [];
    return [
        { ...serviceDefinition({ name: 'om_lead_forms_list', capability: `List the lead forms on a connected ad platform.
Use when: You need the form ID before bringing a platform's lead form submissions into the lead inbox.
Don't use when: You want the forms published by this app — use om_forms_list instead.
Arguments: The plugin, saved connection and linked ad account.
Returns: Forms with formId, formName and the page or account name. complete is false when some pages could not be read or more exist.
Side effects: None; reads the platform.
Fails when: The account is not linked or the plugin has no lead forms (forbidden), or the connection lacks lead access on the platform`,
            policy: 'read', preservePrincipal: true, schema: leadFormsAccountSchema,
            invoke: ({ context, value, signal }) => leadForms.list({ context, ...value }, { signal }) }),
            search: { keywords: ['lead ads', 'instant forms', 'platform lead forms'],
                queries: ['Which lead forms do I have on my ad account?', 'List the forms from my lead ads.'] } },
        { ...serviceDefinition({ name: 'om_lead_forms_import', capability: `Bring one page of lead form submissions into the lead inbox.
Use when: People answered a lead form on a connected ad platform and you want them as leads.
Don't use when: You have a spreadsheet export — use om_leads_import instead.
Arguments: The plugin, connection, account and formId from om_lead_forms_list. Pass nextCursor as after to continue.
Returns: added, skipped (already a lead), withoutContact, rejected and nextCursor when more remain. Consent reflects what the platform reports and is unknown when it supplies no declaration.
Side effects: Adds leads locally. Nothing is sent, shared or changed on the platform.
Fails when: The account is not linked or the plugin has no lead forms (forbidden), or the connection lacks lead access on the platform`,
            policy: 'write', sideEffects: 'local-record', schema: leadFormsImportSchema,
            invoke: ({ context, value, signal }) => leadForms.importSubmissions({ context, ...value }, { signal }) }),
            search: { keywords: ['import lead ads', 'sync form submissions', 'instant form leads'],
                queries: ['Bring my lead ad sign-ups into the lead inbox.', 'Import the people who filled in my lead form.'] } },
    ];
}
