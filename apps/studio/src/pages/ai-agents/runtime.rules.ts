import type { AgentDiagnostic, ExecutionCardAgent } from '@jini-ai/core/contracts/execution';
import type { I18nContextValue } from '@jini-ai/ui';
import type { AssistantSettings } from '@open-marketing/contracts';
import { pickerId, type Runtime } from '../../widgets/om-chat/index.js';

type RuntimeLabels = { runtime: Runtime; t: I18nContextValue['t'] };

export function canStartRuntime({ runtime }: { runtime: Runtime; settings?: AssistantSettings }) {
  return runtime.available && !runtime.discoveryPending && runtime.authStatus !== 'missing'
    && (runtime.mode !== 'cli' || runtime.installed === true && Boolean(runtime.runtimeId) && Boolean(runtime.provider));
}

function runtimePolicyLimited({ runtime, settings }: { runtime: Runtime; settings?: AssistantSettings }) {
  return runtime.fullAccessOnly === true && (settings?.fullCliAccess === false
    || Object.values(settings?.cliCapabilities ?? {}).includes(false));
}

export function readinessLabel({ runtime, settings, t }: RuntimeLabels & { settings?: AssistantSettings }) {
  if (runtime.discoveryPending) return t('Scanning…');
  if (runtimePolicyLimited({ runtime, settings })) return t('Requires Full CLI access');
  return canStartRuntime({ runtime, settings }) && runtime.models.length ? t('Ready') : t('Unavailable');
}

export function cliDiagnostic({ runtime, t }: RuntimeLabels): AgentDiagnostic | undefined {
  const detail = runtime.diagnostic;
  if (runtime.discoveryPending) return undefined;
  if (runtime.installed === undefined) return { reason: 'auth-unknown', severity: 'info', message: t('Installation unknown'), detail };
  if (!runtime.installed) return { reason: 'not-on-path', severity: 'warning', message: t('Not installed'), detail };
  if (runtime.authStatus === 'missing') return { reason: 'auth-missing', severity: 'warning',
    message: t('Sign in using this CLI on the agent host, then rescan.'), detail };
  return undefined;
}

export function cliCard({ runtime, t, settings }: RuntimeLabels & { settings?: AssistantSettings }): ExecutionCardAgent {
  const diagnostic = cliDiagnostic({ runtime, t });
  return {
    id: pickerId({ runtime }), label: runtime.name, installed: runtime.installed === true,
    authStatus: runtime.discoveryPending ? 'unknown' : runtime.authStatus, authMessage: runtime.diagnostic,
    models: runtime.models, reasoningOptions: runtime.reasoningOptions, supportsCustomModel: false,
    badges: [readinessLabel({ runtime, settings, t }), ...cliFacts({ runtime, t })],
    diagnostics: diagnostic ? [diagnostic] : undefined,
    description: diagnostic ? undefined : runtime.diagnostic ?? '',
  };
}

// Jini's card line already says Installed (or the version), so only the sign-in fact is added here.
function cliFacts({ runtime, t }: RuntimeLabels) {
  if (runtime.discoveryPending || !runtime.installed) return [];
  return runtime.authStatus === 'ok' ? [t('Signed in')] : [];
}

export function modelStatusLabel({ runtime, t }: RuntimeLabels) {
  if (runtime.discoveryPending) return t('Scanning…');
  if (runtime.authStatus === 'missing') return t('Disconnected');
  if (runtime.authStatus === 'unknown') return t('Connection status unknown');
  return readinessLabel({ runtime, t });
}

export function pluginSetupHref({ id }: { id: string }) {
  return '#/addons/agent-plugins?tab=installed&setup=' + encodeURIComponent(id);
}

/** A runtime's models as picker options. The sample preview also translates their labels. */
export function modelOptions({ models, t }: { models: Runtime['models']; t?: I18nContextValue['t'] }) {
  return models.map(model => ({ value: model.id, label: t ? t(model.label) : model.label }));
}
