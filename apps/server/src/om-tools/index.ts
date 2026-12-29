import { diagnosticRetentionDefinitions } from './diagnostic-retention.js';
import { databaseBackupDefinitions } from './database-backup.js';
import { swipeLibraryDefinitions } from './swipe-library.js';
import { workspaceMemoryDefinitions } from './workspace-memory.js';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import type { z } from 'zod';
import { buildUiToolDefinitions } from '../ui-tools.js';
import { browserToolDefinitions } from '../browser-tools.js';
import type { AddonToolDependencies } from '../addon-tools.js';
import type { ProviderReaders } from '../alerts/provider-settings.js';
import type { OwnerServices } from '../inbound/owner.js';
import type { routes } from '../cli/http.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { WorkspaceClock } from '../composition/local-calendar.js';
import type { OmFeatureServices } from './feature-services.js';
import { localAccessDefinitions } from './local-access.js';
import type { LocalAccessSettings } from '../composition/local-access-settings.js';
import { ownerReadDefinitions, chartProviderDefinitions, currentWorkspaceDefinitions, workspaceSettingsDefinitions, accountBindingDefinitions, workspaceListDefinitions } from './workspace.js';
import { campaignPauseDefinitions, campaignReadDefinitions, campaignDefinitions } from './campaigns.js';
import { safetyReadDefinitions, safetyDefinitions, paidSendingDefinitions } from './safety.js';
import { assistantReadDefinitions, ownerSettingsDefinition, assistantDefinitions, runDefinitions } from './assistant.js';
import { mailProviderDefinitions, conversionSettingsDefinitions, appendAddonDefinitions } from './addons.js';
import { mediaDefinitions } from './media.js';
import { mediaBatchDefinitions } from './media-batch.js';
import { mediaShareDefinitions } from './media-share.js';
import { experimentDefinitions, measureDefinitions, leadConversionDefinitions, measurementGrantDefinitions, webEventDefinitions, trackingDefinitions } from './measure.js';
import { brandDefinitions } from './brand.js';
import { organicPostDefinitions } from './organic-posts.js';
import { postDraftDefinitions } from './post-drafts.js';
import { leadEntryDefinitions } from './lead-entry.js';
import { leadFormDefinitions } from './lead-forms.js';
import { formSettingsDefinitions } from './form-settings.js';
import { leadDefinitions, contactDefinitions, formDefinitions, privacyDefinitions } from './contacts.js';
import { creativeDefinitions } from './creative.js';
import { auditDefinitions, alertDefinitions, budgetAlertDefinitions, jobDefinitions } from './activity.js';
import { readRunAttachmentToolName, runAttachmentDefinition, type ReadRunAttachmentFile } from './run-attachments.js';
import { savedResultsDefinition, reportingDefinitions, savedResultsToolName } from './reporting.js';
import { dataDescribeDefinitions } from './data-describe.js';
import { savedReportDefinitions } from './reports.js';
import { audienceDefinitions, contactListDefinitions } from './audience.js';
import { webDefinitions } from './web.js';
import { collectionsDefinitions } from './collections.js';
import { needsYouDefinition } from './needs-you.js';
import { resultsDefinitions } from './results.js';
import { agentActionApprovalDefinition } from './agent-action-approval.js';
import { agentActionApprovalName } from '@open-marketing/contracts';
import { connectorGrantDefinitions } from './connector-grants.js';

/** Names answered without building the catalog. The CLI approval card is only ever asked for by name. */
function resolvedByName({ name, services }: { name?: string; services: OmFeatureServices }): OmToolDefinition[] | undefined {
    if (name === agentActionApprovalName) return [agentActionApprovalDefinition()];
    if (name !== savedResultsToolName) return undefined;
    return services.reporting ? [savedResultsDefinition({ reporting: services.reporting })] : [];
}

/** Current enabled instruction sources are reloaded on discovery and again at dispatch.
 * Source callbacks only disclose instructions; executable tools keep their verified effects.
 * A failed package description marks only that source unavailable; catalog-list failures propagate.
 * @complexity Fixed read bindings plus D2's bounded source loading; no second plugin registry.
 */
