import { readFile } from 'node:fs/promises';
import { META_TOOLS } from '@jini-ai/mcp';
import type { CallContext } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { bindOmCommandSurface, type SurfaceCommand } from '../src/composition/om-command-surface.js';
import { withPluginSearch } from '../src/composition/plugin-catalog-search.js';
import { withBootCatalog } from './tool-description-catalog.js';

type Question = { q: string; expect: string[]; wrong?: string; kind: 'single' | 'sibling' | 'none'; holdout: false };
type Hit = { id: string; score?: number };

function tokens(input: { text: string }): Set<string> {
    return new Set(input.text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function overlaps({ left, right }: { left: Set<string>; right: Set<string> }) {
    const intersection = [...left].filter(word => right.has(word)).length;
    return intersection / (left.size + right.size - intersection) >= 0.8;
}

function vocabulary({ commands }: { commands: readonly SurfaceCommand[] }) {
    return withPluginSearch({ descriptors: commands }).flatMap(command => {
        const search = command.metadata?.search;
        const description = command.description ?? '';
        const phrases = [description, ...description.split('\n').map(line =>
            line.replace(/^(?:Use when|Don't use when|Arguments|Returns|Side effects|Fails when|Plugin discovery):\s*/, '')),
            ...(search?.keywords?.split(/\s*\|\s*/) ?? []), ...(search?.queries ?? [])];
        return phrases.filter(Boolean).map(phrase => ({ id: command.id, phrase, words: tokens({ text: phrase }) }));
    });
}

function assertNoLeaks({ questions, commands }: { questions: Question[]; commands: readonly SurfaceCommand[] }) {
    const texts = vocabulary({ commands });
    const leaks = questions.flatMap(({ q }) => {
        const words = tokens({ text: q });
        return texts.filter(({ phrase, words: candidate }) => q === phrase || overlaps({ left: words, right: candidate }))
            .map(({ id, phrase }) => ({ q, id, phrase }));
    });
    expect(leaks).toEqual([]);
}

function searchSurface({ commands }: { commands: readonly SurfaceCommand[] }) {
    const visible = new Set(commands.map(({ id }) => id));
    const callContext: CallContext = {
        scope: { ownerId: 'owner', workspaceId: 'workspace' },
        principal: { kind: 'owner', ownerId: 'owner' },
        runId: 'run', traceId: 'trace', correlationId: 'correlation',
    };
    const context = { callContext, operationId: 'blind-ranking', visible };
    const surface = bindOmCommandSurface({
        commands, admit: ({ toolId, context: caller }) => caller.visible.has(toolId),
        dispatch() { throw new Error('Discovery must not dispatch'); },
    });
    return { visible, async search({ query, limit }: { query: string; limit: number }): Promise<Hit[]> {
        const reply = await surface.call({ name: META_TOOLS.search, input: { query, limit } }, { context });
        expect(reply.isError, query).not.toBe(true);
        const [block] = reply.content;
        if (block?.type !== 'text') throw new Error('Expected text search results');
        return JSON.parse(block.text) as Hit[];
    } };
}

function position({ ids, candidates }: { ids: string[]; candidates: string[] }) {
    const index = ids.findIndex(id => candidates.includes(id));
    return index === -1 ? Infinity : index;
}

function summarize({ results }: { results: { question: Question; hits: Hit[] }[] }) {
    const singles = results.filter(({ question }) => question.kind === 'single');
    const siblings = results.filter(({ question }) => question.kind === 'sibling');
    const top1 = singles.filter(({ question, hits }) => question.expect.includes(hits[0]?.id)).length;
    const top3 = singles.filter(({ question, hits }) => hits.slice(0, 3).some(hit => question.expect.includes(hit.id))).length;
    const siblingCorrect = siblings.filter(({ question, hits }) => {
        const ids = hits.map(hit => hit.id);
        return position({ ids, candidates: question.expect }) < position({ ids, candidates: [question.wrong!] });
    }).length;
    const none = results.filter(({ question }) => question.kind === 'none')
        .map(({ question, hits }) => ({ q: question.q, score: hits[0]?.score ?? null }));
    const scores = none.flatMap(({ score }) => score === null ? [] : [score]);
    return { top1, top3, singles: singles.length, siblingCorrect, siblings: siblings.length,
        none, noneRange: scores.length ? [Math.min(...scores), Math.max(...scores)] : null };
}

it('measures findability on the frozen development questions', async () => {
    const questions = JSON.parse(await readFile(new URL('./fixtures/tool-search-blind-dev.json', import.meta.url), 'utf8')) as Question[];
    await withBootCatalog({ async run({ commands }) {
        const surface = searchSurface({ commands });
        const absent = (question: Question) => [...question.expect, ...(question.wrong ? [question.wrong] : [])]
            .filter(id => !surface.visible.has(id));
        const missing = [...new Set(questions.flatMap(absent))].sort();
        const results = await Promise.all(questions.filter(question => !absent(question).length).map(async question => ({
            question, hits: await surface.search({ query: question.q, limit: question.kind === 'sibling' ? 25 : 3 }),
        })));
        const summary = summarize({ results });
        console.info('Frozen development ranking', { catalog: commands.length, missing, ...summary });
        assertNoLeaks({ questions, commands });
    } });
}, 120000);
