import { expect, it } from 'vitest';
import type { CallContext, SqlSession } from '@open-marketing/contracts';
import { bindAgentPluginJobs } from '../src/composition/agent-plugin-backends.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };

it('loads a bounded journal for four multi-ad destinations', async () => {
    const rows = Array.from({ length: 512 }, (_, step) => ({ evidence_id: JSON.stringify({ step }) }));
    const session: SqlSession = {
        transaction: ({ work }) => work({ session }),
        async query<Row>({ text, values }: Parameters<SqlSession['query']>[0]) {
            const selected = text.startsWith('SELECT id,payload')
                ? [{ id: 'job', payload: '{}', state: 'succeeded' }]
                : rows.slice(0, Number(values?.[2] ?? /LIMIT (\d+)/.exec(text)?.[1]));
            return { rows: selected as Row[], rowCount: selected.length };
        },
    };
    const jobs = bindAgentPluginJobs({ unit: session, clock: { now: () => 1000 }, ids: { next: () => 'id' }, observer: { observe() {} } });
    expect(await jobs.history({ context, operationId: 'deployment' })).toMatchObject({
        ok: true, value: { evidence: rows.map(({ evidence_id }) => JSON.parse(evidence_id)) },
    });
});
