import type { AuditEntry } from '@open-marketing/audit';

export function auditTitle({ entry }: { entry: AuditEntry }): string {
    switch (entry.kind) {
        case 'intent': return 'Action planned';
        case 'approval': return entry.approval?.response.choice === 'cancel' ? 'Action cancelled' : 'Action approved';
        case 'dispatch': return 'Action started';
        case 'outcome': return 'Result recorded';
        case 'correction': return 'Record corrected';
    }
}
