import type { AuditPage, AuditService } from '@open-marketing/audit';
import type { FormSubjectPort, FormSubjectReceipt } from '@open-marketing/forms';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { auditTitle } from '../audit-title.js';

const activityLimit = 50;
type ActivityRow = { id: string; title: string; detail: string; status: string };
type TimedRow = { row: ActivityRow; time: number };

function auditRow({ entry }: { entry: AuditPage['items'][number] }): TimedRow[] {
    if (!entry.receipt) return [];
    return [{ time: entry.receipt.recordedAt, row: {
        id: 'audit:' + entry.receipt.entryId, title: auditTitle({ entry }), detail: '', status: 'Recorded',
    } }];
}

function leadRow({ lead }: { lead: FormSubjectReceipt }): TimedRow {
    return { time: lead.acceptedAt, row: {
        id: lead.submissionId, title: 'Sandbox lead accepted', detail: '', status: 'accepted',
    } };
}

/** The activity feed uses stored receipts, with one bounded read per source. */
export async function readStudioActivity({ context, formSubjects, audit }: {
    context: CallContext; formSubjects?: Pick<FormSubjectPort, 'list'>; audit?: Pick<AuditService, 'list'>;
}): Promise<Outcome<ActivityRow[]>> {
    const leads = await formSubjects?.list({ context, limit: activityLimit });
    if (leads && !leads.ok) return leads;
    const actions = await audit?.list({ context, query: { limit: activityLimit, newestFirst: true } });
    if (actions && !actions.ok) return actions;
    const rows = [...(leads?.value ?? []).map(lead => leadRow({ lead })),
        ...(actions?.value.items ?? []).flatMap(entry => auditRow({ entry }))];
    rows.sort((first, second) => second.time - first.time);
    return { ok: true, value: rows.slice(0, activityLimit).map(({ row }) => row) };
}
