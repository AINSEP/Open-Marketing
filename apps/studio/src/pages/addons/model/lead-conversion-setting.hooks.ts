import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { z } from 'zod';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import type { IntegrationsPageProps } from './integrations.hooks.js';

const statusSchema = z.strictObject({ enabled: z.boolean(), hasAccountAccess: z.boolean() });

/** Share the tool-operation lifecycle with the surrounding integration settings. */
export function useLeadConversionSetting(required: Pick<IntegrationsPageProps, 'api' | 'runtime'>) {
    const operation = useAddonOperation(required);
    const active = useRef<AbortController>(null);
    const [response, setResponse] = useState<{ scope: typeof required; value: z.infer<typeof statusSchema> }>();
    const [failed, setFailed] = useState(false);

    async function load({ enabled, signal }: { enabled?: boolean; signal?: AbortSignal }) {
        setFailed(false);
        const input = enabled === undefined ? {} : { enabled };
        const name = enabled === undefined ? 'om_lead_conversions_get' : 'om_lead_conversions_set';
        const result = await operation.run({ name, input, schema: statusSchema });
        if (signal?.aborted) return;
        if (result.ok) setResponse({ scope: required, value: result.value });
        else setFailed(true);
    }

    const refresh = useEffectEvent(load);
    useEffect(() => {
        const controller = required.runtime.abort();
        active.current = controller;
        void refresh({ signal: controller.signal });
        return () => controller.abort();
    }, [required.api, required.runtime]);

    function toggle({ checked }: { checked: boolean }): void {
        void load({ enabled: checked, signal: active.current?.signal });
    }

    const setting = response?.scope.api === required.api && response.scope.runtime === required.runtime ? response.value : undefined;
    return { setting, failed, waiting: operation.waiting, toggle };
}
