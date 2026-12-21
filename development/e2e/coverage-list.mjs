// Keys are registered route IDs, including legacy direct links. Values are
// [scenario IDs with behavior evidence, fresh-workspace tab inventory].
const packages = { installed: 'installed', add: 'add' };
const agentPackages = { ...packages, advanced: 'advanced' };

export const coverage = {
  workspaces: [['25'], {}],
  '/chat': [['76'], {}],
  '/ai-agents': [['76'], {}],
  playground: [['18', '19', '20', '25'], {}],
  creative: [['25'], { 'brand-profile': 'brand', generations: 'generations' }],
  'media-library': [['10', '17', '25'], { library: 'media', trash: 'trash' }],
  campaigns: [['11', '25'], {}],
  measure: [['12', '19', '21', '22-ads', '25'], { 'tracking-setup': 'tracking', 'campaign-results': 'results' }],
  connections: [['25'], {}],
  plugins: [['25'], packages],
  activity: [['25'], { leads: 'leads', alerts: 'alerts', activity: 'activity' }],
  settings: [['13', '25'], { allowance: 'allowance', language: 'language', developer: 'developer' }],
  '/settings/brand': [['25'], {}],
  '/settings/forms': [['25'], {}],
  '/settings/messaging': [['25'], {}],
  appearance: [['21', '22-ads', '22-shop', '25'], {}],
  browser: [['02', '03', '15', '20', '25'], {}],
  '/addons/plugins': [['01', '14', '25'], packages],
  '/addons/agent-plugins': [['01', '04', '14', '25'], agentPackages],
  '/addons/skills': [['14', '25'], { installed: 'noSkills', add: 'add' }],
  '/addons/integrations': [['25'], agentPackages],
  '/marketplace/creators': [['25'], { ugc: 'soon', influencers: 'soon', affiliates: 'soon', 'on-camera': 'soon', local: 'soon' }],
  '/marketplace/sponsorships': [['25'], { newsletters: 'soon', podcasts: 'soon', streams: 'soon' }],
  '/marketplace/freelancers': [['25'], { 'video-editors': 'soon', designers: 'soon', copywriters: 'soon',
    'voice-over': 'soon', translators: 'soon', 'social-media': 'soon', 'media-buyers': 'soon' }],
  '/marketplace/plugins': [['25'], { plugins: 'soon', 'agent-plugins': 'soon' }],
  '/connect': [['25', 'connectors-catalog-choice'], {}],
  '/calendar': [['25'], {}],
  '/audience': [['25', '79-audience'], {}],
  '/inbox': [['25'], {}],
  '/automations': [['25'], {}],
  '/reports': [['25', '79-reports'], {}],
};
