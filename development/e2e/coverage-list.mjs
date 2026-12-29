// Keys are registered route IDs, including legacy direct links. Values are
// [scenario IDs with behavior evidence, fresh-workspace tab inventory].
const packages = { installed: 'installed', add: 'add' };
const agentPackages = { ...packages, advanced: 'advanced' };

// A page drawn by Jini names its tabs and gives them no Studio tab id. Only the routes listed here may show these.
const connectorTabs = ['Connectors', 'Connector grants'];
export const namedTabs = { connections: connectorTabs, '/connect': connectorTabs };

export const coverage = {
  workspaces: [['25'], {}],
  '/chat': [['76'], {}],
  '/ai-agents': [['76'], { cli: 'cli', models: 'models', addons: 'agentAddons' }],
  playground: [['18', '19', '20', '25'], {}],
  creative: [['25'], { 'brand-profile': 'brand', generations: 'generations', 'saved-text': 'savedText' }],
  'media-library': [['10', '17', '25'], { library: 'media', trash: 'trash' }],
  campaigns: [['11', '25'], {}],
  measure: [['12', '19', '21', '22-ads', '25'], { 'tracking-setup': 'tracking', results: 'resultsOverview', 'campaign-results': 'results' }],
  connections: [['25'], {}],
  plugins: [['25'], packages],
  activity: [['25'], { leads: 'leads', alerts: 'alerts', activity: 'activity' }],
  settings: [['13', '25'], { 'local-access': 'localAccess', 'database-backup': 'databaseBackup',
    'diagnostic-export': 'diagnosticExport', 'diagnostic-retention': 'diagnosticRetention', 'agent-behavior': 'agentBehavior', 'usage-sharing': 'usageSharing', 'chart-renderer': 'chartRenderer',
    'budget-alerts': 'budgetAlerts',
    allowance: 'allowance', language: 'language', developer: 'developer' }],
  '/settings/brand': [['25'], {}],
  '/settings/forms': [['25'], {}],
  '/settings/messaging': [['25'], {}],
  appearance: [['21', '22-ads', '22-shop', '25'], {}],
  observability: [['25'], { pages: 'timings', requests: 'timings', database: 'timings', jobs: 'timings', startup: 'timings', 'assistant-runs': 'timings' }],
  browser: [['02', '03', '15', '20', '25'], {}],
  '/addons/plugins': [['01', '14', '25'], packages],
  '/addons/agent-plugins': [['01', '04', '14', '25'], agentPackages],
  '/addons/skills': [['14', '25'], { installed: 'builtInSkills', add: 'add' }],
  '/addons/integrations': [['25'], agentPackages],
  '/marketplace/creators': [['25'], { ugc: 'soon', influencers: 'soon', affiliates: 'soon', 'on-camera': 'soon', local: 'soon' }],
  '/marketplace/sponsorships': [['25'], { newsletters: 'soon', podcasts: 'soon', streams: 'soon' }],
  '/marketplace/freelancers': [['25'], { 'video-editors': 'soon', designers: 'soon', copywriters: 'soon',
    'voice-over': 'soon', translators: 'soon', 'social-media': 'soon', 'media-buyers': 'soon' }],
  '/marketplace/plugins': [['25'], { plugins: 'soon', 'agent-plugins': 'soon' }],
  '/connect': [['25', '82-connectors', '82-gmail'], {}],
  '/vidcut': [['25'], {}],
  '/calendar': [['25'], {}],
  '/audience': [['25', '79-audience'], {}],
  '/inbox': [['25'], { comments: 'inboxComments', messages: 'inboxMessages' }],
  '/spreadsheets': [['25'], {}],
  '/pdf': [['25'], {}],
  '/notes': [['25', '60-notes'], {}],
  '/docs': [['25'], {}],
  '/slides': [['25'], {}],
  '/automations': [['25'], {}],
  '/reports': [['25', '79-reports'], {}],
};
