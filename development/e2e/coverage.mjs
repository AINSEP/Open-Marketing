import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { until } from './environment.mjs';
import { openChat } from './chat.mjs';
import { coverage, namedTabs } from './coverage-list.mjs';
import { captureStudioActions } from './tool-coverage/om-evidence.mjs';

const aliases = { '/addons/integrations': '/addons/agent-plugins', plugins: '/addons/plugins' };
const locator = ({ scope, handle }) => scope.locator('[data-agent-element=' + JSON.stringify(handle) + ']');
const exact = ({ scope, text }) => scope.getByText(text, { exact: true });

export async function verifyCoverageList({ scenarios }) {
  const source = await readFile(new URL('../../apps/studio/src/shared/navigation/index.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('routes.ts', source, ts.ScriptTarget.ESNext);
  const declarations = tree.statements.filter(ts.isVariableStatement).flatMap(({ declarationList }) => [...declarationList.declarations]);
  const routes = declarations.find(({ name }) => name.getText(tree) === 'ROUTES')?.initializer;
  assert(routes && ts.isObjectLiteralExpression(routes), 'Studio ROUTES must be a registered inventory');
  assert.deepEqual(routes.properties.map(({ name }) => name.text).sort(), Object.keys(coverage).sort(), 'Studio route coverage drift');
  const scripted = new Set(scenarios.filter(({ surfaces }) => surfaces.length).map(({ id }) => id));
  for (const [route, [ids]] of Object.entries(coverage)) {
    assert(ids.length, 'Missing scripted scenario for ' + route);
    for (const id of ids) assert(scripted.has(id), 'Unknown scripted scenario ' + id + ' for ' + route);
  }
}

async function notEnabled({ target, label }) {
  await target.waitFor();
  assert(await target.isDisabled(), label + ' is unexpectedly enabled');
}

async function soon({ scope }) {
  await scope.getByRole('note').filter({ hasText: /^Soon This part of the marketplace is not open yet\.$/ }).waitFor();
  assert.equal(await scope.getByRole('button').count(), 0, 'Marketplace exposed a transaction button');
  assert.equal(await scope.getByRole('link').count(), 0, 'Marketplace exposed a listing link');
}

const tabChecks = {
  async brand({ scope }) {
    await scope.getByRole('button', { name: 'Refresh', exact: true }).click();
    await exact({ scope, text: 'No brand profile yet' }).waitFor();
  },
  async cli({ scope }) {
    // A host without the CLI, such as CI, lists it behind "Show N not installed"; either one means the list loaded.
    const codex = exact({ scope, text: 'Codex CLI' }), more = scope.locator('.jini-local-cli-more');
    await codex.or(more).first().waitFor();
    if (await codex.isVisible()) return;
    await more.click();
    await codex.waitFor();
    await more.click();
  },
  models: ({ scope }) => exact({ scope, text: 'Runs through the server.' }).waitFor(),
  agentAddons: ({ scope }) => scope.getByRole('heading', { name: 'Installed add-ons', exact: true }).waitFor(),
  generations: ({ scope }) => exact({ scope, text: 'Your creative generation requests will appear here.' }).waitFor(),
  savedText: ({ scope }) => exact({ scope, text: 'No saved text yet.' }).waitFor(),
  resultsOverview: ({ scope }) => scope.getByRole('region', { name: 'Results overview', exact: true }).waitFor(),
  inboxComments: ({ scope }) => scope.getByRole('button', { name: 'Check my comments', exact: true }).waitFor(),
  inboxMessages: ({ scope }) => scope.getByRole('button', { name: 'Check my messages', exact: true }).waitFor(),
  async privacy({ scope }) {
    await scope.getByRole('button', { name: 'Request data erasure', exact: true }).waitFor();
    await notEnabled({ target: scope.getByRole('button', { name: 'Check status', exact: true }), label: 'Erasure status without an ID' });
  },
  media: ({ canvas }) => canvas.getByRole('button', { name: 'Upload media', exact: true }).waitFor(),
  trash: ({ canvas }) => canvas.locator('[data-agent-element="media-upload-submit"]').waitFor({ state: 'hidden' }),
  async tracking({ scope }) {
    await exact({ scope, text: 'Install your tracking code' }).waitFor({ state: 'hidden' });
    assert.equal(await scope.getByLabel('Destination URL', { exact: true }).getAttribute('required'), '');
  },
  async results({ scope }) {
    await scope.getByRole('button', { name: 'Load', exact: true }).click();
    await exact({ scope, text: 'Choose a connection, account and a period of 1–31 days (end exclusive).' }).waitFor();
  },
  leads: ({ scope }) => exact({ scope, text: 'No leads yet.' }).waitFor(),
  async alerts({ scope }) {
    await scope.getByRole('button', { name: 'Refresh alerts', exact: true }).click();
    await exact({ scope, text: 'No alerts' }).waitFor();
  },
  // A list of jobs replaces the empty message, and earlier scenarios may have left one.
  activity: ({ scope }) => scope.locator('.job-list').or(exact({ scope, text: 'Your jobs, approvals, and outcomes will appear here.' })).first().waitFor(),
  // Each Observability view settles on its table or its empty note.
  timings: ({ scope }) => scope.getByRole('table').or(exact({ scope, text: 'Nothing has been timed in this range yet.' })).first().waitFor(),
  localAccess: ({ scope }) => scope.getByRole('radio', { name: /^Open:/, checked: true }).waitFor(),
  databaseBackup: ({ scope }) => scope.getByRole('checkbox', { name: 'Create a local database backup each day', exact: true, checked: true }).waitFor(),
  // The credential form is drawn only after the saved export setting has loaded.
  diagnosticExport: ({ scope }) => exact({ scope, text: 'Store an export credential' }).waitFor(),
  diagnosticRetention: ({ scope }) => scope.getByRole('checkbox', { name: 'Clear old local diagnostics automatically', exact: true, checked: true }).waitFor(),
  agentBehavior: ({ scope }) => scope.getByRole('switch', { name: 'Show contact email addresses', exact: true, checked: false }).waitFor(),
  usageSharing: ({ scope }) => scope.getByRole('checkbox', { name: 'Record anonymous usage', exact: true }).waitFor(),
  chartRenderer: ({ scope }) => scope.getByRole('combobox', { name: 'Chart renderer', exact: true }).waitFor(),
  budgetAlerts: ({ scope }) => scope.getByRole('region', { name: 'Pause campaigns on budget alerts', exact: true }).waitFor(),
  allowance: ({ scope }) => scope.getByRole('heading', { name: 'Paid sending', exact: true }).waitFor(),
  language: ({ scope }) => scope.locator('[data-agent-element="settings-language-option-en"][aria-checked=true]').waitFor(),
  async developer({ scope }) {
    await locator({ scope, handle: 'settings-developer' }).click();
    await locator({ scope, handle: 'events-refresh' }).click();
    await scope.getByRole('list', { name: 'Recent events', exact: true }).waitFor();
  },
  async installed({ scope }) {
    await scope.getByRole('list').first().waitFor();
    assert.equal(await scope.getByRole('button', { name: 'Refresh', exact: true }).count(), 0);
  },
  // Skills that come with agent plugins are listed outside the tabs, and they replace the empty message.
  async builtInSkills({ scope, canvas }) {
    await canvas.getByRole('region', { name: 'Built in', exact: true }).getByRole('listitem').first().waitFor();
    assert.equal(await canvas.getByRole('heading', { name: 'No skills installed', exact: true }).count(), 0);
    assert.equal(await scope.getByRole('button', { name: 'Refresh', exact: true }).count(), 0);
    await mountTab({ scope: canvas, id: 'add' });
  },
  add: ({ scope }) => notEnabled({ target: scope.getByRole('button', { name: 'Install', exact: true }), label: 'Unstaged install' }),
  advanced: ({ scope }) => scope.getByRole('button', { name: 'Refresh mail providers', exact: true }).waitFor(),
  soon,
};

async function connections({ scope, page }) {
  await scope.getByRole('heading', { name: 'Connectors', level: 1 }).waitFor();
  const accountSetup = scope.getByRole('link', { name: 'Connect an ad or social account' });
  assert.equal(await accountSetup.getAttribute('href'), '#/addons/agent-plugins');
  await scope.getByRole('button', { name: 'Add connector', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add connector' });
  await dialog.getByRole('searchbox', { name: 'Search connectors' }).waitFor();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await stillPage({ page });
  await scope.getByRole('tab', { name: 'Connector grants', exact: true }).click();
  await scope.getByRole('region', { name: 'Connector grants', exact: true }).getByText('No active connector grants.').waitFor();
  await scope.getByRole('tab', { name: 'Connectors', exact: true }).click();
}

// A page that moves while it loads makes an early click miss its button. The connecting message once pushed it down and back.
async function stillPage({ page }) {
  await page.locator('#studio-sidebar[data-connection-state="connected"]').waitFor();
  const jumps = await page.evaluate(() => new Promise(resolve => {
    const observer = new PerformanceObserver(list => {
      observer.disconnect();
      resolve(list.getEntries().flatMap(entry => entry.sources)
        .filter(({ node }) => node instanceof Element && node.classList.contains('canvas-content'))
        .map(({ previousRect, currentRect }) => Math.round(currentRect.y - previousRect.y)).filter(distance => Math.abs(distance) > 20));
    });
    observer.observe({ type: 'layout-shift', buffered: true });
    setTimeout(() => { observer.disconnect(); resolve([]); }, 1000);
  }));
  assert.deepEqual(jumps, [], 'The page moved while it was loading');
}

const routeChecks = {
  connections,
  '/connect': connections,
  async workspaces({ scope, page }) {
    await exact({ scope, text: 'No campaigns yet' }).waitFor();
    await scope.getByRole('link', { name: 'Change limit', exact: true }).click();
    await page.locator('[data-agent-page="settings"] [data-tab-id="allowance"][aria-selected=true]').waitFor();
  },
  async playground({ scope, page }) {
    await exact({ scope, text: 'Ask the assistant to draw a chart or table. It will appear here.' }).waitFor();
    await openChat({ page });
  },
  campaigns: ({ scope }) => exact({ scope, text: 'No campaigns yet' }).waitFor(),
  async browser({ scope }) {
    await scope.getByRole('heading', { name: 'Ready to use', exact: true }).waitFor();
    await scope.getByRole('button', { name: 'Stop all browser actions', exact: true }).click();
    await scope.getByRole('heading', { name: 'Stopped', exact: true }).waitFor();
    await scope.getByRole('button', { name: 'Resume browser actions', exact: true }).click();
    await scope.getByRole('heading', { name: 'Ready to use', exact: true }).waitFor();
  },
  '/settings/brand': ({ scope }) => scope.getByRole('region', { name: 'Brand profile', exact: true }).waitFor(),
  '/settings/forms': ({ scope }) => scope.getByRole('region', { name: 'Published lead forms', exact: true }).waitFor(),
  '/settings/messaging': ({ scope }) => scope.getByRole('heading', { name: 'Email sender', exact: true }).waitFor(),
  async appearance({ scope, page }) {
    const appearance = locator({ scope, handle: 'appearance-mode' });
    await appearanceChoices({ scope, page });
    await page.emulateMedia({ colorScheme: 'dark' });
    await appearance.selectOption('system');
    await page.locator('html[data-color-scheme="dark"]').waitFor();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('html[data-color-scheme="light"]').waitFor();
    await appearance.selectOption('dark');
    await page.locator('html[data-color-scheme="dark"]').waitFor();
    await page.reload();
    await page.locator('html[data-color-scheme="dark"]').waitFor();
    await appearance.selectOption('light');
    await page.locator('html[data-color-scheme="light"]').waitFor();
  },
};

// Planned pages have no tabs: the sidebar-announced page shows its sketch and one inert Soon note.
const plannedNote = async ({ scope }) => {
  await scope.getByRole('note').filter({ hasText: /^Soon This page is not open yet\.$/ }).waitFor();
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 1, 'Planned page lost its layout sketch');
};
routeChecks['/vidcut'] = plannedNote;
routeChecks['/inbox'] = async ({ scope }) => {
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 0, 'Inbox fell back to a planned sketch');
};
// Audience and Reports are open pages: their own list or empty state, never a planned sketch.
routeChecks['/audience'] = async ({ scope }) => {
  await scope.getByRole('search').waitFor();
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 0, 'Audience fell back to a planned sketch');
};
routeChecks['/reports'] = async ({ scope }) => {
  await scope.getByRole('region', { name: 'Saved reports' }).waitFor();
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 0, 'Reports fell back to a planned sketch');
};
// The tab checks have waited for the timings, so a missing recorder would be on screen by now.
routeChecks.observability = async ({ scope }) => {
  assert.equal(await scope.getByText('Timings are not being recorded right now.').count(), 0, 'Observability is not recording');
};
// Calendar is the Calendar agent plugin's own page: its mounted fragment, or a note that sends the owner to Agent Plugins.
routeChecks['/calendar'] = async ({ scope }) => {
  await scope.locator('section.jini-calendar, .om-calendar__problem').first().waitFor();
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 0, 'Calendar fell back to a planned sketch');
};
// Automations is the Scheduler agent plugin's own page, or the same kind of note.
routeChecks['/automations'] = async ({ scope }) => {
  await scope.locator('section.jini-scheduler, .om-automations__problem').first().waitFor();
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 0, 'Automations fell back to a planned sketch');
};
// Slides is Jini Office's own page. A problem note is a failure here: Office is on by default, so its gallery must mount.
routeChecks['/slides'] = async ({ scope }) => {
  await scope.locator('.jini-office-slides-root, .om-office__problem, .jini-office-status[role=alert]').first().waitFor();
  assert.deepEqual(await scope.locator('.om-office__problem, .jini-office-status[role=alert]').allTextContents(), [], 'Slides did not open');
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 0, 'Slides fell back to a planned sketch');
};

