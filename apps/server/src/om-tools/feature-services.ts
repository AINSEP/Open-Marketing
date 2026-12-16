import type { CallContext, CallOptions, ClockPort } from '@open-marketing/contracts';
import type { BrowserToolBinding } from '../browser-tools.js';
import type { PaidSendingAllowances } from '@open-marketing/safety';
import type { bindAlerts } from '../composition/alerts.js';
import type { bindReporting } from '../composition/reporting.js';
import type { ContactService } from '@open-marketing/contacts';
import type { FormsService } from '@open-marketing/forms';
import type { bindOrganicSchedules } from '../composition/organic-schedules.js';
import type { LeadEntry } from './lead-entry.js';
import type { LeadsService } from '@open-marketing/leads';
import type { bindTracking } from '../composition/tracking.js';
import type { pauseSentCampaign } from '../composition/campaign-pause.js';
import type { bindMeasurementGrants } from '../composition/conversions.js';
import type { WebEventService } from '@open-marketing/web-events';
import type { PrivacyService } from '@open-marketing/privacy';
import type { MeasureService } from '@open-marketing/measure';
import type { CampaignService } from '@open-marketing/campaigns';
import type { AccountBindingLookupPort, WorkspaceListing } from '@open-marketing/workspaces';
import type { ScopedJobs } from '@open-marketing/jobs';
import type { AuditService } from '@open-marketing/audit';
import type { BrandRepoPort } from '@open-marketing/brand';
import type { MediaLibrary, createMediaSharing } from '@open-marketing/media-library';
import type { CreativeToolBinding, OmToolDefinition } from '../om-tool-types.js';
import type { CollectionsHost } from '../collections/types.js';
import type { DataSchemaReader } from './data-describe.js';

/** Composition supplies public feature services. The catalog lists tools for the supplied services. */
export interface OmFeatureServices {
    alerts?: Pick<ReturnType<typeof bindAlerts>, 'list' | 'acknowledge'>;
    brand?: { repo: BrandRepoPort; clock: ClockPort };
    media?: MediaLibrary;
    mediaSharing?: ReturnType<typeof createMediaSharing>;
    creative?: CreativeToolBinding;
    contacts?: ContactService;
    forms?: FormsService;
    leads?: LeadsService;
    leadEntry?: LeadEntry;
    organicSchedules?: ReturnType<typeof bindOrganicSchedules>;
    webEvents?: WebEventService;
    tracking?: ReturnType<typeof bindTracking>;
    privacy?: PrivacyService;
    measure?: MeasureService;
    reporting?: Pick<ReturnType<typeof bindReporting>, 'results' | 'enqueue'> & Partial<Pick<ReturnType<typeof bindReporting>, 'preflight' | 'defaultAccount'>>;
    campaignWorkflow?: CampaignService;
    campaignDeployment?: OmToolDefinition;
    /** Pause a sent campaign at its ad platform (hand control and `om_campaign_pause`). */
    campaignPause?(input: { context: CallContext; campaignId: string; operationId: string }, optional?: CallOptions): ReturnType<typeof pauseSentCampaign>;
    accountBindings?: AccountBindingLookupPort;
    audit?: AuditService;
    workspaces?: WorkspaceListing;
    jobs?: ScopedJobs;
    paidSending?: PaidSendingAllowances;
    measurementGrants?: ReturnType<typeof bindMeasurementGrants>;
    browser?: BrowserToolBinding;
    collections?: CollectionsHost;
    dataSchema?: DataSchemaReader;
}
