/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { buildFormSurface } from '@jini-ai/ui/mcp-ui/surfaces';
import { executePageCapability } from '@jini-ai/agentic';
import { chatDisplayActionHandle, chatWatchPreferenceHandle } from '@open-marketing/contracts';
import { bindPageActions, checkedFrontendFrame, createStudioPageDriver, createWatchMode } from '../src/features/chat-run/index.js';
import type { WatchMode } from '../src/features/chat-run/index.js';
import { createChatDisplay } from '../src/shared/ui/chat-display.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

const noRun = 'No live run is bound to this page';
const unavailable = 'Control is unavailable to the page driver';
const catalog = 'Use the tool catalog for this business action';
const foreign = { ok: false, reason: 'Frontend frame belongs to another run/session' };
const publicPage = '<section data-agent-page="preferences">'
  + '<label for="draft">Local draft</label><input id="draft" value="original" data-agent-element="draft" data-agent-role="field" data-agent-label="Local draft">'
  + '<label for="filter">Local filter</label><select id="filter" data-agent-element="filter"><option value="once">Once</option><option value="all">All campaigns</option></select>'
  + '<input aria-label="Account budget" data-agent-element="business" value="1100">'
  + '<button data-agent-element="counter" data-agent-role="button">Preview</button><output aria-label="Preview state">0</output>'
  + '</section>';

function page(optional: { reducedMotion?: boolean; watchMode?(): WatchMode | undefined } = {}) {
  const host = testRuntime();
  const moved: string[] = [];
  const scrolled: { id: string; options: ScrollIntoViewOptions }[] = [];
  let run: { runId: string; frontendSessionId?: string; expiresAt: number } | null = { runId: 'run-1', frontendSessionId: 'frontend-1', expiresAt: 2000 };
  const { container } = render(createElement('main', { dangerouslySetInnerHTML: { __html: publicPage } }));
  const root = container.querySelector('main')!;
  const output = screen.getByLabelText('Preview state');
  screen.getByRole('button', { name: 'Preview' }).addEventListener('click', () => { output.textContent = String(Number(output.textContent) + 1); });
  const chatDisplay = createChatDisplay({ storage: null });
  const binding = createStudioPageDriver({
    dom: { root, pages: { preferences: { label: 'Preferences', navigate: () => { moved.push('preferences'); } } } },
    browser: { reducedMotion: () => optional.reducedMotion ?? true, scroll: ({ element, options }) => { scrolled.push({ id: element.id, options }); },
      timers: host.runtime.timers, highlightClass: 'fixture-highlight', fadeAnimationName: 'fixture-fade', cleanupFallbackMs: 120 },
    runtime: host.runtime, currentRun: () => run, chatDisplay, watchMode: optional.watchMode,
    localWriteHandles: new Set(['draft', 'filter', 'counter', 'secret', 'shared', 'approval-card-one', 'approve', 'chat', 'surface']),
  });
  return { ...binding, host, root, output, moved, scrolled, current: () => run,
    bind({ next }: { next: typeof run }) { run = next; }, draft: screen.getByRole<HTMLInputElement>('textbox', { name: 'Local draft' }) };
}

it('lists the advertised page and navigates through its declared callback', async () => {
  const f = page();
  try {
    expect(await f.driver.listPages({})).toEqual([{ id: 'preferences', label: 'Preferences' }]);
    await f.driver.navigate({ page: 'preferences' });
    expect(f.moved).toEqual(['preferences']);
  } finally { f.dispose(); }
});