routeChecks['/docs'] = async ({ scope }) => {
  await scope.locator('[data-piece="docs"][data-view], .om-office__problem').first().waitFor();
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 0, 'Docs fell back to a planned sketch');
};

routeChecks['/spreadsheets'] = async ({ scope }) => {
  await scope.locator('[data-piece="spreadsheets"][data-view], .om-office__problem').first().waitFor();
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 0, 'Spreadsheets fell back to a planned sketch');
};

routeChecks['/pdf'] = async ({ scope }) => {
  await scope.locator('[data-piece="pdf"][data-view], .om-office__problem').first().waitFor();
  assert.equal(await scope.locator('[data-planned-sketch]').count(), 0, 'PDF fell back to a planned sketch');
};

async function appearanceChoices({ scope, page }) {
  const themes = scope.locator('input[name="admin-theme"]');
  for (const theme of await themes.all()) {
    const id = await theme.getAttribute('value');
    await theme.check();
    await page.locator('html[data-admin-theme=' + JSON.stringify(id) + ']').waitFor();
  }
  const accents = scope.locator('input[name="admin-accent"]');
  for (const accent of await accents.all()) {
    const id = await accent.getAttribute('value');
    await accent.check();
    await page.locator(id === 'default' ? 'html:not([data-accent])' : 'html[data-accent=' + JSON.stringify(id) + ']').waitFor();
  }
  await page.reload();
  await page.locator('html[data-admin-theme="om-ink"][data-accent="violet"]').waitFor();
}

