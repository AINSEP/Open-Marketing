import { modelProtocols } from '../model-protocols.js';
/** Exact mounted route and input dispositions for the catalog parity gate. */
type Reason = 'auth-session' | 'streaming-transport' | 'binary-ingress' | 'bytes-download' | 'inbound-callback' | 'secret-once' | 'human-act' | 'public-page' | 'health';
type Disposition = { kind: 'tool'; name: string } | { kind: 'catalog-transport' } | { kind: 'exempt'; reason: Reason; detail: string };

const tools = {
    'GET /api/status': 'om_status', 'GET /api/studio/snapshot': 'om_studio_snapshot',
    'GET /api/campaigns': 'om_campaigns_list', 'GET /api/campaigns/:id': 'om_campaigns_get',
    'GET /api/safety/approvals': 'om_approvals_list', 'GET /api/safety/approvals/:id': 'om_approvals_get',
    'GET /api/safety/allowance': 'om_allowance_view', 'POST /api/safety/halt': 'om_halt_account',
    'POST /api/alerts/acknowledge': 'om_alerts_acknowledge', 'POST /api/leads/stage': 'om_leads_set_stage',
    'GET /api/conversations': 'om_conversations_list', 'POST /api/conversations': 'om_conversations_create',
    'GET /api/conversations/:id': 'om_conversations_get', 'DELETE /api/conversations/:id': 'om_conversations_delete',
    'POST /api/conversations/:id/rename': 'om_conversation_rename', 'GET /api/runs/:id/events': 'om_runs_events', 'POST /api/runs/:id/cancel': 'om_runs_cancel',
    'GET /api/assistant/settings [saved]': 'om_assistant_settings_get', 'GET /api/assistant/settings [refresh=true]': 'om_assistant_settings_get', 'POST /api/assistant/settings': 'om_assistant_settings_set',
    'GET /api/assistant/cli-launches': 'om_assistant_cli_launches',
    'GET /api/workspace/language': 'om_workspace_language_get', 'POST /api/workspace/language': 'om_workspace_language_set',
    'GET /api/dev/events': 'om_dev_events_list', 'GET /api/media': 'om_media_list',
    'POST /api/media/:id/details': 'om_media_update_details', 'POST /api/media/:id/trash': 'om_media_trash',
    'POST /api/media/:id/restore': 'om_media_restore', 'POST /api/media/:id/purge': 'om_media_purge',
    'GET /api/addons/v1/package-files': 'addons_package_files',
    'POST /api/addons/v1/integrations/plugin-secret [values=null]': 'integrations_plugin_secret_clear',
    'POST /api/addons/v1/integrations/oauth/client [client=null]': 'integrations_oauth_client_clear',
    'GET /api/addons/v1/packages': 'addons_list', 'POST /api/addons/v1/install': 'addons_install',
    'POST /api/addons/v1/set-enabled': 'addons_set_enabled', 'POST /api/addons/v1/uninstall': 'addons_uninstall',
    'GET /api/addons/v1/chart-providers': 'om_chart_providers_list',
    'GET /api/addons/v1/provider-settings/mail': 'om_mail_provider_get', 'POST /api/addons/v1/provider-settings/mail': 'om_mail_provider_set',
    'GET /api/addons/v1/integrations': 'integrations_list', 'POST /api/addons/v1/integrations/disconnect': 'integrations_disconnect',
    'GET /api/addons/v1/integrations/conversion-settings': 'integrations_conversion_settings_get',
    'POST /api/addons/v1/integrations/conversion-settings': 'integrations_conversion_settings_set',
    'GET /api/addons/v1/integrations/plugin-secret': 'integrations_plugin_secret_status',
    'POST /api/addons/v1/integrations/oauth/start': 'integrations_oauth_start',
    'GET /api/addons/v1/integrations/oauth/status': 'integrations_oauth_status',
    'POST /api/browser/stop': 'om_browser_stop', 'POST /api/browser/resume': 'om_browser_settings',
    'GET /api/browser/state': 'om_browser_state', 'GET /api/browser/backends': 'om_browser_backends_list', 'GET /api/browser/backend': 'om_browser_backend_get',
    'POST /api/browser/sites': 'om_browser_settings', 'POST /api/browser/backend': 'om_browser_settings',
    'POST /api/browser/handoff [take_over]': 'om_browser_handoff', 'POST /api/browser/handoff [resume]': 'om_browser_handoff',
};
const transport = ['GET /api/tools', 'POST /api/tools/call', 'GET /api/tools/describe/:id', 'GET /api/tools/operations/:id',
    'POST /api/agent/v1/mcp', 'GET /api/agent/v1/runs/:id/operations/:operationId', 'GET /api/agent/v1/runs/:id/operations/:operationId/card'];
