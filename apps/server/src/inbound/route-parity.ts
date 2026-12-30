import { connectorGrantsPath, diagnosticExportRoutes, localAccessGetTool, localAccessPath } from '@open-marketing/contracts';
import { browserHandoffBodySchema, browserHandoffInput } from '../browser-handoff.js';
import { modelProtocols } from '../model-protocols.js';

/** Exact mounted route and input dispositions for the catalog parity gate. */
type Reason = 'auth-session' | 'streaming-transport' | 'binary-ingress' | 'bytes-download' | 'inbound-callback' | 'secret-once' | 'owner-private-read' | 'human-act' | 'public-page' | 'health';
type Disposition = { kind: 'tool'; name: string; input: unknown } | { kind: 'catalog-transport' } | { kind: 'exempt'; reason: Reason; detail: string };

// Representative tool arguments after translating path params, query and payload.
const tools = {
    'GET /api/connectors/installed': ['om_connectors_list', {}],
    'POST /api/connectors/connect': ['connect_connector', { id: 'example.org/docs' }],
    'POST /api/connectors/disconnect': ['om_connector_disconnect', { id: 'fixture' }],
    'GET /api/status': ['om_status', {}],
    'GET /api/studio/snapshot': ['om_studio_snapshot', {}],
    'GET /api/campaigns': ['om_campaigns_list', { limit: 25 }],
    'GET /api/campaigns/:id': ['om_campaigns_get', { id: 'fixture' }],
    'GET /api/safety/approvals': ['om_approvals_list', { limit: 25 }],
    'GET /api/safety/approvals/:id': ['om_approvals_get', { id: 'fixture' }],
    'GET /api/safety/allowance': ['om_allowance_view', {}],
    'POST /api/safety/resume': ['om_resume_account', { accountId: 'fixture', haltEpoch: 1 }],
    'POST /api/safety/halt': ['om_halt_account', { accountId: 'fixture' }],
    'POST /api/alerts/acknowledge': ['om_alerts_acknowledge', { noticeId: 'fixture' }],
    'POST /api/leads/stage': ['om_leads_set_stage', { leadId: 'fixture', to: 'qualified', expectedRevision: 1, changeId: 'fixture' }],
    'GET /api/conversations': ['om_conversations_list', { limit: 10 }],
    'POST /api/conversations': ['om_conversations_create', {}],
    'GET /api/conversations/:id': ['om_conversations_get', { id: 'fixture', limit: 5 }],
    'DELETE /api/conversations/:id': ['om_conversations_delete', { conversationId: 'fixture' }],
    'POST /api/conversations/:id/move': ['om_conversation_move', { conversationId: 'fixture', move: 'archive' }],
    'POST /api/conversations/:id/rename': ['om_conversation_rename', { conversationId: 'fixture', title: 'Renamed' }],
    'GET /api/runs/:id/events': ['om_runs_events', { runId: 'fixture', after: 0 }],
    'POST /api/runs/:id/cancel': ['om_runs_cancel', { runId: 'fixture' }],
    'GET /api/assistant/helper': ['om_assistant_helper_status', {}],
    'GET /api/assistant/settings [saved]': ['om_assistant_settings_get', { refresh: false }],
    'GET /api/assistant/settings [refresh=true]': ['om_assistant_settings_get', { refresh: true }],
    'POST /api/assistant/settings': ['om_assistant_settings_set', { mode: 'sandbox', model: 'sandbox', connectionId: null }],
    'GET /api/assistant/cli-launches': ['om_assistant_cli_launches', {}],
    ['GET ' + localAccessPath]: [localAccessGetTool, {}],
    'GET /api/workspace/language': ['om_workspace_language_get', {}],
    'POST /api/workspace/language': ['om_workspace_language_set', { locale: 'en' }],
    'GET /api/workspace/usage-sharing': ['om_usage_sharing_get', {}],
    'POST /api/workspace/usage-sharing': ['om_usage_sharing_set', { enabled: true }],
    'GET /api/dev/events': ['om_dev_events_list', {}],
    'GET /api/diagnostics/memory': ['om_diagnostics_memory_get', {}],
    [diagnosticExportRoutes.read]: ['om_diagnostic_export_get', {}],
    [diagnosticExportRoutes.write]: ['om_diagnostic_export_set', { enabled: false }],
    'GET /api/observability/summary': ['om_observability_summary', {}],
    'POST /api/observability/data/clear': ['om_observability_clear_trace', {}],
    'GET /api/observability/traces/:traceId': ['om_observability_summary', { traceId: '4bf92f3577b34da6a3ce929d0e0e4736' }],
    'GET /api/media': ['om_media_list', {}],
    'POST /api/media/:id/details': ['om_media_update_details', { assetId: 'fixture', details: { title: 'Fixture', alt: '', caption: '', credit: '' } }],
    'POST /api/media/:id/trash': ['om_media_trash', { assetId: 'fixture' }],
    'POST /api/media/:id/restore': ['om_media_restore', { assetId: 'fixture' }],
    'POST /api/media/:id/purge': ['om_media_purge', { assetId: 'fixture' }],
    'GET /api/addons/v1/package-files': ['addons_package_files', { kind: 'agent-plugin', id: 'fixture' }],
    'POST /api/addons/v1/integrations/plugin-secret [values=null]': ['integrations_plugin_secret_clear', { pluginId: 'fixture' }],
    'POST /api/addons/v1/integrations/oauth/client [client=null]': ['integrations_oauth_client_clear', { pluginId: 'fixture' }],
    'GET /api/addons/v1/packages': ['addons_list', { limit: 25 }],
    'POST /api/addons/v1/install': ['addons_install', { upload: { kind: 'files', files: [{ path: 'SKILL.md', base64: 'YQ==' }] } }],
    'POST /api/addons/v1/set-enabled': ['addons_set_enabled', { kind: 'agent-plugin', id: 'fixture', enabled: true }],
    'POST /api/addons/v1/uninstall': ['addons_uninstall', { kind: 'agent-plugin', id: 'fixture' }],
    'GET /api/addons/v1/chart-providers': ['om_chart_providers_list', {}],
    'GET /api/addons/v1/provider-settings/mail': ['om_mail_provider_get', {}],
    'GET /api/addons/v1/budget-alerts': ['om_budget_alerts_get', {}],
    'POST /api/addons/v1/budget-alerts': ['om_budget_alerts_set', { pauseOnAlert: false }],
    'POST /api/addons/v1/provider-settings/mail': ['om_mail_provider_set', { selected: null }],
    'GET /api/addons/v1/integrations': ['integrations_list', { limit: 25 }],
    'POST /api/addons/v1/integrations/disconnect': ['integrations_disconnect', { connectionId: 'fixture' }],
    'GET /api/addons/v1/integrations/conversion-settings': ['integrations_conversion_settings_get', { pluginId: 'fixture' }],
    'POST /api/addons/v1/integrations/conversion-settings': ['integrations_conversion_settings_set', { pluginId: 'fixture', values: {} }],
    'GET /api/addons/v1/integrations/plugin-secret': ['integrations_plugin_secret_status', { pluginId: 'fixture' }],
    'POST /api/addons/v1/integrations/oauth/start': ['integrations_oauth_start', { pluginId: 'fixture' }],
    'GET /api/addons/v1/integrations/oauth/status': ['integrations_oauth_status', { transactionId: 'fixture' }],
    'POST /api/browser/stop': ['om_browser_stop', {}],
    'POST /api/browser/resume': ['om_browser_settings', { op: 'resume' }],
    'GET /api/browser/state': ['om_browser_state', {}],
    'GET /api/browser/backends': ['om_browser_backends_list', {}],
    'GET /api/browser/backend': ['om_browser_backend_get', { pluginId: 'fixture' }],
    'POST /api/browser/sites': ['om_browser_settings', { op: 'set_site', url: 'https://fixture.invalid/', mode: 'remove' }],
    'POST /api/browser/backend': ['om_browser_settings', { op: 'set_backend', backendPluginId: null }],
    'POST /api/browser/handoff [take_over]': ['om_browser_handoff', browserHandoffInput({ op: 'take_over', tabId: 'tab' })],
    'POST /api/browser/handoff [resume]': ['om_browser_handoff', browserHandoffInput({ op: 'resume', tabId: 'tab' })],
} as const satisfies Record<string, readonly [string, unknown]>;
const transport = ['GET /api/tools', 'POST /api/tools/call', 'GET /api/tools/describe/:id', 'GET /api/tools/operations/:id',
    'POST /api/mcp', 'POST /api/agent/v1/mcp', 'GET /api/agent/v1/runs/:id/operations/:operationId', 'GET /api/agent/v1/runs/:id/operations/:operationId/card'];
