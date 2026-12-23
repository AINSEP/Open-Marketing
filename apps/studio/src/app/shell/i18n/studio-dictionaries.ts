import { SETTINGS_DIALOG_DICTIONARIES } from '@jini-ai/ui';
import { OM_LOCALES, type Locale } from '@open-marketing/contracts';
import { approvalDictionaries } from '../../../features/approve/index.js';
import { chatRunDictionaries, watchDictionaries } from '../../../features/chat-run/index.js';
import { memoryMonitorI18n } from '../../../widgets/memory-monitor/index.js';
import { omChatDictionaries } from '../../../widgets/om-chat/index.js';
import { integrationDictionaries, packageDictionaries, messagingDictionaries, conversionGrantDictionaries } from '../../../pages/addons/index.js';
import { leadsI18n } from '../../../pages/leads/index.js';
import { audienceI18n } from '../../../pages/audience/index.js';
import { reportsI18n } from '../../../pages/reports/index.js';
import { aiAgentsI18n } from '../../../pages/ai-agents/index.js';
import { browserI18n } from '../../../pages/browser/index.js';
import { automationsI18n } from '../../../pages/automations/index.js';
import { calendarI18n } from '../../../pages/calendar/index.js';
import { officeI18n } from '../../../pages/office/index.js';
import { marketplaceI18n } from '../../../pages/marketplace/index.js';
import { measureI18n } from '../../../pages/measure/index.js';
import { plannedI18n } from '../../../pages/planned/index.js';
import { playgroundI18n } from '../../../pages/playground/index.js';
import { sectionsI18n } from '../../../pages/sections/index.js';
import { trackingI18n } from '../../../pages/tracking/index.js';
import { observabilityI18n } from '../../../pages/observability/index.js';
import { workspaceSettingsI18n } from '../../../pages/workspace-settings/index.js';
import { overviewI18n, workspaceCanvasI18n } from '../../../widgets/workspace-canvas/index.js';
import { sharedUiDictionaries } from '../../../shared/ui/index.js';
import { shellDictionaries } from '../shell-i18n.js';
import { settingsDictionaries } from '../settings-i18n.js';
import { chatSettingsDictionaries } from './chat-settings-i18n.js';
import { operationReviewDictionaries } from './operation-review-i18n.js';
import { serviceFailureDictionaries } from './service-failure-i18n.js';
import { staleBuildDictionaries } from './stale-build-i18n.js';

type LocaleDictionary = Partial<Record<Locale, Record<string, string>>>;

const sources: readonly LocaleDictionary[] = [
  observabilityI18n, overviewI18n, SETTINGS_DIALOG_DICTIONARIES, sharedUiDictionaries, packageDictionaries, integrationDictionaries, messagingDictionaries,
  conversionGrantDictionaries, automationsI18n, browserI18n, calendarI18n, leadsI18n, marketplaceI18n, measureI18n, officeI18n, plannedI18n, playgroundI18n, sectionsI18n, trackingI18n, workspaceCanvasI18n,
  shellDictionaries, settingsDictionaries, chatSettingsDictionaries, approvalDictionaries, chatRunDictionaries, omChatDictionaries, watchDictionaries,
  operationReviewDictionaries, serviceFailureDictionaries, staleBuildDictionaries, memoryMonitorI18n, aiAgentsI18n, audienceI18n, reportsI18n, workspaceSettingsI18n,
];

export const studioDictionaries: LocaleDictionary = Object.fromEntries(OM_LOCALES.map(({ code }) =>
  [code, Object.assign(Object.create(null) as Record<string, string>, ...sources.map(source => source[code]))]));

export const studioRtlLocales = ['ar', 'fa', 'ur'] as const;
