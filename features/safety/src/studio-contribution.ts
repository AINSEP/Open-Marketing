import type { StudioContribution } from '@open-marketing/contracts';

export const safetySettingsContribution = { kind: 'settings', id: 'allowance' } as const satisfies StudioContribution;
