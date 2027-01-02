import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ByokConfig, ProviderPreset } from '@jini-ai/core/contracts/execution';
import { PROTOCOL_OPTIONS } from '@jini-ai/ui';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useHashSelection } from '../../shared/ui/hash-selection.hooks.js';
import { apiKeyField } from '../../entities/integrations/index.js';
import { readApiKeyCard, saveKey, type KeyCard, type Runtime } from '../../widgets/om-chat/index.js';

export interface ModelKeysHost { api: StudioApiPort; runtime: StudioRuntime; refresh(): void }
type Loaded = { id: string; attempt: number; key: KeyCard | null; failed: boolean };
type Notice = { id: string; ok: boolean; message: string };

/** The wire shape only steers Jini's field hints; the server takes the real one from the plugin.
    Matched against Jini's own list, so core names no plugin; any other provider gets the second, generic shape. */
function protocolFor({ id }: { id: string }): ByokConfig['protocol'] {
  return (PROTOCOL_OPTIONS.find(option => option.id === id) ?? PROTOCOL_OPTIONS[1]!).id;
}

/** The plugin decides the endpoint, so the preset is fixed-origin and offers no Base URL. */
export function providerPreset({ runtime, key }: { runtime: Runtime; key?: KeyCard | null }): ProviderPreset {
  return { id: runtime.id, title: runtime.name, protocol: protocolFor(runtime), baseUrl: '', preferredModels: [], fixedOrigin: true,
    ...(key?.card.helpUrl ? { apiKeyConsoleUrl: key.card.helpUrl } : {}) };
}

/** One provider on screen at a time. Its pasted key goes to the same store the plugin's own card used. */
export function useModelKeys({ runtimes, chosen, host }: { runtimes: readonly Runtime[]; chosen?: Runtime; host: ModelKeysHost }) {
  const [shownId, setShownId] = useState<string>();
  // Agent Plugins links here naming the provider whose key is wanted.
  const linked = useHashSelection({ page: '/ai-agents', key: 'provider' });
  const shown = runtimes.find(item => item.id === (shownId ?? linked)) ?? chosen ?? runtimes[0];
  const id = shown?.id;
  const [loaded, setLoaded] = useState<Loaded>();
  // Typed text belongs to the provider it was typed for, so switching chips never carries it across.
  const [typed, setTyped] = useState<{ id: string; value: string }>();
  const draft = typed && typed.id === id ? typed.value : '';
  const changeDraft = ({ apiKey = '' }: ByokConfig): void => { if (id) setTyped({ id, value: apiKey }); };
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [attempt, setAttempt] = useState(0);
  const saving = useRef<AbortController | null>(null);
  useEffect(() => () => saving.current?.abort(), []);
  useEffect(() => {
    const addons = host.api.addons;
    if (!id || !addons) return;
    const active = host.runtime.abort();
    readApiKeyCard({ addons, pluginId: id, signal: active.signal }).then(
      key => { if (!active.signal.aborted) setLoaded({ id, attempt, key, failed: false }); },
      () => { /* Only the active key request can display a load error. */ if (!active.signal.aborted) setLoaded({ id, attempt, key: null, failed: true }); });
    return () => active.abort();
  }, [host.api, host.runtime, id, attempt]);
  const current = loaded?.id === id ? loaded : undefined;
  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const addons = host.api.addons;
    const row = current?.key;
    const value = draft.trim();
    if (!addons || !row || !id || !value || saving.current) return;
    const controller = host.runtime.abort();
    saving.current = controller;
    setBusy(true); setNotice(undefined);
    try {
      const stored = await saveKey({ api: host.api, addons, runtime: host.runtime, row, values: { [apiKeyField(row)]: value }, signal: controller.signal });
      if (!stored.ok) throw new Error('Save unconfirmed.');
      if (controller.signal.aborted) return;
      setTyped(undefined); setNotice({ id, ok: true, message: 'Credential saved.' });
      setAttempt(count => count + 1); host.refresh();
    } catch { /* The owner can verify the saved value on reload. */ if (!controller.signal.aborted) setNotice({ id, ok: false, message: 'Save could not be confirmed. Reload the page to check status.' }); }
    finally { if (!controller.signal.aborted) { saving.current = null; setBusy(false); } }
  };
  const configured = new Set(runtimes.filter(item => item.authStatus === 'ok').map(item => item.id));
  if (current?.key?.saved && id) configured.add(id);
  const show = (preset: ProviderPreset): void => setShownId(preset.id);
  const presets = runtimes.map(runtime => providerPreset({ runtime }));
  return { shown, presets, key: current?.key, loading: !!host.api.addons && !current, failed: !host.api.addons || !!current?.failed,
    retry: () => { setLoaded(undefined); setAttempt(count => count + 1); }, draft, changeDraft, save, busy, notice: notice?.id === id ? notice : undefined, configured, show };
}