const exempt = [
    ['auth-session', 'Single-use bootstrap or OAuth redirect/continuation', ['GET /bootstrap',
        'GET /api/addons/v1/integrations/oauth/callback', 'POST /api/addons/v1/integrations/oauth/callback']],
    ['streaming-transport', 'Run start, context, stream and correlated frontend acknowledgements', [
        'POST /api/runs', 'POST /api/runs/:id/surfaces', 'GET /api/frontend-sessions/stream', 'POST /api/frontend-sessions/:id/responses',
        'POST /api/frontend-sessions/mcp-ui/tool-calls', 'GET /api/agent/v1/runs/:id/context', 'POST /api/agent/v1/runs/:id/events',
        ...Object.values(modelProtocols).map(protocol => 'POST /api/agent/v1/model/:providerId' + protocol.inboundSuffix.replace('{model}', ':model'))]],
    ['binary-ingress', 'Owner media bytes through the same canonical library', ['POST /api/media/upload']],
    ['binary-ingress', 'Scoped staging reference or cleanup of an uncommitted attachment batch', ['POST /api/attachments', 'DELETE /api/attachments']],
    ['bytes-download', 'Byte response scoped to media, chart, credential-card asset or run document', [
        'GET /api/media/:id/content', 'GET /api/media/:id/poster', 'GET /api/addons/v1/chart-assets/:digest/:file', 'GET /api/addons/v1/integrations/credential-asset',
        'GET /api/agent/v1/runs/:id/context/documents/:assetId', 'GET /:studioAsset']],
    ['secret-once', 'Owner enters sealed credential values; clear has its own disposition', [
        'POST /api/addons/v1/integrations/token', 'POST /api/addons/v1/integrations/token-paste',
        'POST /api/addons/v1/integrations/plugin-secret [values=object]', 'POST /api/addons/v1/integrations/oauth/client [client=object]']],
    ['human-act', 'Authenticated owner answers an exact approval card', ['POST /api/safety/approvals/:id/answer']],
    ['inbound-callback', 'Plugin verifies the signed messaging callback', ['POST /hooks/agent-plugins/:pluginId/:connectionId/:accountId']],
    ['inbound-callback', 'Authenticated Studio diagnostics enter the bounded boot-local Developer buffer', ['POST /api/dev/events']],
    ['public-page', 'Public form, cookie/consent collection, or sandbox frame asset', ['GET /f/:slug', 'POST /f/:slug', 'GET /web-events.js',
        'POST /c', 'DELETE /c', 'POST /consent', 'GET /consent/client.min.js', 'GET /sandbox-proxy']],
    ['health', 'Loopback readiness probe', ['GET /health']],
] as const satisfies readonly (readonly [Reason, string, readonly string[]])[];

export const routeDispositions: ReadonlyMap<string, Disposition> = new Map<string, Disposition>([
    ...Object.entries(tools).map(([route, name]): [string, Disposition] => [route, { kind: 'tool', name }]),
    ...transport.map((route): [string, Disposition] => [route, { kind: 'catalog-transport' }]),
    ...exempt.flatMap(([reason, detail, keys]) => keys.map((route): [string, Disposition] => [route, { kind: 'exempt', reason, detail }])),
]);

/** Shape-sensitive ingress must account for each choice independently. */
export const routeVariants: Readonly<Record<string, readonly string[]>> = {
    'POST /api/addons/v1/integrations/plugin-secret': ['values=object', 'values=null'],
    'POST /api/addons/v1/integrations/oauth/client': ['client=object', 'client=null'],
    'POST /api/browser/handoff': ['take_over', 'resume'],
    'GET /api/assistant/settings': ['saved', 'refresh=true'],
};

export const destructiveRoutes = new Set([
    'POST /api/media/:id/purge', 'DELETE /api/conversations/:id', 'POST /api/addons/v1/uninstall',
    'POST /api/addons/v1/integrations/disconnect', 'POST /api/addons/v1/integrations/plugin-secret [values=null]',
    'POST /api/addons/v1/integrations/oauth/client [client=null]',
]);
