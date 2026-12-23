/** Running a shipped tool must not wait for plugin files or outside services. */
import type { CallContext } from '@open-marketing/contracts';
import { expect, it, vi } from 'vitest';
import { withOptionalTools } from '../src/composition/optional-tools.js';
import { savedResultsToolName, type OmToolDefinition } from '../src/om-tools.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'tools-correlation', traceId: 'tools-trace' };

const tool = ({ name }: { name: string }) => ({ name }) as OmToolDefinition;
const source = ({ name }: { name: string }) => ({ operation: `tool.catalog.${name}`,
    source: { definitions: vi.fn(async () => ({ ok: true as const, value: [tool({ name })] })) } });

function fixture() {
    const calendar = source({ name: 'calendar' });
    const plugins = source({ name: 'plugins' });
    const services = source({ name: 'services' });
    const refreshConnectors = vi.fn(async () => undefined);
    const observe = vi.fn();
    async function names({ name }: { name?: string }) {
        const found = await withOptionalTools({ host: [tool({ name: 'host' })], shipped: [calendar], installed: [plugins, services],
            refreshConnectors, input: { context, name }, observer: { observe }, trace: ({ run }) => run() });
        return found.ok ? found.value.map(item => item.name) : found.error.code;
    }
    return { calendar, plugins, services, refreshConnectors, observe, names };
}

it('finds a host or shipped tool without reading plugins or services', async () => {
    const f = fixture();
    expect(await f.names({ name: 'host' })).toEqual(['host']);
    expect(f.calendar.source.definitions).not.toHaveBeenCalled();
    expect(await f.names({ name: 'calendar' })).toEqual(['host', 'calendar']);
    expect(f.refreshConnectors).not.toHaveBeenCalled();
    expect(f.plugins.source.definitions).not.toHaveBeenCalled();
    expect(f.services.source.definitions).not.toHaveBeenCalled();
});

it('reads every source in a fixed order for a list or a plugin tool', async () => {
    const f = fixture();
    const all = ['host', 'plugins', 'services', 'calendar'];
    expect(await f.names({})).toEqual(all);
    expect(await f.names({ name: 'services' })).toEqual(all);
    expect(f.refreshConnectors).toHaveBeenCalledTimes(2);
});

it('keeps the other tools when one source fails, and reports it', async () => {
    const f = fixture();
    f.plugins.source.definitions.mockRejectedValueOnce(new Error('Broken fixture plugin'));
    expect(await f.names({})).toEqual(['host', 'services', 'calendar']);
    expect(f.observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operation: 'tool.catalog.plugins' }));
});

it('refuses an optional tool that takes the saved-results name', async () => {
    const f = fixture();
    f.plugins.source.definitions.mockResolvedValueOnce({ ok: true, value: [tool({ name: savedResultsToolName })] });
    expect(await f.names({})).toBe('conflict');
});
