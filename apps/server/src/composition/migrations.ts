import { migrate } from '@jini-ai/db/migrate';
import { secretsVaultMigrations } from '@jini-ai/db/secrets-vault';
import type { ClockPort } from '@open-marketing/contracts';
import { PgFoundationError } from '@open-marketing/om-db';
import { prepareMigrations, type Migration, type MigrationSnapshot } from '../platform/jini-compat/db/src/migrations.js';

/** Global schema order. Append new identities; never renumber or insert historical spine SQL. */
export const migrationManifest = [
    { version: 1, feature: 'workspaces', local: 1, path: 'features/workspaces/migrations/0001_workspaces.sql' },
    { version: 2, feature: 'policy', local: 1, path: 'features/policy/migrations/0001_policy.sql' },
    { version: 3, feature: 'audit', local: 1, path: 'features/audit/migrations/0001_audit.sql' },
    { version: 4, feature: 'audit', local: 2, path: 'features/audit/migrations/0002_audit_sqlite_immutability.sql' },
    { version: 5, feature: 'credentials', local: 1, path: 'features/credentials/migrations/0001_credentials.sql' },
    { version: 6, feature: 'safety', local: 1, path: 'features/safety/migrations/0001_safety.sql' },
    { version: 7, feature: 'jobs', local: 1, path: 'features/jobs/migrations/0001_jobs.sql' },
    { version: 8, feature: 'media-library', local: 1, path: 'features/media-library/migrations/0001_media_evidence.sql' },
    { version: 9, feature: 'creative', local: 1, path: 'features/creative/migrations/0001_creative.sql' },
    { version: 10, feature: 'campaigns', local: 1, path: 'features/campaigns/migrations/0001_campaigns.sql' },
    { version: 11, feature: 'measure', local: 1, path: 'features/measure/migrations/0001_measure.sql' },
    { version: 12, feature: 'measure', local: 2, path: 'features/measure/migrations/0002_attribution_account.sql' },
    { version: 13, feature: 'forms', local: 1, path: 'features/forms/migrations/0001_forms.sql' },
    { version: 14, feature: 'contacts', local: 1, path: 'features/contacts/migrations/0001_contacts.sql' },
    { version: 15, feature: 'web-events', local: 1, path: 'features/web-events/migrations/0001_web_events.sql' },
    { version: 16, feature: 'privacy', local: 1, path: 'features/privacy/migrations/0001_privacy.sql' },
    { version: 17, feature: 'server', local: 1, path: 'apps/server/migrations/0001_assistant.sql' },
    { version: 18, feature: 'server', local: 2, path: 'apps/server/migrations/0002_addons.sql' },
    { version: 19, feature: 'safety', local: 2, path: 'features/safety/migrations/0002_confirmations.sql' },
    { version: 20, feature: 'server', local: 3, path: 'apps/server/migrations/0003_tool_operations.sql' },
    { version: 21, feature: 'server', local: 4, path: 'apps/server/migrations/0004_media.sql' },
    { version: 22, feature: 'server', local: 5, path: 'apps/server/migrations/0005_chat_backend.sql' },
    { version: 23, feature: 'leads', local: 1, path: 'features/leads/migrations/0001_leads.sql' },
    { version: 24, feature: 'server', local: 6, path: 'apps/server/migrations/0006_alerts.sql' },
    { version: 25, feature: 'measure', local: 3, path: 'features/measure/migrations/0003_metrics.sql' },
    { version: 26, feature: 'brand', local: 1, path: 'features/brand/migrations/0001_brand.sql' },
    { version: 27, feature: 'measure', local: 4, path: 'features/measure/migrations/0004_metrics_membership.sql' },
    { version: 28, feature: 'measure', local: 5, path: 'features/measure/migrations/0005_measurement_grants.sql' },
    { version: 29, feature: 'measure', local: 6, path: 'features/measure/migrations/0006_metrics_partition.sql' },
    { version: 30, feature: 'server', local: 7, path: 'apps/server/migrations/0007_workspace_account_identity.sql' },
    { version: 31, feature: 'server', local: 8, path: 'apps/server/migrations/0008_chat_store_compatibility.sql' },
    { version: 32, feature: 'server', local: 9, path: 'apps/server/migrations/0009_assistant_run_retention.sql' },
    { version: 33, feature: 'media-library', local: 2, path: 'features/media-library/migrations/0002_media_shares.sql' },
    { version: 34, feature: 'leads', local: 2, path: 'features/leads/migrations/0002_manual_lead_profile.sql' },
    { version: 35, feature: 'server', local: 10, path: 'apps/server/migrations/0010_organic_schedules.sql' },
    { version: 36, feature: 'leads', local: 3, path: 'features/leads/migrations/0003_lead_tags.sql' },
    { version: 37, feature: 'server', local: 11, path: 'apps/server/migrations/0011_email_drafts.sql' },
    { version: 38, feature: 'server', local: 12, path: 'apps/server/migrations/0012_collections.sql' },
    { version: 39, feature: 'server', local: 13, path: 'apps/server/migrations/0013_reports_audience.sql' },
    { version: 40, feature: 'server', local: 14, path: 'apps/server/migrations/0014_assistant_event_log.sql' },
    { version: 41, feature: 'server', local: 15, path: 'apps/server/migrations/0015_hosted_connectors.sql' },
    { version: 42, feature: 'server', local: 16, path: 'apps/server/migrations/0016_post_drafts.sql' },
    { version: 43, feature: 'leads', local: 4, path: 'features/leads/migrations/0004_enquiry_profile.sql' },
    { version: 44, feature: 'workspaces', local: 2, path: 'features/workspaces/migrations/0002_binding_login_account.sql' },
    { version: 45, feature: 'server', local: 17, path: 'apps/server/migrations/0017_alert_redaction.sql' },
    { version: 46, feature: 'server', local: 18, path: 'apps/server/migrations/0018_text_erasure.sql' },
    { version: 47, feature: 'server', local: 19, path: 'apps/server/migrations/0019_saved_copy.sql' },
    { version: 48, feature: 'server', local: 20, path: 'apps/server/migrations/0020_chat_history.sql' },
    { version: 49, feature: 'server', local: 21, path: 'apps/server/migrations/0021_tool_operation_receipts.sql' },
    { version: 50, feature: 'server', local: 22, path: 'apps/server/migrations/0022_run_receipts.sql' },
    { version: 51, feature: 'server', local: 23, path: 'apps/server/migrations/0023_record_retention.sql' },
    { version: 52, feature: 'safety', local: 3, path: 'features/safety/migrations/0003_paid_sending_settled.sql' },
    { version: 53, feature: 'server', local: 24, path: 'apps/server/migrations/0024_media_blob_gc.sql' },
    { version: 54, feature: 'server', local: 25, path: 'apps/server/migrations/0025_media_purged_copy.sql' },
    { version: 55, feature: 'server', local: 26, historical: true, path: 'apps/server/migrations/0026_contact_sync.sql' },
    { version: 56, feature: 'server', local: 27, path: 'apps/server/migrations/0027_chat_usage.sql' },
    { version: 57, feature: 'jobs', local: 2, path: 'features/jobs/migrations/0002_terminal_reason.sql' },
] as const;