async function loadedTabs({ scope, expected, expectedNames }) {
  const tabs = scope.getByRole('tab');
  await until({ label: 'mounted Studio tab inventory', check: async () => (await tabs.count()) >= expected.length + expectedNames.length });
  const actual = [], named = [];
  for (const tab of await tabs.all()) {
    const id = await tab.getAttribute('data-tab-id');
    if (id === null) named.push((await tab.textContent()).trim());
    else actual.push(id);
  }
  assert.deepEqual(actual.sort(), expected.sort(), 'Studio tab inventory differs');
  assert.deepEqual(named.sort(), [...expectedNames].sort(), 'A page showed a tab Studio does not know');
}

async function mountTab({ scope, id }) {
  const tab = scope.locator('[role="tab"][data-tab-id=' + JSON.stringify(id) + ']');
  await tab.click();
  await tab.and(scope.locator('[aria-selected="true"]')).waitFor();
  const panel = scope.getByRole('tabpanel');
  await panel.waitFor();
  assert.equal(await panel.getAttribute('id'), await tab.getAttribute('aria-controls'), 'Tab showed the wrong panel');
  return panel;
}

function routeLandmark({ scope, route }) {
  return route === '/chat' ? scope.locator('#om-chat') : scope.getByRole('heading', { level: 1 });
}

