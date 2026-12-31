import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createSqliteFixture } from '@open-marketing/om-db/testing';
import type { CallContext, SqlSession } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import * as drafts from '../src/composition/email-drafts-store.js';
import * as segments from '../src/composition/audience-segments-store.js';
import * as reports from '../src/composition/saved-reports-store.js';
import { fitsToolOutput } from '../src/om-tool-schema.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'c', traceId: 't' };
const now = Date.UTC(2028, 1, 29);
type Query = { session: SqlSession; context: CallContext; now: number; operationId: string };
const cases = [
    { label: 'drafts', count: 8, list: drafts.list, save: (query: Query) => drafts.save({ ...query,
        value: { recipient: null, subject: '春', body: '春'.repeat(4000) } }) },
    { label: 'segments', count: 50, list: segments.list, save: (query: Query) => segments.save({ ...query,
        value: { name: '春'.repeat(120), rules: { source: '春'.repeat(200), query: '春'.repeat(100), tags: ['夏'.repeat(64)] } } }) },
    { label: 'reports', count: 8, list: reports.list, save: (query: Query) => reports.save({ ...query,
        value: { name: '春', spec: { kind: 'bar', categoryKey: 'campaign', series: [{ key: 'clicks' }],
            data: Array.from({ length: 30 }, (_, clicks) => ({ clicks, campaign: '春'.repeat(180) + clicks })) } } }) },
];

it.each(cases)('keeps complete $label within the tool byte limit and resumes after the last returned row', async ({ count, list, save }) => {
    const migrations = ['0011_email_drafts', '0013_reports_audience'].map(name => readFileSync(new URL('../migrations/' + name + '.sql', import.meta.url), 'utf8'));
    const { native, close } = createSqliteFixture({ migrations });
    try {
        const { unit } = bindServerDatabase({ native, observer: { observe() {} }, context });
        await unit.transaction({ work: async ({ session }) => {
            const expected = [];
            for (let index = 0; index < count; index++) {
                const result = await save({ session, context, now, operationId: 'row-' + String(index).padStart(2, '0') });
                if (!result.ok) throw new Error(result.error.message);
                expected.push(result.value);
            }
            const actual = [];
            let cursor: string | undefined;
            do {
                const page = await list({ context, session, now, cursor });
                if (!page.ok) throw new Error(page.error.message);
                expect(fitsToolOutput({ value: page.value })).toBe(true);
                expect(page.value.items.length).toBeGreaterThan(0);
                actual.push(...page.value.items);
                expect(actual.length).toBeLessThanOrEqual(count);
                cursor = page.value.cursor ?? undefined;
            } while (cursor);
            expect(actual).toEqual(expected);
        } });
    } finally { close(); }
});
