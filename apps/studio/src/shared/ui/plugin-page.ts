/** Browser effects and chat watching shared by the pages an agent plugin supplies (Calendar, Slides). */
import type { StudioRuntime } from '../api/index.js';

/** The slice of the chat session a plugin page watches; the Studio ChatSession satisfies it. */
export interface PluginPageChat {
    getSnapshot(): { readonly tools: readonly { operationId: string; name: string; status: string }[] };
    subscribe(required: { listener: () => void }): () => void;
}
export interface PluginPageHost<Module> {
    /** Parse the server-verified fragment inertly into `container`; returns the plugin's root section. */
    render(required: { container: HTMLElement; html: string }): HTMLElement | undefined;
    /** Attach one declared stylesheet; the returned function removes it again. */
    loadStylesheet(required: { path: string; signal: AbortSignal }): Promise<() => void>;
    importModule(required: { path: string }): Promise<Module>;
}
export interface PluginPageBrowser {
    document: Document; runtime: StudioRuntime; baseUrl: string; importModule(required: { url: string }): Promise<unknown>;
}

/**
 * Asset paths are resolved to absolute URLs against the API origin before loading. Vite's dev client
 * appends `?import` to a dynamic import of a root-relative path, and the server's asset routes
 * refuse every query string so one verdict covers exactly the declared files. An absolute URL is
 * imported as written, in dev and in a production build alike.
 * @example createPluginPageHost(browser, { label: 'Calendar', section: 'section.jini-calendar', parse: calendarModule });
 */
export function createPluginPageHost<Module>(browser: PluginPageBrowser, page: {
    label: string; section: string; parse(required: { value: unknown }): Module;
}): PluginPageHost<Module> {
    const absolute = ({ path }: { path: string }) => new URL(path, browser.baseUrl).href;
    return {
        render: ({ container, html }) => {
            // A template parses without running scripts or loading resources; the server already refused unsafe fragments.
            const template = browser.document.createElement('template');
            template.innerHTML = html;
            container.replaceChildren(template.content.cloneNode(true));
            return container.querySelector<HTMLElement>(page.section) ?? undefined;
        },
        loadStylesheet: ({ path, signal }) => stylesheet({ ...browser, label: page.label, url: absolute({ path }), signal }),
        importModule: async ({ path }) => page.parse({ value: await browser.importModule({ url: absolute({ path }) }) }),
    };
}

/** The link and all listeners/timers share one cleanup. */
function stylesheet(required: { document: Document; runtime: StudioRuntime; label: string; url: string; signal: AbortSignal }): Promise<() => void> {
    if (required.signal.aborted) return Promise.reject(new Error(required.label + ' page closed'));
    const link = required.document.createElement('link');
    link.rel = 'stylesheet';
    link.href = required.url;
    return new Promise((resolve, reject) => {
        const release = () => { link.remove(); required.signal.removeEventListener('abort', failed); };
        const finish = () => {
            link.removeEventListener('load', loaded); link.removeEventListener('error', failed);
            required.runtime.timers.cancel({ handle: timer });
        };
        const failed = () => { finish(); release(); reject(new Error(required.label + ' stylesheet unavailable: ' + required.url)); };
        const loaded = () => { finish(); resolve(release); };
        const timer = required.runtime.timers.schedule({ delayMs: 15000, callback: failed });
        link.addEventListener('load', loaded, { once: true });
        link.addEventListener('error', failed, { once: true });
        required.signal.addEventListener('abort', failed, { once: true });
        required.document.head.append(link);
    });
}

/** Completed chat tool calls matching `changes` that the mounted page has not refreshed for yet.
 * Seed `seen` from the snapshot at mount so earlier writes do not trigger a refresh. */
export function settledWrites(required: { tools: ReturnType<PluginPageChat['getSnapshot']>['tools']; seen: ReadonlySet<string>; changes: RegExp }): { seen: Set<string>; changed: boolean } {
    const seen = new Set(required.seen);
    let changed = false;
    for (const tool of required.tools) {
        if (tool.status !== 'completed' || !required.changes.test(tool.name) || seen.has(tool.operationId)) continue;
        seen.add(tool.operationId);
        changed = true;
    }
    return { seen, changed };
}

/** Refresh after each newly completed write in the chat dock, never for writes made before mount. */
export function watchChatWrites({ session, changes, refresh }: { session: PluginPageChat; changes: RegExp; refresh: () => void }): () => void {
    let { seen } = settledWrites({ tools: session.getSnapshot().tools, seen: new Set(), changes });
    return session.subscribe({ listener: () => {
        const next = settledWrites({ tools: session.getSnapshot().tools, seen, changes });
        seen = next.seen;
        if (next.changed) refresh();
    } });
}