it('admits the exact typed display action only while a live dock is available', async () => {
  const f = page();
  const dock = document.createElement('aside'); dock.id = 'om-chat'; f.root.append(dock);
  dock.innerHTML = '<button type="button" data-agent-element="permissions">Permissions</button><textarea data-agent-element="chat"></textarea>';
  const setDisplay = ({ text }: { text: string }) => executePageCapability({ driver: f.driver, capabilityId: 'page.fill', input: { handle: chatDisplayActionHandle, text } });
  const text = '{"tools":"hidden","done":false,"thinking":true}';
  try {
    for (const invalid of ['{}', '{"tools":"all","done":false,"thinking":true}', text.replace('false', '"false"'), text.replace('}', ',"permissions":true}')])
      await expect(setDisplay({ text: invalid })).rejects.toThrow();
    await expect(setDisplay({ text })).resolves.toMatchObject({ filled: chatDisplayActionHandle, targetChanged: true });
    await expect(f.driver.click({ handle: 'permissions' })).rejects.toThrow(unavailable);
    await expect(f.driver.fill({ handle: 'chat', text })).rejects.toThrow(unavailable);
    await expect(f.driver.click({ handle: chatDisplayActionHandle })).rejects.toThrow();
    const duplicate = document.createElement('button'); duplicate.dataset.agentElement = chatDisplayActionHandle; f.root.append(duplicate);
    await expect(setDisplay({ text })).rejects.toThrow('Chat display is unavailable'); duplicate.remove();
    dock.hidden = true; await expect(setDisplay({ text })).rejects.toThrow('Chat display is unavailable'); dock.hidden = false;
    f.root.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true" data-agent-private></div>');
    await expect(setDisplay({ text })).rejects.toThrow('Chat display is unavailable');
    f.bind({ next: null }); await expect(setDisplay({ text })).rejects.toThrow(noRun);
  } finally { f.dispose(); }
});

it('saves only the three Watch preferences through page.fill in a live bound dock', async () => {
  let watch: WatchMode | undefined;
  const f = page({ watchMode: () => watch });
  const storage = new Map<string, string>();
  const dock = document.createElement('aside');
  dock.id = 'om-chat';
  f.root.append(dock);
  watch = createWatchMode({ root: f.root, runtime: f.host.runtime, page: f, currentRun: f.current, bindToken: () => 'fixture',
    storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); } } });
  const setWatch = ({ text }: { text: string }) => executePageCapability({
    driver: f.driver, capabilityId: 'page.fill', input: { handle: chatWatchPreferenceHandle, text },
  });
  try {
    for (const text of ['watch', 'background', 'auto', 'background']) {
      await expect(setWatch({ text })).resolves.toMatchObject({ filled: chatWatchPreferenceHandle, after: { value: text } });
      expect(watch.getSnapshot().preference).toBe(text);
      expect(storage.get('om.watch.preference')).toBe(text);
    }
    await expect(setWatch({ text: 'always' })).rejects.toThrow();
    dock.hidden = true;
    await expect(setWatch({ text: 'watch' })).rejects.toThrow('Assistant work mode is unavailable');
    dock.hidden = false;
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true');
    f.root.append(modal);
    await expect(setWatch({ text: 'watch' })).rejects.toThrow('Assistant work mode is unavailable');
    modal.remove();
    f.bind({ next: { runId: 'headless', expiresAt: 2000 } });
    await expect(setWatch({ text: 'watch' })).rejects.toThrow(noRun);
    expect(storage.get('om.watch.preference')).toBe('background');
  } finally { watch.dispose(); f.dispose(); }
});

