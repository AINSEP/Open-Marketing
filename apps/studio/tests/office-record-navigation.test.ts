/** @vitest-environment jsdom */
import { executePageCapability } from '@jini-ai/agentic/core';
import { createDomPageDriver } from '@jini-ai/agentic/dom';
import { afterEach, expect, it, vi } from 'vitest';
import { browserRoutes } from '../src/composition/adapters/browser.js';
import { studioPageDestinations } from '../src/composition/page-navigation.js';
import { createNavigationController } from '../src/features/navigate/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { createSampleStudioApi } from '../src/shared/api/sample.js';
import { currentRoute } from '../src/shared/ui/route-location.js';
import { testRuntime } from './support/runtime.js';

const office = [
  { page: 'slides', type: 'deck', read: 'deck.get', url: '/slides#/slides/rec-1', editor: '<section class="jini-office-slides-editor"></section>' },
  { page: 'docs', type: 'doc', read: 'doc.get', url: '/docs/rec-1', editor: '<section data-piece="docs" data-view="editor"></section>' },
  { page: 'spreadsheets', type: 'spreadsheet', read: 'sheet.get', url: '/spreadsheets/rec-1', editor: '<section data-piece="spreadsheets" data-view="editor"></section>' },
  { page: 'pdf', type: 'pdf', read: 'pdf.inspect', url: '/pdf/rec-1', editor: '<section data-piece="pdf" data-view="viewer"></section>' },
  { page: 'notes', type: 'note', read: 'note.get', url: '/notes/rec-1', editor: '<section data-piece="notes" data-view="editor"></section>' },
] as const;

afterEach(() => { window.history.replaceState(null, '', '/'); });

function studio({ html }: { html: string }) {
  const { runtime, advance } = testRuntime();
  const root = document.createElement('main');
  root.innerHTML = html;
  const officeCommand = vi.fn<NonNullable<StudioApiPort['officeCommand']>>(async ({ input }) =>
    (input as { id?: string }).id === 'rec-1'
      ? { ok: true, value: { kind: 'value', value: { id: 'rec-1' } } }
      : { ok: false, error: { code: 'invalid_input', message: 'Not found', retryable: false } });
  const navigation = createNavigationController({ browser: browserRoutes({ host: window }), timers: runtime.timers, timeoutMs: 5000 });
  // The page shell acknowledges each route after it renders.
  navigation.subscribe({ listener: () => { queueMicrotask(() => navigation.rendered({ target: navigation.getSnapshot() })); } });
  const destinations = studioPageDestinations({
    api: { ...createSampleStudioApi({ runtime }), officeCommand }, navigation, root, runtime,
    currentRun: () => ({ runId: 'run', expiresAt: 1_000_000 }), readScreen: () => undefined, visibleItems: () => [],
  });
  /** Run the clock until the call settles; each check of the page waits on it. */
  async function settle<T>(call: Promise<T>): Promise<T> {
    let settled = false;
    const done = () => { settled = true; };
    void call.then(done, done);
    for (let turn = 0; turn < 400 && !settled; turn++) {
      await new Promise<void>(resolve => { setImmediate(resolve); });
      if (!settled) advance({ ms: 30 });
    }
    return call;
  }
  return { ...destinations, navigation, officeCommand, root, settle };
}
const ready = ({ editor }: { editor: string }) => '<div class="om-office" aria-busy="false">' + editor + '</div>';

it.each(office)('navigation.open opens a saved record on $page', async ({ page, read, url, editor }) => {
  const f = studio({ html: ready({ editor }) });
  try {
    expect(await f.settle(f.tools.execute({ capabilityId: 'navigation.open', input: { page, item: 'rec-1' } }, {})))
      .toMatchObject({ ok: true, item: 'rec-1', selection: 'confirmed' });
    expect(f.officeCommand).toHaveBeenCalledExactlyOnceWith({ name: read, input: { id: 'rec-1' } });
    expect(window.location.pathname + window.location.hash).toBe(url);
    expect(currentRoute()).toBe('#/' + page + '/rec-1');
    expect(f.navigation.getSnapshot()).toBe('/' + page);
  } finally { f.navigation.dispose(); }
});

it('navigation.open starts a presentation from the first slide', async () => {
  const f = studio({ html: ready({ editor: '<dialog class="jini-office-slide-presenter"></dialog>' }) });
  f.officeCommand.mockResolvedValue({ ok: true, value: { kind: 'value', value: { id: 'rec-1', slides: [{ id: 'slide-1' }, { id: 'slide-2' }] } } });
  try {
    expect(await f.settle(f.tools.execute({ capabilityId: 'navigation.open', input: { page: 'slides', item: 'rec-1', tab: 'present' } }, {})))
      .toMatchObject({ ok: true, selection: 'confirmed' });
    expect(window.location.pathname + window.location.hash).toBe('/slides#/slides/rec-1/present/presenter/slide-1');
  } finally { f.navigation.dispose(); }
});

it('does not discard signature placements by opening another file', async () => {
  window.history.replaceState(null, '', '/pdf/rec-0/sign');
  const f = studio({ html: '' });
  try {
    await expect(f.settle(f.tools.execute({ capabilityId: 'navigation.open', input: { page: 'pdf', item: 'rec-1' } }, {})))
      .rejects.toThrow('A PDF is open for signing');
    expect(window.location.pathname).toBe('/pdf/rec-0/sign');
  } finally { f.navigation.dispose(); }
});

it.each(office)('page.navigate opens a $type on $page', async ({ page, type, url, editor }) => {
  const f = studio({ html: ready({ editor }) });
  try {
    const driver = createDomPageDriver({ root: f.root, pages: f.pages });
    await f.settle(executePageCapability({ driver, capabilityId: 'page.navigate', input: { page, entity: { type, id: 'rec-1' } } }));
    expect(window.location.pathname + window.location.hash).toBe(url);
  } finally { f.navigation.dispose(); }
});

it.each([
  ['a page that is still loading', '<div class="om-office" aria-busy="true">' + office[1].editor + '</div>'],
  ['the list', ready({ editor: '<section data-piece="docs" data-view="list"></section>' })],
  ['an editor that failed to load', ready({ editor: '<section data-piece="docs" data-view="editor"><p class="jini-office-status" role="alert"></p></section>' })],
])('does not confirm the record on %s', async (_name, html) => {
  const f = studio({ html });
  try {
    expect(await f.settle(f.tools.execute({ capabilityId: 'navigation.open', input: { page: 'docs', item: 'rec-1' } }, {})))
      .toMatchObject({ ok: true, selection: 'unconfirmed' });
  } finally { f.navigation.dispose(); }
});

it('refuses a record that does not exist and leaves the page alone', async () => {
  const f = studio({ html: ready({ editor: '' }) });
  try {
    expect(await f.settle(f.tools.execute({ capabilityId: 'navigation.open', input: { page: 'slides', item: 'gone' } }, {})))
      .toMatchObject({ ok: false, error: { code: 'unknown_item' } });
    expect(window.location.pathname).toBe('/');
  } finally { f.navigation.dispose(); }
});

it('still refuses a page Studio does not have', async () => {
  const f = studio({ html: '' });
  try {
    expect(await f.settle(f.tools.execute({ capabilityId: 'navigation.open', input: { page: 'decks' } }, {})))
      .toMatchObject({ ok: false, error: { code: 'unknown_page' } });
  } finally { f.navigation.dispose(); }
});
