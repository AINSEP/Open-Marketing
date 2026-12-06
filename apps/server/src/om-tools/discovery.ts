import { parseBoundary, toolDescriptorSchema, toolSearchSchema, type ClockPort, type Outcome, type ToolDescriptor } from '@open-marketing/contracts';
import { buildToolCatalogQuery, createMemoryCatalogStoreFactory, createSearchEnricher, type ToolCatalogHit } from '@jini-ai/registry/tool-catalog-builder';
import type { OmToolDefinition } from '../om-tool-types.js';

/** Wire projection excludes invocation callbacks and configuration. */
export function descriptor({ definition }: { definition: OmToolDefinition }): ToolDescriptor {
    const { name, description, inputSchema, effects, unavailableReason } = definition;
    const detail = unavailableReason ? ('Unavailable — ' + unavailableReason + '\n' + description).slice(0, 4096) : description;
    return toolDescriptorSchema.parse({ name, description: detail, inputSchema, effects });
}

type CatalogInput = { definitions: readonly OmToolDefinition[]; clock: ClockPort };

/** Build from the caller's current view, without a shared or stale authorization cache. */
export function catalogSnapshot({ definitions, clock }: CatalogInput) {
    const byId = new Map(definitions.map(tool => [tool.name, tool]));
    const keywords = Object.fromEntries(definitions.flatMap(({ name, sourcePackage }) => sourcePackage
        ? [[name, `${sourcePackage.id} ${sourcePackage.name} ${packageKey({ name: sourcePackage.name })}`]] : []));
    return buildToolCatalogQuery({
        source: { list: () => definitions.map(definition => {
            const { name, description, inputSchema } = descriptor({ definition });
            return { id: name, description, inputSchema, readOnly: definition.policy === 'read' };
        }) },
        storeFactory: createMemoryCatalogStoreFactory({}), clock: { nowMs: () => clock.now({}) },
        classifier: { classify: ({ id }) => byId.get(id)?.sourcePackage?.id ?? 'open-marketing' },
        enricher: createSearchEnricher({ marker: ' [[OM search]]', keywords, questions: {} }),
    });
}

function packageKey({ name }: { name: string }): string { return name.trim().toLowerCase().replace(/[\s-]+/g, '-'); }

/** Exact installed package names and availability are OM presentation rules. Jini ranks within each group. */
export function searchCatalog(input: CatalogInput & { query: string; limit: number }): ToolCatalogHit[] {
    const hits = catalogSnapshot(input).search({ query: input.query }, { limit: input.definitions.length });
    const byId = new Map(input.definitions.map(tool => [tool.name, tool]));
    return hits.map(hit => ({ hit, priority: presentationPriority({ definition: byId.get(hit.id)!, query: input.query }) }))
        .sort((a, b) => a.priority - b.priority).slice(0, input.limit).map(({ hit }) => hit);
}

function presentationPriority({ definition, query }: { definition: OmToolDefinition; query: string }): number {
    if (definition.name.toLowerCase() === query.trim().toLowerCase()) return 0;
    if (definition.unavailableReason) return 3;
    const source = definition.sourcePackage;
    const exactPackage = source && [source.id, source.name].some(name => packageKey({ name }) === packageKey({ name: query }));
    return exactPackage ? 1 : 2;
}

/** Owner HTTP retains its inventories and full descriptor contract. */
export function listOmTools(input: CatalogInput & { query?: string; limit: number }): Outcome<readonly ToolDescriptor[]> {
    const parsed = parseBoundary({ schema: toolSearchSchema, input: { query: input.query, limit: input.limit } });
    if (!parsed.ok) return parsed;
    const query = parsed.value.query?.trim();
    const byId = new Map(input.definitions.map(tool => [tool.name, tool]));
    const definitions = query ? searchCatalog({ ...input, query }).map(hit => byId.get(hit.id)!) : input.definitions;
    return { ok: true, value: definitions.slice(0, input.limit).map(definition => descriptor({ definition })) };
}