// Observability is the shared Jini page. Open Marketing's own timing views sit under the Details tab it adds.
const diagnosticsTabs = [
  'Overview', 'Compare releases', 'Pages', 'Server', 'Database', 'AI', 'Outside services', 'Jobs',
  'Errors', 'Resources', 'Start-up', 'Product usage', 'Details',
];
const tabAreas = {
  observability: async ({ scope, audit }) => {
    const details = scope.getByRole('tab', { name: 'Details', exact: true });
    await details.waitFor();
    const shown = await scope.getByRole('tab').allTextContents();
    assert.deepEqual(shown, diagnosticsTabs, 'Observability tab inventory differs');
    if (audit) await audit({ scope, label: 'observability / overview' });
    await scope.getByRole('tab', { name: 'Compare releases', exact: true }).click();
    const comparison = scope.getByRole('tabpanel', { name: 'Compare releases', exact: true });
    await comparison.getByRole('button', { name: 'Compare', exact: true }).waitFor();
    if (audit) await audit({ scope: comparison, label: 'observability / compare releases' });
    await scope.getByRole('tab', { name: 'Product usage', exact: true }).click();
    const usage = scope.getByRole('tabpanel', { name: 'Product usage', exact: true });
    await usage.locator('[aria-busy="false"]').waitFor();
    if (audit) await audit({ scope: usage, label: 'observability / product usage' });
    await details.click();
    return scope.locator('.observability-page');
  },
};

