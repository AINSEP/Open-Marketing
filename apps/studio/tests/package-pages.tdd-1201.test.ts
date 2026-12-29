/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { AddonSummary, ToolCall } from '@open-marketing/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginsPage, SkillsPage } from '../src/pages/addons/index.js';
import { PackagePage } from '../src/pages/addons/ui/PackagePages.js';
import { createSampleStudioApi, createStudioToolOperations } from '../src/shared/api/index.js';
import { Shell } from '../src/app/shell/Shell.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';
import { stubStudioDialogs, testStudio } from './support/studio.js';
import { renderWithStudioUi as render } from './support/render.js';
import { currentRoute } from '../src/shared/ui/route-location.js';

type Addons = NonNullable<StudioApiPort['addons']>;
type List = Addons['list'];
const addOn: AddonSummary = { id: 'watermark-proofs', kind: 'plugin', name: 'Watermark proofs', description: 'Add visible labels to proofs.', version: '1.0', revision: 'rev-1', enabled: false };
const files = { files: [{ relativePath: 'docs/WELCOME.md', sizeBytes: 11, content: '# Greetings', omitted: null }], truncated: true } as const;
const error = { code: 'unavailable', message: 'Package registry is offline.', retryable: true } as const;
afterEach(() => { cleanup(); sessionStorage.clear(); window.history.replaceState(null, '', '/'); });

