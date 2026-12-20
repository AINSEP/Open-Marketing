import { expect, it } from 'vitest';
import { withBootCatalog } from './tool-description-catalog.js';

function undescribedProperties({ schema, path = '' }: { schema: unknown; path?: string }): string[] {
    if (!schema || typeof schema !== 'object') return [];
    if (Array.isArray(schema)) return schema.flatMap(entry => undescribedProperties({ schema: entry, path }));
    const node = schema as Record<string, unknown>;
    const properties = Object.entries((node.properties ?? {}) as Record<string, unknown>);
    const missing = properties.flatMap(([name, property]) => {
        const field = path ? path + '.' + name : name;
        const description = (property as { description?: string } | null)?.description;
        return [...(description?.trim() ? [] : [field]), ...undescribedProperties({ schema: property, path: field })];
    });
    return [...missing, ...['items', 'additionalProperties', 'anyOf', 'oneOf', 'allOf'].flatMap(key =>
        undescribedProperties({ schema: node[key], path }))];
}

it('lints descriptions and input properties across the registered catalog', async () => {
    await withBootCatalog({ run({ commands }) {
        const suffixCounts = new Map<string, number>();
        const entries = commands.map(command => {
            const [summary, ...lines] = (command.description ?? '').trim().split('\n');
            const suffix = (lines.at(-1) ?? summary.split(/(?<=\.)\s+/).at(-1) ?? '').trim();
            suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1);
            const schema = 'input' in command ? command.input : command.inputSchema;
            return { id: command.id, summary, lines, suffix, missing: undescribedProperties({ schema }) };
        });
        const failures = entries.flatMap(({ id, summary, lines, suffix, missing }) => {
            const issues = [
                ...(!summary || summary.length > 120 ? ['summary missing or over 120 characters'] : []),
                ...['Use when:', 'Returns:', 'Fails when:'].filter(label => !lines.some(line => line.startsWith(label))),
                ...missing.map(field => 'undescribed input ' + field),
                ...((suffixCounts.get(suffix) ?? 0) > 3 ? ['repeated suffix'] : []),
            ];
            return issues.length ? [{ id, issues }] : [];
        });
        console.info('Tool description lint', { passed: commands.length - failures.length, total: commands.length });
        expect(failures).toEqual([]);
    } });
}, 120000);