/** Load trusted scripts through injected filesystem access; validate the full batch before execution.
 * @throws PgFoundationError for duplicate identities or invalid/oversized SQL; loader errors propagate.
 * @example const migrations = await loadMigrations({ readSql });
 * @complexity O(n log n + b) time/space for n manifest entries and b SQL bytes, bounded by prepareMigrations.
 */
export async function loadMigrations(required: { readSql: (required: { path: string }) => Promise<string> }): Promise<MigrationSnapshot> {
    const identities = migrationManifest.map(entry => `${entry.feature}-${entry.local}`);
    if (new Set(identities).size !== identities.length) {
        throw new PgFoundationError({ code: 'duplicate_migration', message: 'Feature migration identities must be unique' });
    }
    const migrations: Migration[] = [];
    for (const entry of migrationManifest) {
        migrations.push({ version: entry.version, name: `${entry.feature}-${entry.local}`, historical: 'historical' in entry, sql: await required.readSql({ path: entry.path }) });
    }
    return prepareMigrations({ migrations });
}


/** Initialize the hosted vault before the OM migration that references its rows. */
export function migrateConnectorVault({ kernel, clock }: { kernel: Parameters<typeof migrate>[0]['kernel']; clock: ClockPort }) {
    return migrate({ kernel, steps: secretsVaultMigrations, ledgerTable: 'om_connector_vault_migrations' },
        { clock: { nowMs: () => clock.now({}) } });
}
