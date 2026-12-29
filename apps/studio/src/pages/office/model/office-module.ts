/** What the Office browser files share with each other. It imports none of them, so none of them import in a circle. */
import type { useT } from '@jini-ai/ui';
import type { PluginPageHost } from '../../../shared/api/plugin-page.js';

export type StudioOfficeHost = PluginPageHost<unknown>;
/** Read when a message is shown, so the owner's current language is used without reopening the page. */
export type OfficeTranslation = { readonly current: ReturnType<typeof useT> };

export function exported<T>({ module, name }: { module: unknown; name: string }): T {
    const value = typeof module === 'object' && module !== null ? (module as Record<string, unknown>)[name] : undefined;
    if (typeof value !== 'function') throw new Error('The Office plugin module does not export ' + name);
    return value as T;
}