it('admits only exact bound chat controls and keeps the operator draft private', async () => {
  const f = page();
  f.root.insertAdjacentHTML('beforeend', '<aside id="om-chat"><section class="jini-chat-pane">'
    + '<div class="jini-chat-pane__header" data-jini-chat-header style="display:contents"><div style="display:contents"><div class="jini-chat-pane__header">'
    + '<button class="jini-conv-trigger" aria-expanded="false">Chat history</button></div></div></div>'
    + '<div class="jini-chat-pane__body"><div class="jini-chat-pane__controls">'
    + '<textarea data-agent-element="chat-composer-draft">Operator draft</textarea>'
    + '<button data-agent-element="chat-composer-send">Send</button><button data-agent-element="chat-composer-attach">Attach files</button>'
    + '<button data-agent-element="chat-server-effort" aria-expanded="false">Reasoning</button>'
    + '</div></div></section></aside>'
    + '<ul id="effort-options" role="listbox"><li role="option" data-agent-element="chat-server-effort-option-max" data-agent-role="button" data-agent-label="Max">Max</li></ul>');
  const draft = f.root.querySelector('textarea')!;
  const history = f.root.querySelector('.jini-conv-trigger')!;
  const effort = f.root.querySelector('[data-agent-element="chat-server-effort"]')!;
  const max = screen.getByRole('option', { name: 'Max' });
  history.addEventListener('click', () => history.setAttribute('aria-expanded', 'true'));
  effort.addEventListener('click', () => {
    effort.setAttribute('aria-expanded', 'true');
    effort.setAttribute('aria-controls', 'effort-options');
  });
  max.addEventListener('click', () => max.setAttribute('aria-selected', 'true'));
  try {
    expect((await f.driver.findElements({})).some(control => control.handle.startsWith('chat-'))).toBe(false);
    expect(await f.driver.describeState!({ handle: 'chat-composer-draft' })).toMatchObject({ valueWithheld: true });
    await expect(f.driver.fill({ handle: 'chat-composer-draft', text: 'Replace this' })).rejects.toThrow('belongs to the operator');
    await expect(f.driver.click({ handle: 'chat-composer-send' })).rejects.toThrow('require human activation');
    await expect(f.driver.click({ handle: 'chat-composer-attach' })).rejects.toThrow(unavailable);
    expect(draft.value).toBe('Operator draft');
    await f.driver.click({ handle: 'chat-history-toggle' });
    expect(await f.driver.describeState!({ handle: 'chat-history-toggle' })).toMatchObject({ expanded: true });
    await expect(f.driver.click({ handle: 'chat-server-effort-option-max' })).rejects.toThrow('Chat control is unavailable');
    await f.driver.click({ handle: 'chat-server-effort' });
    await f.driver.click({ handle: 'chat-server-effort-option-max' });
    expect(max.getAttribute('aria-selected')).toBe('true');
    f.bind({ next: { runId: 'headless', expiresAt: 2000 } });
    await expect(f.driver.click({ handle: 'chat-history-toggle' })).rejects.toThrow(noRun);
    await expect(f.driver.click({ handle: 'chat-server-effort-option-max' })).rejects.toThrow(noRun);
  } finally { f.dispose(); }
});

it('describes the exact accessible label and state of a public draft field', async () => {
  const f = page();
  try {
    const field = await f.driver.describeField({ handle: 'draft' });
    expect(field).toEqual({ type: 'text', autocomplete: undefined, name: undefined, id: 'draft',
      accessibleLabels: ['Local draft'], readOnly: false, disabled: false });
    const state = await f.driver.describeState!({ handle: 'draft' });
    expect({ value: state?.value, field: state?.field }).toEqual({ value: 'original', field });
  } finally { f.dispose(); }
});

it('fills the admitted draft and selects the visible option by its exact label', async () => {
  const f = page();
  try {
    await f.driver.fill({ handle: 'draft', text: 'July follow-up' });
    await f.driver.selectOption({ handle: 'filter', option: 'All campaigns' });
    const filter = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Local filter' });
    expect({ draft: f.draft.value, filter: filter.value, option: filter.selectedOptions[0].text }).toEqual({
      draft: 'July follow-up', filter: 'all', option: 'All campaigns',
    });
  } finally { f.dispose(); }
});

it('refuses business writes and preserves the original budget even on a repeat', async () => {
  const f = page();
  try {
    await expect(f.driver.fill({ handle: 'business', text: '2500' })).rejects.toThrow(catalog);
    await expect(f.driver.fill({ handle: 'business', text: '3100' })).rejects.toThrow(catalog);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Account budget' }).value).toBe('1100');
  } finally { f.dispose(); }
});

