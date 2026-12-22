import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import type { PluginPageReader } from '../inbound/plugin-page.js';

const officePackage = '@jini-ai/agent-plugins/office';
const htmlFragmentPackage = '@jini-ai/agent-plugins/html-fragment';
/** The bundled plugin's name, which is also its folder; the add-on catalog keys its trust verdict by it. */
export const officePluginId = basename(officePackage);
const fragmentSchema = z.object({
    readAgentPluginHtmlFragment: z.custom<PluginPageReader['readFragment']>(value => typeof value === 'function'),
    readAgentPluginAsset: z.custom<PluginPageReader['readAsset']>(value => typeof value === 'function'),
});

/** Load the page readers for the bundled Jini Office plugin. Its slide tools are static imports of
 * `@jini-ai/office`; only the page needs the plugin package.
 * @example const office = await loadBundledOffice({ projectRoot, exists, resolve: ({ specifier }) => require.resolve(specifier), load: loadPluginModule });
 * @returns The boot port's Office entry, or undefined when OM does not bundle Office.
 * @complexity One file check and one module load, once at boot.
 */
export async function loadBundledOffice(required: {
    projectRoot: string;
    exists(input: { path: string }): Promise<boolean>;
    resolve(input: { specifier: string }): string;
    load(input: { moduleUrl: string }): Promise<Record<string, unknown>>;
}): Promise<{ page: Omit<PluginPageReader, 'findVerdict'> } | undefined> {
    const declaration = join(required.projectRoot, 'content', 'agent-plugins', officePluginId, 'package-source.json');
    if (!await required.exists({ path: declaration })) return undefined;
    const fragment = fragmentSchema.parse(await required.load({ moduleUrl: pathToFileURL(required.resolve({ specifier: htmlFragmentPackage })).href }));
    return { page: { readFragment: fragment.readAgentPluginHtmlFragment, readAsset: fragment.readAgentPluginAsset } };
}
