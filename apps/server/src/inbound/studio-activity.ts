import type { AuditPage, AuditService } from '@open-marketing/audit';
import type { FormSubjectPort, FormSubjectReceipt } from '@open-marketing/forms';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { auditTitle } from '../audit-title.js';

const activityLimit = 50;
type ActivityRow = { id: string; title: string; detail: string; status: string };
type TimedRow = { row: ActivityRow; time: number };

type Entry = AuditPage['items'][number];
export type ReadActivityTools = (required: { context: CallContext; operationIds: readonly string[] }) => Promise<ReadonlyMap<string, string>>;

function actionTitle({ name }: { name: string }): string {
    const words = name.replace(/^om_/u, '').replaceAll(/[_.-]+/gu, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The latest receipt carries the current display state. Older records remain available in the audit log. */
function latestAuditByOperation({ entries }: { entries: readonly Entry[] }): Map<string, Entry & { receipt: NonNullable<Entry['receipt']> }> {
    const latest = new Map<string, Entry & { receipt: NonNullable<Entry['receipt']> }>();
    for (const entry of entries) {
        if (!entry.receipt || latest.has(entry.operationId)) continue;
        latest.set(entry.operationId, { ...entry, receipt: entry.receipt });
    }
    return latest;
}

async function auditRows({ entries, context, readActivityTools }: { entries: readonly Entry[]; context: CallContext; readActivityTools?: ReadActivityTools }): Promise<TimedRow[]> {
    const latest = latestAuditByOperation({ entries });
    // Missing or retired operation snapshots still have their original receipt label.
    const tools = await readActivityTools?.({ context, operationIds: [...latest.keys()] }).catch(() => undefined);
    return [...latest.values()].map(entry => {
        const name = tools?.get(entry.operationId);
        const label = auditTitle({ entry });
        return { time: entry.receipt.recordedAt, row: {
            id: 'audit:' + entry.receipt.entryId, title: name ? actionTitle({ name }) || label : label,
            detail: name ? label : '', status: 'Recorded',
        } };
    });
}

function leadRow({ lead }: { lead: FormSubjectReceipt }): TimedRow {
    return { time: lead.acceptedAt, row: {
        id: lead.submissionId, title: 'Sandbox lead accepted', detail: '', status: 'accepted',
    } };
}

/** The activity feed uses stored receipts, with one bounded read per source and one scoped tool lookup. */
export async function readStudioActivity({ context, formSubjects, audit, readActivityTools }: {
    context: CallContext; formSubjects?: Pick<FormSubjectPort, 'list'>; audit?: Pick<AuditService, 'list'>; readActivityTools?: ReadActivityTools;
}): Promise<Outcome<ActivityRow[]>> {
    const leads = await formSubjects?.list({ context, limit: activityLimit });
    if (leads && !leads.ok) return leads;
    const actions = await audit?.list({ context, query: { limit: activityLimit, newestFirst: true } });
    if (actions && !actions.ok) return actions;
    const rows = [...(leads?.value ?? []).map(lead => leadRow({ lead })),
        ...await auditRows({ entries: actions?.value.items ?? [], context, readActivityTools })];
    rows.sort((first, second) => second.time - first.time);
    return { ok: true, value: rows.slice(0, activityLimit).map(({ row }) => row) };
}
