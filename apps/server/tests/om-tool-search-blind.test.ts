import { readFileSync } from 'node:fs';
import type { ToolMetadata } from '@jini-ai/core';
import { META_TOOLS } from '@jini-ai/mcp';
import type { CallContext } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { bindOmCommandSurface, type SurfaceCommand } from '../src/composition/om-command-surface.js';
import { withPluginSearch, type PluginSearchMetadata } from '../src/composition/plugin-catalog-search.js';
import { withToolDescriptionCatalog } from './tool-description-catalog.js';

type Question = { q: string; expect: string[]; holdout: false } &
    ({ kind: 'single' | 'none' } | { kind: 'sibling'; wrong: string });
type Hit = { id: string; score: number };
type Text = { id: string; value: string; words: string[]; joinedKeywords?: boolean };
type Result = { question: Question; rank: number; wrongRank: number; topScore?: number };

// Measured against origin/main at 19e447775 with the same Jini 0.7.33 search engine.
const mainRates = { singleTop3: 69 / 97, sibling: 12 / 17 };

const searchLimits = { single: 3, sibling: 25, none: 1 } as const;
const questions = JSON.parse(readFileSync(new URL('./fixtures/tool-search-blind-dev.json', import.meta.url), 'utf8')) as Question[];
const tokens = ({ value }: { value: string }) => value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function catalogText({ commands }: { commands: readonly SurfaceCommand[] }): Text[] {
    const descriptors = withPluginSearch({ descriptors: commands.map(command => ({
        id: command.id,
        description: command.description,
        metadata: command.metadata as ToolMetadata | undefined,
        ...pluginMetadata(command as SurfaceCommand & PluginSearchMetadata),
    })) });
    return descriptors.flatMap(({ id, description = '', metadata }) => {
        const keywordText = metadata?.search?.keywords ?? '';
        const lines = description.split(/\r?\n/u).map(line => line.replace(/^[^:]+:\s/u, ''));
        const values = new Set([description, ...lines, ...lines.flatMap(line => line.split(/(?<=[.!?])\s+/u)), ...metadata?.search?.queries ?? []]);
        return [
            ...Array.from(values, value => ({ id, value, words: tokens({ value }) })),
            { id, value: keywordText, words: tokens({ value: keywordText }), joinedKeywords: true },
        ];
    });
}

function pluginMetadata({ pluginId, pluginDiscovery, pluginCapability }: PluginSearchMetadata): PluginSearchMetadata {
    return { pluginId, pluginDiscovery, pluginCapability };
}

function similar({ question, candidate }: { question: Set<string>; candidate: string[] }) {
    const words = new Set(candidate);
    const shared = candidate.length ? [...words].filter(word => question.has(word)).length : 0;
    return shared / (question.size + words.size - shared) >= 0.8;
}

function leaksQuestion({ question, text }: { question: Set<string>; text: Text }) {
    if (similar({ question, candidate: text.words })) return true;
    if (!text.joinedKeywords) return false;
    // The live catalog flattens keyword arrays into a space-delimited string.
    return text.words.some((_, start) => {
        for (let end = start + 1; end <= text.words.length; end++) {
            const candidate = text.words.slice(start, end);
            if (similar({ question, candidate })) return true;
            if (new Set(candidate).size > question.size / 0.8) break;
        }
        return false;
    });
}

const context: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' },
    runId: 'run', traceId: 'trace', correlationId: 'correlation',
};

async function measure({ commands }: { commands: readonly SurfaceCommand[] }) {
    const visible = new Set(commands.map(({ id }) => id));
    const surface = bindOmCommandSurface({
        commands,
        dispatch() { throw new Error('Discovery must not dispatch'); },
    });
    const missing = new Set<string>();
    const results: Result[] = [];
    for (const question of questions) {
        const ids = question.kind === 'sibling' ? [...question.expect, question.wrong] : question.expect;
        const absent = ids.filter(id => !visible.has(id));
        if (absent.length) {
            absent.forEach(id => missing.add(id));
            continue;
        }
        const limit = searchLimits[question.kind];
        const hits = await rankedHits({ surface, query: question.q, limit });
        const rank = hits.findIndex(hit => question.expect.includes(hit.id));
        const wrongRank = question.kind === 'sibling' ? hits.findIndex(hit => hit.id === question.wrong) : -1;
        results.push({ question, rank, wrongRank, topScore: hits[0]?.score });
    }
    return { results, missing: [...missing].sort() };
}

async function rankedHits({ surface, query, limit }: {
    surface: ReturnType<typeof bindOmCommandSurface>;
    query: string;
    limit: number;
}): Promise<Hit[]> {
    const reply = await surface.call({ name: META_TOOLS.search, input: { query, limit } },
        { context: { callContext: context, operationId: 'blind-ranking' } });
    const [block] = reply.content;
    if (reply.isError || block?.type !== 'text') throw new Error('Search failed for: ' + query);
    return JSON.parse(block.text) as Hit[];
}

function summarize({ results }: { results: Result[] }) {
    const singles = results.filter(({ question }) => question.kind === 'single');
    const siblings = results.filter(({ question }) => question.kind === 'sibling');
    const noneTopScores = results.filter(({ question }) => question.kind === 'none')
        .map(({ question, topScore }) => ({ question: question.q, score: topScore ?? null }));
    const scores = noneTopScores.flatMap(({ score }) => score === null ? [] : [score]);
    return {
        singleTotal: singles.length,
        singleTop1: singles.filter(({ rank }) => rank === 0).length,
        singleTop3: singles.filter(({ rank }) => rank >= 0 && rank < 3).length,
        siblingTotal: siblings.length,
        siblingCorrect: siblings.filter(({ rank, wrongRank }) => rank >= 0 && (wrongRank === -1 || rank < wrongRank)).length,
        noneTopScores,
        noneTopScoreRange: scores.length ? [Math.min(...scores), Math.max(...scores)] : null,
    };
}

it('measures ranking against frozen development questions and screens for copied language', async () => {
    await withToolDescriptionCatalog({ async check({ commands }) {
        const { results, missing } = await measure({ commands });
        const report = summarize({ results });
        console.info(JSON.stringify({ ...report, missing }, null, 2));
        const vocabulary = catalogText({ commands });
        const leaks = questions.flatMap(({ q }) => {
            const question = new Set(tokens({ value: q }));
            return vocabulary.filter(text => leaksQuestion({ question, text })).map(({ id, value }) => ({ q, id, value }));
        });
        expect(leaks).toEqual([]);
        expect(report.singleTop3 / report.singleTotal).toBeGreaterThanOrEqual(mainRates.singleTop3);
        expect(report.siblingCorrect / report.siblingTotal).toBeGreaterThanOrEqual(mainRates.sibling);
    } });
}, 120000);

it('finds navigation near the top for requests to open a workspace page', async () => {
    await withToolDescriptionCatalog({ async check({ commands }) {
        const surface = bindOmCommandSurface({ commands, dispatch() { throw new Error('Discovery must not dispatch'); } });
        for (const query of ['Open the results page', 'Open the reports page', 'Open the add-ons page']) {
            const hits = await rankedHits({ surface, query, limit: 3 });
            expect.soft(hits.map(({ id }) => id), query).toContain('navigation.open');
        }
    } });
}, 120000);
