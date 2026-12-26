import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import type { IntegrationsPageProps } from './integrations.hooks.js';

const statusSchema = z.strictObject({ enabled: z.boolean(), hasAccountAccess: z.boolean() });

/** Share the tool-operation lifecycle with the surrounding integration settings.
 * Replies are kept with the connection that asked, so a replaced connection shows nothing stale. */
export function useLeadConversionSetting(required: Pick<IntegrationsPageProps, 'api' | 'runtime'>) {
    const operation = useAddonOperation(required);
    const { api, runtime } = required;
    const source = useMemo(() => ({ api, runtime }), [api, runtime]);
    const active = useRef<AbortController>(null);
    const [response, setResponse] = useState<{ source: typeof source; value?: z.infer<typeof statusSchema>; failed: boolean }>();

    /** Resolves to nothing once the asking connection has gone away. */
    async function request({ enabled, signal }: { enabled?: boolean; signal?: AbortSignal }) {
        const input = enabled === undefined ? {} : { enabled };
        const name = enabled === undefined ? 'om_lead_conversions_get' : 'om_lead_conversions_set';
        const result = await operation.run({ name, input, schema: statusSchema });
        return signal?.aborted ? undefined : result;
    }

    function settle(result: Awaited<ReturnType<typeof request>>): void {
        if (!result) return;
        setResponse(previous => ({ source, failed: !result.ok,
            value: result.ok ? result.value : previous?.source === source ? previous.value : undefined }));
    }

    const read = useEffectEvent(request);
    const apply = useEffectEvent(settle);
    useEffect(() => {
        const controller = source.runtime.abort();
        active.current = controller;
        void read({ signal: controller.signal }).then(result => apply(result));
        return () => controller.abort();
    }, [source]);

    function toggle({ checked }: { checked: boolean }): void {
        setResponse(previous => previous && { ...previous, failed: false });
        void request({ enabled: checked, signal: active.current?.signal }).then(settle);
    }

    const current = response?.source === source ? response : undefined;
    return { setting: current?.value, failed: current?.failed ?? false, waiting: operation.waiting, toggle };
}
