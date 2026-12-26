import type { UnitOfWork } from '@open-marketing/contracts';

export async function findJobByKey(required: { unit: UnitOfWork; tenantId: string; key: string }) {
    return required.unit.transaction({ work: async ({ session }) => {
        const found = await session.query({ text: 'SELECT id FROM job WHERE tenant_id=$1 AND idempotency_key=$2',
            values: [required.tenantId, required.key] });
        return found.rows[0];
    } });
}
