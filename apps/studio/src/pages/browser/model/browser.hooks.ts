import type { ToolCall } from '@open-marketing/contracts';
import { useT } from '@jini-ai/ui';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import type { BrowserBackendForm, BrowserBackendList, BrowserDriverSettingField, BrowserOwnerState } from '@open-marketing/contracts';
import type { BrowserCommand, StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

export type BrowserPageProps = { api: StudioApiPort; runtime: StudioRuntime };
type Loaded = { state: BrowserOwnerState; backends: BrowserBackendList['items'] };
type SiteMode = 'read' | 'block';
type FieldEvent = ChangeEvent<HTMLInputElement | HTMLSelectElement>;

/** State and the backend list in one read; null when the server has no browser routes. */
async function readPage(required: BrowserPageProps & { signal: AbortSignal }): Promise<Loaded | null> {
  const [state, backends] = await Promise.all([required.api.browserState?.({ signal: required.signal }), required.api.browserBackends?.({ signal: required.signal })]);
  if (!state?.ok) return null;
  return { state: state.value, backends: backends?.ok ? backends.value.items : [] };
}

/** Declared fields and saved values for one backend plugin; none picked means no form. */
async function readForm(required: BrowserPageProps & { pluginId: string; signal: AbortSignal }): Promise<BrowserBackendForm | null> {
  if (!required.pluginId) return null;
  const form = await required.api.browserBackend?.({ pluginId: required.pluginId, signal: required.signal });
  return form?.ok ? form.value : null;
}

/** Jini element handles are lowercase words joined by dashes; origins, tab IDs and field names are folded to fit. */
function handle(required: { prefix: string; value: string }): string {
  const slug = required.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return required.prefix + '-' + (slug || 'item');
}

type Command = BrowserCommand | { kind: 'stop' } | { kind: 'resume' } | { kind: 'handback'; tabId: string };

export async function stopBrowser({ api, runtime, signal }: BrowserPageProps & { signal?: AbortSignal }): Promise<boolean> {
  const result = await api.tool?.({ call: { name: 'om_browser_stop', operationId: runtime.ids.next({}), input: {} }, signal });
  return result?.ok === true && result.value.status === 'completed';
}

function controlTool({ command }: { command: Command }): Omit<ToolCall, 'operationId' | 'name'> & { name: 'om_browser_settings' | 'om_browser_handoff' } | undefined {
  switch (command.kind) {
    case 'resume': return { name: 'om_browser_settings', input: { op: 'resume' } };
    case 'handback': return { name: 'om_browser_handoff', input: { op: 'resume', tabId: command.tabId } };
    default: return undefined;
  }
}

function failureText(required: { command: Command }): string {
  return required.command.kind === 'backend' ? 'Could not save. Check the settings and try again.' : 'That did not work. The page shows the latest state.';
}

function backendName(required: { loaded: Loaded | null }): string {
  const pluginId = required.loaded?.state.settings.backendPluginId;
  if (!pluginId) return '';
  return required.loaded?.backends.find(item => item.pluginId === pluginId)?.label ?? pluginId;
}

/** Browser page state: one owner action at a time, except Stop all, which always runs. Every command re-reads state.
 * @example useBrowserPage({ api, runtime }) */
export function useBrowserPage(required: BrowserPageProps) {
  const t = useT();
  const { api, runtime } = required;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [form, setForm] = useState<BrowserBackendForm | null>(null);
  const [picked, setPicked] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [site, setSite] = useState<{ url: string; mode: SiteMode }>({ url: '', mode: 'read' });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const working = useRef(false);
  useEffect(() => {
    const controller = runtime.abort();
    active.current = controller;
    void refresh({ signal: controller.signal, pick: true }).then(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => { controller.abort(); active.current = null; working.current = false; };
  }, [api, runtime]);

  async function choose(input: { pluginId: string; signal: AbortSignal }) {
    setPicked(input.pluginId);
    const next = await readForm({ api, runtime, ...input }).catch(() => null);
    if (input.signal.aborted) return;
    setForm(next);
    setValues(next?.values ?? {});
  }
  /** A failed read stays visible; a cancelled mount never updates state. */
  async function refresh(input: { signal: AbortSignal; pick: boolean }) {
    try {
      const next = await readPage({ api, runtime, signal: input.signal });
      if (input.signal.aborted) return;
      if (!next) { setError('Browser unavailable.'); return; }
      setLoaded(next);
      if (input.pick) await choose({ pluginId: next.state.settings.backendPluginId ?? '', signal: input.signal });
    } catch { if (!input.signal.aborted) setError('Browser unavailable.'); }
  }
  async function invokeCommand({ command, signal }: { command: Command; signal: AbortSignal }): Promise<boolean> {
    if (command.kind === 'stop') return stopBrowser({ api, runtime, signal });
    if (command.kind === 'sites' || command.kind === 'backend' || command.kind === 'handoff')
      return (await api.browserCommand?.({ command, signal }))?.ok ?? false;
    const tool = controlTool({ command })!;
    const result = await api.tool?.({ call: { ...tool, operationId: runtime.ids.next({}) }, signal });
    return result?.ok === true && result.value.status === 'completed';
  }
  async function command(input: { command: Command }) {
    const controller = active.current;
    const stop = input.command.kind === 'stop';
    if (!controller || (!stop && (busy || working.current))) return false;
    if (!stop) { working.current = true; setBusy(true); }
    setError('');
    const completed = await invokeCommand({ ...input, signal: controller.signal }).catch(() => false);
    if (controller.signal.aborted) return false;
    if (!completed) setError(failureText(input));
    await refresh({ signal: controller.signal, pick: false });
    if (!stop && !controller.signal.aborted) { working.current = false; setBusy(false); }
    return completed && !controller.signal.aborted;
  }
  function addSite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!site.url.trim()) return;
    void command({ command: { kind: 'sites', body: { url: site.url.trim(), mode: site.mode } } }).then(saved => { if (saved) setSite(current => ({ ...current, url: '' })); });
  }
  function saveBackend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void command({ command: { kind: 'backend', body: { backendPluginId: picked || null, ...(picked && { values }) } } });
  }
  function pick({ value: pluginId }: { value: string }) {
    const controller = active.current;
    if (controller && !busy) void choose({ pluginId, signal: controller.signal });
  }
  const settings = loaded?.state.settings;
  const tabs = (loaded?.state.tabs ?? []).map(tab => ({ tab, handle: handle({ prefix: 'browser-handoff', value: tab.tabId }), onToggle: () => { void command({ command: tab.controller === 'user' ? { kind: 'handback', tabId: tab.tabId } : { kind: 'handoff', body: { tabId: tab.tabId, op: 'take_over' } } }); } }));
  const sites = Object.entries(settings?.sites ?? {}).sort(([a], [b]) => a.localeCompare(b))
    .map(([origin, mode]) => ({ origin, mode, handle: handle({ prefix: 'browser-site-remove', value: origin }), onRemove: () => { void command({ command: { kind: 'sites', body: { url: origin, mode: 'allow' } } }); } }));
  const fields = (form?.fields ?? []).map((field: BrowserDriverSettingField) => ({ field, value: values[field.name] ?? '', handle: handle({ prefix: 'browser-field', value: field.name }),
    onChange: (event: FieldEvent) => { const value = event.target.value; setValues(current => ({ ...current, [field.name]: value })); } }));
  return {
    busy, error: error && t(error), ready: loaded !== null, stopped: settings?.stopped ?? false, backend: backendName({ loaded }), tabs, sites,
    onStop: () => { void command({ command: { kind: 'stop' } }); }, onResume: () => { void command({ command: { kind: 'resume' } }); },
    siteForm: { url: site.url, mode: site.mode, onSubmit: addSite, options: [{ value: 'read', label: t('Read only') }, { value: 'block', label: t('Blocked') }],
      onUrl: (event: ChangeEvent<HTMLInputElement>) => { const url = event.target.value; setSite(current => ({ ...current, url })); },
      onMode: ({ value }: { value: string }) => { if (!busy) setSite(current => ({ ...current, mode: value === 'block' ? 'block' : 'read' })); } },
    backendForm: { options: [{ value: '', label: t('None') }, ...(loaded?.backends ?? []).map(item => ({ value: item.pluginId, label: item.label }))],
      picked, label: form?.label ?? '', fields, onPick: pick, onSubmit: saveBackend },
  };
}
export type BrowserPageModel = ReturnType<typeof useBrowserPage>;
export type BrowserTabRow = BrowserPageModel['tabs'][number];
export type BrowserSiteRow = BrowserPageModel['sites'][number];
export type BrowserFieldRow = BrowserPageModel['backendForm']['fields'][number];
