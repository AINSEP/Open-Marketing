import type { AssistantProvider, AssistantSettings, AssistantSettingsStatus } from '@open-marketing/contracts';

export type RuntimeSelection = { provider: AssistantProvider; model: string; effort?: string; sandbox?: never }
  | { provider?: never; model?: never; effort: string; sandbox?: never }
  | { sandbox: true; provider?: never; model?: never; effort?: never };

export function selectedRuntimeSettings(required: { status: AssistantSettingsStatus; selection: RuntimeSelection }): AssistantSettings | null {
  const { selection, status } = required;
  if (selection.sandbox) return { mode: 'sandbox', model: 'sandbox', connectionId: null };
  const current = status.settings;
  const provider = selection.provider ?? (current.mode === 'cli' ? 'cli:' + current.runtimeId : current.provider);
  return provider ? runtimeSettings({ status, provider, model: selection.model ?? current.model, effort: selection.effort }) : null;
}

/** Validate against the current server catalogue before saving; no credentials or effects.
 * @complexity O(r+m+e), r <=32, m <=64, e <=8. Invalid selections return null.
 */
export function runtimeSettings(required: { status: AssistantSettingsStatus; provider: AssistantProvider; model: string; effort?: string }): AssistantSettings | null {
  const runtime = required.status.runtimes?.find(item => item.id === required.provider);
  if (!runtime) return null;
  const model = runtime.models.find(item => item.id === required.model);
  if (!model && !(runtime.mode === 'cli' && !runtime.available && required.model === 'unavailable')) return null;
  const efforts = model?.reasoning ?? runtime.reasoningOptions;
  if (required.effort && !efforts.some(item => item.id === required.effort)) return null;
  const effort = required.effort ? { effort: required.effort } : {};
  if (runtime.mode === 'cli') return { mode: 'cli', runtimeId: runtime.runtimeId, provider: runtime.provider, model: model?.id ?? 'unavailable',
    connectionId: null, ...effort };
  return { mode: 'model', provider: required.provider, model: model!.id,
    connectionId: required.provider === required.status.settings.provider ? required.status.settings.connectionId : null,
    ...effort };
}
