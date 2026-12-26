import type { ToolCall } from '@open-marketing/contracts';
import { useT } from '@jini-ai/ui';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import type { BrowserBackendForm, BrowserDriverSettingField, BrowserOwnerState } from '@open-marketing/contracts';
import type { BrowserCommand, StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useHashSelection } from '../../../shared/ui/hash-selection.hooks.js';
import { useBrowserBackends } from '../../../shared/api/browser-backends.hooks.js';

export type BrowserPageProps = { api: StudioApiPort; runtime: StudioRuntime; handoffOperationId?: string };
type SiteMode = 'read' | 'block';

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

const unread = 'Browser unavailable.';

type Command = BrowserCommand | { kind: 'stop' } | { kind: 'resume' } | { kind: 'handback'; tabId: string } | { kind: 'remove-posting-account'; origin: string };

export async function stopBrowser({ api, runtime, signal }: BrowserPageProps & { signal?: AbortSignal }): Promise<boolean> {
  const result = await api.tool?.({ call: { name: 'om_browser_stop', operationId: runtime.ids.next({}), input: {} }, signal });
  return result?.ok === true && result.value.status === 'completed';
}

function controlTool({ command }: { command: Command }): Omit<ToolCall, 'operationId' | 'name'> & { name: 'om_browser_settings' | 'om_browser_handoff' | 'om_browser_posting_account_set' } | undefined {
  switch (command.kind) {
    case 'resume': return { name: 'om_browser_settings', input: { op: 'resume' } };
    case 'remove-posting-account': return { name: 'om_browser_posting_account_set', input: { origin: command.origin, account: null } };
    case 'handback': return { name: 'om_browser_handoff', input: { op: 'resume', tabId: command.tabId } };
    default: return undefined;
  }
}

function failureText(required: { command: Command }): string {
  return required.command.kind === 'backend' ? 'Could not save. Check the settings and try again.' : 'That did not work. The page shows the latest state.';
}

/** Browser page state: one owner action at a time, except Stop all, which always runs. Every command re-reads state.
 * @example useBrowserPage({ api, runtime }) */
