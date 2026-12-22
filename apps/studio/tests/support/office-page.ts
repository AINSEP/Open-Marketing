import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readAgentPluginHtmlFragment } from '@jini-ai/agent-plugins/html-fragment';

export const officeAssets = '/api/addons/v1/office-assets';

export async function installedOfficePage() {
    const packageRoot = dirname(createRequire(import.meta.url).resolve('@jini-ai/agent-plugins/office'));
    const { html, assets } = await readAgentPluginHtmlFragment({
        plugin: { pluginId: 'office', packageRoot, readPageText: ({ filename }) => readFile(join(packageRoot, filename), 'utf8') },
        entryPath: 'ui/office-built.html',
    });
    return { html, assets: assets.map(path => officeAssets + '/' + path) };
}
