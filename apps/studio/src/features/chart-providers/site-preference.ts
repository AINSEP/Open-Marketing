import { useState } from 'react';
import { idSchema } from '@open-marketing/contracts';

const storageKey = 'om.chart-provider.v1';
export const defaultSiteChartProvider = 'plugin.echarts';

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'> | null;

function providerId({ value }: { value: string | null }): string {
    const parsed = idSchema.safeParse(value);
    return parsed.success ? parsed.data : '';
}

function readPreference({ storage }: { storage: PreferenceStorage }): string {
    try { return providerId({ value: storage?.getItem(storageKey) ?? null }); }
    catch { /* Blocked storage leaves chart provider selection automatic. */ return ''; }
}

/** Device preference follows Studio's existing injected Appearance storage. */
export function useChartProviderPreference({ storage }: { storage: PreferenceStorage }) {
    const [provider, setProvider] = useState(() => readPreference({ storage }));
    const change = ({ value }: { value: string }): void => {
        const next = providerId({ value });
        setProvider(next);
        try { storage?.setItem(storageKey, next); }
        catch { /* Keep the current session's selection if browser storage is unavailable. */ }
    };
    return { provider, change };
}