const exempt = [
    ['auth-session', 'Browser sign-in, single-use bootstrap or OAuth continuation', [
        'GET /bootstrap', 'GET /signin', 'GET /api/safety/approval-session',
        'GET /api/connectors/oauth/start/:id', 'GET /api/connectors/oauth/callback/:id',
        'GET /api/addons/v1/integrations/oauth/callback', 'POST /api/addons/v1/integrations/oauth/callback']],
    ['streaming-transport', 'Run start, context, stream and correlated frontend acknowledgements', [
        'POST /api/runs', 'POST /api/runs/:id/surfaces', 'GET /api/frontend-sessions/stream', 'POST /api/frontend-sessions/:id/responses',
        'POST /api/frontend-sessions/mcp-ui/tool-calls', 'GET /api/agent/v1/runs/:id/context', 'POST /api/agent/v1/runs/:id/events',
        ...Object.values(modelProtocols).map(protocol => 'POST /api/agent/v1/model/:providerId' + protocol.inboundSuffix.replace('{model}', ':model'))]],
    ['binary-ingress', 'Owner media bytes through the same canonical library', ['POST /api/media/upload']],
    ['binary-ingress', 'Scoped staging reference or cleanup of an uncommitted attachment batch', ['POST /api/attachments', 'DELETE /api/attachments']],
    ['bytes-download', 'Byte response scoped to media, chart, Calendar, Scheduler or Office page fragment, credential-card asset or run document', [
        'GET /api/media/:id/content', 'GET /api/media/:id/poster', 'GET /api/addons/v1/chart-assets/:digest/:file', 'GET /api/addons/v1/integrations/credential-asset',
        'GET /api/addons/v1/calendar-page', 'GET /api/addons/v1/calendar-assets/:path',
        'GET /api/addons/v1/scheduler-page', 'GET /api/addons/v1/scheduler-assets/:path',
        'GET /api/addons/v1/office-page', 'GET /api/addons/v1/office-assets/:path',
        'GET /api/agent/v1/runs/:id/context/documents/:assetId', 'GET /:studioAsset']],
    ['bytes-download', 'Slides page reads that return whole decks, drawn slides or file bytes; every edit goes through an om_deck_* tool', ['POST /api/addons/v1/office-command']],
    ['secret-once', 'Owner enters sealed credentials or receives launch credentials', [
        'POST ' + localAccessPath, 'POST /api/addons/v1/integrations/token', 'POST /api/addons/v1/integrations/token-paste',
        'POST /api/addons/v1/integrations/plugin-secret [values=object]', 'POST /api/addons/v1/integrations/oauth/client [client=object]',
        'POST /api/addons/v1/budget-alerts/link', diagnosticExportRoutes.credential]],
    ['human-act', 'Authenticated owner reads or withdraws a retained connector approval', ['GET ' + connectorGrantsPath, 'POST ' + connectorGrantsPath]],
    ['owner-private-read', 'Contact email addresses are an opt-in owner display without tool receipts', ['POST /api/audience/emails']],
    ['human-act', 'Authenticated owner answers an exact approval card', ['POST /api/safety/approvals/:id/answer']],
    ['inbound-callback', 'Plugin verifies the signed messaging callback', ['POST /hooks/agent-plugins/:pluginId/:connectionId/:accountId']],
    ['inbound-callback', 'Authenticated Studio diagnostics enter the bounded boot-local Developer buffer', ['POST /api/dev/events']],
    ['binary-ingress', 'The owner\'s microphone recording is turned into text on this computer', ['POST /api/voice/transcribe']],
    ['owner-private-read', 'Studio asks whether this computer can turn speech into text before offering the mic', ['GET /api/voice/availability']],
    ['inbound-callback', 'Studio reports how long its own pages and requests took', ['POST /api/observability/browser-spans']],
    ['public-page', 'Public form, cookie/consent collection, or sandbox frame asset', ['GET /f/:slug', 'POST /f/:slug', 'GET /web-events.js',
        'POST /c', 'DELETE /c', 'POST /consent', 'GET /consent/client.min.js', 'GET /sandbox-proxy']],
    ['health', 'Loopback readiness probe', ['GET /health']],
    ['health', 'Open tabs learn that the server now runs a newer build', ['GET /build-identity']],
] as const satisfies readonly (readonly [Reason, string, readonly string[]])[];

