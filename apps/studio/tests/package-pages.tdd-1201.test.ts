/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { AddonSummary } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { PluginsPage, SkillsPage } from '../src/pages/addons/index.js';
import { PackagePage } from '../src/pages/addons/ui/PackagePages.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

type Addons = NonNullable<StudioApiPort['addons']>;
type List = Addons['list'];
const addOn: AddonSummary = { id: 'watermark-proofs', kind: 'plugin', name: 'Watermark proofs', description: 'Add visible labels to proofs.', version: '1.0', revision: 'rev-1', enabled: false };
const files = { files: [{ relativePath: 'docs/WELCOME.md', sizeBytes: 11, content: '# Greetings', omitted: null }], truncated: true } as const;
const error = { code: 'unavailable', message: 'Package registry is offline.', retryable: true } as const;
afterEach(() => { cleanup(); sessionStorage.clear(); window.history.replaceState(null, '', '/'); });

function fixture(overrides: Partial<Addons> = {}) {
  const host = testRuntime();
  const sample = createSampleStudioApi({ runtime: host.runtime });
  return { api: { ...sample, addons: { ...sample.addons!, ...overrides } }, runtime: host.runtime };
}
function pluginList({ items, cursor = null }: { items: AddonSummary[]; cursor?: string | null }): List {
  return async ({ query }) => {
    expect(query).toEqual({ kind: 'plugin', limit: 100, cursor: undefined });
    return { ok: true, value: { items, cursor } };
  };
}
function checkInspect(query: Parameters<NonNullable<Addons['packageFiles']>>[0]['query']) {
  expect(query).toEqual({ kind: 'plugin', id: addOn.id });
}
async function inspect(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Inspect package files — Watermark proofs' }));
  return within(screen.getByRole('dialog', { name: /Watermark proofs package files/ }));
}

it('P1 announces loading, shows the registry error and returns to empty guidance after refresh', async () => {
  const first = Promise.withResolvers<Awaited<ReturnType<List>>>();
  let recovered = false;
  const list: List = ({ query }) => {
    expect(query).toEqual({ kind: 'plugin', limit: 100, cursor: undefined });
    return recovered ? Promise.resolve({ ok: true, value: { items: [], cursor: null } }) : first.promise;
  };
  render(createElement(PluginsPage, { ...fixture({ list }) }));
  const installed = within(screen.getByRole('region', { name: 'Installed add-ons' }));
  const refresh = installed.getByRole('button', { name: 'Refresh' });
  expect(installed.getByRole('status').textContent).toBe('Updating add-ons…');
  expect(refresh.matches(':disabled')).toBe(true);
  await act(async () => first.resolve({ ok: false, error }));
  expect(installed.getByRole('alert').textContent).toBe(error.message);
  recovered = true;
  await userEvent.setup().click(refresh);
  const guidance = 'Installed add-ons will appear here. Upload a ZIP or folder to add one.';
  expect((await installed.findByText(guidance)).textContent).toBe(guidance);
  expect(installed.queryByRole('alert')).toBeNull();
});

it('P2 moves from the empty Skills panel into Add and stages and clears the selected ZIP', async () => {
  window.history.replaceState(null, '', '#/addons/skills');
  const user = userEvent.setup();
  render(createElement(SkillsPage, { ...fixture() }));
  expect((await screen.findByRole('heading', { name: 'No skills installed' })).textContent).toBe('No skills installed');
  await user.click(screen.getByRole('button', { name: 'Add a skill' }));
  const panel = within(await screen.findByRole('tabpanel', { name: 'Add' }));
  expect(window.location.hash).toBe('#/addons/skills?tab=add');
  const install = panel.getByRole('button', { name: 'Install' });
  expect(install.matches(':disabled')).toBe(true);
  const zip = new File(['sample'], 'owner-skill.zip', { type: 'application/zip' });
  await user.upload(panel.getByLabelText('Upload ZIP'), zip);
  expect(panel.getByRole('status').textContent).toBe('owner-skill.zip · 1 file(s) · 6 bytes');
  expect(install.matches(':disabled')).toBe(false);
  await user.click(panel.getByRole('button', { name: 'Clear selection' }));
  expect(panel.queryByRole('status')).toBeNull();
  expect(install.matches(':disabled')).toBe(true);
});

