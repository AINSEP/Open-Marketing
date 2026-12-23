// What the photo run covers. Pure data and pure helpers: no browser, no files.
import { coverage } from '../coverage-list.mjs';

export const sizes = {
  wide: { width: 1440, height: 900 },
  mid: { width: 960, height: 900 },
  phone: { width: 390, height: 844 },
  short: { width: 960, height: 430 },
};

export const looks = {
  light: { theme: 'modernist', mode: 'light' },
  dark: { theme: 'modernist', mode: 'dark' },
  glass: { theme: 'glass', mode: 'light' },
};

const pilotRoutes = ['/audience', '/settings/forms', 'media-library', '/connect', '/docs'];

// Screens that only exist with a seeded record. `id` names the key the seed module returns.
const recordScreens = [
  { screen: 'doc-editor', id: 'doc', hash: ({ value }) => '/docs/' + value },
  { screen: 'slides-editor', id: 'deck', hash: ({ value }) => '/slides/' + value },
  { screen: 'pdf-open', id: 'pdf', hash: ({ value }) => '/pdf/' + value },
  { screen: 'campaign-detail', id: 'campaign', hash: ({ value }) => 'campaigns?campaign=' + encodeURIComponent(value) },
  { screen: 'media-item', id: 'media', hash: ({ value }) => 'media-library?tab=library&item=' + encodeURIComponent(value) },
];

// Listed in the screen inventory but not yet opened by the script: reported as "not seen", never skipped.
export const notAutomated = ['slides-presenter', 'pdf-sign', 'memory-dialog', 'delete-conversation', 'conversation-list',
  'conversation-title-editor', 'chat-cleanup', 'composer-add-menu', 'agent-model-picker', 'dock-header-menu',
  'dock-addon-install', 'dock-position', 'chat-approval-card', 'chat-drawn-cards', 'connector-sign-in', 'share-media',
  'lightbox-menu', 'empty-trash-approval', 'campaign-more-menu', 'discard-changes', 'plugin-package-files', 'pdf-sheets',
  'connector-details', 'tooltips', 'server-sign-in', 'server-integration-saved', 'server-integration-failed',
  'server-oauth-refused', 'public-lead-form', 'public-form-received'];

const recordOf = ({ id }) => ({ id, hash: recordScreens.find(screen => screen.id === id).hash });

/** Dialogs and menus the script can open. `open` and `close` are allow-list keys, never free selectors. */
export const dialogs = [
  { screen: 'top-bar-menu', on: 'workspaces', dock: false, open: ['topbar-settings'] },
  { screen: 'chat-settings-menu', on: 'workspaces', dock: true, open: ['chat-settings'] },
  { screen: 'chat-settings-dialog', on: 'workspaces', dock: true, open: ['chat-settings', 'more-settings'] },
  { screen: 'api-keys', on: 'workspaces', dock: true, open: ['api-keys'] },
  { screen: 'conversation-list', on: 'workspaces', dock: true, open: ['chat-history'] },
  { screen: 'delete-conversation', on: 'workspaces', dock: true, open: ['chat-history', 'delete-chat'] },
  { screen: 'conversation-title-editor', on: 'workspaces', dock: true, open: ['chat-history', 'rename-chat'], still: true },
  { screen: 'composer-add-menu', on: 'workspaces', dock: true, open: ['add-context'] },
  { screen: 'agent-model-picker', on: 'workspaces', dock: true, open: ['ai-runtime'] },
  { screen: 'memory-dialog', on: 'workspaces', dock: false, open: ['topbar-settings', 'memory-readout'] },
  { screen: 'tooltips', on: 'workspaces', dock: false, open: [], hover: 'topbar-settings', still: true },
  { screen: 'plugin-package-files', on: '/addons/plugins', dock: false, open: ['package-files'] },
  { screen: 'campaign-more-menu', ...recordOf({ id: 'campaign' }), dock: false, open: ['more-actions'] },
  { screen: 'share-media', ...recordOf({ id: 'media' }), dock: false, open: ['share-media'] },
  { screen: 'slides-presenter', ...recordOf({ id: 'deck' }), dock: false, open: ['present'], still: true },
];

/** The seeded transcripts and approval cards, each opened from the chat history. Order matches the seed. */
const transcripts = ['chat-drawn-cards', 'chat-long-answer', 'chat-tool-cards', 'chat-failed-tool', 'chat-broken-answer',
  'approval-answered', 'approval-expired', 'approval-very-long', 'chat-approval-card']
  .map((screen, i) => ({ screen, on: 'workspaces', dock: true, still: true, open: ['chat-history', 'transcript:' + i] }));
dialogs.push(...transcripts);

export const slug = ({ text }) => text.replace(/^\//, '').replaceAll('/', '-') || 'dashboard';

/** @param {{ routes: string[] }} required */
function routeScreens({ routes }) {
  return routes.flatMap(route => {
    const tabs = Object.keys(coverage[route][1]);
    const base = { route, hash: route, screen: slug({ text: route }) };
    return tabs.length ? tabs.map(tab => ({ ...base, tab, screen: base.screen + '-' + tab })) : [base];
  });
}

const view = ({ look, size, dock }) => ({ look, size, dock });

const pilotViews = ['light', 'dark'].flatMap(look => ['wide', 'phone']
  .flatMap(size => [false, true].map(dock => view({ look, size, dock }))));

const coreViews = ['light', 'dark'].flatMap(look => [['wide', false], ['phone', false], ['wide', true], ['mid', true]]
  .map(([size, dock]) => view({ look, size, dock })));

const dialogViews = ({ names }) => Array.from(names).flatMap(look => ['wide', 'phone', 'short'].map(size => ({ look, size })));

/** One unit is one screen in one data state; a unit keeps all its looks and sizes on the same job. */
export function units({ set }) {
  if (set === 'pilot')
    return routeScreens({ routes: pilotRoutes }).map(screen => ({ ...screen, state: 'full', views: pilotViews }));
  const all = routeScreens({ routes: Object.keys(coverage) });
  const views = set === 'full' ? [...coreViews, view({ look: 'glass', size: 'wide', dock: false }), view({ look: 'glass', size: 'phone', dock: false })] : coreViews;
  const names = set === 'full' ? ['light', 'dark', 'glass'] : ['light', 'dark'];
  const core = [...all, ...recordScreens].map(screen => ({ ...screen, state: 'full', views }))
    .concat(dialogs.map(dialog => ({ ...dialog, dialog: true, state: 'full', views: dialogViews({ names }) })));
  if (set === 'core') return core;
  const plain = [view({ look: 'light', size: 'wide', dock: false }), view({ look: 'light', size: 'phone', dock: false })];
  return core.concat(['empty', 'error', 'loading'].flatMap(state => all.map(screen => ({ ...screen, state, views: plain }))));
}

/** @param {{ list: any[], shard: string }} required */
export function shardOf({ list, shard }) {
  const [index, total] = shard.split('/').map(Number);
  if (!(index >= 1 && index <= total)) throw new Error('Bad shard ' + shard);
  return list.filter((_, position) => position % total === index - 1);
}

export function photoName({ screen, look, size, state, dock }) {
  return [screen, look, size, dock ? state + '-chat' : state].join('--') + '.jpg';
}
