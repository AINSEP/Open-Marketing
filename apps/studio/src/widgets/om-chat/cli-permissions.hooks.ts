import type { ChatPermissionsPort } from '@jini-ai/chat/react';
import type { AssistantDockBinding } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';
import { useContext } from 'react';
import { DockHost } from './dock-host.hooks.js';

const capabilities = [
  { key: 'shell', label: 'Terminal commands', description: 'Run tools and scripts in a terminal.' },
  { key: 'fileWrite', label: 'File editing', description: 'Create and edit local files.' },
  { key: 'userMcp', label: 'Personal MCP servers', description: 'Use the MCP servers configured in your CLI.' },
  { key: 'subagents', label: 'Subagents', description: 'Delegate work to other agents.' },
  { key: 'userSettings', label: 'Personal CLI settings', description: 'Load your skills, hooks and plugins.' },
  { key: 'web', label: 'Web tools', description: 'Use the native web fetch and search tools.' },
  { key: 'workflows', label: 'Workflows', description: 'Use native scheduled tasks and worktrees.' },
  { key: 'loginEnvironment', label: 'Login shell environment', description: 'Use your shell environment and PATH.' },
] as const;

/** Read and save the server-owned preferences with Jini's existing settings panel. */
export const useCliPermissions: AssistantDockBinding['state']['hooks']['useDockAgentPermissions'] = ({ t, openSettings }) => {
  const { chat, props } = useContext(DockHost)!;
  const settings = chat.state.settings?.settings;
  const enabled = settings?.fullCliAccess !== false;
  const permissions = { enabled, canEdit: !props.sample && props.available && !!settings, busy: chat.busy,
    unavailableReason: t('With Full CLI access on, the AI can use all its CLI tools. Open Marketing shows approval cards only for spending money, posting, sending, and deleting.'),
    capabilities: capabilities.map(item => ({ ...item, label: t(item.label), description: t(item.description),
      enabled: enabled && settings?.cliCapabilities?.[item.key] !== false })),
    onChange({ key, enabled }) {
      const cliPermissions = key === undefined ? { fullCliAccess: enabled } : { cliCapabilities: { ...settings?.cliCapabilities, [key]: enabled } };
      void props.session.selectRuntime({ cliPermissions });
    },
  // Checked, not annotated: the chat type allows settings tabs that the dock's own port type does not list.
  } satisfies ChatPermissionsPort;
  return { ...permissions, nativeToolPolicy: undefined, onMoreSettings: openSettings };
};
