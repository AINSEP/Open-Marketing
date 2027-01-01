import { timeoutReason } from '../../../shared/api/index.js';
import { assistantSettingsStatusSchema } from "@open-marketing/contracts";
import type { AssistantSettings, AssistantSettingsStatus, Outcome } from "@open-marketing/contracts";
import type { StudioApiPort } from "../../../shared/api/index.js";
import { runtimeModelSelection, runtimeSettings } from './runtime-selection.js';
import { type ChatSession, type ProviderSelection, type RuntimeSelection, type Dependencies, isActive, type SessionStore } from './session-types.js';

export function runtimeSelectionSettings({ status, selection }: { status: AssistantSettingsStatus; selection: RuntimeSelection }): AssistantSettings | null {
  const current = status.settings;
  if ('chatBehavior' in selection) return { ...current, chatBehavior: selection.chatBehavior };
  if ('cliPermissions' in selection) return { ...current, ...selection.cliPermissions };
  if ('nativeBrowserExtension' in selection) {
    const { runtimeId, enabled } = selection.nativeBrowserExtension;
    return { ...current, nativeBrowserExtensions: { [runtimeId]: enabled } };
  }
  if ('cliProviderKey' in selection) return { ...current, cliProviderKeys: toggledProviderKeys({ current, ...selection.cliProviderKey }) };
  const provider = selection.provider ?? (current.mode === 'cli' ? 'cli:' + current.runtimeId : current.provider);
  return provider ? runtimeSettings({ status, provider, model: selection.model ?? current.model, effort: selection.effort }) : null;
}

/** Only the edited runtime is sent; the server merges per runtime, and an empty list clears it. */
function toggledProviderKeys({ current, runtimeId, provider, shared }: { current: AssistantSettings; runtimeId: string; provider: string; shared: boolean }) {
  const others = (current.cliProviderKeys?.[runtimeId] ?? []).filter(item => item !== provider);
  return { [runtimeId]: shared ? [...others, provider] : others };
}

function discoveredSelection({ selection, runtime }: { selection: ProviderSelection; runtime: NonNullable<AssistantSettingsStatus['runtimes']>[number] }): ProviderSelection {
  const { model, effort } = runtimeModelSelection({ runtime });
  return model ? { provider: selection.provider, model, effort } : selection;
}

