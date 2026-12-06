import { parseBoundary, toolDescriptorSchema, toolSearchSchema, type ClockPort, type Outcome, type ToolDescriptor } from '@open-marketing/contracts';
import { buildToolCatalogQuery, createMemoryCatalogStoreFactory, createSearchEnricher } from '@jini-ai/registry/tool-catalog-builder';
import type { OmCatalogHit, OmToolDefinition } from '../om-tool-types.js';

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
        ? [[name, `${sourcePackage.id} ${sourcePackage.name}`]] : []));
    const enricher = createSearchEnricher({ marker: ' [[OM search]]', keywords, questions: {} });
    return buildToolCatalogQuery({
        source: { list: () => definitions.map(definition => {
            const { name, description, inputSchema } = descriptor({ definition });
            return { id: name, description, inputSchema, readOnly: definition.policy === 'read' };
        }) },
        storeFactory: createMemoryCatalogStoreFactory({}), clock: { nowMs: () => clock.now({}) },
        classifier: { classify: ({ id }) => byId.get(id)?.sourcePackage?.id ?? 'open-marketing' },
        enricher: { ...enricher, indexedDescription: (input, options) => searchText({ text: enricher.indexedDescription(input, options) }) },
    });
}

function searchText({ text }: { text: string }): string { return text.toLowerCase().replace(/[\s-]+/g, ' ').trim(); }

/** Exact installed package names and availability are OM presentation rules. Jini ranks within each group. */
export function searchCatalog(input: CatalogInput & { query: string; limit: number }, options?: { ownerExactTerms: true }): OmCatalogHit[] {
    const query = searchText({ text: input.query });
    const hits = catalogSnapshot(input).search({ query }, { limit: input.definitions.length });
    // The owner API keeps its all-terms filter. Jini's memory store scores the number of matched terms.
    const matched = options?.ownerExactTerms ? hits.filter(({ score }) => score === query.split(' ').length) : hits;
    const byId = new Map(input.definitions.map(tool => [tool.name, tool]));
    return matched.map(hit => {
        const definition = byId.get(hit.id)!;
        return { hit, effects: definition.effects, priority: presentationPriority({ definition, query: input.query }) };
    }).sort((a, b) => a.priority - b.priority).slice(0, input.limit).map(({ hit, effects }) => ({ ...hit, effects }));
}

function presentationPriority({ definition, query }: { definition: OmToolDefinition; query: string }): number {
    if (definition.name.toLowerCase() === query.trim().toLowerCase()) return 0;
    if (definition.unavailableReason) return 3;
    const source = definition.sourcePackage;
    const exactPackage = source && [source.id, source.name].some(name => searchText({ text: name }) === searchText({ text: query }));
    return exactPackage ? 1 : 2;
}

/** Owner HTTP retains its inventories and full descriptor contract. */
export function listOmTools(input: CatalogInput & { query?: string; limit: number }): Outcome<readonly ToolDescriptor[]> {
    const parsed = parseBoundary({ schema: toolSearchSchema, input: { query: input.query, limit: input.limit } });
    if (!parsed.ok) return parsed;
    const query = parsed.value.query?.trim();
    const byId = new Map(input.definitions.map(tool => [tool.name, tool]));
    const definitions = query ? searchCatalog({ ...input, query }, { ownerExactTerms: true }).map(hit => byId.get(hit.id)!) : input.definitions;
    return { ok: true, value: definitions.slice(0, input.limit).map(definition => descriptor({ definition })) };
}
