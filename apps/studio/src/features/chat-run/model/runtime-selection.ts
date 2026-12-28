import type { AssistantProvider, AssistantSettings, AssistantSettingsStatus } from '@open-marketing/contracts';

type Runtime = NonNullable<AssistantSettingsStatus['runtimes']>[number];

/** Resolve a saved or draft model and effort against this CLI's own catalogue. */
export function runtimeModelSelection({ runtime, saved = runtime.savedSelection }: {
  runtime: Runtime; saved?: { model?: string; effort?: string };
}) {
  const model = runtime.models.find(item => item.id === saved?.model) ?? runtime.models[0];
  const efforts = model?.reasoning ?? runtime.reasoningOptions;
  const effort = efforts.find(item => item.id === saved?.effort)?.id ?? efforts[0]?.id;
  return { model: model?.id, effort };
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
