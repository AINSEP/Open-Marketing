import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { SurfaceCommand } from '../src/composition/om-command-surface.js';
import { withToolDescriptionCatalog } from './tool-description-catalog.js';

type Schema = {
    description?: string;
    properties?: Record<string, Schema>;
    items?: Schema | Schema[];
    prefixItems?: Schema[];
    additionalProperties?: Schema | boolean;
    $defs?: Record<string, Schema>;
    anyOf?: Schema[];
    oneOf?: Schema[];
    allOf?: Schema[];
};

function children({ schema, path }: { schema: Schema; path: string }) {
    const variants = [...schema.anyOf ?? [], ...schema.oneOf ?? [], ...schema.allOf ?? []];
    const items = Array.isArray(schema.items) ? schema.items : schema.items === undefined ? [] : [schema.items];
    const additional = typeof schema.additionalProperties === 'object' ? [schema.additionalProperties] : [];
    return [
        ...[...variants, ...items, ...schema.prefixItems ?? [], ...additional]
            .flatMap(child => undescribedProperties({ schema: child, path })),
        ...Object.entries(schema.$defs ?? {}).flatMap(([name, child]) =>
            undescribedProperties({ schema: child, path: path + '.$defs.' + name })),
    ];
}

function undescribedProperties({ schema, path }: { schema: Schema; path: string }): string[] {
    return [
        ...Object.entries(schema.properties ?? {}).flatMap(([name, property]) => {
            const field = path + '.' + name;
            return [
                ...(!property.description?.trim() ? [field] : []),
                ...undescribedProperties({ schema: property, path: field }),
            ];
        }),
        ...children({ schema, path }),
    ];
}

const requiredSections = ['Use when:', 'Returns:', 'Fails when:'];
// Retire each explicit deferral once its command passes the catalog lint.
const deferredGroups = JSON.parse(readFileSync(
    new URL('./fixtures/tool-description-deferred.json', import.meta.url), 'utf8',
)) as Record<'vendor' | 'jini-studio' | 'jini-guide' | 'jini-calendar', string[]>;
const deferredCommandIds = Object.values(deferredGroups).flat();

function commandIssues({ command }: { command: SurfaceCommand }) {
    const description = command.description?.trim() ?? '';
    const lines = description.split(/\r?\n/u);
    const [summary] = lines;
    const issues = !summary || Array.from(summary).length > 120 ? ['Expected a summary of 1–120 characters'] : [];
    for (const section of requiredSections) {
        const line = lines.find(value => value.startsWith(section));
        if (!line?.slice(section.length).trim()) issues.push('Expected nonempty ' + section);
    }
    const schema = ('input' in command ? command.input : command.inputSchema) as Schema | undefined;
    issues.push(...undescribedProperties({ schema: schema ?? {}, path: command.id })
        .map(path => 'Missing description for ' + path));
    const suffix = description.split(/(?:\r?\n|(?<=[.!?])\s+)/u).at(-1)?.trim().toLowerCase();
    return { id: command.id, issues, suffix };
}

function catalogIssues({ commands }: { commands: readonly SurfaceCommand[] }) {
    const entries = commands.map(command => commandIssues({ command }));
    const suffixCounts = new Map<string, number>();
    for (const { suffix } of entries) {
        if (suffix) suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1);
    }
    const errors = new Map<string, string[]>();
    for (const { id, issues, suffix } of entries) {
        if (suffix && (suffixCounts.get(suffix) ?? 0) > 3) issues.push('Repeated description suffix: ' + suffix);
        if (issues.length) errors.set(id, issues);
    }
    return errors;
}

it('lints descriptions and argument documentation in the registered catalog', async () => {
    await withToolDescriptionCatalog({ check({ commands }) {
        const errors = catalogIssues({ commands });
        console.info('Tool description lint: %d/%d', commands.length - errors.size, commands.length);
        const deferred = new Set(deferredCommandIds);
        const unexpected = [...errors].filter(([id]) => !deferred.has(id));
        const resolved = deferredCommandIds.filter(id => !errors.has(id));
        expect({ unexpected: Object.fromEntries(unexpected), resolved }).toEqual({ unexpected: {}, resolved: [] });
    } });
}, 120000);