it('filters private, chat, approval and generated controls, including a duplicated public handle', async () => {
  const f = page({ reducedMotion: false });
  try {
    f.root.insertAdjacentHTML('beforeend', '<button data-agent-element="shared">Public twin</button>'
      + '<div data-agent-private><button data-agent-element="shared">Private twin</button><input data-agent-element="secret" value="fixture only"></div>'
      + '<article class="approval-card" id="card" data-agent-element="approval-card-one" data-agent-label="Exact review"><button data-agent-element="approve">Allow</button></article>'
      + '<aside id="om-chat"><textarea data-agent-element="chat">Private draft</textarea></aside>'
      + '<section data-a2ui-surface-id="generated"><button data-agent-element="surface">Generated action</button></section>');
    const visible = await f.driver.findElements({});
    expect(visible.map(({ handle, label }) => [handle, label])).toEqual([
      ['draft', 'Local draft'], ['filter', 'OnceAll campaigns'], ['business', ''], ['counter', 'Preview'], ['approval-card-one', 'Exact review'],
    ]);
    for (const handle of ['secret', 'shared', 'approve', 'chat', 'surface']) {
      await expect(f.driver.describeState!({ handle })).rejects.toThrow(unavailable);
      await expect(f.driver.highlight({ handle, durationMs: 50 })).rejects.toThrow(unavailable);
      await expect(f.driver.scrollTo({ handle })).rejects.toThrow(unavailable);
    }
    expect(f.scrolled).toEqual([]);
    for (const handle of ['approval-card-one', 'approve']) {
      await expect(f.driver.click({ handle })).rejects.toThrow(unavailable);
      await expect(f.driver.fill({ handle, text: 'Allow' })).rejects.toThrow(unavailable);
      await expect(f.driver.selectOption({ handle, option: 'Allow' })).rejects.toThrow(unavailable);
    }
    await f.driver.highlight({ handle: 'approval-card-one', durationMs: 50 }); await f.driver.scrollTo({ handle: 'approval-card-one' });
    expect(f.root.querySelector('#card')?.classList.contains('fixture-highlight')).toBe(true); expect(f.scrolled[0]?.id).toBe('card');
    const scroll = f.driver.scrollTo({ handle: 'draft' }); f.draft.replaceWith(f.draft.cloneNode(true));
    await expect(scroll).rejects.toThrow(unavailable); expect(f.scrolled).toHaveLength(1);
  } finally { f.dispose(); }
});

it('highlights and scrolls the exact public field, then clears its decoration at the fallback deadline', async () => {
  const f = page({ reducedMotion: false });
  try {
    await f.driver.highlight({ handle: 'draft', durationMs: 50 });
    await f.driver.scrollTo({ handle: 'draft' });
    expect({ draft: f.draft.className, scroll: f.scrolled }).toEqual({
      draft: 'fixture-highlight', scroll: [{ id: 'draft', options: { behavior: 'smooth', block: 'center' } }],
    });
    f.host.advance({ ms: 119 });
    expect(f.draft.className).toBe('fixture-highlight');
    f.host.advance({ ms: 1 });
    expect(f.draft.className).toBe('');
  } finally { f.dispose(); }
});

it('allows a local key, refuses a key on a business field, and waits only for the active canvas', async () => {
  const f = page();
  const observed: string[] = [];
  f.draft.addEventListener('keydown', event => { observed.push(event.key); });
  f.root.insertAdjacentHTML('beforeend', '<aside id="om-chat">Private test text</aside>');
  const call = (request: { capabilityId: string; input: Record<string, unknown> }) => executePageCapability({ driver: f.driver, ...request });
  try {
    await expect(call({ capabilityId: 'page.press_key', input: { handle: 'draft', key: 'Escape' } })).resolves.toEqual({ pressed: true });
    await expect(call({ capabilityId: 'page.press_key', input: { handle: 'business', key: 'Escape' } })).rejects.toThrow(catalog);
    expect(observed).toEqual(['Escape']);
    await expect(call({ capabilityId: 'page.wait_for', input: { handle: 'draft', state: 'visible', timeoutMs: 0 } })).resolves.toEqual({ status: 'found' });
    await expect(call({ capabilityId: 'page.wait_for', input: { text: 'Private test text', state: 'visible', timeoutMs: 0 } })).resolves.toEqual({ status: 'timed_out' });
  } finally { f.dispose(); }
});