export function useBrowserPage(required: BrowserPageProps) {
  const t = useT();
  const { api, runtime, handoffOperationId } = required;
  const [state, setState] = useState<BrowserOwnerState | null>(null);
  const backends = useBrowserBackends({ api });
  const [form, setForm] = useState<BrowserBackendForm | null>(null);
  const [formLoading, setFormLoading] = useState(false);
  const [picked, setPicked] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [site, setSite] = useState<{ url: string; mode: SiteMode }>({ url: '', mode: 'read' });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const activeForm = useRef<AbortController | null>(null);
  const stateRead = useRef(0);
  const seenHandoff = useRef(handoffOperationId);
  const working = useRef(false);
  const ready = state !== null;
  const handoffTab = useHashSelection({ page: 'browser', key: 'handoff' });
  const handbackRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!busy && handoffTab) handbackRef.current?.focus();
  }, [busy, handoffTab, state]);
  useEffect(() => {
    const controller = runtime.abort();
    active.current = controller;
    void refresh({ signal: controller.signal, pick: true }).then(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => { controller.abort(); active.current = null; working.current = false; };
  }, [api, runtime]);
  useEffect(() => {
    const controller = active.current;
    if (!controller || busy || handoffOperationId === seenHandoff.current) return;
    seenHandoff.current = handoffOperationId;
    if (handoffOperationId) void refresh({ signal: controller.signal, pick: !ready });
  }, [handoffOperationId, busy, ready]);

  async function choose(input: { pluginId: string; signal: AbortSignal }) {
    activeForm.current?.abort();
    const controller = runtime.abort();
    activeForm.current = controller;
    const signal = AbortSignal.any([input.signal, controller.signal]);
    setPicked(input.pluginId);
    setForm(null);
    setValues({});
    setFormLoading(Boolean(input.pluginId));
    const next = await readForm({ api, runtime, pluginId: input.pluginId, signal }).catch(() => { /* A missing form leaves the browser setup unavailable. */ return null; });
    if (signal.aborted) return;
    setForm(next);
    setValues(next?.values ?? {});
    setFormLoading(false);
  }
  /** A handoff can arrive during an owner command. Apply only the latest state read. */
  async function refresh(input: { signal: AbortSignal; pick: boolean }) {
    const read = ++stateRead.current;
    const next = await api.browserState?.({ signal: input.signal }).catch(() => { /* A failed refresh does not replace the last browser state. */ return undefined; });
    if (input.signal.aborted || read !== stateRead.current) return;
    if (!next?.ok) { setError(unread); return; }
    setError(current => current === unread ? '' : current);
    setState(next.value);
    if (input.pick) void choose({ pluginId: next.value.settings.backendPluginId ?? '', signal: input.signal });
  }
  /** Reads the page again after a failed state read; nothing is sent to the browser. */
  async function reload() {
    const controller = active.current;
    if (!controller || busy) return;
    setBusy(true);
    await refresh({ signal: controller.signal, pick: true });
    if (!controller.signal.aborted) setBusy(false);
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
    const completed = await invokeCommand({ ...input, signal: controller.signal }).catch(() => { /* The failed-command branch keeps the existing user-facing recovery. */ return false; });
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
    if (formLoading) return;
    void command({ command: { kind: 'backend', body: { backendPluginId: picked || null, ...(form && { values }) } } });
  }
  function pick({ value: pluginId }: { value: string }) {
    const controller = active.current;
    if (controller && !busy) void choose({ pluginId, signal: controller.signal });
  }
  const settings = state?.settings;
  const stopped = settings?.stopped ?? false;
  const effectiveId = state?.effectiveBackend ? state.effectiveBackend.backendPluginId : settings?.backendPluginId;
  const options = (backends ?? []).map(item => ({ value: item.pluginId, label: item.label }));
  const effectiveOption = options.find(item => item.value === effectiveId);
  const backend = effectiveId ? effectiveOption?.label ?? (form?.pluginId === effectiveId ? form.label : effectiveId) : '';
  if (effectiveId && !effectiveOption) options.unshift({ value: effectiveId, label: backend });
  const tabs = (state?.tabs ?? []).map(tab => ({ tab, stopped, focusRef: tab.tabId === handoffTab && tab.controller === 'user' ? handbackRef : undefined, handle: handle({ prefix: 'browser-handoff', value: tab.tabId }), onToggle: () => { void command({ command: tab.controller === 'user' ? { kind: 'handback', tabId: tab.tabId } : { kind: 'handoff', body: { tabId: tab.tabId, op: 'take_over' } } }); } }));
  const sites = Object.entries(settings?.sites ?? {}).sort(([a], [b]) => a.localeCompare(b))
    .map(([origin, mode]) => ({ origin, mode, handle: handle({ prefix: 'browser-site-remove', value: origin }), onRemove: () => { void command({ command: { kind: 'sites', body: { url: origin, mode: 'allow' } } }); } }));
  const postingAccounts = Object.entries(state?.postingAccounts ?? {}).sort(([a], [b]) => a.localeCompare(b))
    .map(([origin, account]) => ({ origin, account, busy, onRemove: () => { void command({ command: { kind: 'remove-posting-account', origin } }); } }));
  const fields = visibleFields({ form }).map((field: BrowserDriverSettingField) => {
    const onValueChange = ({ value }: { value: string }) => setValues(current => ({ ...current, [field.name]: value }));
    return { field, value: values[field.name] ?? '', handle: handle({ prefix: 'browser-field', value: field.name }),
      onValueChange, onChange: (event: ChangeEvent<HTMLInputElement>) => onValueChange({ value: event.currentTarget.value }) };
  });
  return {
    busy, error: error && t(error), retry: error === unread ? reload : undefined, ready, stopped, backend, backends, tabs, sites, postingAccounts,
    onStop: () => { void command({ command: { kind: 'stop' } }); }, onResume: () => { void command({ command: { kind: 'resume' } }); },
    siteForm: { url: site.url, mode: site.mode, onSubmit: addSite, options: [{ value: 'read', label: t('Read only') }, { value: 'block', label: t('Blocked') }],
      onUrl: (event: ChangeEvent<HTMLInputElement>) => { const url = event.target.value; setSite(current => ({ ...current, url })); },
      onMode: ({ value }: { value: string }) => { if (!busy) setSite(current => ({ ...current, mode: value === 'block' ? 'block' : 'read' })); } },
    backendForm: { options: [{ value: '', label: t('None') }, ...options],
      picked, formLoading, fields, onPick: pick, onSubmit: saveBackend },
  };
}

/** Hidden settings still round-trip in saved values. The plug-in decides which fields to expose. */
function visibleFields({ form }: { form: BrowserBackendForm | null }) {
  return form?.fields.filter(field => !field.hidden) ?? [];
}
export type BrowserPageModel = ReturnType<typeof useBrowserPage>;
export type BrowserTabRow = BrowserPageModel['tabs'][number];
export type BrowserPostingAccountRow = BrowserPageModel['postingAccounts'][number];
export type BrowserSiteRow = BrowserPageModel['sites'][number];
export type BrowserFieldRow = BrowserPageModel['backendForm']['fields'][number];
