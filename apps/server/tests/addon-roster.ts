import { join } from 'node:path';
import { vi } from 'vitest';
import type { ServerBootIo } from '../src/composition/index.js';

/** Use the native loader with just the bundled packages a fixture exercises. */
export function bundledFixtureAddons({ io, pluginIds }: { io: ServerBootIo; pluginIds: readonly string[] }): ServerBootIo['addonEffects'] {
    const root = join(io.projectRoot, 'content', 'agent-plugins');
    const createEffects = io.addonEffects!;
    return input => {
        const effects = createEffects(input);
        const filesystem = { ...effects.filesystem };
        const readdir = filesystem.readdir;
        vi.spyOn(filesystem, 'readdir').mockImplementation(async (...args) => {
            const entries = await readdir(...args);
            if (args[0] !== root) return entries;
            return entries.filter(entry => pluginIds.includes(String(entry.name)));
        });
        return { ...effects, filesystem };
    };
}