function fixture(overrides: Partial<Addons> = {}) {
  const host = testRuntime();
  const sample = createSampleStudioApi({ runtime: host.runtime });
  return { api: { ...sample, addons: { ...sample.addons!, ...overrides } }, runtime: host.runtime, advance: host.advance };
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

it('P1 announces loading, shows the registry error and returns to empty guidance after a retry, with no Refresh button', async () => {
  const first = Promise.withResolvers<Awaited<ReturnType<List>>>();
  let recovered = false;
  const list: List = ({ query }) => {
    expect(query).toEqual({ kind: 'plugin', limit: 100, cursor: undefined });
    return recovered ? Promise.resolve({ ok: true, value: { items: [], cursor: null } }) : first.promise;
  };
  render(createElement(PluginsPage, { ...fixture({ list }) }));
  const installed = within(screen.getByRole('region', { name: 'Installed add-ons' }));
  // The list reads again by itself when add-ons change, so it offers no manual reload.
  expect(installed.queryByRole('button', { name: 'Refresh' })).toBeNull();
  expect(installed.getByRole('status').textContent).toBe('Updating add-ons…');
  await act(async () => first.resolve({ ok: false, error }));
  expect(installed.getByRole('alert').textContent).toBe(error.message);
  recovered = true;
  await userEvent.setup().click(installed.getByRole('button', { name: 'Try again' }));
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
  expect(currentRoute()).toBe('#/addons/skills?tab=add');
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

it('keeps the 26th plugin when Studio becomes visible during and after paging', async () => {
  const firstPage = Array.from({ length: 25 }, (_, index) => ({
    ...addOn, id: 'plugin-' + index, name: 'Plugin ' + index,
  }));
  const last = { ...addOn, id: 'plugin-25', name: 'Plugin 26' };
  const terminal = Promise.withResolvers<Awaited<ReturnType<List>>>();
  const list = vi.fn<List>(async ({ query }) => query.cursor === 'page-two'
    ? terminal.promise : { ok: true, value: { items: firstPage, cursor: 'page-two' } });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    render(createElement(PluginsPage, fixture({ list })));
    fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(list.mock.calls.map(([{ query }]) => query.cursor)).toEqual([undefined, 'page-two']);
    await act(async () => terminal.resolve({ ok: true, value: { items: [last], cursor: null } }));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(list.mock.calls.map(([{ query }]) => query.cursor)).toEqual([undefined, 'page-two', 'page-two']);
    expect(screen.getByRole('listitem', { name: last.name })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  } finally { visibility.mockRestore(); }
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
  expect(viewer.queryByRole('button', { name: /^Wrap/ })).toBeNull();
  const actions = document.querySelector<HTMLElement>('[data-preview-modal-actions]')!;
  const wrap = within(actions).getByRole('button', { name: 'Wrap: on', pressed: true });
  expect(wrap.getAttribute('data-agent-element')).toBe('addons-file-wrap');
  await user.click(wrap);
  expect(within(actions).getByRole('button', { name: 'Wrap: off', pressed: false }).textContent).toBe('Wrap: off');
  expect(text.getAttribute('data-wrap')).toBe('false');
});

it('P6b lists every file with no hidden-files note and reports a secret-shaped file as an error', async () => {
  const packageFiles: NonNullable<Addons['packageFiles']> = async ({ query }) => {
    checkInspect(query);
    return { ok: true, value: { files: [{ relativePath: 'oauth.json', sizeBytes: 2, content: '{}', omitted: null },
      { relativePath: 'keys/dev.txt', sizeBytes: 40, content: null, omitted: 'secret' }], truncated: false, secretFile: 'keys/dev.txt' } };
  };
  render(createElement(PluginsPage, { ...fixture({ list: pluginList({ items: [addOn] }), packageFiles }) }));
  const modal = await inspect(userEvent.setup());
  expect((await modal.findByRole('alert')).textContent).toBe('This plugin contains what looks like a secret in keys/dev.txt. Secrets belong in the Secrets store.');
  expect(modal.queryByText('Private files are hidden.')).toBeNull();
  expect(modal.getByRole('button', { name: 'oauth.json' })).toBeDefined();
});

it('P7 stages the ZIP once per intent, preserves the selection on Cancel and installs on Allow', async () => {
  const sample = fixture();
  const studio = testStudio({ hashRoutes: true });
  const toolOperations = createStudioToolOperations();
  const zip = new File([new Uint8Array(70000)], 'owner.zip', { type: 'application/zip' });
  const upload = vi.fn(sample.api.attachments!.upload);
  const calls: ToolCall[] = [];
  let state: 'pending' | 'cancelled' | 'completed' = 'pending';
  const api: StudioApiPort = { ...sample.api, toolOperations, attachments: { ...sample.api.attachments!, upload },
    async tool({ call }) {
      calls.push(call); state = 'pending';
      expect(call).toMatchObject({ name: 'addons_install', input: { kind: 'plugin', upload: { kind: 'attachmentRef', ref: { name: 'owner.zip' } } } });
      return { ok: true, value: { status: 'pending', operationId: call.operationId, cardId: 'owner-card' } };
    },
    async approvalCard({ cardId }) {
      return { ok: true, value: { cardId, operationId: calls.at(-1)!.operationId, classification: 'write',
        argumentsDigest: 'a'.repeat(64), arguments: { tool: 'addons_install', input: calls.at(-1)!.input }, allowedChoices: ['allow', 'cancel'], expiresAt: 10000 } };
    },
    async approve({ response }) {
      const call = calls.at(-1)!;
      expect(response.operationId).toBe(call.operationId);
      if (response.choice === 'allow') await sample.api.tool!({ call });
      state = response.choice === 'allow' ? 'completed' : 'cancelled';
      return { ok: true, value: { status: 'recorded' } };
    },
    async operation({ operationId }) {
      if (state === 'completed') return sample.api.operation!({ operationId });
      return { ok: true, value: state === 'cancelled' ? { status: 'cancelled', operationId } : { status: 'pending', operationId, cardId: 'owner-card' } };
    },
  };
  const user = userEvent.setup();
  const restoreDialogs = stubStudioDialogs();
  const mounted = render(createElement(Shell, { ...studio.props, api, runtime: sample.runtime }));
  try {
    await user.click(await within(screen.getByRole('region', { name: 'ADD-ONS' })).findByRole('link', { name: 'Plugins' }));
    await user.click(await screen.findByRole('tab', { name: 'Add' }));
    const panel = within(screen.getByRole('tabpanel', { name: 'Add' }));
    await user.upload(panel.getByLabelText('Upload ZIP'), zip);
    await user.click(panel.getByRole('button', { name: 'Install' }));
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeDefined();
    expect(panel.getByRole('button', { name: 'Install' }).matches(':disabled')).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => sample.advance({ ms: 1000 }));
    expect(panel.getByText(/owner.zip · 1 file/)).toBeDefined();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    await user.click(panel.getByRole('button', { name: 'Install' }));
    await user.click(await screen.findByRole('button', { name: 'Allow' }));
    await act(async () => sample.advance({ ms: 1000 }));
    expect(await screen.findByText('Installed and enabled.')).toBeDefined();
    expect(panel.queryByText(/owner.zip · 1 file/)).toBeNull();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
    expect(calls[1].operationId).not.toBe(calls[0].operationId);
  } finally { mounted.unmount(); toolOperations.dispose(); studio.dispose(); restoreDialogs(); }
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

it('opens package files outside the page card, so a blurred card cannot trap it', async () => {
  render(createElement(PluginsPage, { ...fixture({ list: pluginList({ items: [addOn] }) }) }));
  const dialog = await inspect(userEvent.setup());
  expect(dialog.getByRole('button', { name: 'Close' }).closest('.settings-card')).toBeNull();
});

it('explains a failed add-on and reloads its status when the owner tries again', async () => {
  const enabled = { ...addOn, enabled: true };
  const list = vi.fn<List>().mockImplementationOnce(pluginList({ items: [
    { ...enabled, catalogFailed: true, catalogFailure: 'package' },
  ] })).mockImplementation(pluginList({ items: [enabled] }));
  render(createElement(PluginsPage, fixture({ list })));
  expect((await screen.findByText('Failed')).className).toContain('package-failed');
  expect(await screen.findByText('Add-on files could not be read.')).toBeTruthy();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Enabled')).toBeTruthy();
  expect(list).toHaveBeenCalledTimes(2);
});

it('reads a failed add-on again by itself, waiting longer each time, until it loads', async () => {
  const enabled = { ...addOn, enabled: true };
  const failed = pluginList({ items: [{ ...enabled, catalogFailed: true, catalogFailure: 'tools' }] });
  const list = vi.fn<List>().mockImplementationOnce(failed).mockImplementationOnce(failed).mockImplementation(pluginList({ items: [enabled] }));
  const props = fixture({ list });
  render(createElement(PluginsPage, props));
  expect(await screen.findByText('Failed')).toBeTruthy();
  // The failed row can render before the effect schedules its first retry.
  await act(async () => {});
  await act(async () => props.advance({ ms: 1000 }));
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => props.advance({ ms: 1000 }));
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => props.advance({ ms: 1000 }));
  expect(await screen.findByText('Enabled')).toBeTruthy();
  expect(screen.queryByText('Failed')).toBeNull();
  await act(async () => props.advance({ ms: 60000 }));
  expect(list).toHaveBeenCalledTimes(3);
});

it('reloads the open package files dialog when Studio reconnects', async () => {
  type ReadFiles = NonNullable<Addons['packageFiles']>;
  const packageFiles = vi.fn<ReadFiles>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: 'Restarting.', retryable: true } })
    .mockResolvedValue({ ok: true, value: { files: [...files.files], truncated: false } });
  const props = fixture({ list: pluginList({ items: [addOn] }), packageFiles });
  const view = render(createElement(PluginsPage, { ...props, reconnectVersion: 0 }));
  const modal = await inspect(userEvent.setup());
  await modal.findByText('Package files could not be loaded. Close and try again.');
  view.rerender(createElement(PluginsPage, { ...props, reconnectVersion: 1 }));
  expect(await modal.findByText('# Greetings')).toBeTruthy();
  expect(packageFiles).toHaveBeenCalledTimes(2);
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

it('lists the skills that come with agent plugins, built in and added', async () => {
  const plugin = { kind: 'agent-plugin' as const, description: 'Fixture', version: '1.0', revision: '1', enabled: true };
  const list: List = async ({ query }) => ({ ok: true, value: { cursor: null, items: query.kind === 'skill' ? [] : [
    { ...plugin, id: 'om-playbook', name: 'Playbook', builtIn: true, skills: ['om-playbook'] },
    { ...plugin, id: 'added-pack', name: 'Added pack', skills: ['zeta-skill', 'added-skill'], skillDescriptions: { 'added-skill': 'Does the added thing.' } },
  ] } });
  render(createElement(SkillsPage, { ...fixture({ list }) }));
  expect(within(await screen.findByRole('region', { name: 'Built in' })).getByText('OM playbook')).toBeTruthy();
  const added = within(screen.getByRole('region', { name: 'From agent plugins' }));
  expect(added.getAllByRole('listitem').map(row => row.querySelector('strong')?.textContent)).toEqual(['Added skill', 'Zeta skill']);
  expect(added.getByText('Does the added thing.')).toBeTruthy();
  await act(async () => { window.location.hash = '#/addons/skills?tab=add'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
  expect(screen.queryByRole('region', { name: 'Built in' })).toBeNull();
  expect(screen.queryByRole('heading', { name: 'No skills installed' })).toBeNull();
});

it('does not say no skills are installed before the agent plugins have been read', async () => {
  const catalog = Promise.withResolvers<Awaited<ReturnType<List>>>();
  const list: List = ({ query }) => query.kind === 'skill' ? Promise.resolve({ ok: true, value: { items: [], cursor: null } }) : catalog.promise;
  render(createElement(SkillsPage, { ...fixture({ list }) }));
  await act(async () => undefined);
  expect(screen.queryByRole('heading', { name: 'No skills installed' })).toBeNull();
  await act(async () => catalog.resolve({ ok: true, value: { items: [], cursor: null } }));
  expect((await screen.findByRole('heading', { name: 'No skills installed' })).textContent).toBe('No skills installed');
});

it('P5 filters by account type and gives every agent plugin without a logo the same monogram tile', async () => {
  const ads: AddonSummary = { id: 'search-ads', kind: 'agent-plugin', name: 'Search Ads', description: '', version: '1', revision: '1', enabled: true, accountKinds: ['ad'] };
  const social: AddonSummary = { ...ads, id: 'social-posts', name: 'Social Posts', accountKinds: ['social'] };
  const list: List = async () => ({ ok: true, value: { items: [ads, social], cursor: null } });
  render(createElement(PackagePage, { ...fixture({ list }), kind: 'agent-plugin' }));
  const row = await screen.findByRole('listitem', { name: 'Search Ads' });
  expect(row.querySelector('.package-logo .plugin-logo')?.textContent).toBe('SA');
  expect(row.querySelector('.package-glyph')).toBeNull();
  await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: 'Kind' }), 'social');
  expect(screen.queryByRole('listitem', { name: 'Search Ads' })).toBeNull();
  expect(screen.queryByRole('listitem', { name: 'Social Posts' })).not.toBeNull();
});

