import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import type { SchedulerPageReader } from '../inbound/scheduler-page.js';
import type { SchedulerPlugin, SchedulerToolModule } from './scheduler.js';

const schedulerPackage = '@jini-ai/agent-plugins/scheduler';
const htmlFragmentPackage = '@jini-ai/agent-plugins/html-fragment';
/** The bundled plugin's name, which is also its folder; the add-on catalog keys its trust verdict by it. */
export const schedulerPluginId = basename(schedulerPackage);
const toolsManifestSchema = z.object({ tools: z.array(z.object({ module: z.string().regex(/^tools\/[a-z-]{1,40}\.mjs$/) })).min(1).max(16) });
const moduleSchema = z.object({ default: z.custom<SchedulerToolModule>(value => typeof (value as SchedulerToolModule | undefined)?.withWorkspace === 'function') });
const functionSchema = <T>() => z.custom<T>(value => typeof value === 'function');
const handlersSchema = z.object({ createReminderHandler: functionSchema<SchedulerPlugin['createReminderHandler']>(),
    createAgentRunHandler: functionSchema<SchedulerPlugin['createAgentRunHandler']>() });
const fragmentSchema = z.object({ readAgentPluginHtmlFragment: functionSchema<SchedulerPageReader['readFragment']>(),
    readAgentPluginAsset: functionSchema<SchedulerPageReader['readAsset']>() });
const workspaceSchema = z.object({ createSchedulerPort: functionSchema<SchedulerPlugin['createSchedulerPort']>() });

/** Load the bundled Jini Scheduler's tools, job handlers, page readers and command port from the installed package.
 * Present only when OM bundles it; then a missing or malformed file fails boot like any bundled package.
 * Module loading is injected because only serve.ts may import by URL.
 * @example const routines = await loadBundledScheduler({ projectRoot, exists, resolve: ({ specifier }) => require.resolve(specifier), readJson, load: loadPluginModule });
 * @returns The boot port's scheduler entry, or undefined when OM does not bundle it.
 * @complexity O(scheduler tools) module loads, once at boot.
 */
export async function loadBundledScheduler(required: {
    projectRoot: string;
    exists(input: { path: string }): Promise<boolean>;
    resolve(input: { specifier: string }): string;
    readJson(input: { path: string }): Promise<unknown>;
    load(input: { moduleUrl: string }): Promise<Record<string, unknown>>;
}): Promise<{ plugin: SchedulerPlugin; page: Omit<SchedulerPageReader, 'findVerdict'> } | undefined> {
    const declaration = join(required.projectRoot, 'content', 'agent-plugins', schedulerPluginId, 'package-source.json');
    if (!await required.exists({ path: declaration })) return undefined;
    const root = dirname(required.resolve({ specifier: schedulerPackage }));
    const load = ({ file }: { file: string }) => required.load({ moduleUrl: pathToFileURL(join(root, file)).href });
    const manifest = await required.readJson({ path: join(root, 'jini-agent-tools.json') });
    const modules: Record<string, SchedulerToolModule> = {};
    for (const { module } of toolsManifestSchema.parse(manifest).tools) modules[module] = moduleSchema.parse(await load({ file: module })).default;
    const handlers = handlersSchema.parse(await load({ file: 'lib/handlers.mjs' }));
    const workspace = workspaceSchema.parse(await load({ file: 'lib/workspace.mjs' }));
    const fragment = fragmentSchema.parse(await required.load({ moduleUrl: pathToFileURL(required.resolve({ specifier: htmlFragmentPackage })).href }));
    return { plugin: { manifest, modules, ...handlers, ...workspace },
        page: { readFragment: fragment.readAgentPluginHtmlFragment, readAsset: fragment.readAgentPluginAsset } };
}
