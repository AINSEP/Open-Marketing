// The pages the speed test opens. Neighbours must be different pages, or the app starts no new `page.open`.
export function screens({ ids }) {
  const pages = ['workspaces', '/chat', '/ai-agents', 'playground', 'creative', 'media-library', 'campaigns', 'measure',
    'connections', '/addons/integrations', '/addons/plugins', '/addons/agent-plugins', '/addons/skills', 'activity',
    'settings', '/settings/brand', '/settings/forms', '/settings/messaging', 'appearance', 'observability', 'browser', '/connect',
    '/video-edit', '/calendar', '/audience', '/inbox', '/docs', '/spreadsheets', '/slides', '/pdf', '/automations', '/reports']
    .map(hash => ({ screen: hash.replace(/^\//, '').replaceAll('/', '-') , hash }));
  // Editors need a seeded record; a missing id is reported by the seed step, not here.
  const records = [['doc-editor', ids.doc, '/docs/'], ['slides-editor', ids.deck, '/slides/'], ['pdf-open', ids.pdf, '/pdf/']]
    .flatMap(([screen, id, base]) => id ? [{ screen, hash: base + id }] : []);
  return [...pages, ...records];
}