it('P3 gives search-specific guidance for no matches and restores the matching row on clearing', async () => {
  render(createElement(PluginsPage, { ...fixture({ list: pluginList({ items: [addOn] }) }) }));
  const row = await screen.findByRole('listitem', { name: addOn.name });
  expect(within(row).getByRole('switch', { name: 'Enable Watermark proofs' }).getAttribute('aria-checked')).toBe('false');
  const user = userEvent.setup();
  const search = screen.getByRole('searchbox', { name: 'Search add-ons' });
  await user.type(search, 'unmatched');
  const guidance = 'No matching add-ons. Try another search.';
  expect(screen.getByText(guidance).textContent).toBe(guidance);
  expect(screen.queryByRole('listitem', { name: addOn.name })).toBeNull();
  await user.clear(search);
  const restored = screen.getByRole('listitem', { name: addOn.name });
  expect(within(restored).getByText(addOn.description).textContent).toBe(addOn.description);
});

it('P4 follows the package cursor and displays the terminal page', async () => {
  const second: AddonSummary = { ...addOn, id: 'proof-export', name: 'Proof export', enabled: true };
  const list: List = async ({ query }) => {
    expect({ kind: query.kind, limit: query.limit }).toEqual({ kind: 'plugin', limit: 100 });
    if (query.cursor === undefined) return { ok: true, value: { items: [addOn], cursor: 'opaque-page' } };
    expect(query.cursor).toBe('opaque-page');
    return { ok: true, value: { items: [second], cursor: null } };
  };
  render(createElement(PluginsPage, { ...fixture({ list }) }));
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Next page' }));
  const terminal = await screen.findByRole('switch', { name: 'Enable Proof export' });
  expect(terminal.getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  expect(screen.queryByRole('listitem', { name: addOn.name })).toBeNull();
});

it('P5 announces a file read error and loads the actual text after closing and reopening', async () => {
  let available = false;
  const packageFiles: NonNullable<Addons['packageFiles']> = async ({ query }) => {
    checkInspect(query);
    if (!available) throw new Error('Lost registry response');
    return { ok: true, value: { files: [...files.files], truncated: files.truncated } };
  };
  render(createElement(PluginsPage, { ...fixture({ list: pluginList({ items: [addOn] }), packageFiles }) }));
  const user = userEvent.setup();
  const modal = await inspect(user);
  const recovery = 'Package files could not be loaded. Close and try again.';
  expect(modal.getByRole('status').textContent).toBe(recovery);
  await user.click(modal.getByRole('button', { name: 'Close' }));
  available = true;
  const reopened = await inspect(user);
  expect((await reopened.findByText('# Greetings')).textContent).toBe('# Greetings');
  expect(reopened.queryByText(recovery)).toBeNull();
});

it('P6 explains truncation, associates the file with its displayed path and toggles text wrapping', async () => {
  const packageFiles: NonNullable<Addons['packageFiles']> = async ({ query }) => {
    checkInspect(query);
    return { ok: true, value: { files: [...files.files], truncated: files.truncated } };
  };
  render(createElement(PluginsPage, { ...fixture({ list: pluginList({ items: [addOn] }), packageFiles }) }));
  const user = userEvent.setup();
  const modal = await inspect(user);
  const browser = within(modal.getByRole('navigation', { name: 'Package files' }));
  expect(browser.getByRole('note').textContent).toBe('Some files were omitted because the package reached the inspection limit.');
  expect(browser.getByRole('button', { name: 'WELCOME.md', pressed: true }).getAttribute('title')).toBe('docs/WELCOME.md');
  const viewer = within(modal.getByRole('region', { name: 'File content' }));
  expect(viewer.getByRole('heading').textContent).toBe('docs/WELCOME.md');
  const text = viewer.getByText('# Greetings');
  expect(text.getAttribute('data-wrap')).toBe('true');
  await user.click(viewer.getByRole('button', { name: 'Wrap: on', pressed: true }));
  expect(viewer.getByRole('button', { name: 'Wrap: off', pressed: false }).textContent).toBe('Wrap: off');
  expect(text.getAttribute('data-wrap')).toBe('false');
});

it('P7 installs the reviewed ZIP bytes through the package port and clears the confirmed draft', async () => {
  const sample = fixture();
  const source = new Uint8Array([0, 127, 255]);
  const zip = new File([source], 'owner.zip', { type: 'application/zip' });
  Object.defineProperty(zip, 'arrayBuffer', { value: async () => source.buffer });
  const install: Addons['install'] = async input => {
    expect(input.request).toEqual({ kind: 'plugin', upload: { kind: 'zip', base64: 'AH//' } });
    return sample.api.addons.install(input);
  };
  const user = userEvent.setup();
  render(createElement(PluginsPage, { ...sample, api: { ...sample.api, addons: { ...sample.api.addons, install } } }));
  await user.click(screen.getByRole('tab', { name: 'Add' }));
  const panel = within(screen.getByRole('tabpanel', { name: 'Add' }));
  await user.upload(panel.getByLabelText('Upload ZIP'), zip);
  await user.click(panel.getByRole('button', { name: 'Install' }));
  const notice = 'Installed disabled. Enable when you want to use it.';
  expect((await screen.findByText(notice)).textContent).toBe(notice);
  expect(panel.queryByText('owner.zip · 1 file(s) · 3 bytes')).toBeNull();
  const saved = await sample.api.addons.list({ query: { kind: 'plugin', limit: 100 } });
  if (!saved.ok) throw new Error(saved.error.message);
  expect(saved.value.items.map(row => [row.name, row.enabled])).toEqual([['Uploaded sample plugin', false]]);
});

it('P8 announces an empty file listing and offers no phantom file to select', async () => {
  const packageFiles: NonNullable<Addons['packageFiles']> = async ({ query }) => {
    checkInspect(query);
    return { ok: true, value: { files: [], truncated: false } };
  };
  render(createElement(PluginsPage, fixture({ list: pluginList({ items: [addOn] }), packageFiles })));
  const modal = await inspect(userEvent.setup());
  const message = 'No visible package files.';
  expect((await modal.findByText(message)).getAttribute('role')).toBe('status');
  expect(within(modal.getByRole('navigation', { name: 'Package files' })).queryByRole('button')).toBeNull();
  expect(modal.queryByRole('note')).toBeNull();
});

it('P9 cancels file inspection on close and keeps the new listing after the closed response finishes', async () => {
  type ReadFiles = NonNullable<Addons['packageFiles']>;
  const stale = Promise.withResolvers<Awaited<ReturnType<ReadFiles>>>();
  let detached: AbortSignal | undefined;
  const packageFiles: ReadFiles = ({ query, signal }) => {
    checkInspect(query);
    if (detached) return Promise.resolve({ ok: true, value: { files: [...files.files], truncated: false } });
    detached = signal;
    return stale.promise;
  };
  render(createElement(PluginsPage, fixture({ list: pluginList({ items: [addOn] }), packageFiles })));
  const user = userEvent.setup();
  const first = await inspect(user);
  expect(first.getByRole('status').textContent).toBe('Loading package files…');
  await user.click(first.getByRole('button', { name: 'Close' }));
  expect(detached?.aborted).toBe(true);
  const latest = await inspect(user);
  expect((await latest.findByText('# Greetings')).textContent).toBe('# Greetings');
  await act(async () => stale.resolve({ ok: true, value: { files: [{ relativePath: 'old.md', sizeBytes: 8, content: 'Obsolete', omitted: null }], truncated: false } }));
  expect(latest.queryByText('Obsolete')).toBeNull();
  expect(latest.getByText('# Greetings').textContent).toBe('# Greetings');
});

it('P10 ignores a previous kind’s pending inventory and presents the new kind’s empty state', async () => {
  const previous = Promise.withResolvers<Awaited<ReturnType<List>>>();
  let outdated: AbortSignal | undefined;
  const list: List = ({ query, signal }) => {
    expect(query.limit).toBe(100);
    if (query.kind === 'plugin') { outdated = signal; return previous.promise; }
    expect(query.kind).toBe('skill');
    return Promise.resolve({ ok: true, value: { items: [], cursor: null } });
  };
  const ports = fixture({ list });
  const view = render(createElement(PackagePage, { ...ports, kind: 'plugin' }));
  expect(screen.getByRole('status').textContent).toBe('Updating add-ons…');
  view.rerender(createElement(PackagePage, { ...ports, kind: 'skill' }));
  expect((await screen.findByRole('heading', { name: 'No skills installed' })).textContent).toBe('No skills installed');
  await act(async () => previous.resolve({ ok: true, value: { items: [addOn], cursor: null } }));
  expect(outdated?.aborted).toBe(true);
  expect(screen.getByRole('heading', { name: 'No skills installed' }).textContent).toBe('No skills installed');
  expect(screen.queryByRole('listitem', { name: addOn.name })).toBeNull();
});