export function createPreferences(required: Pick<Dependencies, 'api' | 'runtime'>, { store, lifetime, secureFailure }: {
  store: SessionStore;
  lifetime: AbortController;
  secureFailure(input: { message: string }): void;
}) {
  const { update } = store;
  let settingsSave: Promise<boolean> | null = null;
  let runtimeSelectionAttempted = false;
  let settingsRevision = 0;
  let providerSelectionRevision = 0;
  let settingsController: AbortController | null = null;
  async function refreshRuntime(input: { rescan?: boolean } = {}): Promise<AssistantSettingsStatus | null> {
    if (!input.rescan && settingsSave) await settingsSettled();
    if (store.disposed || !required.api.settings) return null;
    settingsController?.abort(); const controller = required.runtime.abort(); settingsController = controller;
    if (input.rescan) return readScannedRuntime({ signal: controller.signal });
    const read = await readRuntimeSettings({ signal: controller.signal });
    return read ? store.state.settings : null;
  }
  /** Discovery can proceed during a save. Only an uncontested read may replace the saved selection. */
  async function readScannedRuntime({ signal }: { signal: AbortSignal }): Promise<AssistantSettingsStatus | null> {
    const revision = settingsRevision;
    const saving = store.state.settingsPending;
    const status = await fetchRuntimeSettings({ signal, refresh: true });
    if (store.disposed || signal.aborted || !status) return null;
    if (!saving && revision === settingsRevision) update({ settings: status });
    return status;
  }
  /** True unless the save in progress failed; the failure sets the notice the sender sees. */
  async function settingsSettled(): Promise<boolean> {
    let saved = true;
    while (settingsSave) saved = await settingsSave;
    return saved;
  }
  /** Discovery is a read-only wait before accepting a message; never retry run POSTs. */
  function runtimePending(): boolean {
    const settings = store.state.settings?.settings;
    if (settings?.mode !== 'cli') return false;
    const runtime = store.state.settings?.runtimes?.find(item => item.runtimeId === settings.runtimeId && item.provider === settings.provider);
    return runtime?.discoveryPending === true;
  }
  async function readRuntimeSettings(input: { signal: AbortSignal }): Promise<boolean> {
    if (store.state.settingsPending) return settingsSettled();
    const revision = settingsRevision;
    const status = await fetchRuntimeSettings(input);
    if (store.disposed || input.signal.aborted) return false;
    if (revision !== settingsRevision || store.state.settingsPending) return true;
    if (!status) return false;
    update({ settings: status }); return true;
  }
  async function fetchRuntimeSettings(input: { signal: AbortSignal; refresh?: boolean; prefer?: string }): Promise<AssistantSettingsStatus | null> {
    const result = await required.api.settings?.(input);
    const parsed = result?.ok && assistantSettingsStatusSchema.safeParse(result.value);
    return parsed && parsed.success ? parsed.data : null;
  }
  /** Name the picked CLI on the settings read, so the server probes it next. */
  function preferredRead({ selection }: { selection: ProviderSelection }): { prefer?: string } {
    const prefer = store.state.settings?.runtimes?.find(item => item.id === selection.provider)?.runtimeId;
    return prefer ? { prefer } : {};
  }
  function discoveredRuntime(status: AssistantSettingsStatus, selection: ProviderSelection) {
    return status.runtimes?.find(item => item.id === selection.provider);
  }
  /** Resolve a picker placeholder against current discovery before submitting a concrete model. */
  async function resolveDiscoveredRuntime({ selection, selectionRevision }: { selection: ProviderSelection; selectionRevision: number }): Promise<AssistantSettings | null> {
    const deadline = required.runtime.abort();
    const signal = AbortSignal.any([lifetime.signal, deadline.signal]);
    const timer = required.runtime.timers.schedule({ delayMs: 20000, callback: () => deadline.abort(timeoutReason()) });
    try {
      return await pollDiscoveredRuntime({ selection, selectionRevision, signal });
    } catch (error) {
      if (!signal.aborted) throw error;
      return null;
    } finally { required.runtime.timers.cancel({ handle: timer }); }
  }
  async function pollDiscoveredRuntime({ selection, selectionRevision, signal }: { selection: ProviderSelection; selectionRevision: number; signal: AbortSignal }): Promise<AssistantSettings | null> {
    while (!signal.aborted && selectionRevision === providerSelectionRevision) {
      const status = await fetchRuntimeSettings({ signal, ...preferredRead({ selection }) });
      if (!status || signal.aborted) return null;
      const runtime = discoveredRuntime(status, selection);
      if (!runtime) return null;
      if (!runtime.discoveryPending) return runtimeSettings({ status, ...discoveredSelection({ selection, runtime }) });
      await required.runtime.timers.wait({ delayMs: 1000, signal });
    }
    return null;
  }
  async function runtimeSettled(input: { signal?: AbortSignal }): Promise<boolean> {
    const deadline = required.runtime.abort();
    const signal = AbortSignal.any([input.signal ?? lifetime.signal, lifetime.signal, deadline.signal]);
    const timer = required.runtime.timers.schedule({ delayMs: 20000, callback: () => deadline.abort(timeoutReason()) });
    try { return await awaitRuntime({ signal }); }
    finally { required.runtime.timers.cancel({ handle: timer }); }
  }
  async function awaitRuntime(input: { signal: AbortSignal }): Promise<boolean> {
    update({ notice: 'Checking your AI tools. Your message will send when ready.', secureNotice: 'Checking your AI tools. Your message will send when ready.' });
    while (!input.signal.aborted && runtimePending()) {
      await required.runtime.timers.wait({ delayMs: 1000, signal: input.signal });
      if (input.signal.aborted) break;
      if (!(await readRuntimeSettings(input))) return refuseRuntime();
    }
    if (store.disposed) return false;
    if (input.signal.aborted || !store.state.settings?.ready) return refuseRuntime();
    update({ secureNotice: undefined }); return true;
  }
  function refuseRuntime(): false {
    secureFailure({ message: 'AI tools are not ready yet. Your draft is still here. Check the runtime picker and try again.' });
    return false;
  }
  function runtimeSaveFailure({ previous }: { previous: AssistantSettingsStatus }): false {
    if (!store.disposed) update({ settings: previous, notice: 'Assistant selection could not be saved.' });
    return false;
  }
  function finishRuntimeSave(input: { selection: RuntimeSelection; previous: AssistantSettingsStatus; result: Outcome<AssistantSettingsStatus> }): boolean {
    if (store.disposed) return false;
    const parsed = input.result.ok && assistantSettingsStatusSchema.safeParse(input.result.value);
    if (!parsed || !parsed.success) return runtimeSaveFailure(input);
    if ('chatBehavior' in input.selection) {
      // The run may have settled while the preference write was in flight.
      update({ settings: parsed.data });
      return true;
    }
    update({ settings: parsed.data, turnOutcome: undefined, notice: parsed.data.ready ? 'Assistant selection saved.' : 'Selected runtime is unavailable. Review its reason in the picker.' });
    return true;
  }
  function needsModel(selection: RuntimeSelection): selection is ProviderSelection {
    return selection.model === 'unavailable' && selection.provider !== undefined;
  }
  async function saveRuntimeSettings(input: { save: NonNullable<StudioApiPort['setSettings']>; selection: RuntimeSelection; after: Promise<boolean> | null; selectionRevision: number; ifUnset?: boolean }): Promise<boolean> {
    if (input.after && !await input.after && !input.selection.provider) return false;
    const previous = store.state.settings;
    if (store.disposed || !previous) return false;
    const { selection } = input;
    const needsDiscovery = needsModel(selection);
    const settings = needsDiscovery
      ? await resolveDiscoveredRuntime({ selection, selectionRevision: input.selectionRevision }) : runtimeSelectionSettings({ status: previous, selection });
    if (needsDiscovery && input.selectionRevision !== providerSelectionRevision) return false;
    if (!settings) return runtimeSaveFailure({ previous });
    return persistRuntimeSelection({ ...input, previous, settings });
  }
  async function persistRuntimeSelection(input: { selection: RuntimeSelection; save: NonNullable<StudioApiPort['setSettings']>; previous: AssistantSettingsStatus; settings: AssistantSettings; ifUnset?: boolean }): Promise<boolean> {
    if (store.disposed) return false;
    const { previous, settings } = input;
    settingsRevision++;
    const chatBehavior = settings.chatBehavior
      ? { ...previous.settings.chatBehavior, ...settings.chatBehavior } : previous.settings.chatBehavior;
    update({ settingsPending: true, settings: input.ifUnset ? previous : { ...previous, settings: { ...settings, chatBehavior } } });
    try {
      // Only send the preferences being edited. Other tabs may have changed the saved values.
      const patch = { ...settings };
      if ('chatBehavior' in input.selection) {
        delete patch.fullCliAccess;
        delete patch.cliCapabilities;
        delete patch.nativeBrowserExtensions;
        delete patch.cliProviderKeys;
      } else delete patch.chatBehavior;
      const result = await input.save({ settings: patch, ifUnset: input.ifUnset,
        ...('chatBehavior' in input.selection ? { behaviorOnly: true } : {}) });
      return finishRuntimeSave({ selection: input.selection, previous, result });
    } catch { return runtimeSaveFailure({ previous }); }
  }
  function defaultAllowed(settings: AssistantSettings) { return !runtimeSelectionAttempted && settings.mode === 'sandbox'; }
  const picker: Pick<ChatSession, 'selectRuntime'> = {
    /** Save the picker choices in order so a slow runtime write cannot swallow the next model. */
    async selectRuntime(input, { ifUnset } = {}) {
      if (store.disposed || !required.api.setSettings || !store.state.settings) return false;
      if (isActive({ status: store.state.status }) && !('chatBehavior' in input)) return false;
      if (ifUnset && !defaultAllowed(store.state.settings.settings)) return false;
      runtimeSelectionAttempted = true;
      if (input.provider !== undefined) providerSelectionRevision++;
      const pending = saveRuntimeSettings({ save: required.api.setSettings, selection: input, after: settingsSave, selectionRevision: providerSelectionRevision, ifUnset });
      settingsSave = pending;
      return finishSelection(pending);
    },
  };
  async function finishSelection(pending: Promise<boolean>) {
      try { return await pending; }
      finally {
        if (settingsSave === pending) {
          settingsSave = null;
          if (store.state.settingsPending) update({ settingsPending: false });
        }
      }
  }
  return { ...picker, refreshRuntime, settingsSettled, runtimePending, runtimeSettled,
    saving: () => settingsSave !== null, dispose: () => settingsController?.abort() };
}
