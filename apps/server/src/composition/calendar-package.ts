import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import type { CalendarPlugin, CalendarToolModule } from './calendar.js';
import type { CalendarPageReader } from '../inbound/calendar-page.js';

/** The declaration that bundles the Calendar; seeding (addons.ts) installs and activates the same package. */
export const calendarDeclarationPath = 'content/agent-plugins/calendar/package-source.json';
const calendarPackage = '@jini-ai/agent-plugins/calendar';
const htmlFragmentPackage = '@jini-ai/agent-plugins/html-fragment';
const toolsManifestSchema = z.object({ tools: z.array(z.object({ module: z.string().regex(/^tools\/[a-z-]{1,40}\.mjs$/) })).min(1).max(16) });
const moduleSchema = z.object({ default: z.custom<CalendarToolModule>(value => typeof (value as CalendarToolModule | undefined)?.withWorkspace === 'function') });
const storeSchema = z.object({ createSqliteCalendarStore: z.custom<CalendarPlugin['createSqliteCalendarStore']>(value => typeof value === 'function') });
const fragmentSchema = z.object({
    readAgentPluginHtmlFragment: z.custom<CalendarPageReader['readFragment']>(value => typeof value === 'function'),
    readAgentPluginAsset: z.custom<CalendarPageReader['readAsset']>(value => typeof value === 'function'),
});

/** Load the bundled Jini Calendar's tools, store and page readers from the installed @jini-ai/agent-plugins.
 * Present only when OM bundles it (calendarDeclarationPath exists); then the package must ship the
 * calendar, and a missing or malformed file fails boot like any other bundled package.
 * Module loading is injected because only serve.ts may import by URL.
 * Trust stays with the add-on catalog: bootCalendar gates tools and page on its verdict.
 * @example const calendar = await loadBundledCalendar({ projectRoot, exists, resolve: ({ specifier }) => require.resolve(specifier), readJson, load: loadPluginModule });
 * @returns The boot port's `calendar`, or undefined when OM does not bundle the Calendar.
 * @complexity O(calendar tools) module loads, once at boot.
 */
export async function loadBundledCalendar(required: {
    projectRoot: string;
    exists(input: { path: string }): Promise<boolean>;
    resolve(input: { specifier: string }): string;
    readJson(input: { path: string }): Promise<unknown>;
    load(input: { moduleUrl: string }): Promise<Record<string, unknown>>;
}): Promise<{ plugin: CalendarPlugin; page: Omit<CalendarPageReader, 'findVerdict'> } | undefined> {
    if (!await required.exists({ path: join(required.projectRoot, calendarDeclarationPath) })) return undefined;
    const root = dirname(required.resolve({ specifier: calendarPackage }));
    const manifest = await required.readJson({ path: join(root, 'jini-agent-tools.json') });
    const modules: Record<string, CalendarToolModule> = {};
    for (const { module } of toolsManifestSchema.parse(manifest).tools) {
        modules[module] = moduleSchema.parse(await required.load({ moduleUrl: pathToFileURL(join(root, module)).href })).default;
    }
    const store = storeSchema.parse(await required.load({ moduleUrl: pathToFileURL(join(root, 'lib/sqlite-store.mjs')).href }));
    const fragment = fragmentSchema.parse(await required.load({ moduleUrl: pathToFileURL(required.resolve({ specifier: htmlFragmentPackage })).href }));
    return {
        plugin: { manifest, modules, createSqliteCalendarStore: store.createSqliteCalendarStore },
        page: { readFragment: fragment.readAgentPluginHtmlFragment, readAsset: fragment.readAgentPluginAsset },
    };
}
