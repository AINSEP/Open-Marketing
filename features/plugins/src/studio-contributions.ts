import type { StudioContribution } from '@open-marketing/contracts';

export const pluginsAdminContributions = [
    { kind: 'admin', id: '/addons/plugins' },
    { kind: 'admin', id: '/addons/agent-plugins' },
    { kind: 'admin', id: '/addons/skills' },
] as const satisfies readonly StudioContribution[];