async function routeCoverage({ session: { page, origin }, audit, capture }, { route, tabs }) {
  const scope = page.locator('main[data-agent-page=' + JSON.stringify(aliases[route] ?? route) + ']');
  await page.goto(origin + '/#' + route);
  await routeLandmark({ scope, route }).waitFor();
  const area = await tabAreas[route]?.({ scope, audit }) ?? scope;
  await loadedTabs({ scope: area, expected: Object.keys(tabs), expectedNames: namedTabs[route] ?? [] });
  if (audit) await audit({ scope, label: route });
  if (capture) await capture({ scope, label: route });
  for (const [id, behavior] of Object.entries(tabs))
    await coverTab({ scope: area, id, behavior, route, audit, capture });
  if (!audit) await routeChecks[route]?.({ scope, page });
}

async function coverTab({ scope, id, behavior, route, audit, capture }) {
  const panel = await mountTab({ scope, id });
  const label = route + ' / ' + id;
  if (audit) await audit({ scope: panel, label });
  else await tabChecks[behavior]({ scope: panel, canvas: scope });
  if (capture) await capture({ scope: panel, label });
}

// The sidebar's Back and Forward walk hash history without reloading the page, so the chat dock stays mounted.
async function historyButtons({ ctx }) {
  const { page, origin } = ctx.session;
  const back = locator({ scope: page, handle: 'history-back' });
  const forward = locator({ scope: page, handle: 'history-forward' });
  await page.goto(origin + '/#/calendar');
  await page.locator('main[data-agent-page="/calendar"]').waitFor();
  // Pages live on clean paths now, so another goto would load a new document with an empty trail. Use the sidebar.
  await page.locator('a.nav-link[data-target="/inbox"]').click();
  await page.locator('main[data-agent-page="/inbox"]').waitFor();
  await page.evaluate(() => { window.__historyNavMarker = true; });
  await back.click();
  await page.locator('main[data-agent-page="/calendar"]').waitFor();
  // The page can be on screen before the top bar has caught up, so wait for the button instead of sampling it once.
  await forward.and(page.locator(':enabled')).waitFor();
  await forward.click();
  await page.locator('main[data-agent-page="/inbox"]').waitFor();
  assert(await page.evaluate(() => window.__historyNavMarker === true), 'Back or Forward reloaded the page');
}

export async function visitCoverage({ ctx, audit, capture }, { routes } = {}) {
  // The public settings write causes the otherwise conditional Advanced tab to mount.
  await ctx.api({ path: '/api/addons/v1/provider-settings/mail', body: { selected: null, alertFrom: 'owner@example.invalid' } });
  for (const [route, [, tabs]] of Object.entries(coverage)) {
    if (!routes || routes.has(route)) await routeCoverage({ session: ctx.session, audit, capture }, { route, tabs });
  }
}

export async function exerciseCoverage({ ctx }) {
  await visitCoverage({ ctx, capture: ({ scope, label }) => captureStudioActions({ ctx, scope, label }) });
  for (const [route, tab] of [['/addons/plugins', 'plugins'], ['/addons/agent-plugins', 'agent-plugins']]) {
    const { page, origin } = ctx.session;
    await page.goto(origin + '/#' + route);
    await page.getByRole('link', { name: 'Browse the marketplace', exact: true }).click();
    await page.locator('main[data-agent-page="/marketplace/plugins"] [data-tab-id=' + JSON.stringify(tab) + '][aria-selected=true]').waitFor();
    await soon({ scope: page.getByRole('tabpanel') });
  }
  await historyButtons({ ctx });
}