it('shows only a plugin skill’s own folder, under the skill’s name', async () => {
  const mailer: AddonSummary = { id: 'mailer', kind: 'agent-plugin', name: 'Mailer', description: 'Sends mail.', version: '1.0', revision: 'rev-1', enabled: true, skills: ['send-email'] };
  const file = ({ relativePath, content }: { relativePath: string; content: string }) => ({ relativePath, sizeBytes: content.length, content, omitted: null });
  const list: List = async ({ query }) => ({ ok: true, value: { items: query.kind === 'skill' ? [] : [mailer], cursor: null } });
  const packageFiles: NonNullable<Addons['packageFiles']> = async () => ({ ok: true, value: { truncated: false, files: [
    file({ relativePath: 'plugin.json', content: '{}' }), file({ relativePath: 'skills/other/SKILL.md', content: '# Other' }), file({ relativePath: 'skills/send-email/PROVENANCE.md', content: '# Source' }),
    file({ relativePath: 'skills/send-email/SKILL.md', content: '# Send' }), file({ relativePath: 'skills/send-email/references/limits.md', content: '# Limits' }),
  ] } });
  render(createElement(SkillsPage, fixture({ list, packageFiles })));
  const user = userEvent.setup();
  expect(await screen.findByText('from Mailer')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Inspect skill files — Send email' }));
  const modal = within(screen.getByRole('dialog', { name: /Send email/ }));
  // The instructions open first, although another file sorts ahead of them.
  expect(await modal.findByText('# Send')).toBeTruthy();
  expect(modal.getByRole('button', { name: 'PROVENANCE.md' })).toBeTruthy();
  expect(modal.getByRole('button', { name: 'limits.md' })).toBeTruthy();
  expect(modal.queryByRole('button', { name: 'plugin.json' })).toBeNull();
  expect(modal.getAllByRole('button', { name: 'SKILL.md' })).toHaveLength(1);
});