it('withholds actions at the deadline until a fresh run binds and removes authority on dispose', async () => {
  const f = page();
  try {
    await f.driver.fill({ handle: 'draft', text: 'before expiry' });
    f.host.advance({ ms: 1000 });
    await expect(f.driver.fill({ handle: 'draft', text: 'expired write' })).rejects.toThrow(noRun);
    expect(f.draft.value).toBe('before expiry');
    f.bind({ next: null });
    await expect(f.driver.listPages({})).rejects.toThrow(noRun);
    f.bind({ next: { runId: 'run-2', frontendSessionId: 'frontend-2', expiresAt: 3000 } });
    await f.driver.fill({ handle: 'draft', text: 'fresh run' });
    await f.driver.highlight({ handle: 'draft', durationMs: 50 });
    f.dispose();
    await expect(f.driver.click({ handle: 'counter' })).rejects.toThrow(noRun);
    expect({ draft: f.draft.value, highlight: f.draft.className, preview: f.output.textContent }).toEqual({
      draft: 'fresh run', highlight: '', preview: '0',
    });
  } finally { f.dispose(); }
});

// Regression: a page inventory could still resolve with the old run's controls after that run was revoked.
it('rejects inventory when the live run is revoked before discovery resolves', async () => {
  const f = page();
  try {
    const inventory = f.driver.findElements({});
    const highlight = f.driver.highlight({ handle: 'draft', durationMs: 50 });
    const scroll = f.driver.scrollTo({ handle: 'draft' });
    f.bind({ next: null });
    await expect(inventory).rejects.toThrow(noRun);
    await expect(highlight).rejects.toThrow(noRun); await expect(scroll).rejects.toThrow(noRun);
    expect(f.draft.className).toBe(''); expect(f.scrolled).toEqual([]);
  } finally { f.dispose(); }
});

const attached = { type: 'attached', sessionId: 'frontend-1', bindToken: 'fixture-bind-1' } as const;
const bound = { type: 'bound', runId: 'run-1', expiresAt: 2000, frontendSessionId: 'frontend-1' } as const;
const voided = { type: 'voided', runId: 'run-1', status: 'interrupted', frontendSessionId: 'frontend-1' } as const;
const surface = { type: 'a2ui', version: 'v1.0', surfaceId: 'surface-1', invocationId: 'inv-surface',
  runId: 'run-1', frontendSessionId: 'frontend-1', messages: [{ version: 'v1.0', createSurface: { surfaceId: 'surface-1' } }] } as const;
const click = { type: 'invocation', invocationId: 'click-1', capabilityId: 'page.click',
  input: { handle: 'counter' }, runId: 'run-1', frontendSessionId: 'frontend-1' } as const;

it('parses attached, bound and voided controls with their exact identity and rejects a foreign attachment', () => {
  const context = { sessionId: 'frontend-1', run: null };
  expect(checkedFrontendFrame({ ...context, input: attached })).toEqual({ ok: true, type: 'attached', sessionId: 'frontend-1' });
  expect(checkedFrontendFrame({ ...context, input: bound })).toEqual({ ok: true, type: 'bound', binding: bound });
  expect(checkedFrontendFrame({ ...context, input: voided })).toEqual({ ok: true, type: 'voided', binding: voided });
  expect(checkedFrontendFrame({ ...context, input: { ...bound, frontendSessionId: 'frontend-2' } }))
    .toEqual({ ok: false, reason: 'Frontend control belongs to another attachment' });
});

