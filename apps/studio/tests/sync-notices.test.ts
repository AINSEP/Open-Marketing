/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';
import { SyncNotices } from '../src/pages/measure/index.js';
import { createHttpStudioApi, createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';

afterEach(cleanup);
const refused = { pluginId: 'fixture-ads', connectionId: 'connection', accountId: 'account', reason: 'access_refused' as const,
  since: Date.parse('2026-10-05T12:00:00Z'), lastSuccessAt: null, retrying: true };

/** Shared fixture transport only; no server, vendor or real credentials. */
function fixture(required: { problems: Array<typeof refused> }) {
  const host = testRuntime(), sample = createSampleStudioApi({ runtime: host.runtime });
  const syncProblems = vi.fn<NonNullable<StudioApiPort['syncProblems']>>().mockResolvedValue({ ok: true, value: { problems: required.problems } });
  const api: StudioApiPort = { ...sample, syncProblems, addons: { ...sample.addons!,
    integrations: async () => ({ ok: true, value: { items: [{ connectionId: 'connection', pluginId: 'fixture-ads', status: 'saved' }], cursor: null } }),
    list: async () => ({ ok: true, value: { items: [{ id: 'fixture-ads', kind: 'agent-plugin', name: 'Fixture ads', description: '', version: '1',
      revision: '1', enabled: true, accountKinds: ['ad'] }], cursor: null } }) },
    tool: async () => ({ ok: true, value: { status: 'completed', output: { account: null } } }) };
  return { ...host, api, syncProblems };
}

it('says which connection and account cannot be fetched, why, since when and where to fix it', async () => {
  const f = fixture({ problems: [refused] });
  render(createElement(SyncNotices, { api: f.api, runtime: f.runtime }));
  const title = await screen.findByText("Results can't be fetched for Fixture ads, account account.");
  const notice = title.closest('[role="status"]')!;
  expect(notice.textContent).toContain('The platform refused access.');
  expect(notice.textContent).toMatch(/Since .*2026/);
  expect(notice.textContent).toContain('No results have arrived yet.');
  expect(notice.textContent).toContain('Reconnect with a sign-in that has access, or disconnect.');
  expect(screen.getByRole('link', { name: 'Reconnect or disconnect' }).getAttribute('href')).toBe('#/addons/agent-plugins');
});

it('shows nothing when every account can be fetched', async () => {
  const f = fixture({ problems: [] });
  const view = render(createElement(SyncNotices, { api: f.api, runtime: f.runtime }));
  await waitFor(() => expect(f.syncProblems).toHaveBeenCalled());
  expect(view.container.querySelector('[role="status"]')).toBeNull();
});

it('reads the problem list from the results tool without a query', async () => {
  const host = testRuntime();
  const bodies: string[] = [];
  const api = createHttpStudioApi({ baseUrl: 'http://localhost', runtime: host.runtime, observer: { observe() {} },
    fetch: async (_url, init) => {
      bodies.push(String(init?.body));
      return Response.json({ ok: true, value: { status: 'completed', output: { problems: [refused] } } });
    } });
  expect(await api.syncProblems!({})).toEqual({ ok: true, value: { problems: [refused] } });
  expect(JSON.parse(bodies[0]!)).toMatchObject({ name: 'om_measure_results', input: {} });
});
