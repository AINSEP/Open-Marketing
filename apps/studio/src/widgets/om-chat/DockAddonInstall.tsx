import { useT, type ExtEventRenderProps } from '@jini-ai/chat/react';
import { addonInstallActivitySchema, type InstallActivity } from '../../features/chat-run/index.js';

export function DockAddonInstall({ events, runStreaming }: ExtEventRenderProps) {
  const t = useT();
  const receipt = addonInstallActivitySchema.safeParse(events.at(-1));
  if (!receipt.success) return null;
  const label = installStatus({ receipt: receipt.data, runStreaming, t });
  return <div className="jini-notice" role="status" aria-label={t('Add-on install')}>{label}</div>;
}

function installStatus({ receipt, runStreaming, t }: {
  receipt: InstallActivity; runStreaming: boolean; t: ReturnType<typeof useT>;
}) {
  if (receipt.status === 'installed' && receipt.name) return t('Installed {name}', { name: receipt.name });
  if (receipt.status === 'requested' && runStreaming) return t('Install requested');
  return t('Add-on install was not confirmed.');
}
