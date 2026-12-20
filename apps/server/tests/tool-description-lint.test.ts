import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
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
// The staged rollout tracks exact command IDs. Remove an ID when its owner fixes its metadata.
const deferredCommandIds = JSON.parse(readFileSync(
    new URL('./fixtures/tool-description-deferred.json', import.meta.url), 'utf8',
)) as string[];

it('lints descriptions and argument documentation in the registered catalog', async () => {
    await withToolDescriptionCatalog({ check(commands) {
        const errors = new Map<string, string[]>();
        const suffixes = new Map<string, string[]>();
        function addError({ id, message }: { id: string; message: string }) {
            errors.set(id, [...errors.get(id) ?? [], message]);
        }
        for (const command of commands) {
            const description = command.description?.trim() ?? '';
            const [summary] = description.split(/\r?\n/u);
            if (!summary || Array.from(summary).length > 120) addError({ id: command.id, message: 'Expected a summary of 1–120 characters' });
            for (const section of requiredSections) {
                const line = description.split(/\r?\n/u).find(value => value.startsWith(section));
                if (!line?.slice(section.length).trim()) addError({ id: command.id, message: 'Expected nonempty ' + section });
            }
            const schema = ('input' in command ? command.input : command.inputSchema) as Schema | undefined;
            for (const path of undescribedProperties({ schema: schema ?? {}, path: command.id })) {
                addError({ id: command.id, message: 'Missing description for ' + path });
            }
            const suffix = description.split(/(?:\r?\n|(?<=[.!?])\s+)/u).at(-1)?.trim().toLowerCase();
            if (suffix) suffixes.set(suffix, [...suffixes.get(suffix) ?? [], command.id]);
        }
        for (const [suffix, ids] of suffixes) {
            if (ids.length <= 3) continue;
            for (const id of ids) addError({ id, message: 'Repeated description suffix: ' + suffix });
        }
        console.info('Tool description lint: %d/%d', commands.length - errors.size, commands.length);
        const deferred = new Set(deferredCommandIds);
        const unexpected = [...errors].filter(([id]) => !deferred.has(id));
        const resolved = deferredCommandIds.filter(id => !errors.has(id));
        expect({ unexpected: Object.fromEntries(unexpected), resolved }).toEqual({ unexpected: {}, resolved: [] });
    } });
}, 120000);