export async function buildOmToolDefinitions(required: { context: CallContext; name?: string; workspaceClock?: WorkspaceClock; services: OwnerServices & OmFeatureServices & { localAccess?: LocalAccessSettings }; addons?: AddonToolDependencies; providerSettings?: ProviderReaders; siteGuide?: OmToolDefinition; readRunAttachmentFile?: ReadRunAttachmentFile; chartProviders?: (required: { context: CallContext }) => Promise<Outcome<z.infer<typeof routes.chartProviders.schema>>> }): Promise<Outcome<readonly OmToolDefinition[]>> {
    const single = resolvedByName(required);
    if (single) return { ok: true, value: single };

    const { services, readRunAttachmentFile } = required;
    const attachments = readRunAttachmentFile ? [runAttachmentDefinition({ read: readRunAttachmentFile })] : [];
    if (required.name === readRunAttachmentToolName) return { ok: true, value: attachments };
    const definitions: OmToolDefinition[] = [
        ...ownerReadDefinitions(required),
        ...campaignReadDefinitions(required),
        ...safetyReadDefinitions(required),
        needsYouDefinition({
            confirmations: services.confirmations, integrations: required.addons?.integrations,
            addons: required.addons?.addons, accountBindings: services.accountBindings, language: services.ownerLanguage,
        }),
        ...assistantReadDefinitions(required),
        ...chartProviderDefinitions(required),
        ...(required.siteGuide ? [required.siteGuide] : []),
        ownerSettingsDefinition(required),
        ...mailProviderDefinitions({ readers: required.providerSettings }),
        ...conversionSettingsDefinitions({ integrations: required.addons?.integrations }),
        ...assistantDefinitions(required),
        ...workspaceSettingsDefinitions(required),
        ...connectorGrantDefinitions({ grants: services.tools?.connectorGrants, installer: services.connectorGrantInstaller }),
        ...databaseBackupDefinitions({ backup: required.services.databaseBackup }),
        ...diagnosticRetentionDefinitions({ retention: required.services.diagnosticRetention }),
        ...localAccessDefinitions({ settings: services.localAccess }),
        ...runDefinitions(required),
        ...attachments,
        ...workspaceMemoryDefinitions({ memory: services.workspaceMemory }),
        ...swipeLibraryDefinitions({ library: services.swipeLibrary }),
        ...mediaDefinitions({ media: services.media, readLocalImport: services.readLocalImport, localImportMaxBytes: services.localImportMaxBytes }),
        ...mediaBatchDefinitions({ media: services.media }),
        ...mediaShareDefinitions({ sharing: services.mediaSharing }),
        ...currentWorkspaceDefinitions(required),
        ...experimentDefinitions(),
        ...safetyDefinitions(required),
        ...brandDefinitions({ brand: services.brand }),
        ...leadDefinitions({ leads: services.leads, addresses: services.leadAddresses }),
        ...leadEntryDefinitions(services),
        ...leadFormDefinitions(services),
        ...organicPostDefinitions(services),
        ...postDraftDefinitions(services),
        ...creativeDefinitions({ creative: services.creative }),
        ...contactDefinitions({ contacts: services.contacts, language: services.ownerLanguage }),
        ...contactListDefinitions({ contacts: services.contacts }),
        ...audienceDefinitions({ audience: services.audience }),
        ...formDefinitions({ forms: services.forms }),
        ...formSettingsDefinitions(services),
        ...webEventDefinitions({ webEvents: services.webEvents }),
        ...resultsDefinitions({ webEvents: services.webEvents, leads: services.leads, language: services.ownerLanguage, providers: services.resultsProviders }),
        ...trackingDefinitions({ tracking: services.tracking }),
        ...reportingDefinitions({ reporting: services.reporting }),
        ...savedReportDefinitions({ savedReports: services.savedReports }),
        ...privacyDefinitions(services),
        ...measureDefinitions({ measure: services.measure }),
        ...campaignDefinitions({ campaignWorkflow: services.campaignWorkflow, addons: required.addons }),
        ...campaignPauseDefinitions(required),
        ...(services.campaignDeployment ? [services.campaignDeployment] : []),
        ...accountBindingDefinitions({ services }),
        ...auditDefinitions({ services }),
        ...alertDefinitions({ services }),
        ...budgetAlertDefinitions({ services }),
        ...workspaceListDefinitions({ services }),
        ...jobDefinitions({ services }),
        ...paidSendingDefinitions({ services }),
        ...leadConversionDefinitions({ settings: services.leadConversions }),
        ...measurementGrantDefinitions({ grants: services.measurementGrants }),
        ...dataDescribeDefinitions({ reader: services.dataSchema }),
        ...collectionsDefinitions({ collections: services.collections }),
        ...webDefinitions({ web: services.web, isAuthenticatedOwnerRun: services.isAuthenticatedOwnerRun }),
        ...buildUiToolDefinitions({ runtime: services.ui?.runtime ?? null, frontend: services.ui?.frontend }),
    ];
    // Running a core tool needs no discovery: browser and add-on catalogs only add other names.
    if (definitions.some(tool => tool.name === required.name)) return { ok: true, value: definitions };
    if (required.services.browser) definitions.push(...await browserToolDefinitions({ context: required.context, browser: required.services.browser }));
    if (!required.addons) return { ok: true, value: definitions };
    return appendAddonDefinitions({ context: required.context, addons: required.addons, definitions }, { name: required.name });
}
