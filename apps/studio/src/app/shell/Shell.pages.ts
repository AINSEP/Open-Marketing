import { lazy } from 'react';

/* Workspace pages load when first opened. They are declared outside the .tsx shell, which may not hold nested functions. */
export const PluginsPage = lazy(() => import('../../pages/addons/index.js').then(module => ({ default: module.PluginsPage })));
export const AgentPluginsPage = lazy(() => import('../../pages/addons/index.js').then(module => ({ default: module.AgentPluginsPage })));
export const SkillsPage = lazy(() => import('../../pages/addons/index.js').then(module => ({ default: module.SkillsPage })));
export const InstalledAgentAddons = lazy(() => import('../../pages/addons/index.js').then(module => ({ default: module.InstalledAgentAddons })));
export const MessagingSettings = lazy(() => import('../../pages/addons/index.js').then(module => ({ default: module.MessagingSettings })));
export const WorkspaceConnectorsPage = lazy(() => import('../../pages/addons/index.js').then(module => ({ default: module.WorkspaceConnectorsPage })));
export const MarketplacePage = lazy(() => import('../../pages/marketplace/index.js').then(module => ({ default: module.MarketplacePage })));
export const MarketplaceLink = lazy(() => import('../../pages/marketplace/index.js').then(module => ({ default: module.MarketplaceLink })));
export const AgentRuntimes = lazy(() => import('../../pages/ai-agents/index.js').then(module => ({ default: module.AgentRuntimes })));
export const PlannedPage = lazy(() => import('../../pages/planned/index.js').then(module => ({ default: module.PlannedPage })));
export const CalendarPage = lazy(() => import('../../pages/calendar/index.js').then(module => ({ default: module.CalendarPage })));
export const AutomationsPage = lazy(() => import('../../pages/automations/index.js').then(module => ({ default: module.AutomationsPage })));
export const OfficePage = lazy(() => import('../../pages/office/index.js').then(module => ({ default: module.OfficePage })));
export const InboxPage = lazy(() => import('../../pages/inbox/index.js').then(module => ({ default: module.InboxPage })));
export const AudiencePage = lazy(() => import('../../pages/audience/index.js').then(module => ({ default: module.AudiencePage })));
export const ReportsPage = lazy(() => import('../../pages/reports/index.js').then(module => ({ default: module.ReportsPage })));
export const ObservabilityPage = lazy(() => import('../../pages/observability/index.js').then(module => ({ default: module.ObservabilityPage })));
export const TrackingPage = lazy(() => import('../../pages/tracking/index.js').then(module => ({ default: module.TrackingPage })));
export const LeadsPage = lazy(() => import('../../pages/leads/index.js').then(module => ({ default: module.LeadsPage })));
export const MeasurePage = lazy(() => import('../../pages/measure/index.js').then(module => ({ default: module.MeasurePage })));
export const ResultsOverview = lazy(() => import('../../pages/measure/index.js').then(module => ({ default: module.ResultsOverview })));
export const SyncNotices = lazy(() => import('../../pages/measure/index.js').then(module => ({ default: module.SyncNotices })));
export const Playground = lazy(() => import('../../pages/playground/index.js').then(module => ({ default: module.Playground })));
export const BrowserPage = lazy(() => import('../../pages/browser/index.js').then(module => ({ default: module.BrowserPage })));
export const AdSpendCapSettings = lazy(() => import('../../pages/workspace-settings/index.js').then(module => ({ default: module.AdSpendCapSettings })));
export const BudgetAlertSettings = lazy(() => import('../../pages/workspace-settings/index.js').then(module => ({ default: module.BudgetAlertSettings })));
export const FormsSettings = lazy(() => import('../../pages/workspace-settings/index.js').then(module => ({ default: module.FormsSettings })));
export const PrivacySettings = lazy(() => import('../../pages/workspace-settings/index.js').then(module => ({ default: module.PrivacySettings })));
export const WorkspaceCanvas = lazy(() => import('../../widgets/workspace-canvas/index.js').then(module => ({ default: module.WorkspaceCanvas })));
export const AlertsFeed = lazy(() => import('../../widgets/workspace-canvas/index.js').then(module => ({ default: module.AlertsFeed })));
export const GenerationLimit = lazy(() => import('../../widgets/workspace-canvas/index.js').then(module => ({ default: module.GenerationLimit })));
export const PaidSendingCard = lazy(() => import('../../widgets/workspace-canvas/index.js').then(module => ({ default: module.PaidSendingCard })));
export const PaidSendingLimit = lazy(() => import('../../widgets/workspace-canvas/index.js').then(module => ({ default: module.PaidSendingLimit })));
export const PauseAllAds = lazy(() => import('../../widgets/workspace-canvas/index.js').then(module => ({ default: module.PauseAllAds })));
export const Overview = lazy(() => import('../../widgets/workspace-canvas/index.js').then(module => ({ default: module.Overview })));
export const BrandProfile = lazy(() => import('../../widgets/workspace-canvas/index.js').then(module => ({ default: module.BrandProfile })));

/* Settings panels load with the settings page. */
export const AgentBehaviorSettings = lazy(() => import('./AgentBehaviorSettings.js').then(module => ({ default: module.AgentBehaviorSettings })));
export const LocalAccessSettings = lazy(() => import('./LocalAccessSettings.js').then(module => ({ default: module.LocalAccessSettings })));
export const DiagnosticExportSettings = lazy(() => import('./DiagnosticExportSettings.js').then(module => ({ default: module.DiagnosticExportSettings })));
export const UsageSharingSettings = lazy(() => import('./UsageSharingSettings.js').then(module => ({ default: module.UsageSharingSettings })));
export const DiagnosticRetentionSettings = lazy(() => import('./DiagnosticRetentionSettings.js').then(module => ({ default: module.DiagnosticRetentionSettings })));
export const DatabaseBackupSettings = lazy(() => import('./DatabaseBackupSettings.js').then(module => ({ default: module.DatabaseBackupSettings })));
export const Events = lazy(() => import('./Events.js').then(module => ({ default: module.Events })));
export const ChartProviderPicker = lazy(() => import('./ChartProviderPicker.js').then(module => ({ default: module.ChartProviderPicker })));
