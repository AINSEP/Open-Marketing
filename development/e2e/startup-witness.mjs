import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runtimeMenuOption } from './cli-menu.mjs';
import { cliSelection } from './cli-runtimes.mjs';
import { until } from './environment.mjs';
import { openChat, prompt } from './chat.mjs';
import { keysOpener, showSettings } from './journeys.mjs';
import { assertTimingBudget, firstPaint } from './startup-timing.mjs';

const ciBudget = 30_000;

export async function startupWitness({ ctx }) {
  const { page, timing } = ctx.session;
  try {
    await timing.milestone({ name: 'first paint', budgetMs: ciBudget,
      ready: ({ timeout }) => firstPaint({ page, timeout }) });
    await timing.milestone({ name: 'chat ready', budgetMs: ciBudget, fromNavigation: true,
      ready: ({ timeout }) => chatReady({ page, timeout }) });
    await timing.milestone({ name: 'settings loaded', budgetMs: ciBudget, ready: () => settingsLoaded({ page }) });
    await timing.milestone({ name: 'model catalog listed', budgetMs: ciBudget, ready: () => modelsListed({ page }) });
    await timing.milestone({ name: 'add-ons listed', budgetMs: ciBudget, ready: () => addonsListed({ page }) });
    await until({ label: 'measured startup requests complete', timeout: ciBudget, check: () => timing.pending() === 0 });
    // Saving the fixture model can start reads on the departing page, which reload can cut off.
    await timing.withoutRequests({ work: () => ctx.configureModel() });
    await timing.milestone({ name: 'first chat reply', budgetMs: ciBudget, ready: async () => {
      await prompt({ ctx, step: { text: 'Say hello.', reply: 'Hello from the fixture.' } });
    } });
    await until({ label: 'measured first-reply requests complete', timeout: ciBudget, check: () => timing.pending() === 0 });
  } finally {
    const report = timing.report();
    await writeFile(join(ctx.destination, 'startup-timing.json'), JSON.stringify(report, null, 2) + '\n');
    process.stdout.write('Startup slowest 10\n' + report.slowest.map(({ name, ms, budgetMs }) =>
      '  ' + ms + 'ms / ' + budgetMs + 'ms  ' + name).join('\n') + '\n');
    assertTimingBudget({ report });
  }
}

async function chatReady({ page, timeout }) {
  await openChat({ page });
  const draft = page.locator('[data-agent-label="Message draft"]');
  await draft.fill('Startup readiness probe');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await until({ label: 'composer can send a draft', timeout, check: () => send.isEnabled() });
  await draft.clear();
}

async function settingsLoaded({ page }) {
  const settings = await showSettings({ page });
  await settings.getByRole('radio', { name: 'Auto', exact: true }).waitFor();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await keysOpener({ page }).waitFor();
}

async function modelsListed({ page }) {
  const runtime = page.getByRole('button', { name: 'Choose agent', exact: true });
  await runtime.click();
  await page.getByRole('radio', { name: /^Codex CLI/ }).waitFor();
  await runtime.click();
  const choice = cliSelection({ runtime: 'codex' }).model;
  const option = await runtimeMenuOption({ page, label: 'Model', choice, timeout: ciBudget });
  await option.waitFor();
  await page.getByRole('button', { name: /^Model:/ }).click();
}

async function addonsListed({ page }) {
  await page.getByRole('link', { name: 'Agent Plugins', exact: true }).click();
  const entries = page.getByRole('region', { name: 'Installed add-ons list', exact: true });
  await entries.getByRole('switch').first().waitFor();
}