it('authorizes a surface or invocation only when the run and both attachment identities agree', () => {
  const run = { runId: 'run-1', frontendSessionId: 'frontend-1' };
  const context = { sessionId: 'frontend-1', run };
  expect(checkedFrontendFrame({ ...context, input: click })).toEqual({ ok: true, type: 'invocation' });
  expect(checkedFrontendFrame({ ...context, input: surface })).toEqual({ ok: true, type: 'surface' });
  expect(checkedFrontendFrame({ ...context, input: { ...click, runId: 'run-2' } })).toEqual(foreign);
  expect(checkedFrontendFrame({ ...context, run: { ...run, frontendSessionId: 'frontend-2' }, input: click })).toEqual(foreign);
  expect(checkedFrontendFrame({ ...context, sessionId: 'frontend-2', input: click })).toEqual(foreign);
  expect(checkedFrontendFrame({ ...context, run: null, input: click })).toEqual(foreign);
  expect(checkedFrontendFrame({ ...context, input: { ...click, capabilityId: 'om_catalog_write' } }))
    .toEqual({ ok: false, reason: 'Unsupported frontend capability' });
});

it('enforces strict invocation keys, seeded UTF-8 byte limits and bounded attachment tokens', () => {
  const context = { sessionId: 'frontend-1', run: { runId: 'run-1', frontendSessionId: 'frontend-1' } };
  expect(checkedFrontendFrame({ ...context, input: { ...click, unexpected: true } })).toEqual(foreign);
  expect(checkedFrontendFrame({ ...context, input: { ...click, invocationId: 'x'.repeat(257) } })).toEqual(foreign);
  expect(checkedFrontendFrame({ ...context, input: { ...attached, bindToken: 'x'.repeat(8192) } }))
    .toEqual({ ok: true, type: 'attached', sessionId: 'frontend-1' });
  expect(checkedFrontendFrame({ ...context, input: { ...attached, bindToken: 'x'.repeat(8193) } })).toEqual(foreign);
  let seed = 1201;
  for (let trial = 0; trial < 12; trial++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const characters = 32767 + seed % 2;
    const input = 'é'.repeat(characters);
    expect(checkedFrontendFrame({ ...context, input: { ...click, input } }))
      .toEqual(characters === 32767 ? { ok: true, type: 'invocation' } : foreign);
  }
});

class FixtureSource extends EventTarget {
  closed = false;
  close() { this.closed = true; }
  raw({ data }: { data: string }) { this.dispatchEvent(new MessageEvent('message', { data })); }
  frame({ input }: { input: unknown }) { this.raw({ data: JSON.stringify(input) }); }
}

function frontend({ allowed = [] }: { allowed?: string[] } = {}) {
  const f = page();
  const sources: FixtureSource[] = [];
  const urls: URL[] = [];
  const controls: unknown[] = [];
  const errors: string[] = [];
  const answers: { url: string; body: unknown }[] = [];
  const bridge = bindPageActions({
    runtime: f.host.runtime, driver: f.driver, currentRun: f.current,
    onBound: input => { controls.push(input); }, onVoided: input => { controls.push(input); }, onSurface: ({ input }) => { controls.push(input); },
    onError: ({ error }) => { errors.push(error instanceof Error ? error.message : (error as Event).type); },
    transport: {
      baseUrl: '',
      openStream: ({ url }) => {
        const parsed = new URL(url, 'https://fixture.test');
        expect(parsed.pathname).toBe('/api/frontend-sessions/stream');
        urls.push(parsed);
        const source = new FixtureSource();
        sources.push(source);
        return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close: () => source.close() };
      },
      request: async ({ url, init }) => {
        const body = JSON.parse(String(init.body));
        answers.push({ url, body });
        const invocationId = body.invocationId as string;
        if (!allowed.includes(invocationId) || init.method !== 'POST' || !/^\/api\/frontend-sessions\/frontend-[12]\/responses$/.test(url))
          return new Response(null, { status: 403 });
        return new Response(JSON.stringify({ settled: true }), { status: 200 });
      },
    },
  });
  return { ...f, bridge, sources, urls, controls, errors, answers, close() { bridge.close(); f.dispose(); } };
}

function clickAnswer({ invocationId }: { invocationId: string }) {
  const state = { text: 'Preview', disabled: false, textTruncated: false };
  return { invocationId, ok: true, output: { clicked: 'counter', before: state, after: state, targetChanged: false } };
}