export const routeDispositions: ReadonlyMap<string, Disposition> = new Map<string, Disposition>([
    ...Object.entries(tools).map(([route, [name, input]]): [string, Disposition] => [route, { kind: 'tool', name, input }]),
    ...transport.map((route): [string, Disposition] => [route, { kind: 'catalog-transport' }]),
    ...exempt.flatMap(([reason, detail, keys]) => keys.map((route): [string, Disposition] => [route, { kind: 'exempt', reason, detail }])),
]);

/** Shape-sensitive ingress must account for each choice independently. */
export const routeVariants: Readonly<Record<string, readonly string[]>> = {
    'POST /api/addons/v1/integrations/plugin-secret': ['values=object', 'values=null'],
    'POST /api/addons/v1/integrations/oauth/client': ['client=object', 'client=null'],
    'POST /api/browser/handoff': browserHandoffBodySchema.shape.op.options,
    'GET /api/assistant/settings': ['saved', 'refresh=true'],
};

export const destructiveRoutes = new Set([
    'POST /api/media/:id/purge', 'DELETE /api/conversations/:id', 'POST /api/addons/v1/uninstall',
    'POST /api/addons/v1/integrations/disconnect', 'POST /api/addons/v1/integrations/plugin-secret [values=null]',
    'POST /api/addons/v1/integrations/oauth/client [client=null]',
]);