it('normalizes the stream capability query and routes validated frames to their exact observers', async () => {
  const f = frontend();
  try {
    const url = f.urls[0];
    expect([...url.searchParams.keys()]).toEqual(['capabilities']);
    const list = url.searchParams.get('capabilities')!.split(',');
    expect(list.filter(id => id.startsWith('page.')).sort()).toEqual([
      'page.click', 'page.fill', 'page.find_elements', 'page.go_back', 'page.highlight', 'page.navigate',
      'page.press_key', 'page.scroll', 'page.scroll_to', 'page.select_option', 'page.wait_for',
    ]);
    expect(list.filter(id => !id.startsWith('page.'))).toEqual([]);
    const source = f.sources[0];
    source.frame({ input: attached });
    expect(await f.bridge.ready).toEqual({ sessionId: 'frontend-1', bindToken: 'fixture-bind-1' });
    source.frame({ input: bound });
    source.frame({ input: surface });
    source.frame({ input: voided });
    expect(f.controls).toEqual([bound, surface, voided]);
  } finally { f.close(); }
});

it('blocks malformed and foreign stream frames before they can change a real control', async () => {
  const f = frontend({ allowed: ['barrier'] });
  try {
    const source = f.sources[0];
    source.frame({ input: attached });
    await f.bridge.ready;
    source.raw({ data: '{missing json' });
    source.frame({ input: { ...click, runId: 'another-run' } });
    source.frame({ input: { ...click, invocationId: 'barrier' } });
    await waitFor(() => expect(f.answers.at(-1)?.body).toEqual(clickAnswer({ invocationId: 'barrier' })));
    expect({ errors: f.errors, controls: f.controls, answers: f.answers, preview: f.output.textContent }).toEqual({
      errors: ['Invalid frontend frame', foreign.reason], controls: [],
      answers: [{ url: '/api/frontend-sessions/frontend-1/responses', body: clickAnswer({ invocationId: 'barrier' }) }], preview: '1',
    });
  } finally { f.close(); }
});

it('applies a repeated invocation once and resumes effects only on the replacement attachment', async () => {
  const f = frontend({ allowed: ['click-1', 'click-2'] });
  try {
    const old = f.sources[0];
    old.frame({ input: attached });
    await f.bridge.ready;
    old.frame({ input: click });
    old.frame({ input: click });
    await waitFor(() => expect(f.answers.map(answer => answer.url)).toEqual([
      '/api/frontend-sessions/frontend-1/responses', '/api/frontend-sessions/frontend-1/responses',
    ]));
    expect(f.output.textContent).toBe('1');
    old.dispatchEvent(new Event('error'));
    expect(f.bridge.sessionId()).toBeUndefined();
    const next = f.sources[1];
    old.frame({ input: { ...attached, sessionId: 'stale' } });
    next.frame({ input: { ...attached, sessionId: 'frontend-2', bindToken: 'fixture-bind-2' } });
    old.frame({ input: { ...attached, sessionId: 'stale' } });
    expect(f.bridge.sessionId()).toBe('frontend-2');
    await expect(f.bridge.rebind({})).resolves.toEqual({ sessionId: 'frontend-2', bindToken: 'fixture-bind-2' });
    f.bind({ next: { runId: 'run-2', frontendSessionId: 'frontend-2', expiresAt: 4000 } });
    next.frame({ input: { ...click, invocationId: 'click-2', runId: 'run-2' } });
    expect(f.errors).toEqual(['error', foreign.reason]);
    next.frame({ input: { ...click, invocationId: 'click-2', runId: 'run-2', frontendSessionId: 'frontend-2' } });
    await waitFor(() => expect(f.output.textContent).toBe('2'));
    await waitFor(() => expect(f.answers.at(-1)).toEqual({
      url: '/api/frontend-sessions/frontend-2/responses', body: clickAnswer({ invocationId: 'click-2' }),
    }));
    expect(f.bridge.sessionId()).toBe('frontend-2');
  } finally { f.close(); }
});

it('retries an outage at the first backoff deadline and stops recovery when closed', async () => {
  const f = frontend();
  try {
    f.sources[0].frame({ input: attached });
    await f.bridge.ready;
    f.sources[0].dispatchEvent(new Event('error'));
    const failed = f.sources[1];
    failed.dispatchEvent(new Event('error'));
    await waitFor(() => expect(f.host.pending()).toBe(1));
    f.host.advance({ ms: 999 });
    expect(f.sources.at(-1)).toBe(failed);
    f.host.advance({ ms: 1 });
    await waitFor(() => expect(f.sources.at(-1)).not.toBe(failed));
    const retry = f.sources.at(-1)!;
    retry.dispatchEvent(new Event('error'));
    await waitFor(() => expect(f.host.pending()).toBe(1));
    f.bridge.close();
    f.host.advance({ ms: 60000 });
    await Promise.resolve();
    expect({ token: f.bridge.bindToken(), session: f.bridge.sessionId(), last: f.sources.at(-1), closed: retry.closed }).toEqual({
      token: undefined, session: undefined, last: retry, closed: true,
    });
  } finally { f.close(); }
});

it('answers an expired invocation with the live-run refusal before the control can change', async () => {
  const f = frontend({ allowed: ['click-1'] });
  try {
    const source = f.sources[0];
    source.frame({ input: attached });
    await f.bridge.ready;
    f.host.advance({ ms: 1000 });
    source.frame({ input: click });
    await waitFor(() => expect(f.answers).toEqual([{
      url: '/api/frontend-sessions/frontend-1/responses', body: { invocationId: 'click-1', ok: false, message: noRun },
    }]));
    expect(f.output.textContent).toBe('0');
  } finally { f.close(); }
});

it('delivers a bound MCP form to the host surface observer without forwarding it downstream', async () => {
  const f = frontend();
  try {
    const source = f.sources[0];
    source.frame({ input: attached });
    await f.bridge.ready;
    const downstream: unknown[] = [];
    source.addEventListener('message', event => { downstream.push(JSON.parse((event as MessageEvent<string>).data)); });
    const resource = buildFormSurface({ uri: 'ui://fixture/connect', title: 'Connect fixture',
      fields: [{ kind: 'string', name: 'token', label: 'Token', secret: true }],
      toolName: 'integrations_request_connection', submitLabel: 'Save connection', baseParams: { __exchangeId: 'fixture-exchange' } });
    const form = { type: 'mcp-ui', runId: 'run-1', frontendSessionId: 'frontend-1', resource };
    source.frame({ input: form });
    source.frame({ input: surface });
    expect({ host: f.controls, downstream }).toEqual({ host: [form, surface], downstream: [surface] });
  } finally { f.close(); }
});

it('opens only the published dashboard account setup links', async () => {
  const f = page();
  const setup = document.createElement('div');
  setup.className = 'overview';
  setup.innerHTML = '<a href="#/addons/agent-plugins?tab=installed&account=all" data-agent-element="overview-connect-account" data-agent-role="link">Connect an account</a>'
    + '<button data-agent-element="start-sign-in">Sign in</button>';
  f.root.append(setup);
  const link = setup.querySelector('a')!;
  const clicked: string[] = [];
  link.addEventListener('click', event => { event.preventDefault(); clicked.push(link.getAttribute('href')!); });
  try {
    await f.driver.click({ handle: 'overview-connect-account' });
    expect(clicked).toEqual(['#/addons/agent-plugins?tab=installed&account=all']);
    expect(await f.driver.findElements({})).toEqual(expect.arrayContaining([expect.objectContaining({ handle: 'start-sign-in', label: 'Sign in' })]));
    await expect(f.driver.click({ handle: 'start-sign-in' })).rejects.toThrow('This control cannot be clicked by the assistant. Use the tool catalog for business actions.');
    link.setAttribute('href', '/signin');
    await expect(f.driver.click({ handle: 'overview-connect-account' })).rejects.toThrow('This control cannot be clicked by the assistant.');
    expect(clicked).toHaveLength(1);
  } finally { f.dispose(); }
});
